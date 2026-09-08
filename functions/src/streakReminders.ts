import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { FieldPath, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { db, messaging } from "./admin";
import { getWarsawDayKey } from "./domain/xp";

// audit (independent review, 5th audit round): this was a single
// unpaginated `.get()` across the whole `users` collection -- the exact
// same scaling risk leagues.ts's processWeeklyLeagues and migratePii.ts's
// migratePublicUserPii were already fixed for (both explicitly paginate,
// citing this same risk), and migratePii.ts's own comment even claims
// streakReminders.ts "already" gets the same treatment "for exactly that
// reason" -- it didn't. Mirrors leagues.ts's pattern: cursor by document id,
// project only the fields this function actually reads.
const USERS_PAGE_SIZE = 1000;

/**
 * Server-side replacement for src/utils/notificationsService.ts's
 * sendSystemNotification/checkAndSendStreakReminders, which never actually
 * sent anything -- "sending" a push was a console.log, and the function
 * that would have called it was never invoked from anywhere in the app
 * (audit F4). Real delivery requires the Admin SDK (client SDKs can't send
 * to an arbitrary token), so this runs the same check hourly as a scheduled
 * function, following the same messaging.send() pattern already used in
 * duelNotifications.ts.
 *
 * Runs on the hour, Europe/Warsaw, matching the granularity of the
 * HH:MM notification_time preference (minutes are ignored, same as the old
 * client-side check).
 */
export const sendStreakReminders = onSchedule(
  { schedule: "0 * * * *", timeZone: "Europe/Warsaw", memory: "512MiB", timeoutSeconds: 300 },
  async () => {
    const now = new Date();
    const todayDate = getWarsawDayKey(now);
    const currentHour = parseInt(
      new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Warsaw", hour: "numeric", hour12: false }).format(now),
      10
    );

    let processed = 0;
    let sent = 0;
    let skippedInvalidTime = 0;

    // First pass: apply the cheap, synchronous filters (notification_time
    // match, streak, already-opened-today) with no I/O, collecting only the
    // users who actually need their (PII) push token looked up. Paginated by
    // document id instead of one unbounded .get() -- see USERS_PAGE_SIZE's
    // comment above -- and .select() projects only the 4 fields this loop
    // actually reads, not every field on every matching user document.
    const candidates: Array<{ userId: string; currentStreak: number }> = [];
    let lastDoc: QueryDocumentSnapshot | undefined;
    for (;;) {
      let pageQuery = db
        .collection("users")
        .where("notifications_enabled", "==", true)
        .select("notification_time", "current_streak", "streak", "last_app_open_date")
        .orderBy(FieldPath.documentId())
        .limit(USERS_PAGE_SIZE);
      if (lastDoc) {
        pageQuery = pageQuery.startAfter(lastDoc);
      }
      const page = await pageQuery.get();
      if (page.empty) break;

      for (const userDoc of page.docs) {
        const u = userDoc.data();

        // audit G8: a malformed notification_time (bad input, legacy data) used
        // to parseInt() to NaN, and NaN !== currentHour is always true -- the
        // user silently never got a reminder, with nothing in the logs to
        // explain why. Reject anything that isn't HH:MM instead of comparing
        // against a NaN.
        const prefTime: string = typeof u.notification_time === "string" ? u.notification_time : "16:00";
        const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(prefTime);
        if (!match) {
          skippedInvalidTime++;
          continue;
        }
        const prefHour = parseInt(match[1], 10);
        if (prefHour !== currentHour) continue;

        processed++;

        const currentStreak = u.current_streak ?? u.streak ?? 0;
        if (currentStreak <= 0) continue;

        // Already opened the app today -- nothing to remind them about.
        if (u.last_app_open_date === todayDate) continue;

        candidates.push({ userId: userDoc.id, currentStreak });
      }

      lastDoc = page.docs[page.docs.length - 1];
      if (page.docs.length < USERS_PAGE_SIZE) break;
    }

    // audit finding #27: this used to be one sequentially-awaited
    // users/{uid}/private/pii read per candidate inside the loop below --
    // at a large enough candidate list (many users sharing the same
    // notification_time hour), that risked running past this function's own
    // timeoutSeconds: 300. notification_token is PII (audit C1): it lives in
    // private/pii, not the public users doc iterated above.
    const piiSnaps = await Promise.all(
      candidates.map((c) => db.collection("users").doc(c.userId).collection("private").doc("pii").get())
    );

    for (let i = 0; i < candidates.length; i++) {
      const { userId, currentStreak } = candidates[i];
      const piiSnap = piiSnaps[i];
      const token = piiSnap.exists ? (piiSnap.data()?.notification_token as string | undefined) : undefined;
      if (!token) continue;

      const title = "🔥 Nie strać swojego streaku!";
      const body = `Masz aktywny streak ${currentStreak} dni! Otwórz aplikację i zrealizuj dzisiejsze zadanie, aby nie przerwać serii.`;

      try {
        const response = await messaging.send({
          token,
          notification: { title, body },
          data: { type: "streak_reminder", deep_link: "/tasks/today" },
        });
        sent++;

        const logId = `log-streak-${userId}-${todayDate}`;
        await db.collection("notification_logs").doc(logId).set({
          id: logId,
          user_id: userId,
          notification_type: "streak_reminder",
          title,
          body,
          sent_at: now.toISOString(),
          opened: false,
          fcm_message_id: response,
        });
      } catch (err) {
        logger.warn(`sendStreakReminders: failed to send to ${userId}:`, err);
      }
    }

    logger.info(
      `sendStreakReminders: processed ${processed}, sent ${sent}, skipped (invalid notification_time) ${skippedInvalidTime}.`
    );
  }
);

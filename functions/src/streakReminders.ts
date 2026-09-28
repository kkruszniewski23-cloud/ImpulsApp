import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { FieldPath, FieldValue, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { db, messaging } from "./admin";
import { getWarsawDayKey, computeStreak, isTodayCoveredByRestDay } from "./domain/xp";

// audit (independent review, 5th audit round): this was a single
// unpaginated `.get()` across the whole `users` collection -- the exact
// same scaling risk leagues.ts's processWeeklyLeagues and migratePii.ts's
// migratePublicUserPii were already fixed for (both explicitly paginate,
// citing this same risk), and migratePii.ts's own comment even claims
// streakReminders.ts "already" gets the same treatment "for exactly that
// reason" -- it didn't. Mirrors leagues.ts's pattern: cursor by document id,
// project only the fields this function actually reads.
const USERS_PAGE_SIZE = 1000;
const STALE_TOKEN_ERROR_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
]);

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
/**
 * Audit round 18: this used to skip anyone who merely OPENED the app today
 * (last_app_open_date) -- the users most likely to still need the nudge --
 * and reminded users whose streak had already broken (the stored streak
 * only resets on the next completion). A reminder is now sent only when
 * today's task is not done yet, today isn't a rest day, and completing it
 * today would actually continue the streak (same rule completeChallenge.ts
 * applies via computeStreak).
 */
export function shouldSendStreakReminder(
  u: FirebaseFirestore.DocumentData,
  currentStreak: number,
  now: Date
): boolean {
  if (currentStreak <= 0 || typeof u.lastCompletedAt !== "string") return false;
  const todayKey = getWarsawDayKey(now);
  const lastDate = new Date(u.lastCompletedAt);
  if (isNaN(lastDate.getTime()) || getWarsawDayKey(lastDate) === todayKey) return false;
  const restDays = Array.isArray(u.restDayDates) ? u.restDayDates : [];
  // Audit round 19: a rest day activated today may be covering YESTERDAY
  // (the "save my streak" flow) -- today's task is then still required, so
  // only skip when today itself is covered.
  if (isTodayCoveredByRestDay({ ...u, streak: currentStreak }, now)) return false;
  const { streak } = computeStreak(currentStreak, u.lastCompletedAt, u.isRestDayActive === true, u.restDayDate, now, restDays);
  return streak === currentStreak + 1;
}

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
        .select("notification_time", "current_streak", "streak", "lastCompletedAt", "isRestDayActive", "restDayDate", "restDayDates")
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

        const currentStreak = u.streak ?? u.current_streak ?? 0;
        if (!shouldSendStreakReminder(u, currentStreak, now)) continue;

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

    // Security/perf audit (2026-09-18): this used to be a single sequential
    // `for` awaiting BOTH the FCM send and the notification_logs write per
    // candidate, one at a time -- the same shape audit finding #27 already
    // fixed for the PII read above (see its own comment), just one loop
    // later. Real preferred-hour distribution is not uniform (typical peaks
    // around 8:00/12:00/20:00/21:00 easily concentrate 20-40% of a 10k-user
    // base into one hourly run, i.e. thousands of candidates), and at
    // ~150-300ms per send+write pair, a few thousand candidates sequentially
    // can exceed this function's own timeoutSeconds: 300 well before reaching
    // the end of the list -- everyone after the cutoff silently never gets
    // their reminder that hour, with nothing but the final summary log (which
    // itself never runs) to show for it. Chunked with Promise.allSettled
    // instead, mirroring leagues.ts's BATCH_CONCURRENCY pattern: bounded
    // parallelism, not an unbounded fire-all-at-once that could overwhelm
    // FCM/Firestore with a burst.
    const SEND_CONCURRENCY = 50;
    for (let start = 0; start < candidates.length; start += SEND_CONCURRENCY) {
      const chunk = candidates.slice(start, start + SEND_CONCURRENCY);
      const chunkPiiSnaps = piiSnaps.slice(start, start + SEND_CONCURRENCY);

      const results = await Promise.allSettled(
        chunk.map(async ({ userId, currentStreak }, idx): Promise<boolean> => {
          const piiSnap = chunkPiiSnaps[idx];
          const token = piiSnap.exists ? (piiSnap.data()?.notification_token as string | undefined) : undefined;
          if (!token) return false;

          const title = "🔥 Nie strać swojego streaku!";
          const body = `Masz aktywny streak ${currentStreak} dni! Otwórz aplikację i zrealizuj dzisiejsze zadanie, aby nie przerwać serii.`;

          let response: string;
          try {
            response = await messaging.send({
              token,
              notification: { title, body },
              data: { type: "streak_reminder", deep_link: "/tasks/today" },
            });
          } catch (err) {
            // Audit round 18: a token FCM reports as dead (app uninstalled,
            // token rotated) used to be retried -- and fail -- every day
            // forever. It's removed so the next app start registers a fresh one.
            const code = (err as { code?: string })?.code;
            if (code && STALE_TOKEN_ERROR_CODES.has(code)) {
              await piiSnap.ref.update({ notification_token: FieldValue.delete() }).catch(() => undefined);
            }
            throw err;
          }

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
          return true;
        })
      );

      for (let i = 0; i < results.length; i++) {
        const result = results[i];
        if (result.status === "fulfilled") {
          if (result.value) sent++;
        } else {
          logger.warn(`sendStreakReminders: failed to send to ${chunk[i].userId}:`, result.reason);
        }
      }
    }

    logger.info(
      `sendStreakReminders: processed ${processed}, sent ${sent}, skipped (invalid notification_time) ${skippedInvalidTime}.`
    );
  }
);

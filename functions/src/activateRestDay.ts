import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, MAX_CALL_INSTANCES } from "./admin";
import { getWarsawDayKey } from "./domain/xp";

/**
 * Replaces the client-side updateDoc in StreakCounterWidget.tsx's
 * handleActivateRestDay, which wrote
 * {availableRestDays: <client value - 1>, isRestDayActive: true, restDayDate: <any>}
 * directly to Firestore -- the `availableRestDays > 0` check was only ever a
 * client-side UI guard, never enforced by firestore.rules, so any signed-in
 * user could grant themselves infinite streak protection for free by
 * calling updateDoc directly.
 *
 * Also fixes a dormant bug in the value being replaced: the client wrote
 * `new Date().toDateString()` (e.g. "Fri Sep 06 2026") but every comparison
 * against it (App.tsx's "is this rest day still for today?" checks) compares
 * against getWarsawDayKey() (e.g. "2026-09-06") -- those two formats can
 * never be equal, so a just-activated rest day looked "expired" again the
 * very next time those checks ran (e.g. on the next app reload the same
 * day). Using getWarsawDayKey() here for both makes the comparison actually
 * work.
 */
const RESTDAY_HISTORY_LIMIT = 14;

export const activateRestDay = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const userRef = db.collection("users").doc(uid);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const data = snap.data()!;

    const now = new Date();
    const todayKey = getWarsawDayKey(now);
    // Security/perf audit (2026-09-18): isRestDayActive used to only ever
    // get cleared by a nontransactional updateDoc from App.tsx's own
    // onSnapshot listener (a Firestore write triggered as a SIDE EFFECT of
    // rendering, not owned by any Cloud Function) -- if that write hadn't
    // landed yet (no open app instance, a dropped request, or simply lost a
    // race against this very call), a genuinely expired rest day (its
    // restDayDate is not today) permanently blocked every future activation
    // with the error below, even though nothing about it is still "active"
    // in any meaningful sense. Treating a stale restDayDate as already
    // expired here -- the one place that actually owns this field -- closes
    // that race and makes the field self-healing without depending on any
    // client-side write ever happening.
    const isStale = data.isRestDayActive && data.restDayDate && data.restDayDate !== todayKey;
    if (data.isRestDayActive && !isStale) {
      throw new HttpsError("failed-precondition", "Dzień regeneracji jest już aktywny!");
    }
    const availableRestDays = data.availableRestDays ?? 1;
    if (availableRestDays <= 0) {
      throw new HttpsError("failed-precondition", "Nie masz dostępnych dni regeneracji!");
    }

    // Audit round 16: restDayDate alone is overwritten by the next
    // activation, so computeStreak couldn't tell which of several missed days
    // were really covered -- it guessed generously instead (one rest day
    // bridged any gap). restDayDates keeps a short, server-only history so
    // every missed day must be covered by its own rest day.
    const previousDates: string[] = Array.isArray(data.restDayDates)
      ? data.restDayDates.filter((d: unknown): d is string => typeof d === "string")
      : [];
    const restDayDates = [...previousDates.filter((d) => d !== todayKey), todayKey].slice(-RESTDAY_HISTORY_LIMIT);

    const update = {
      availableRestDays: availableRestDays - 1,
      isRestDayActive: true,
      restDayDate: todayKey,
      restDayDates,
      updatedAt: now.toISOString(),
    };
    tx.update(userRef, update);
    return update;
  });

  logger.info(`activateRestDay: ${uid} activated a rest day.`);
  return result;
});

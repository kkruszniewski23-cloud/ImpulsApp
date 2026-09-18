import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, MAX_CALL_INSTANCES } from "./admin";
import { applyXpDelta, getWarsawDayKey } from "./domain/xp";

// Fixed, server-defined XP amounts per reward reason -- never a
// client-supplied number. Replaces the direct client Firestore writes that
// used to live in src/App.tsx's handleAwardXp (habit complete/level-up,
// daily review) and the Pomodoro/Dashboard call sites that fed it: any
// signed-in user could open devtools and call
// updateDoc(doc(db,"users",uid), {xp: 999999999, level: 99999}) directly,
// bypassing every Cloud Function entirely -- firestore.rules had no upper
// bound on these fields' values, only a type check.
const REWARD_XP: Record<string, number> = {
  daily_review: 20,
  pomodoro_session: 10,
};

// audit (post-merge review finding #7): the fields above were server-fixed
// from the start, closing the "client picks the amount" hole -- but nothing
// stopped a client from calling this function itself in a loop with a
// perfectly valid `reason` and no real review/session behind it at all.
// Every branch below now requires proof of the actual event it claims to
// reward, checked against Firestore state this function itself owns (or the
// client's own already-existing dailyReviews write), and marks that proof
// "spent" in the same transaction so it can't be replayed.
//
// habit_complete/habit_levelup used to live here too, "proven" by reading
// habits/{id}.currentStreak/lastCompletedAt -- but those fields were still
// the client's own direct Firestore writes (firestore.rules only
// type-checked them), so the "proof" could itself be fabricated. Moved to
// functions/src/completeHabitAction.ts (independent review, 2026-09-07),
// which now owns those fields' only write path and awards their XP in the
// same transaction as the state change, instead of trusting a
// client-writable field as evidence after the fact.
const POMODORO_SESSIONS_PER_DAY_CAP = 20;

interface AwardRewardXpRequest {
  reason: keyof typeof REWARD_XP;
  reviewDate?: string; // required for daily_review -- the "date" field of the dailyReviews doc the client already wrote
}

export const awardRewardXp = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as AwardRewardXpRequest;
  const reason = data?.reason;
  if (!reason || !(reason in REWARD_XP)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy powód nagrody XP.");
  }
  const amount = REWARD_XP[reason];
  const userRef = db.collection("users").doc(uid);

  if (reason === "daily_review") {
    const reviewDate = data.reviewDate;
    if (!reviewDate || typeof reviewDate !== "string") {
      throw new HttpsError("invalid-argument", "Brak daty podsumowania dnia.");
    }
    // Deterministic ID matches Dashboard.tsx's handleDailyReviewSubmit,
    // which already writes this document (`review-${uid}-${date}`) as proof
    // of a real energy-level submission before ever calling this function.
    // No need to separately verify reviewDate is "really today": each date
    // maps to at most one such document, and the xpAwarded flag set below
    // makes that document's reward claimable exactly once regardless of
    // which date it is -- a stale doc from a past day is exactly as safe to
    // check against as today's.
    const reviewRef = db.collection("dailyReviews").doc(`review-${uid}-${reviewDate}`);

    const result = await db.runTransaction(async (tx) => {
      const [userSnap, reviewSnap] = await Promise.all([tx.get(userRef), tx.get(reviewRef)]);
      if (!userSnap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
      if (!reviewSnap.exists) {
        throw new HttpsError("failed-precondition", "Nie znaleziono podsumowania dnia dla podanej daty.");
      }
      const review = reviewSnap.data()!;
      if (review.userId !== uid) {
        throw new HttpsError("permission-denied", "To podsumowanie dnia nie należy do Ciebie.");
      }
      if (review.xpAwarded === true) {
        throw new HttpsError("already-exists", "Nagroda za to podsumowanie dnia została już przyznana.");
      }
      tx.update(reviewRef, { xpAwarded: true });

      const update = applyXpDelta(userSnap.data()!, amount, new Date());
      tx.update(userRef, update);
      return update;
    });

    logger.info(`awardRewardXp: ${uid} awarded ${amount} XP for daily_review (${reviewDate}).`);
    return result;
  }

  // pomodoro_session: unlike the other three reasons, there is no
  // server-tracked record of an individual Pomodoro session actually
  // running (that's what functions/src/focusSessions.ts's start/end pair
  // does for the Forest-lock focus mode, a separate, bigger feature this
  // isn't). Falls back to the plan's rate-limit option instead of per-event
  // proof: a generous daily cap bounds the worst case (a scripted loop) to
  // a fixed amount of XP per day rather than leaving it unlimited, without
  // needing a full session-tracking system nobody asked for here.
  const limitRef = db.collection("rate_limits").doc(uid);
  const result = await db.runTransaction(async (tx) => {
    const [userSnap, limitSnap] = await Promise.all([tx.get(userRef), tx.get(limitRef)]);
    if (!userSnap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const limitData = limitSnap.data() || {};
    const todayKey = getWarsawDayKey();
    const sameDay = limitData.pomodoroSessionsAwardedDay === todayKey;
    const countToday = sameDay ? limitData.pomodoroSessionsAwardedCount || 0 : 0;
    if (countToday >= POMODORO_SESSIONS_PER_DAY_CAP) {
      throw new HttpsError(
        "resource-exhausted",
        "Osiągnięto dzienny limit nagród XP za sesje Pomodoro. Spróbuj ponownie jutro."
      );
    }
    tx.set(
      limitRef,
      { pomodoroSessionsAwardedDay: todayKey, pomodoroSessionsAwardedCount: countToday + 1 },
      { merge: true }
    );

    const update = applyXpDelta(userSnap.data()!, amount, new Date());
    tx.update(userRef, update);
    return update;
  });

  logger.info(`awardRewardXp: ${uid} awarded ${amount} XP for pomodoro_session.`);
  return result;
});

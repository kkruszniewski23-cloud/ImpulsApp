import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db } from "./admin";
import { applyXpDelta } from "./domain/xp";

// Fixed, server-defined XP amounts per reward reason -- never a
// client-supplied number. Replaces the direct client Firestore writes that
// used to live in src/App.tsx's handleAwardXp (habit complete/level-up,
// daily review) and the Pomodoro/Dashboard call sites that fed it: any
// signed-in user could open devtools and call
// updateDoc(doc(db,"users",uid), {xp: 999999999, level: 99999}) directly,
// bypassing every Cloud Function entirely -- firestore.rules had no upper
// bound on these fields' values, only a type check.
const REWARD_XP: Record<string, number> = {
  habit_complete: 15,
  habit_levelup: 50,
  daily_review: 20,
  pomodoro_session: 10,
};

interface AwardRewardXpRequest {
  reason: keyof typeof REWARD_XP;
}

export const awardRewardXp = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const reason = (request.data as AwardRewardXpRequest)?.reason;
  if (!reason || !(reason in REWARD_XP)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy powód nagrody XP.");
  }
  const amount = REWARD_XP[reason];

  const userRef = db.collection("users").doc(uid);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const update = applyXpDelta(snap.data()!, amount, new Date());
    tx.update(userRef, update);
    return update;
  });

  logger.info(`awardRewardXp: ${uid} awarded ${amount} XP for ${reason}.`);
  return result;
});

import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db } from "./admin";
import { applyXpDelta, getWarsawDayKey } from "./domain/xp";

// audit (independent review, 2026-09-07): habits/{id}.currentStreak and
// lastCompletedAt used to be the client's own direct Firestore writes --
// firestore.rules only type-checked them (no bound on the value or how
// often/by how much they could change), while awardRewardXp's
// habit_complete/habit_levelup branches merely trusted them as "proof" a
// real completion happened. A client could write any currentStreak/
// lastCompletedAt value directly (bypassing the app entirely, e.g.
// `updateDoc(habitRef, {currentStreak: 700})`) and then claim XP for it
// repeatedly -- the exact primitive functions/src/awardRewardXp.integration
// .test.ts's own habit_levelup tests demonstrate. This moves the actual
// state transition server-side, the same pattern already used for duels/
// challenges/focus sessions: habits/{id}.currentStreak/lastCompletedAt/
// level/targetValue are no longer client-writable once this ships
// (firestore.rules' habits update rule is now `if false`), and this
// function is the only path that can advance them.
const HABIT_COMPLETE_XP = 15;
const HABIT_LEVELUP_XP = 50;
const LEVELUP_STREAK_INTERVAL = 14;

type HabitAction = "complete" | "levelup" | "keep";

interface CompleteHabitActionRequest {
  habitId: string;
  action: HabitAction;
}

export const completeHabitAction = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as CompleteHabitActionRequest;
  const habitId = data?.habitId;
  const action = data?.action;
  if (!habitId || typeof habitId !== "string") {
    throw new HttpsError("invalid-argument", "Brak habitId.");
  }
  if (action !== "complete" && action !== "levelup" && action !== "keep") {
    throw new HttpsError("invalid-argument", "Nieprawidłowa akcja.");
  }

  const habitRef = db.collection("habits").doc(habitId);
  const userRef = db.collection("users").doc(uid);

  const result = await db.runTransaction(async (tx) => {
    const [habitSnap, userSnap] = await Promise.all([tx.get(habitRef), tx.get(userRef)]);
    if (!habitSnap.exists) throw new HttpsError("not-found", "Nie znaleziono nawyku.");
    if (!userSnap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const habit = habitSnap.data()!;
    if (habit.userId !== uid) {
      throw new HttpsError("permission-denied", "Ten nawyk nie należy do Ciebie.");
    }

    const streak = habit.currentStreak || 0;
    const readyForLevelUp = streak > 0 && streak % LEVELUP_STREAK_INTERVAL === 0;

    if (action === "complete" || action === "keep") {
      // Same guard for both: each advances the streak by exactly one and
      // consumes today's completion, so neither can be called more than
      // once per real Warsaw calendar day -- this is what actually closes
      // the exploit (matching HabitCard.tsx's isCompletedToday gate, now
      // enforced server-side instead of only in the UI).
      const todayKey = getWarsawDayKey();
      const alreadyToday = !!habit.lastCompletedAt && getWarsawDayKey(new Date(habit.lastCompletedAt)) === todayKey;
      if (alreadyToday) {
        throw new HttpsError("already-exists", "Ten nawyk został już dziś zaliczony.");
      }
      // "keep" only makes sense as the declined half of the level-up offer
      // (HabitCard.tsx only ever shows it when isReadyForLevelUp); "complete"
      // is blocked at that same point client-side (the offer must be
      // resolved via levelup/keep first) -- both enforced here too so a
      // direct call can't skip the offer or "keep" outside of it.
      if (action === "keep" && !readyForLevelUp) {
        throw new HttpsError("failed-precondition", "Ten nawyk nie osiągnął progu decyzji o poziomie.");
      }
      if (action === "complete" && readyForLevelUp) {
        throw new HttpsError("failed-precondition", "Musisz najpierw zdecydować: awans czy pozostanie na obecnym poziomie.");
      }

      const habitUpdate = {
        currentStreak: streak + 1,
        lastCompletedAt: new Date().toISOString(),
      };
      tx.update(habitRef, habitUpdate);

      const xpAwarded = action === "complete" ? HABIT_COMPLETE_XP : 0;
      let userUpdate: ReturnType<typeof applyXpDelta> | null = null;
      if (action === "complete") {
        userUpdate = applyXpDelta(userSnap.data()!, HABIT_COMPLETE_XP, new Date());
        tx.update(userRef, userUpdate);
      }
      return { habit: habitUpdate, user: userUpdate, xpAwarded };
    }

    // action === "levelup"
    if (!readyForLevelUp) {
      throw new HttpsError("failed-precondition", "Ten nawyk nie osiągnął progu awansu poziomu.");
    }
    const habitUpdate = {
      level: (habit.level || 1) + 1,
      targetValue: Math.round((habit.targetValue || 10) * 1.1),
      currentStreak: 0,
    };
    tx.update(habitRef, habitUpdate);
    const userUpdate = applyXpDelta(userSnap.data()!, HABIT_LEVELUP_XP, new Date());
    tx.update(userRef, userUpdate);
    return { habit: habitUpdate, user: userUpdate, xpAwarded: HABIT_LEVELUP_XP };
  });

  logger.info(`completeHabitAction: ${uid} performed '${action}' on habit ${habitId} (+${result.xpAwarded} XP).`);
  return result;
});

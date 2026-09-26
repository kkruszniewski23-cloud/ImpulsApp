import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, MAX_CALL_INSTANCES } from "./admin";
import { applyXpDelta, getWarsawDayKey } from "./domain/xp";
import { maxHabitsForTier, computeActiveStateChanges } from "./domain/habits";
import { isTrialActiveForToken } from "./premium";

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

export const completeHabitAction = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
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
  const limitRef = db.collection("rate_limits").doc(uid);

  const trialActive = await isTrialActiveForToken(request.auth?.token);

  const result = await db.runTransaction(async (tx) => {
    const [habitSnap, userSnap, limitSnap] = await Promise.all([tx.get(habitRef), tx.get(userRef), tx.get(limitRef)]);
    if (!habitSnap.exists) throw new HttpsError("not-found", "Nie znaleziono nawyku.");
    if (!userSnap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const habit = habitSnap.data()!;
    if (habit.userId !== uid) {
      throw new HttpsError("permission-denied", "Ten nawyk nie należy do Ciebie.");
    }
    // Custom-habits feature: a habit beyond the caller's current plan limit
    // (1 free, 10 premium) is frozen by revenueCatWebhook.ts when a
    // subscription lapses -- read-only until premium is regained or enough
    // habits are deleted to fit the free limit again. firestore.rules'
    // `update` rule already blocks a direct client edit of a frozen habit,
    // but this Cloud Function bypasses those rules (Admin SDK), so it needs
    // its own check to keep a frozen habit from earning XP or advancing.
    if (habit.active === false) {
      throw new HttpsError(
        "failed-precondition",
        "Ten nawyk jest zamrożony (przekroczono limit planu darmowego). Usuń nadmiarowe nawyki lub wróć do Premium, aby go odblokować."
      );
    }

    // Decision after audit round 16: the trial's end has no webhook event,
    // so habits beyond the free limit are frozen here on first use as well
    // (freezeHabitsAfterTrial does the same daily for the UI). Same
    // oldest-first rule as revenueCatWebhook.ts.
    const hasPremiumAccess = userSnap.data()?.premiumPlan === "premium" || trialActive;
    if (!hasPremiumAccess) {
      const allHabitsSnap = await tx.get(db.collection("habits").where("userId", "==", uid).limit(50));
      const changes = computeActiveStateChanges(
        allHabitsSnap.docs.map((d) => ({
          id: d.id,
          createdAt: typeof d.data().createdAt === "string" ? d.data().createdAt : "",
          active: d.data().active !== false,
        })),
        false
      );
      if (changes.length > 0) {
        for (const c of changes) tx.update(db.collection("habits").doc(c.id), { active: c.active });
        if (changes.some((c) => c.id === habitId && !c.active)) {
          return { frozenNow: true as const };
        }
      }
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

      // Audit round 16 (CRITICAL): the "once per habit per day" guard above
      // is per habit document -- createHabit -> complete -> delete -> repeat
      // gave a fresh habit (and a fresh +15 XP) every loop, unlimited. XP is
      // now capped per Warsaw day at the plan's habit limit (the most habits
      // a user can legitimately complete in one day); the streak still
      // advances past the cap, only the XP stops.
      const limitData = limitSnap.data() || {};
      const habitXpCountToday = limitData.habitXpAwardedDay === todayKey ? limitData.habitXpAwardedCount || 0 : 0;
      const habitXpCap = maxHabitsForTier(userSnap.data()?.premiumPlan === "premium" || trialActive);
      const xpAwarded = action === "complete" && habitXpCountToday < habitXpCap ? HABIT_COMPLETE_XP : 0;
      let userUpdate: ReturnType<typeof applyXpDelta> | null = null;
      if (xpAwarded > 0) {
        userUpdate = applyXpDelta(userSnap.data()!, xpAwarded, new Date());
        tx.update(userRef, userUpdate);
        tx.set(limitRef, { habitXpAwardedDay: todayKey, habitXpAwardedCount: habitXpCountToday + 1 }, { merge: true });
      }
      return { habit: habitUpdate, user: userUpdate, xpAwarded };
    }

    // action === "levelup"
    if (!readyForLevelUp) {
      throw new HttpsError("failed-precondition", "Ten nawyk nie osiągnął progu awansu poziomu.");
    }
    // MEDIUM fix (independent audit round 9, task #170): this never set
    // lastCompletedAt, so it didn't consume today's completion slot the way
    // "complete"/"keep" do. If the user acted on the level-up offer on a
    // LATER day than the completion that triggered it (very common -- the
    // offer stays up indefinitely until resolved, per HabitCard.tsx's
    // isReadyForLevelUp gate having no isCompletedToday condition of its
    // own), lastCompletedAt was still stamped from that earlier day, so
    // isCompletedToday/alreadyToday read as false for "today" -- letting the
    // user immediately also call "complete" the same day for +15 XP on top
    // of the +50 XP level-up bonus, for one real day's engagement. Stamping
    // it here, same as the other two actions, makes the day the level-up is
    // actually resolved the one that's consumed.
    const habitUpdate = {
      level: (habit.level || 1) + 1,
      targetValue: Math.round((habit.targetValue || 10) * 1.1),
      currentStreak: 0,
      lastCompletedAt: new Date().toISOString(),
    };
    tx.update(habitRef, habitUpdate);
    const userUpdate = applyXpDelta(userSnap.data()!, HABIT_LEVELUP_XP, new Date());
    tx.update(userRef, userUpdate);
    return { habit: habitUpdate, user: userUpdate, xpAwarded: HABIT_LEVELUP_XP };
  });

  if ("frozenNow" in result) {
    throw new HttpsError(
      "failed-precondition",
      "Okres próbny się zakończył -- ten nawyk został zamrożony (plan darmowy pozwala na 1 aktywny nawyk). Usuń nadmiarowe nawyki lub przejdź na Premium, aby go odblokować."
    );
  }

  logger.info(`completeHabitAction: ${uid} performed '${action}' on habit ${habitId} (+${result.xpAwarded} XP).`);
  return result;
});

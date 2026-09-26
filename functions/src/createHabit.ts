import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, MAX_CALL_INSTANCES } from "./admin";
import { maxHabitsForTier } from "./domain/habits";
import { isTrialActiveForEmail } from "./premium";

const MAX_TITLE_LENGTH = 200;
const MAX_UNIT_LENGTH = 50;
const MAX_TARGET_VALUE = 1_000_000;
// A user can never legitimately have more habit docs than
// MAX_HABITS_PREMIUM (create-time enforcement below never lets the ACTIVE
// count exceed that), so this is a generous ceiling, not a real limit.
const MAX_EXISTING_HABITS_TO_SCAN = 50;

interface CreateHabitRequest {
  title: string;
  targetValue: number;
  unit: string;
}

/**
 * Custom-habits feature (following session after runda 10's fix for the
 * default-habit auto-seed, which this replaces entirely): a free-plan
 * account gets 1 habit slot, premium gets 10. firestore.rules' `habits`
 * create rule can only ever type-check a document -- it has no way to see
 * the caller's premiumPlan or count their existing habits -- so, exactly
 * like createSmartGoal.ts's free-tier "1 active goal" limit, this has to be
 * a Cloud Function: it re-derives premium status server-side and counts
 * the caller's own active habits before ever creating a new one.
 *
 * The count + create happen inside one runTransaction for the same reason
 * createSmartGoal.ts does (independent review, 5th audit round): two
 * concurrent calls (two tabs, or a double-submit) must not both read
 * "0 existing habits" and both succeed, letting a free-tier account end up
 * with 2+ habits. Firestore aborts and retries a transaction whose read is
 * invalidated by another transaction's commit before it finishes, so the
 * second of two concurrent calls is guaranteed to see the first one's new
 * habit on retry and correctly gets rejected.
 */
export const createHabit = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as CreateHabitRequest;
  const title = typeof data?.title === "string" ? data.title.trim() : "";
  const unit = typeof data?.unit === "string" ? data.unit.trim() : "";
  const targetValue = typeof data?.targetValue === "number" ? data.targetValue : NaN;

  if (!title || title.length > MAX_TITLE_LENGTH) {
    throw new HttpsError("invalid-argument", "Podaj nazwę nawyku (maks. 200 znaków).");
  }
  if (!unit || unit.length > MAX_UNIT_LENGTH) {
    throw new HttpsError("invalid-argument", "Podaj jednostkę celu (np. minut, ml, stron).");
  }
  if (!Number.isFinite(targetValue) || targetValue <= 0 || targetValue > MAX_TARGET_VALUE) {
    throw new HttpsError("invalid-argument", "Podaj prawidłową wartość celu (liczba większa od zera).");
  }

  const userRef = db.collection("users").doc(uid);
  const existingHabitsQuery = db.collection("habits").where("userId", "==", uid).limit(MAX_EXISTING_HABITS_TO_SCAN);
  const habitRef = db.collection("habits").doc();

  const trialActive = await isTrialActiveForEmail(request.auth?.token?.email);

  const habit = await db.runTransaction(async (tx) => {
    const [userSnap, existingHabitsSnap] = await Promise.all([tx.get(userRef), tx.get(existingHabitsQuery)]);
    if (!userSnap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const isPremium = userSnap.data()?.premiumPlan === "premium" || trialActive;
    const limit = maxHabitsForTier(isPremium);

    // In-memory filter (not a `where("active","==",true)` query) so a
    // habit doc missing the field entirely still counts as active -- an
    // equality query would silently skip it, undercounting (same reasoning
    // as createSmartGoal.ts's own active-goal count).
    const activeCount = existingHabitsSnap.docs.filter((d) => d.data().active !== false).length;
    if (activeCount >= limit) {
      throw new HttpsError(
        "resource-exhausted",
        isPremium
          ? `Możesz mieć maksymalnie ${limit} aktywnych nawyków jednocześnie.`
          : `Plan darmowy pozwala mieć tylko ${limit} aktywny nawyk jednocześnie. Usuń obecny lub przejdź na Premium, aby dodać więcej.`
      );
    }

    const newHabit = {
      userId: uid,
      title,
      currentStreak: 0,
      targetValue,
      unit,
      level: 1,
      lastCompletedAt: null,
      active: true,
      createdAt: new Date().toISOString(),
    };
    tx.set(habitRef, newHabit);
    return newHabit;
  });

  logger.info(`createHabit: ${uid} created habit ${habitRef.id}.`);
  return { id: habitRef.id, ...habit };
});

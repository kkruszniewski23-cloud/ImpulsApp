import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db } from "./admin";

const MAX_TITLE_LENGTH = 300;
const MAX_TEXT_LENGTH = 1000;
const MAX_CATEGORY_LENGTH = 100;
const MAX_STEPS = 50;
const MAX_STEP_TITLE_LENGTH = 300;
const MAX_ACTIVE_GOALS_FREE = 1;
const MAX_EXISTING_GOALS_TO_SCAN = 500; // matches firestore.rules' list-query cap on this collection

interface CreateSmartGoalRequest {
  title: string;
  measurable: string;
  achievable?: string;
  relevance?: string;
  category?: string;
  targetDate: string;
  steps?: Array<{ title?: string }>;
}

/**
 * audit (independent review, 4th audit round): GoalsView.tsx's `canAddGoal`
 * (`isPremium || activeGoalsCount < 1`) only ever disabled the "add goal"
 * button -- firestore.rules' `goals` create rule (isValidSmartGoal) never
 * checked premiumPlan or how many active goals the caller already had, so
 * any free-tier account could create unlimited goals with a direct
 * Firestore write (devtools, or simply a client that skips the button's own
 * client-side check). `goals`' create rule is now `if false` and this
 * callable is the real gate instead: it re-derives premium status from the
 * user's own doc (Admin-SDK read, not trusted from the client) and counts
 * the caller's own active (progress < 100) goals before ever writing a new
 * one. `progress`/`steps[].completed`/`createdAt`/`userId` are computed here
 * rather than trusted from the client for the same reason completeChallenge
 * computes its own reward fields instead of trusting the caller's claim.
 */
export const createSmartGoal = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as CreateSmartGoalRequest;
  const title = typeof data?.title === "string" ? data.title.trim() : "";
  const measurable = typeof data?.measurable === "string" ? data.measurable.trim() : "";
  const targetDate = typeof data?.targetDate === "string" ? data.targetDate.trim() : "";
  if (!title || title.length > MAX_TITLE_LENGTH || !measurable || !targetDate) {
    throw new HttpsError("invalid-argument", "Uzupełnij kluczowe pola celu SMART (tytuł, mierzalność, data docelowa).");
  }

  const userSnap = await db.collection("users").doc(uid).get();
  if (!userSnap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
  const isPremium = userSnap.data()?.premiumPlan === "premium";

  if (!isPremium) {
    // In-memory filter (not a `where("progress","<",100)` query) so a
    // legacy goal doc predating this fix, which may not have a `progress`
    // field at all, still counts as active -- an inequality query would
    // silently skip a document missing the field entirely, undercounting.
    const existingGoalsSnap = await db
      .collection("goals")
      .where("userId", "==", uid)
      .limit(MAX_EXISTING_GOALS_TO_SCAN)
      .get();
    const activeCount = existingGoalsSnap.docs.filter((d) => (d.data().progress ?? 0) < 100).length;
    if (activeCount >= MAX_ACTIVE_GOALS_FREE) {
      throw new HttpsError(
        "resource-exhausted",
        "Plan darmowy pozwala mieć tylko 1 aktywny cel jednocześnie. Ukończ obecny cel lub przejdź na Premium, aby dodać kolejny."
      );
    }
  }

  // Mirrors GoalsView.tsx's own step-parsing/progress-seeding logic exactly
  // (a goal with no sub-steps starts at 100% -- there's nothing left to do).
  const parsedSteps = (Array.isArray(data.steps) ? data.steps : [])
    .slice(0, MAX_STEPS)
    .map((s, idx) => ({
      id: `step-${Date.now()}-${idx}`,
      title: typeof s?.title === "string" ? s.title.trim().slice(0, MAX_STEP_TITLE_LENGTH) : "",
      completed: false,
    }))
    .filter((s) => s.title.length > 0);

  const goalRef = db.collection("goals").doc();
  const goal = {
    userId: uid,
    title,
    measurable,
    achievable:
      typeof data.achievable === "string" && data.achievable.trim()
        ? data.achievable.trim().slice(0, MAX_TEXT_LENGTH)
        : "Wskazano na bazie zasobów i nawyków",
    relevance:
      typeof data.relevance === "string" && data.relevance.trim()
        ? data.relevance.trim().slice(0, MAX_TEXT_LENGTH)
        : "Pomaga w budowaniu długoterminowej doskonałości",
    category:
      typeof data.category === "string" && data.category.trim()
        ? data.category.trim().slice(0, MAX_CATEGORY_LENGTH)
        : "Ogólne",
    targetDate,
    steps: parsedSteps,
    progress: parsedSteps.length > 0 ? 0 : 100,
    createdAt: new Date().toISOString(),
  };
  await goalRef.set(goal);

  logger.info(`createSmartGoal: ${uid} created goal ${goalRef.id}.`);
  return { id: goalRef.id, ...goal };
});

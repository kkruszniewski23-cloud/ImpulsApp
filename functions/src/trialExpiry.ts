import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { db } from "./admin";
import { computeActiveStateChanges } from "./domain/habits";
import { TRIAL_DURATION_MS } from "./premium";

// Decision after audit round 16: a lapsed paid subscription freezes habits
// beyond the free limit (revenueCatWebhook.ts), but the end of the 3-day
// trial produced no event at all, so trial users kept up to 10 "active"
// habits forever (only their XP was capped). This daily job applies the same
// freeze to accounts whose trial ended recently and who didn't buy Premium.
// completeHabitAction.ts also enforces it lazily, so a missed run never
// matters for correctness -- this keeps the UI (frozen badge) accurate.
const LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_USERS_PER_RUN = 2000;

export async function freezeHabitsForExpiredTrials(nowMs: number = Date.now()): Promise<number> {
  const endedBefore = new Date(nowMs - TRIAL_DURATION_MS).toISOString();
  const endedAfter = new Date(nowMs - TRIAL_DURATION_MS - LOOKBACK_MS).toISOString();
  const usersSnap = await db
    .collection("users")
    .where("trialStartDate", ">=", endedAfter)
    .where("trialStartDate", "<", endedBefore)
    .limit(MAX_USERS_PER_RUN)
    .get();

  let frozen = 0;
  for (const userDoc of usersSnap.docs) {
    if (userDoc.data().premiumPlan === "premium") continue;
    const habitsSnap = await db.collection("habits").where("userId", "==", userDoc.id).limit(50).get();
    const changes = computeActiveStateChanges(
      habitsSnap.docs.map((d) => ({
        id: d.id,
        createdAt: typeof d.data().createdAt === "string" ? d.data().createdAt : "",
        active: d.data().active !== false,
      })),
      false
    );
    if (changes.length === 0) continue;
    const batch = db.batch();
    for (const c of changes) batch.update(db.collection("habits").doc(c.id), { active: c.active });
    await batch.commit();
    frozen += changes.filter((c) => !c.active).length;
  }
  return frozen;
}

export const freezeHabitsAfterTrial = onSchedule(
  { schedule: "30 3 * * *", timeZone: "Europe/Warsaw", memory: "512MiB", timeoutSeconds: 300 },
  async () => {
    const frozen = await freezeHabitsForExpiredTrials();
    logger.info(`freezeHabitsAfterTrial: froze ${frozen} habit(s) after trial expiry.`);
  }
);

import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { createSmartGoal } from "./createSmartGoal";
import { db } from "./admin";

// Audit round 17 regressions (the focus-minutes payout fix lives in
// completeChallenge.integration.test.ts next to the other focus tests).

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("FIRESTORE_EMULATOR_HOST is not set -- run via `npm run test:functions` from the repo root.");
  }
});

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return { data, auth: { uid, token: {} as any, rawToken: "" }, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<T>;
}

describe("R17: createSmartGoal caps every free-text field", () => {
  it("truncates oversized measurable/targetDate so the goal stays editable under firestore.rules", async () => {
    const uid = `r17-goal-${Date.now()}`;
    await db.collection("users").doc(uid).set({ name: "G", level: 1, xp: 0, premiumPlan: "premium" });
    const goal = (await createSmartGoal.run(
      callableRequest({ title: "Cel", measurable: "m".repeat(50_000), targetDate: "d".repeat(5_000), steps: [] }, uid)
    )) as { measurable: string; targetDate: string };
    expect(goal.measurable.length).toBeLessThanOrEqual(1000);
    expect(goal.targetDate.length).toBeLessThanOrEqual(40);
  });
});

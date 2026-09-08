import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { createSmartGoal } from "./createSmartGoal";
import { db } from "./admin";

/**
 * Integration tests for audit finding (independent review, 4th audit
 * round): GoalsView.tsx's "free plan = 1 active goal" limit used to be
 * enforced only by disabling the "add goal" button client-side --
 * firestore.rules' goals `create` rule (isValidSmartGoal) had no way to see
 * the caller's premiumPlan or count their existing active goals, so a
 * direct Firestore write bypassed the limit entirely. createSmartGoal is
 * the real gate now (firestore.rules' `goals` create is `if false`). See
 * duelActions.integration.test.ts's header for why .run() and the emulator
 * requirement.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({ name: "Test User", level: 1, xp: 0, ...overrides });
  return id;
}

async function seedGoal(uid: string, progress: number): Promise<string> {
  const ref = db.collection("goals").doc();
  await ref.set({
    userId: uid,
    title: "Existing goal",
    measurable: "x",
    achievable: "y",
    relevance: "z",
    category: "Ogólne",
    targetDate: "2026-12-31",
    steps: [],
    progress,
    createdAt: new Date().toISOString(),
  });
  return ref.id;
}

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: {} as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<T>;
}

const baseGoalInput = {
  title: "Czytać 20 minut dziennie",
  measurable: "Codziennie przez miesiąc",
  achievable: "Mam czas wieczorem",
  relevance: "Rozwój osobisty",
  category: "Ogólne",
  targetDate: "2026-12-31",
  steps: [{ title: "Kup książkę" }, { title: "Ustaw przypomnienie" }],
};

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
});

describe("createSmartGoal -- free-tier active-goal limit (independent review, 4th audit round)", () => {
  it("allows a free-tier user's first active goal", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const result = await createSmartGoal.run(callableRequest(baseGoalInput, uid));
    expect(result.progress).toBe(0);
    expect(result.userId).toBe(uid);
    const stored = await db.collection("goals").doc(result.id).get();
    expect(stored.exists).toBe(true);
  });

  it("rejects a second active goal for a free-tier user", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await seedGoal(uid, 0); // one active goal already
    await expect(createSmartGoal.run(callableRequest(baseGoalInput, uid))).rejects.toThrow(/Plan darmowy/);
  });

  it("independent review, 5th audit round -- rejects the second of two concurrent calls for a free-tier user with no existing goals", async () => {
    const uid = await seedUser({ premiumPlan: "free" });

    // Both calls start with zero active goals; the fix wraps the
    // count-check and the write in one transaction so Firestore serializes
    // them (the second one retries and re-sees the first's commit) instead
    // of letting both pass the same "0 active goals" read.
    const results = await Promise.allSettled([
      createSmartGoal.run(callableRequest(baseGoalInput, uid)),
      createSmartGoal.run(callableRequest(baseGoalInput, uid)),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/Plan darmowy/);

    const finalGoalsSnap = await db.collection("goals").where("userId", "==", uid).get();
    expect(finalGoalsSnap.docs.filter((d) => (d.data().progress ?? 0) < 100)).toHaveLength(1);
  });

  it("allows a new active goal for a free-tier user whose only existing goal is completed", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await seedGoal(uid, 100); // completed, doesn't count as active
    const result = await createSmartGoal.run(callableRequest(baseGoalInput, uid));
    expect(result.progress).toBe(0);
  });

  it("allows a legacy goal doc with no progress field at all to still count as active for a free-tier user", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const ref = db.collection("goals").doc();
    await ref.set({ userId: uid, title: "Legacy goal predating progress field" }); // no `progress` key
    await expect(createSmartGoal.run(callableRequest(baseGoalInput, uid))).rejects.toThrow(/Plan darmowy/);
  });

  it("allows a premium user to create a second active goal", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    await seedGoal(uid, 0);
    const result = await createSmartGoal.run(callableRequest(baseGoalInput, uid));
    expect(result.progress).toBe(0);
  });

  it("computes progress 0 when steps are provided and 100 when none are (mirrors GoalsView.tsx's own logic)", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    const withSteps = await createSmartGoal.run(callableRequest(baseGoalInput, uid));
    expect(withSteps.progress).toBe(0);

    const withoutSteps = await createSmartGoal.run(callableRequest({ ...baseGoalInput, steps: [] }, uid));
    expect(withoutSteps.progress).toBe(100);
  });

  it("ignores a client-supplied userId/progress/createdAt and computes its own", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    const result = await createSmartGoal.run(
      callableRequest(
        { ...baseGoalInput, userId: "someone-else", progress: 999, createdAt: "2000-01-01T00:00:00.000Z" } as any,
        uid
      )
    );
    expect(result.userId).toBe(uid);
    expect(result.progress).toBe(0);
    expect(result.createdAt).not.toBe("2000-01-01T00:00:00.000Z");
  });

  it("rejects a request missing required fields", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await expect(createSmartGoal.run(callableRequest({ title: "" }, uid))).rejects.toThrow(/Uzupełnij/);
  });

  it("rejects an unauthenticated request", async () => {
    const request = { data: baseGoalInput, auth: undefined, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<typeof baseGoalInput>;
    await expect(createSmartGoal.run(request)).rejects.toThrow(/zalogowany/);
  });
});

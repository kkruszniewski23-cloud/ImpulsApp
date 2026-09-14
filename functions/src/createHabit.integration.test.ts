import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { createHabit } from "./createHabit";
import { db } from "./admin";

/**
 * Integration tests for the custom-habits feature: a free-plan account gets
 * 1 habit slot, premium gets 10. firestore.rules' `habits` create rule has
 * no way to see the caller's premiumPlan or count their existing habits, so
 * (mirroring createSmartGoal.ts's own free-tier limit) createHabit is the
 * real gate -- firestore.rules' `habits` create is `if false`. See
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

async function seedHabit(uid: string, active: boolean): Promise<string> {
  const ref = db.collection("habits").doc();
  await ref.set({
    userId: uid,
    title: "Existing habit",
    currentStreak: 0,
    targetValue: 10,
    unit: "minut",
    level: 1,
    lastCompletedAt: null,
    active,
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

const baseHabitInput = { title: "Picie wody", targetValue: 2000, unit: "ml" };

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
});

describe("createHabit -- free (1) vs premium (10) habit-slot limit", () => {
  it("allows a free-tier user's first habit", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const result = await createHabit.run(callableRequest(baseHabitInput, uid));
    expect(result.userId).toBe(uid);
    expect(result.active).toBe(true);
    expect(result.currentStreak).toBe(0);
    expect(result.level).toBe(1);
    const stored = await db.collection("habits").doc(result.id).get();
    expect(stored.exists).toBe(true);
  });

  it("rejects a second habit for a free-tier user", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await seedHabit(uid, true);
    await expect(createHabit.run(callableRequest(baseHabitInput, uid))).rejects.toThrow(/Plan darmowy/);
  });

  it("allows a new habit for a free-tier user whose only existing habit is frozen (inactive)", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await seedHabit(uid, false);
    const result = await createHabit.run(callableRequest(baseHabitInput, uid));
    expect(result.active).toBe(true);
  });

  it("treats a legacy habit doc with no active field at all as active for a free-tier user", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const ref = db.collection("habits").doc();
    await ref.set({ userId: uid, title: "Legacy habit predating active field" }); // no `active` key
    await expect(createHabit.run(callableRequest(baseHabitInput, uid))).rejects.toThrow(/Plan darmowy/);
  });

  it("allows a premium user up to 10 habits, rejects the 11th", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    for (let i = 0; i < 9; i++) {
      await seedHabit(uid, true);
    }
    // 9 existing + this call's own create = 10th, should still succeed.
    const tenth = await createHabit.run(callableRequest(baseHabitInput, uid));
    expect(tenth.active).toBe(true);
    await expect(createHabit.run(callableRequest(baseHabitInput, uid))).rejects.toThrow(/maksymalnie 10/);
  });

  it("rejects the second of two concurrent calls for a free-tier user with no existing habits", async () => {
    const uid = await seedUser({ premiumPlan: "free" });

    const results = await Promise.allSettled([
      createHabit.run(callableRequest(baseHabitInput, uid)),
      createHabit.run(callableRequest(baseHabitInput, uid)),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(/Plan darmowy/);

    const finalHabitsSnap = await db.collection("habits").where("userId", "==", uid).get();
    expect(finalHabitsSnap.docs.filter((d) => d.data().active !== false)).toHaveLength(1);
  });

  it("ignores client-supplied userId/active/currentStreak/level/createdAt and computes its own", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    const result = await createHabit.run(
      callableRequest(
        {
          ...baseHabitInput,
          userId: "someone-else",
          active: false,
          currentStreak: 999,
          level: 50,
          createdAt: "2000-01-01T00:00:00.000Z",
        } as any,
        uid
      )
    );
    expect(result.userId).toBe(uid);
    expect(result.active).toBe(true);
    expect(result.currentStreak).toBe(0);
    expect(result.level).toBe(1);
    expect(result.createdAt).not.toBe("2000-01-01T00:00:00.000Z");
  });

  it("rejects a missing or empty title", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await expect(createHabit.run(callableRequest({ ...baseHabitInput, title: "" }, uid))).rejects.toThrow(/nazwę nawyku/);
  });

  it("rejects a missing unit", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await expect(createHabit.run(callableRequest({ ...baseHabitInput, unit: "" }, uid))).rejects.toThrow(/jednostkę/);
  });

  it("rejects a non-positive or absurdly large targetValue", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await expect(createHabit.run(callableRequest({ ...baseHabitInput, targetValue: 0 }, uid))).rejects.toThrow(/wartość celu/);
    await expect(createHabit.run(callableRequest({ ...baseHabitInput, targetValue: -5 }, uid))).rejects.toThrow(/wartość celu/);
    await expect(createHabit.run(callableRequest({ ...baseHabitInput, targetValue: 10_000_000 }, uid))).rejects.toThrow(/wartość celu/);
  });

  it("rejects an unauthenticated request", async () => {
    const request = { data: baseHabitInput, auth: undefined, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<typeof baseHabitInput>;
    await expect(createHabit.run(request)).rejects.toThrow(/zalogowany/);
  });
});

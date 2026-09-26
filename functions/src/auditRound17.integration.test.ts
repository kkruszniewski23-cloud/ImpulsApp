import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { createSmartGoal } from "./createSmartGoal";
import { resolveDuelAction, createDuel } from "./duelActions";
import { toTotalXp, getWeekKey } from "./domain/xp";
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

describe("R17 decision: duels can't funnel XP between a player's own accounts", () => {
  const HOUR = 60 * 60 * 1000;
  async function seedUser(label: string, extra: Record<string, unknown> = {}) {
    const id = `r17-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    await db.collection("users").doc(id).set({ name: label, level: 1, xp: 0, weeklyXp: 0, lastXpUpdateWeek: getWeekKey(), ...extra });
    return id;
  }
  const user = async (id: string) => (await db.collection("users").doc(id).get()).data()!;

  it("a surrender within 24h of the start cancels the duel and refunds both stakes", async () => {
    const a = await seedUser("a");
    const b = await seedUser("b");
    const duel = db.collection("duels").doc();
    await duel.set({
      player1Id: a, player2Id: b, player1Name: "A", player2Name: "B", status: "active",
      xpPool: 200, player1XpBet: 100, player2XpBet: 100, startedAt: new Date(Date.now() - 2 * HOUR).toISOString(),
    });
    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "surrender" }, b));
    const d = (await duel.get()).data()!;
    expect(d.status).toBe("completed");
    expect(d.winnerId).toBe("cancelled");
    const ua = await user(a);
    const ub = await user(b);
    expect(toTotalXp(ua.level, ua.xp)).toBe(100);
    expect(toTotalXp(ub.level, ub.xp)).toBe(100);
  });

  it("a later surrender still pays the pool to the opponent, but not into the weekly ranking", async () => {
    const a = await seedUser("a");
    const b = await seedUser("b");
    const duel = db.collection("duels").doc();
    await duel.set({
      player1Id: a, player2Id: b, player1Name: "A", player2Name: "B", status: "active",
      xpPool: 200, player1XpBet: 100, player2XpBet: 100, startedAt: new Date(Date.now() - 30 * HOUR).toISOString(),
    });
    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "surrender" }, b));
    const ua = await user(a);
    expect(toTotalXp(ua.level, ua.xp)).toBe(200);
    expect(ua.weeklyXp).toBe(0);
  });

  it("the stake taken at duel creation doesn't lower the weekly ranking either", async () => {
    const a = await seedUser("a", { level: 3, xp: 0, weeklyXp: 50 });
    const b = await seedUser("b", { level: 3, xp: 0 });
    await createDuel.run(callableRequest({ opponentId: b, challengeTitle: "X", stakeXp: 100, durationDays: 7 }, a));
    const ua = await user(a);
    expect(toTotalXp(ua.level, ua.xp)).toBe(300);
    expect(ua.weeklyXp).toBe(50);
  });
});

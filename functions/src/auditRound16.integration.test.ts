import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardRewardXp } from "./awardRewardXp";
import { createHabit } from "./createHabit";
import { completeHabitAction } from "./completeHabitAction";
import { db } from "./admin";
import { toTotalXp, getWarsawDayKey } from "./domain/xp";

// Audit round 16 regressions: each describe block below reproduces an
// exploit that was live before its fix, asserting the secured behavior.

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    level: 1,
    xp: 0,
    monthlyXp: 0,
    lastXpUpdateMonth: "",
    weeklyXp: 0,
    lastXpUpdateWeek: "",
    ...overrides,
  });
  return id;
}

async function getUser(id: string) {
  return (await db.collection("users").doc(id).get()).data()!;
}

function callableRequest<T>(data: T, uid: string, token: Record<string, unknown> = {}): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: token as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<T>;
}

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("FIRESTORE_EMULATOR_HOST is not set -- run via `npm run test:functions` from the repo root.");
  }
});

async function seedReview(userId: string, reviewDate: string) {
  await db.collection("dailyReviews").doc(`review-${userId}-${reviewDate}`).set({
    userId,
    energyLevel: 5,
    submittedAt: new Date().toISOString(),
    date: reviewDate,
  });
}

describe("R16-1: awardRewardXp daily_review can't be farmed with fabricated review dates", () => {
  it("rejects a reviewDate that isn't a real YYYY-MM-DD day", async () => {
    const uid = await seedUser();
    await seedReview(uid, "farm-1");
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate: "farm-1" }, uid))
    ).rejects.toMatchObject({ code: "invalid-argument" });
    expect(toTotalXp((await getUser(uid)).level, (await getUser(uid)).xp)).toBe(0);
  });

  it("rejects a well-formed date far in the past", async () => {
    const uid = await seedUser();
    await seedReview(uid, "2020-01-01");
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate: "2020-01-01" }, uid))
    ).rejects.toMatchObject({ code: "invalid-argument" });
  });

  it("awards today's review once, then refuses a second daily_review award the same day", async () => {
    const uid = await seedUser();
    const today = getWarsawDayKey();
    const yesterday = getWarsawDayKey(new Date(Date.now() - 24 * 60 * 60 * 1000));
    await seedReview(uid, today);
    await seedReview(uid, yesterday);

    await awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate: today }, uid));
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate: yesterday }, uid))
    ).rejects.toMatchObject({ code: "resource-exhausted" });

    const u = await getUser(uid);
    expect(toTotalXp(u.level, u.xp)).toBe(20);
  });
});

describe("R16-2: create/complete/delete habit loop can't farm unlimited XP", () => {
  it("caps a free user's habit-completion XP per Warsaw day at the plan's habit limit", async () => {
    const uid = await seedUser({ premiumPlan: "free" });

    for (let i = 0; i < 3; i++) {
      const created = (await createHabit.run(
        callableRequest({ title: `Loop ${i}`, unit: "min", targetValue: 5 }, uid)
      )) as { id: string };
      await completeHabitAction.run(callableRequest({ habitId: created.id, action: "complete" }, uid));
      await db.collection("habits").doc(created.id).delete();
    }

    const u = await getUser(uid);
    // Free tier allows 1 habit, so one day's worth of genuine habit XP is 15.
    expect(toTotalXp(u.level, u.xp)).toBe(15);
  });
});

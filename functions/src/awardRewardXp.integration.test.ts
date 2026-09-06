import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardRewardXp } from "./awardRewardXp";
import { db } from "./admin";
import { toTotalXp, getWarsawDayKey } from "./domain/xp";

/**
 * Integration tests for audit finding #7's fix: awardRewardXp used to credit
 * a fixed XP amount for any of its 4 `reason`s with zero proof the claimed
 * event actually happened -- any signed-in client could call it in a loop
 * for unlimited XP. These verify each reason's new server-side check against
 * real Firestore state (the emulator, via FIRESTORE_EMULATOR_HOST -- see
 * duelActions.integration.test.ts's header for why .run() and the emulator
 * requirement).
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  // Random suffix (not just Date.now()+seq): every *.integration.test.ts
  // file has its own freshId with seq starting at 1, and vitest runs these
  // files in parallel against the same emulator -- two files' first
  // seedUser() calls landing in the same millisecond otherwise collide on
  // the exact same doc id and silently overwrite each other's seeded data
  // (observed in practice: a passing suite intermittently failing on a
  // completely unrelated test file).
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
  const snap = await db.collection("users").doc(id).get();
  return snap.data()!;
}

async function seedHabit(userId: string, overrides: Record<string, unknown> = {}) {
  const id = freshId("habit");
  await db.collection("habits").doc(id).set({
    userId,
    title: "Test Habit",
    currentStreak: 0,
    targetValue: 10,
    unit: "min",
    level: 1,
    ...overrides,
  });
  return id;
}

async function getHabit(id: string) {
  const snap = await db.collection("habits").doc(id).get();
  return snap.data()!;
}

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: {} as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<T>;
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
});

describe("awardRewardXp -- habit_complete", () => {
  it("credits XP when the habit's own lastCompletedAt is genuinely today", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { lastCompletedAt: new Date().toISOString() });

    const result = await awardRewardXp.run(callableRequest({ reason: "habit_complete", habitId }, uid));
    expect(result.xp).toBe(15);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(15);
    const habit = await getHabit(habitId);
    expect(habit.xpAwardedForCompletionOn).toBe(getWarsawDayKey());
  });

  it("rejects a claim when the habit was not actually completed today", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { lastCompletedAt: null });
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_complete", habitId }, uid))
    ).rejects.toThrow(/nie został dziś ukończony/);
  });

  it("blocks a second claim for the same day's completion (no double payout)", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { lastCompletedAt: new Date().toISOString() });

    await awardRewardXp.run(callableRequest({ reason: "habit_complete", habitId }, uid));
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_complete", habitId }, uid))
    ).rejects.toThrow(/już przyznana/);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(15); // unchanged by the second, rejected call
  });

  it("rejects a habit that belongs to a different user", async () => {
    const owner = await seedUser();
    const attacker = await seedUser();
    const habitId = await seedHabit(owner, { lastCompletedAt: new Date().toISOString() });
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_complete", habitId }, attacker))
    ).rejects.toThrow(/nie należy do Ciebie/);
  });

  it("rejects a call with no habitId at all", async () => {
    const uid = await seedUser();
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_complete" }, uid))
    ).rejects.toThrow(/Brak habitId/);
  });

  it("rejects a nonexistent habit", async () => {
    const uid = await seedUser();
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_complete", habitId: "no-such-habit" }, uid))
    ).rejects.toThrow(/Nie znaleziono nawyku/);
  });
});

describe("awardRewardXp -- habit_levelup", () => {
  it("credits XP at a genuine 14-day milestone", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { currentStreak: 14 });

    const result = await awardRewardXp.run(callableRequest({ reason: "habit_levelup", habitId }, uid));
    expect(result.xp).toBe(50);
    const habit = await getHabit(habitId);
    expect(habit.xpAwardedForLevelupAtStreak).toBe(14);
  });

  it("rejects a streak that isn't a multiple of 14", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { currentStreak: 10 });
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_levelup", habitId }, uid))
    ).rejects.toThrow(/nie osiągnął progu/);
  });

  it("rejects streak 0 even though 0 % 14 === 0", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { currentStreak: 0 });
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_levelup", habitId }, uid))
    ).rejects.toThrow(/nie osiągnął progu/);
  });

  it("blocks a second claim for the same milestone, but allows the next one", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { currentStreak: 14 });

    await awardRewardXp.run(callableRequest({ reason: "habit_levelup", habitId }, uid));
    await expect(
      awardRewardXp.run(callableRequest({ reason: "habit_levelup", habitId }, uid))
    ).rejects.toThrow(/już przyznana/);

    // A later, genuinely new milestone (28) on the same habit must still work.
    await db.collection("habits").doc(habitId).update({ currentStreak: 28 });
    const result = await awardRewardXp.run(callableRequest({ reason: "habit_levelup", habitId }, uid));
    expect(result.xp).toBe(100); // 50 (first milestone) + 50 (second)
  });
});

describe("awardRewardXp -- daily_review", () => {
  async function seedReview(userId: string, reviewDate: string, overrides: Record<string, unknown> = {}) {
    const reviewId = `review-${userId}-${reviewDate}`;
    await db.collection("dailyReviews").doc(reviewId).set({
      userId,
      energyLevel: 5,
      submittedAt: new Date().toISOString(),
      date: reviewDate,
      ...overrides,
    });
    return reviewId;
  }

  it("credits XP when a matching dailyReviews doc exists for that user", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const reviewDate = "2026-06-01";
    await seedReview(uid, reviewDate);

    const result = await awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate }, uid));
    expect(result.xp).toBe(20);

    const reviewSnap = await db.collection("dailyReviews").doc(`review-${uid}-${reviewDate}`).get();
    expect(reviewSnap.data()?.xpAwarded).toBe(true);
  });

  it("rejects a reviewDate with no matching document", async () => {
    const uid = await seedUser();
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate: "2026-01-01" }, uid))
    ).rejects.toThrow(/Nie znaleziono podsumowania/);
  });

  it("blocks a second claim for the same review", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const reviewDate = "2026-06-02";
    await seedReview(uid, reviewDate);

    await awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate }, uid));
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate }, uid))
    ).rejects.toThrow(/już przyznana/);
  });

  // The review doc's id is always built server-side as review-${callerUid}-
  // ${reviewDate} -- a caller can never construct a request that even looks
  // up someone else's real review this way, since request.auth.uid (not a
  // client-supplied value) is the only uid ever used to build that id. The
  // review.userId !== uid check in the code is still defense-in-depth for a
  // corrupted/mismatched document (id and internal userId field disagree),
  // which is what this seeds directly to actually exercise that branch.
  it("rejects a review doc whose internal userId disagrees with its own id (defense-in-depth)", async () => {
    const attacker = await seedUser();
    const someoneElsesUid = await seedUser();
    const reviewDate = "2026-06-03";
    await seedReview(attacker, reviewDate, { userId: someoneElsesUid });
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate }, attacker))
    ).rejects.toThrow(/nie należy do Ciebie/);
  });
});

describe("awardRewardXp -- pomodoro_session (rate-limit fallback)", () => {
  it("credits XP for a normal session with no prior awards today", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const result = await awardRewardXp.run(callableRequest({ reason: "pomodoro_session" }, uid));
    expect(result.xp).toBe(10);
    const limitSnap = await db.collection("rate_limits").doc(uid).get();
    expect(limitSnap.data()?.pomodoroSessionsAwardedCount).toBe(1);
  });

  it("rejects once the daily cap is reached, and a stale day resets the counter", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    // Pre-seed the counter already at the cap for today.
    await db.collection("rate_limits").doc(uid).set({
      pomodoroSessionsAwardedDay: getWarsawDayKey(),
      pomodoroSessionsAwardedCount: 20,
    });
    await expect(
      awardRewardXp.run(callableRequest({ reason: "pomodoro_session" }, uid))
    ).rejects.toThrow(/dzienny limit/);

    // A counter left over from a different (stale) day must not carry over.
    await db.collection("rate_limits").doc(uid).set({
      pomodoroSessionsAwardedDay: "2020-01-01",
      pomodoroSessionsAwardedCount: 20,
    });
    const result = await awardRewardXp.run(callableRequest({ reason: "pomodoro_session" }, uid));
    expect(result.xp).toBe(10);
  });
});

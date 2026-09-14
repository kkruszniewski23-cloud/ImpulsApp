import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { completeHabitAction } from "./completeHabitAction";
import { db } from "./admin";
import { toTotalXp, getWarsawDayKey } from "./domain/xp";

/**
 * Integration tests for the independent-review (2026-09-07) fix: habits/
 * {id}.currentStreak and lastCompletedAt used to be the client's own direct
 * Firestore writes (firestore.rules only type-checked them), while
 * awardRewardXp's habit_complete/habit_levelup branches merely trusted them
 * as proof a real completion happened -- a client could fabricate either
 * field directly and claim unlimited XP. These verify the state transition
 * itself is now server-owned and correctly bounded (via the emulator, see
 * duelActions.integration.test.ts's header for why .run() and
 * FIRESTORE_EMULATOR_HOST are required).
 */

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

describe("completeHabitAction -- complete", () => {
  it("advances the streak, stamps today, and credits 15 XP", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { currentStreak: 3 });

    const result = await completeHabitAction.run(callableRequest({ habitId, action: "complete" }, uid));
    expect(result.xpAwarded).toBe(15);
    expect(result.habit.currentStreak).toBe(4);

    const habit = await getHabit(habitId);
    expect(habit.currentStreak).toBe(4);
    expect(getWarsawDayKey(new Date(habit.lastCompletedAt))).toBe(getWarsawDayKey());
    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(15);
  });

  it("blocks a second completion the same day (the fabricate-currentStreak-directly exploit)", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { currentStreak: 3, lastCompletedAt: new Date().toISOString() });

    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "complete" }, uid))
    ).rejects.toThrow(/już dziś zaliczony/);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(0); // no XP leaked through
  });

  it("blocks 'complete' at a level-up-eligible streak (must resolve levelup/keep first)", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { currentStreak: 14 });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "complete" }, uid))
    ).rejects.toThrow(/najpierw zdecydować/);
  });

  it("rejects a habit that belongs to a different user", async () => {
    const owner = await seedUser();
    const attacker = await seedUser();
    const habitId = await seedHabit(owner);
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "complete" }, attacker))
    ).rejects.toThrow(/nie należy do Ciebie/);
  });

  it("rejects a nonexistent habit", async () => {
    const uid = await seedUser();
    await expect(
      completeHabitAction.run(callableRequest({ habitId: "no-such-habit", action: "complete" }, uid))
    ).rejects.toThrow(/Nie znaleziono nawyku/);
  });
});

describe("completeHabitAction -- levelup", () => {
  it("credits 50 XP, bumps level/targetValue by 10%, and resets the streak at a genuine 14-day milestone", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { currentStreak: 14, level: 1, targetValue: 10 });

    const result = await completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid));
    expect(result.xpAwarded).toBe(50);
    expect(result.habit.currentStreak).toBe(0);
    expect(result.habit.level).toBe(2);
    expect(result.habit.targetValue).toBe(11);
    expect(getWarsawDayKey(new Date(result.habit.lastCompletedAt))).toBe(getWarsawDayKey());

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(50);
  });

  it("stamps lastCompletedAt so a same-day 'complete' right after can't also claim +15 XP (independent audit round 9, task #170)", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    // lastCompletedAt from an earlier day -- the realistic case: the user
    // reached the milestone days ago and only resolves the offer now.
    const habitId = await seedHabit(uid, {
      currentStreak: 14,
      lastCompletedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const levelupResult = await completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid));
    expect(levelupResult.xpAwarded).toBe(50);

    // Before the fix, lastCompletedAt was untouched by levelup (still 5 days
    // stale), so this "complete" call would have been wrongly accepted for
    // another +15 XP the very same day. It must now be blocked.
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "complete" }, uid))
    ).rejects.toThrow(/już dziś zaliczony/);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(50); // only the level-up bonus, no extra +15
  });

  it("rejects a streak that isn't a positive multiple of 14", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { currentStreak: 10 });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid))
    ).rejects.toThrow(/nie osiągnął progu/);
  });

  it("rejects streak 0 even though 0 % 14 === 0", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { currentStreak: 0 });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid))
    ).rejects.toThrow(/nie osiągnął progu/);
  });

  it("can't be replayed: resetting the streak to 0 makes a second immediate call fail its own precondition", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { currentStreak: 14 });

    await completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid));
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid))
    ).rejects.toThrow(/nie osiągnął progu/);

    // A later, genuinely new milestone reached via real "complete" calls
    // must still work -- not blocked by the earlier claim.
    await db.collection("habits").doc(habitId).update({ currentStreak: 14 });
    const result = await completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid));
    expect(result.xpAwarded).toBe(50);
  });
});

describe("completeHabitAction -- keep", () => {
  it("advances the streak by 1 with no XP, only when level-up-eligible", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const habitId = await seedHabit(uid, { currentStreak: 14 });

    const result = await completeHabitAction.run(callableRequest({ habitId, action: "keep" }, uid));
    expect(result.xpAwarded).toBe(0);
    expect(result.habit.currentStreak).toBe(15);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(0);
  });

  it("rejects 'keep' when not at a level-up-eligible streak", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { currentStreak: 5 });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "keep" }, uid))
    ).rejects.toThrow(/progu decyzji/);
  });

  it("blocks a second 'keep' the same day, same as 'complete'", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { currentStreak: 14, lastCompletedAt: new Date().toISOString() });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "keep" }, uid))
    ).rejects.toThrow(/już dziś zaliczony/);
  });
});

describe("completeHabitAction -- input validation", () => {
  it("rejects an unauthenticated call", async () => {
    await expect(
      completeHabitAction.run({ data: { habitId: "x", action: "complete" }, auth: undefined } as any)
    ).rejects.toThrow(/zalogowany/);
  });

  it("rejects an invalid action", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid);
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "nope" }, uid))
    ).rejects.toThrow(/Nieprawidłowa akcja/);
  });
});

describe("completeHabitAction -- frozen (custom-habits feature: a habit over the caller's plan limit is read-only)", () => {
  it("rejects 'complete' on a frozen habit", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { active: false });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "complete" }, uid))
    ).rejects.toThrow(/zamrożony/);
  });

  it("rejects 'levelup' on a frozen habit", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { active: false, currentStreak: 14 });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "levelup" }, uid))
    ).rejects.toThrow(/zamrożony/);
  });

  it("rejects 'keep' on a frozen habit", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid, { active: false, currentStreak: 14 });
    await expect(
      completeHabitAction.run(callableRequest({ habitId, action: "keep" }, uid))
    ).rejects.toThrow(/zamrożony/);
  });

  it("still allows 'complete' on a habit with no active field at all (legacy/never-frozen)", async () => {
    const uid = await seedUser();
    const habitId = await seedHabit(uid);
    const result = await completeHabitAction.run(callableRequest({ habitId, action: "complete" }, uid));
    expect(result.xpAwarded).toBeGreaterThan(0);
  });
});

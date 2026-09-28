import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardRewardXp } from "./awardRewardXp";
import { resetBrokenStreaks } from "./streakReset";
import { shouldSendStreakReminder } from "./streakReminders";
import { applyMainXp, applyXpDelta, isStreakDefinitelyBroken } from "./domain/xp";
import { db } from "./admin";

// Audit round 19 regressions.

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("FIRESTORE_EMULATOR_HOST is not set -- run via `npm run test:functions` from the repo root.");
  }
});

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return { data, auth: { uid, token: {} as any, rawToken: "" }, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<T>;
}

const freshId = (label: string) => `r19-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

describe("R19-1: awardRewardXp can't corrupt XP with inherited reason keys", () => {
  for (const reason of ["toString", "valueOf", "constructor", "__proto__", "hasOwnProperty"]) {
    it(`"${reason}" is rejected and the profile stays numeric`, async () => {
      const uid = freshId("reward");
      await db.collection("users").doc(uid).set({ name: "R", level: 1, xp: 10, weeklyXp: 5, monthlyXp: 5 });
      await expect(awardRewardXp.run(callableRequest({ reason } as any, uid))).rejects.toMatchObject({ code: "invalid-argument" });
      const u = (await db.collection("users").doc(uid).get()).data()!;
      expect(u.xp).toBe(10);
      expect(u.weeklyXp).toBe(5);
    });
  }

  it("the XP math refuses non-finite amounts and repairs non-numeric stored values", () => {
    expect(() => applyMainXp(10, 1, Number.NaN)).toThrow();
    expect(() => applyMainXp(10, 1, (() => 1) as unknown as number)).toThrow();
    const repaired = applyXpDelta({ xp: "10garbage" as unknown as number, level: 1, weeklyXp: Number.NaN, lastXpUpdateWeek: "w" }, 5, new Date());
    expect(repaired.xp).toBe(5);
    expect(Number.isFinite(repaired.weeklyXp)).toBe(true);
  });
});

describe("R19-2: broken streaks are detected and reset", () => {
  // Sunday 2026-09-27, 18:00 Warsaw.
  const now = new Date("2026-09-27T16:00:00.000Z");
  const daysAgo = (n: number) => new Date(now.getTime() - n * 24 * 60 * 60 * 1000).toISOString();

  it("a streak completed yesterday is alive", () => {
    expect(isStreakDefinitelyBroken({ streak: 5, lastCompletedAt: daysAgo(1) }, now)).toBe(false);
  });

  it("one missed day is still savable while a rest day is available", () => {
    expect(isStreakDefinitelyBroken({ streak: 5, lastCompletedAt: daysAgo(2), availableRestDays: 1 }, now)).toBe(false);
  });

  it("one missed day with no rest days left is broken", () => {
    expect(isStreakDefinitelyBroken({ streak: 5, lastCompletedAt: daysAgo(2), availableRestDays: 0 }, now)).toBe(true);
  });

  it("two missed days are broken unless rest days cover them", () => {
    expect(isStreakDefinitelyBroken({ streak: 5, lastCompletedAt: daysAgo(3), availableRestDays: 1 }, now)).toBe(true);
    expect(
      isStreakDefinitelyBroken({ streak: 5, lastCompletedAt: daysAgo(3), availableRestDays: 1, restDayDates: ["2026-09-25"] }, now)
    ).toBe(false);
  });

  it("resetBrokenStreaks zeroes only broken streaks", async () => {
    const broken = freshId("broken");
    const alive = freshId("alive");
    await db.collection("users").doc(broken).set({ name: "B", streak: 12, current_streak: 12, lastCompletedAt: daysAgo(5) });
    await db.collection("users").doc(alive).set({ name: "A", streak: 7, current_streak: 7, lastCompletedAt: daysAgo(1) });
    await resetBrokenStreaks(now);
    const b = (await db.collection("users").doc(broken).get()).data()!;
    const a = (await db.collection("users").doc(alive).get()).data()!;
    expect(b.streak).toBe(0);
    expect(b.current_streak).toBe(0);
    expect(a.streak).toBe(7);
  });
});

describe("R19-3: a rest day that saves yesterday still reminds about today", () => {
  const now = new Date("2026-09-27T16:00:00.000Z");

  it("reminds when today's rest day covers yesterday (today's task still required)", () => {
    expect(
      shouldSendStreakReminder(
        { lastCompletedAt: "2026-09-25T10:00:00.000Z", isRestDayActive: true, restDayDate: "2026-09-27", restDayDates: ["2026-09-27"] },
        5,
        now
      )
    ).toBe(true);
  });

  it("skips when today's rest day simply covers today", () => {
    expect(
      shouldSendStreakReminder(
        { lastCompletedAt: "2026-09-26T10:00:00.000Z", isRestDayActive: true, restDayDate: "2026-09-27", restDayDates: ["2026-09-27"] },
        5,
        now
      )
    ).toBe(false);
  });
});

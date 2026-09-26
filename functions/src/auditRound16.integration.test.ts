import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardRewardXp } from "./awardRewardXp";
import { createHabit } from "./createHabit";
import { completeHabitAction } from "./completeHabitAction";
import { db } from "./admin";
import { toTotalXp, getWarsawDayKey } from "./domain/xp";
import { trialEmailKey } from "./premium";
import { activateRestDay } from "./activateRestDay";
import { createDuel, resolveDuelAction, submitDuelDay } from "./duelActions";
import { awardReactionXp } from "./awardReactionXp";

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

describe("R16-5: the 3-day trial is honoured server-side (not only in the client's React state)", () => {
  async function seedTrial(email: string, startedMsAgo: number) {
    await db.collection("trial_starts").doc(trialEmailKey(email)).set({
      trialStartDate: new Date(Date.now() - startedMsAgo).toISOString(),
    });
  }

  it("lets a user inside the trial window create a 2nd habit (premium limit)", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const email = `${uid}@trial.test`;
    await seedTrial(email, 60 * 60 * 1000);
    const token = { email, email_verified: true };
    await createHabit.run(callableRequest({ title: "A", unit: "min", targetValue: 5 }, uid, token));
    await expect(
      createHabit.run(callableRequest({ title: "B", unit: "min", targetValue: 5 }, uid, token))
    ).resolves.toBeTruthy();
  });

  it("falls back to the free limit once the trial has expired", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const email = `${uid}@trial.test`;
    await seedTrial(email, 4 * 24 * 60 * 60 * 1000);
    const token = { email, email_verified: true };
    await createHabit.run(callableRequest({ title: "A", unit: "min", targetValue: 5 }, uid, token));
    await expect(
      createHabit.run(callableRequest({ title: "B", unit: "min", targetValue: 5 }, uid, token))
    ).rejects.toMatchObject({ code: "resource-exhausted" });
  });
});

describe("R16-4: activateRestDay keeps a per-day history for computeStreak", () => {
  it("appends today's Warsaw day to restDayDates", async () => {
    const uid = await seedUser({ availableRestDays: 2, restDayDates: ["2026-01-01"] });
    await activateRestDay.run(callableRequest({}, uid));
    const u = await getUser(uid);
    expect(u.restDayDates).toEqual(["2026-01-01", getWarsawDayKey()]);
    expect(u.availableRestDays).toBe(1);
  });
});

describe("R16-6: duels -- input validation, accepter limit, stalled opponents, no minted XP", () => {
  const DAY = 24 * 60 * 60 * 1000;

  async function seedDuel(data: Record<string, unknown>) {
    const ref = db.collection("duels").doc();
    await ref.set(data);
    return ref;
  }

  it("rejects a duel with a huge durationDays or unknown verificationType", async () => {
    const a = await seedUser({ level: 5 });
    const b = await seedUser({ level: 5 });
    await expect(
      createDuel.run(callableRequest({ opponentId: b, challengeTitle: "X", stakeXp: 10, durationDays: 1e9 }, a))
    ).rejects.toMatchObject({ code: "invalid-argument" });
    await expect(
      createDuel.run(callableRequest({ opponentId: b, challengeTitle: "X", stakeXp: 10, verificationType: "<script>" }, a))
    ).rejects.toMatchObject({ code: "invalid-argument" });
  });

  it("stops a free user from accepting a 2nd concurrent duel", async () => {
    const a = await seedUser({ level: 5 });
    const b = await seedUser({ level: 5 });
    const c = await seedUser({ level: 5 });
    await seedDuel({ player1Id: c, player2Id: b, status: "active", xpPool: 20 });
    const invite = await seedDuel({ player1Id: a, player2Id: b, status: "pending", xpPool: 20, player2XpBet: 10 });
    await expect(
      resolveDuelAction.run(callableRequest({ duelId: invite.id, action: "accept_invite" }, b))
    ).rejects.toMatchObject({ code: "resource-exhausted" });
  });

  it("lets a player claim the opponent missed a day in the regular (ONGOING) phase", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const duel = await seedDuel({
      player1Id: a, player1Name: "A", player2Id: b, player2Name: "B",
      status: "active", phase: "ONGOING", durationDays: 1, currentDay: 1, xpPool: 20,
      startedAt: new Date(Date.now() - 2 * DAY).toISOString(),
      player1DailyLogs: [{ dayNumber: 1, status: "approved" }],
      player2DailyLogs: [{ dayNumber: 1, status: "pending" }],
    });
    const res = (await submitDuelDay.run(
      callableRequest({ duelId: duel.id, action: "claim_missed_opponent", dayNumber: 1 }, a)
    )) as { isDuelFinished: boolean; winnerId: string };
    expect(res.isDuelFinished).toBe(true);
    expect(res.winnerId).toBe(a);
    const u = await getUser(a);
    expect(toTotalXp(u.level, u.xp)).toBe(20);
  });

  it("auto-approves a proof the opponent ignored for 48h", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const duel = await seedDuel({
      player1Id: a, player1Name: "A", player2Id: b, player2Name: "B",
      status: "active", phase: "ONGOING", durationDays: 7, currentDay: 1, xpPool: 20,
      startedAt: new Date(Date.now() - 3 * DAY).toISOString(),
      player1DailyLogs: [{ dayNumber: 1, status: "submitted_for_review", submittedAt: new Date(Date.now() - 49 * 60 * 60 * 1000).toISOString() }],
      player2DailyLogs: [],
    });
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "claim_review_timeout", dayNumber: 1 }, a));
    const d = (await db.collection("duels").doc(duel.id).get()).data()!;
    expect(d.player1DailyLogs[0].status).toBe("approved");
  });

  it("does not mint 100 XP when a duel with a 0 pool finishes", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const duel = await seedDuel({
      player1Id: a, player1Name: "A", player2Id: b, player2Name: "B",
      status: "active", phase: "ONGOING", durationDays: 1, currentDay: 1, xpPool: 0,
      startedAt: new Date(Date.now() - 2 * DAY).toISOString(),
      player1DailyLogs: [{ dayNumber: 1, status: "approved" }],
      player2DailyLogs: [{ dayNumber: 1, status: "pending" }],
    });
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "claim_missed_opponent", dayNumber: 1 }, a));
    const u = await getUser(a);
    expect(toTotalXp(u.level, u.xp)).toBe(0);
  });

  it("lets the raiser withdraw an unanswered raise after 24h (refunded)", async () => {
    const a = await seedUser();
    const b = await seedUser();
    const duel = await seedDuel({
      player1Id: a, player2Id: b, status: "pending_ultimatum", lastActionBy: a, proposedAddedXp: 15, xpPool: 20,
      raisedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
    });
    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "withdraw_raise" }, a));
    const d = (await db.collection("duels").doc(duel.id).get()).data()!;
    expect(d.status).toBe("active");
    const u = await getUser(a);
    expect(toTotalXp(u.level, u.xp)).toBe(15);
  });
});

describe("decision after audit round 16: verified email required for trial and reactions", () => {
  it("does not grant the trial to an unverified email", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const email = `${uid}@trial.test`;
    await db.collection("trial_starts").doc(trialEmailKey(email)).set({ trialStartDate: new Date().toISOString() });
    const token = { email, email_verified: false };
    await createHabit.run(callableRequest({ title: "A", unit: "min", targetValue: 5 }, uid, token));
    await expect(
      createHabit.run(callableRequest({ title: "B", unit: "min", targetValue: 5 }, uid, token))
    ).rejects.toMatchObject({ code: "resource-exhausted" });
  });

  it("rejects reactions from an unverified account", async () => {
    const uid = await seedUser();
    await expect(
      awardReactionXp.run(callableRequest({ postId: "any", reactionType: "like" }, uid, { email_verified: false }))
    ).rejects.toMatchObject({ code: "failed-precondition" });
  });
});

describe("decision after audit round 16: account deletion requires a recent sign-in", () => {
  it("rejects deleteUserAccount when the last sign-in is older than 5 minutes", async () => {
    const { deleteUserAccount } = await import("./deleteUserAccount");
    const uid = await seedUser();
    await expect(
      deleteUserAccount.run(callableRequest({}, uid, { auth_time: Math.floor(Date.now() / 1000) - 3600 }))
    ).rejects.toMatchObject({ code: "failed-precondition" });
    expect((await db.collection("users").doc(uid).get()).exists).toBe(true);
  });
});

describe("decision after audit round 16: habits freeze when the trial ends", () => {
  async function seedHabitDoc(userId: string, createdAt: string) {
    const ref = db.collection("habits").doc();
    await ref.set({ userId, title: "H", currentStreak: 0, targetValue: 5, unit: "min", level: 1, lastCompletedAt: null, active: true, createdAt });
    return ref.id;
  }

  it("the daily job freezes every habit but the oldest for a lapsed trial user", async () => {
    const { freezeHabitsForExpiredTrials } = await import("./trialExpiry");
    const uid = await seedUser({ premiumPlan: "free", trialStartDate: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString() });
    const oldest = await seedHabitDoc(uid, "2026-01-01T00:00:00Z");
    const newer = await seedHabitDoc(uid, "2026-01-02T00:00:00Z");
    await freezeHabitsForExpiredTrials();
    expect((await db.collection("habits").doc(oldest).get()).data()?.active).toBe(true);
    expect((await db.collection("habits").doc(newer).get()).data()?.active).toBe(false);
  });

  it("completeHabitAction freezes an over-limit habit of a free user instead of completing it", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    await seedHabitDoc(uid, "2026-01-01T00:00:00Z");
    const newer = await seedHabitDoc(uid, "2026-01-02T00:00:00Z");
    await expect(
      completeHabitAction.run(callableRequest({ habitId: newer, action: "complete" }, uid))
    ).rejects.toMatchObject({ code: "failed-precondition" });
    expect((await db.collection("habits").doc(newer).get()).data()?.active).toBe(false);
  });

  it("keeps all habits active for a paying user", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    await seedHabitDoc(uid, "2026-01-01T00:00:00Z");
    const newer = await seedHabitDoc(uid, "2026-01-02T00:00:00Z");
    await completeHabitAction.run(callableRequest({ habitId: newer, action: "complete" }, uid));
    expect((await db.collection("habits").doc(newer).get()).data()?.active).toBe(true);
  });
});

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

// habit_complete/habit_levelup used to be tested here -- moved to
// completeHabitAction.integration.test.ts along with the fields they
// covered (independent review, 2026-09-07: those reasons were removed from
// this function entirely, see awardRewardXp.ts's header comment).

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
    const reviewDate = getWarsawDayKey(); // audit round 16: only today/yesterday qualify
    await seedReview(uid, reviewDate);

    const result = await awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate }, uid));
    expect(result.xp).toBe(20);

    const reviewSnap = await db.collection("dailyReviews").doc(`review-${uid}-${reviewDate}`).get();
    expect(reviewSnap.data()?.xpAwarded).toBe(true);
  });

  it("rejects a reviewDate with no matching document", async () => {
    const uid = await seedUser();
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate: getWarsawDayKey() }, uid))
    ).rejects.toThrow(/Nie znaleziono podsumowania/);
  });

  it("blocks a second claim for the same review", async () => {
    const uid = await seedUser({ level: 1, xp: 0 });
    const reviewDate = getWarsawDayKey(); // audit round 16: only today/yesterday qualify
    await seedReview(uid, reviewDate);

    await awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate }, uid));
    await expect(
      awardRewardXp.run(callableRequest({ reason: "daily_review", reviewDate }, uid))
    ).rejects.toThrow(/przyznana/);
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
    const reviewDate = getWarsawDayKey(); // audit round 16: only today/yesterday qualify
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

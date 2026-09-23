import { describe, it, expect, beforeAll } from "vitest";
import { Timestamp } from "firebase-admin/firestore";
import { cleanupOldOperationalData } from "./dataRetention";
import { db } from "./admin";

/**
 * Integration tests for the retention/cleanup job (independent round-9
 * audit, task #174): league_runs and users/{uid}/focusSessions both
 * accumulated forever with nothing ever deleting old entries. Verifies the
 * actual deletion behavior against the real Firestore emulator, including
 * the one case that must NEVER be touched regardless of age: a still-active
 * focus session (no endedAt yet).
 *
 * The collectionGroup(focusSessions) query needs an explicit composite/
 * collection-group index (see firestore.indexes.json) -- collection group
 * queries are NOT covered by Firestore's automatic single-field indexes the
 * way a same-collection query is, even for a single inequality. Running
 * this against the real emulator is what actually proves that index entry
 * is correct, not just that the code compiles.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `retention-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
});

describe("cleanupOldOperationalData -- league_runs (task #174)", () => {
  it("deletes a league_runs doc older than the retention window, keeps a recent one", async () => {
    // league_runs doc ids are getWeekKey()'s "YYYY-MM-DD" strings -- well
    // outside this test file's own arbitrary freshId() ids, so real fixed
    // dates are used here instead: one clearly on the "old" side of any
    // reasonable retention window, one clearly on the "recent" side.
    // "recentId" must NOT be today's actual date: getWeekKey() returns the
    // Monday of the CURRENT week, so on any Monday that's exactly today's
    // date too -- colliding with the real league_runs/{weekKey} lock doc
    // that leagues.integration.test.ts's own processWeeklyLeagues.run()
    // call creates for the real current week. A doc already sitting at
    // that id makes that test's own lock-claiming create() fail with
    // ALREADY_EXISTS, silently skipping its processing and leaving its
    // seeded user's weeklyXp unreset -- a real, deterministic (not flaky)
    // cross-test collision reproduced via GitHub Actions CI on a Monday.
    // A far-future date is always "recent" under any retention window
    // without ever colliding with a real getWeekKey() result.
    const oldId = "2000-01-01";
    const recentId = "2099-01-01";

    await db.collection("league_runs").doc(oldId).set({ startedAt: "2000-01-01T00:00:00.000Z", status: "completed" });
    await db.collection("league_runs").doc(recentId).set({ startedAt: new Date().toISOString(), status: "completed" });

    await cleanupOldOperationalData.run({} as any);

    const oldSnap = await db.collection("league_runs").doc(oldId).get();
    const recentSnap = await db.collection("league_runs").doc(recentId).get();
    expect(oldSnap.exists).toBe(false);
    expect(recentSnap.exists).toBe(true);
  });
});

describe("cleanupOldOperationalData -- users/{uid}/focusSessions (task #174)", () => {
  it("deletes an old completed session, keeps a recent one, and never touches a still-active session", async () => {
    const uid = freshId("user");
    const sessionsRef = db.collection("users").doc(uid).collection("focusSessions");

    const oldCompletedRef = sessionsRef.doc();
    const recentCompletedRef = sessionsRef.doc();
    const activeRef = sessionsRef.doc();

    await oldCompletedRef.set({
      challengeId: "ch-1",
      status: "completed",
      startedAt: Timestamp.fromMillis(Date.now() - 200 * DAY_MS),
      endedAt: Timestamp.fromMillis(Date.now() - 200 * DAY_MS + 60000),
      elapsedMinutes: 1,
    });
    await recentCompletedRef.set({
      challengeId: "ch-1",
      status: "completed",
      startedAt: Timestamp.fromMillis(Date.now() - DAY_MS),
      endedAt: Timestamp.fromMillis(Date.now() - DAY_MS + 60000),
      elapsedMinutes: 1,
    });
    // Still active -- deliberately given an OLD startedAt and no endedAt at
    // all, to prove age alone doesn't matter, only whether it has ended.
    await activeRef.set({
      challengeId: "ch-1",
      status: "active",
      startedAt: Timestamp.fromMillis(Date.now() - 200 * DAY_MS),
    });

    await cleanupOldOperationalData.run({} as any);

    const [oldSnap, recentSnap, activeSnap] = await Promise.all([
      oldCompletedRef.get(),
      recentCompletedRef.get(),
      activeRef.get(),
    ]);
    expect(oldSnap.exists).toBe(false);
    expect(recentSnap.exists).toBe(true);
    expect(activeSnap.exists).toBe(true);
  });
});

describe("cleanupOldOperationalData -- otp_verifications (independent review, 2026-09-10)", () => {
  it("deletes an expired OTP record and keeps one that hasn't expired yet", async () => {
    const expiredEmail = freshId("otp-expired") + "@example.com";
    const freshEmail = freshId("otp-fresh") + "@example.com";

    // expiresAt is a plain epoch-ms number here (see otpDocRef() in
    // server.ts), not a Firestore Timestamp -- matching that shape exactly
    // is the point of this test, since a mismatched type would silently
    // never match the inequality query.
    await db.collection("otp_verifications").doc(expiredEmail).set({
      codeHash: "irrelevant",
      salt: "irrelevant",
      expiresAt: Date.now() - 60000,
      attempts: 0,
      lastSentAt: Date.now() - 15 * 60 * 1000,
    });
    await db.collection("otp_verifications").doc(freshEmail).set({
      codeHash: "irrelevant",
      salt: "irrelevant",
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
      lastSentAt: Date.now(),
    });

    await cleanupOldOperationalData.run({} as any);

    const [expiredSnap, freshSnap] = await Promise.all([
      db.collection("otp_verifications").doc(expiredEmail).get(),
      db.collection("otp_verifications").doc(freshEmail).get(),
    ]);
    expect(expiredSnap.exists).toBe(false);
    expect(freshSnap.exists).toBe(true);
  });
});

describe("cleanupOldOperationalData -- notifications (security/perf audit, 2026-09-18, round 13)", () => {
  it("deletes a notification older than the retention window, keeps a recent one", async () => {
    const oldRef = db.collection("notifications").doc();
    const recentRef = db.collection("notifications").doc();

    // createdAt is a plain ISO-8601 string on every real writer
    // (awardReactionXp.ts, leagues.ts, App.tsx) -- matching that shape is
    // the point of this test.
    await oldRef.set({
      recipientId: freshId("recipient"),
      senderId: freshId("sender"),
      type: "like",
      read: false,
      createdAt: new Date(Date.now() - 60 * DAY_MS).toISOString(),
    });
    await recentRef.set({
      recipientId: freshId("recipient"),
      senderId: freshId("sender"),
      type: "like",
      read: false,
      createdAt: new Date().toISOString(),
    });

    await cleanupOldOperationalData.run({} as any);

    const [oldSnap, recentSnap] = await Promise.all([oldRef.get(), recentRef.get()]);
    expect(oldSnap.exists).toBe(false);
    expect(recentSnap.exists).toBe(true);
  });
});

describe("cleanupOldOperationalData -- deletions_feedback (security/perf audit round 14, task #239)", () => {
  it("scrubs userId (only) off an old deletions_feedback doc, keeps a recent one's userId intact, keeps the doc itself either way", async () => {
    const oldRef = db.collection("deletions_feedback").doc();
    const recentRef = db.collection("deletions_feedback").doc();
    const oldUserId = freshId("old-user");
    const recentUserId = freshId("recent-user");

    await oldRef.set({
      reason: "too hard",
      comments: "nie mam czasu",
      userId: oldUserId,
      createdAt: new Date(Date.now() - 200 * DAY_MS).toISOString(),
    });
    await recentRef.set({
      reason: "too easy",
      comments: "",
      userId: recentUserId,
      createdAt: new Date().toISOString(),
    });

    await cleanupOldOperationalData.run({} as any);

    const [oldSnap, recentSnap] = await Promise.all([oldRef.get(), recentRef.get()]);
    expect(oldSnap.exists).toBe(true);
    expect(oldSnap.data()?.userId).toBeUndefined();
    expect(oldSnap.data()?.reason).toBe("too hard");
    expect(oldSnap.data()?.comments).toBe("nie mam czasu");
    expect(recentSnap.exists).toBe(true);
    expect(recentSnap.data()?.userId).toBe(recentUserId);
  });

  it("is a no-op on a doc that's already had userId scrubbed", async () => {
    const alreadyScrubbedRef = db.collection("deletions_feedback").doc();
    await alreadyScrubbedRef.set({
      reason: "too hard",
      comments: "",
      createdAt: new Date(Date.now() - 200 * DAY_MS).toISOString(),
    });

    await cleanupOldOperationalData.run({} as any);

    const snap = await alreadyScrubbedRef.get();
    expect(snap.exists).toBe(true);
    expect(snap.data()?.userId).toBeUndefined();
  });
});

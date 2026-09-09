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
    // outside this test file's own arbitrary freshId() ids, so a real fixed
    // old date is used here to land clearly on the "old" side of any
    // reasonable retention window.
    const oldId = "2000-01-01";
    const recentId = new Date().toISOString().slice(0, 10);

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

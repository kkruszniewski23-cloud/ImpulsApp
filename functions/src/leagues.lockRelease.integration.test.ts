import { describe, it, expect, beforeAll, vi } from "vitest";

/**
 * Integration test for the lock-release-on-error fix (independent round-9
 * audit, task #167): processWeeklyLeagues used to claim the
 * league_runs/{weekKey} lock (see leagues.integration.test.ts for that
 * mechanism) and then run ALL processing inside the same try block as the
 * lock claim, caught only by one outer catch that logs and returns. Any
 * error after the lock was claimed -- a failed batch commit, a transient
 * Firestore error, ... -- left that lock doc stuck at status:"running"
 * forever, since the lock is acquired via create() (fails if a doc already
 * exists, regardless of its status), permanently blocking every future
 * invocation for that week, including a deliberate manual retry.
 *
 * This file mocks two modules, both scoped to just this test file's module
 * registry (see banUser.integration.test.ts for the same vi.mock pattern):
 * - "./domain/xp": getWeekKey() is overridden to a fixed test-only key, so
 *   this test's league_runs lock doc never collides with the REAL current
 *   week's lock doc that leagues.integration.test.ts's own test claims.
 * - "./admin": db.collection("notifications") is made to throw once
 *   processing reaches it, deterministically forcing a processing failure
 *   partway through a real run (after real reads/ranking against the
 *   emulator have already happened) without needing to fake a lower-level
 *   Firestore/gRPC failure.
 */
const TEST_WEEK_KEY = "test-lock-release-2026-W99";

vi.mock("./domain/xp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./domain/xp")>();
  return { ...actual, getWeekKey: () => TEST_WEEK_KEY };
});

let notificationsShouldThrow = false;

vi.mock("./admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./admin")>();
  const realDb: any = actual.db;
  const dbProxy = new Proxy(realDb, {
    get(target, prop, receiver) {
      if (prop === "collection") {
        return (name: string, ...rest: unknown[]) => {
          if (name === "notifications" && notificationsShouldThrow) {
            throw new Error("simulated Firestore failure (test): notifications collection unavailable");
          }
          return target.collection(name, ...rest);
        };
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === "function" ? val.bind(target) : val;
    },
  });
  return { ...actual, db: dbProxy };
});

const { processWeeklyLeagues } = await import("./leagues");
const { db } = await import("./admin");

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `leagues-lockrelease-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    leagueGroupId: "bronze_group_1",
    leagueTier: "BRONZE",
    weeklyXp: 100,
    lastXpUpdateWeek: TEST_WEEK_KEY,
    ...overrides,
  });
  return id;
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
  // This file's own lock key (TEST_WEEK_KEY) is unique to this test file, so
  // no other test/file can have claimed it yet -- but guard against a
  // leftover doc from a previous failed run of THIS suite anyway.
  await db.collection("league_runs").doc(TEST_WEEK_KEY).delete();
});

describe("processWeeklyLeagues -- releases the lock on a processing error (independent round-9 audit, #167)", () => {
  it("deletes the league_runs lock doc when processing fails after claiming it, unblocking a retry", async () => {
    await seedUser();

    notificationsShouldThrow = true;
    await processWeeklyLeagues.run({} as any);
    notificationsShouldThrow = false;

    const lockAfterFailure = await db.collection("league_runs").doc(TEST_WEEK_KEY).get();
    expect(lockAfterFailure.exists).toBe(false);

    // The real regression: before the fix, this second invocation for the
    // SAME week would find the lock still held (status:"running") and skip
    // itself as "already claimed" -- forever, since nothing ever released
    // it. With the lock released, a retry can actually run to completion.
    await processWeeklyLeagues.run({} as any);
    const lockAfterRetry = await db.collection("league_runs").doc(TEST_WEEK_KEY).get();
    expect(lockAfterRetry.exists).toBe(true);
    expect(lockAfterRetry.data()?.status).toBe("completed");
  });
});

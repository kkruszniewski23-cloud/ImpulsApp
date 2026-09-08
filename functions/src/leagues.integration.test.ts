import { describe, it, expect, beforeAll } from "vitest";
import { processWeeklyLeagues } from "./leagues";
import { db } from "./admin";
import { getWeekKey } from "./domain/xp";

/**
 * Integration test for the concurrency lock added to processWeeklyLeagues
 * (independent audit round 8): a manual re-trigger or a duplicate scheduled
 * invocation overlapping the real run for the same week used to each read
 * and decrement the same pre-reset weeklyXp independently, driving it
 * negative. A `league_runs/{weekKey}` doc, created via an atomic `create()`
 * before any processing starts, makes every invocation after the first one
 * for that same week a no-op.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `leagues-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    leagueGroupId: "bronze_group_1",
    leagueTier: "BRONZE",
    weeklyXp: 100,
    lastXpUpdateWeek: getWeekKey(),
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
});

// Both assertions live in ONE test, not two: the lock is keyed purely by
// getWeekKey() (the real calendar week), with no way from this test to fake
// "a different week" between cases -- two separate tests would fight over
// the SAME lock doc depending on execution order, since whichever runs
// second would find the week already claimed by the first.
describe("processWeeklyLeagues -- concurrency lock (independent audit round 8)", () => {
  it("claims a league_runs/{weekKey} lock on first run, then makes a second same-week run a no-op", async () => {
    const uid = await seedUser({ weeklyXp: 100 });
    const weekKey = getWeekKey();

    await processWeeklyLeagues.run({} as any);
    const afterFirst = (await db.collection("users").doc(uid).get()).data();
    expect(afterFirst?.weeklyXp).toBe(0);

    const lockSnap = await db.collection("league_runs").doc(weekKey).get();
    expect(lockSnap.exists).toBe(true);
    expect(lockSnap.data()?.status).toBe("completed");

    // Second invocation for the exact same week (no new week has started) --
    // must be a no-op, not a second decrement past zero.
    await processWeeklyLeagues.run({} as any);
    const afterSecond = (await db.collection("users").doc(uid).get()).data();
    expect(afterSecond?.weeklyXp).toBe(0);
  });
});

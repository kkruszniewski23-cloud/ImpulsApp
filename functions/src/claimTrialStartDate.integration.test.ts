import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import * as crypto from "crypto";
import { claimTrialStartDate } from "./claimTrialStartDate";
import { db } from "./admin";

function emailKey(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Integration tests for the security/perf audit (2026-09-18, round 13)
 * finding: trialStartDate used to be a fresh client-written timestamp on
 * every account creation -- immutable per-account (round 12), but reset
 * entirely by deleting the account and registering again with the same
 * email. These confirm the actual durability guarantee: the SAME email
 * gets back the SAME trialStartDate no matter how many times it's claimed,
 * and different emails never collide.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `claimtrial-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

function callableRequest(uid: string, email?: string): CallableRequest<unknown> {
  return {
    data: {},
    auth: { uid, token: (email ? { email } : {}) as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<unknown>;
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

describe("claimTrialStartDate -- security/perf audit (2026-09-18, round 13)", () => {
  it("rejects an unauthenticated caller", async () => {
    await expect(
      claimTrialStartDate.run({ data: {}, auth: undefined, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<unknown>)
    ).rejects.toThrow();
  });

  it("a first-time email gets a fresh trialStartDate close to now", async () => {
    const email = `${freshId("fresh")}@example.com`;
    const before = Date.now();
    const result = await claimTrialStartDate.run(callableRequest(freshId("uid"), email));
    const returned = new Date((result as { trialStartDate: string }).trialStartDate).getTime();
    expect(returned).toBeGreaterThanOrEqual(before - 1000);
    expect(returned).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("the SAME email claimed twice (simulating delete + re-register) gets back the ORIGINAL date, not a fresh one", async () => {
    const email = `${freshId("reused")}@example.com`;
    const first = await claimTrialStartDate.run(callableRequest(freshId("uid1"), email));
    const firstDate = (first as { trialStartDate: string }).trialStartDate;

    // A real delete-and-reregister would land on a brand-new uid -- the
    // whole point is that the email, not the uid, is what's deduplicated.
    const second = await claimTrialStartDate.run(callableRequest(freshId("uid2"), email));
    const secondDate = (second as { trialStartDate: string }).trialStartDate;

    expect(secondDate).toBe(firstDate);
  });

  it("email matching is case-insensitive (same person, different letter case)", async () => {
    const emailLower = `${freshId("case")}@example.com`;
    const first = await claimTrialStartDate.run(callableRequest(freshId("uid1"), emailLower));
    const firstDate = (first as { trialStartDate: string }).trialStartDate;

    const second = await claimTrialStartDate.run(callableRequest(freshId("uid2"), emailLower.toUpperCase()));
    const secondDate = (second as { trialStartDate: string }).trialStartDate;

    expect(secondDate).toBe(firstDate);
  });

  it("two different emails land on two distinct trial_starts docs", async () => {
    const emailA = `${freshId("a")}@example.com`;
    const emailB = `${freshId("b")}@example.com`;
    await claimTrialStartDate.run(callableRequest(freshId("uidA"), emailA));
    await claimTrialStartDate.run(callableRequest(freshId("uidB"), emailB));

    const [snapA, snapB] = await Promise.all([
      db.collection("trial_starts").doc(emailKey(emailA)).get(),
      db.collection("trial_starts").doc(emailKey(emailB)).get(),
    ]);
    expect(snapA.exists).toBe(true);
    expect(snapB.exists).toBe(true);
    expect(snapA.id).not.toBe(snapB.id);
  });
});

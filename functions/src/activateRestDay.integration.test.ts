import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { activateRestDay } from "./activateRestDay";
import { getWarsawDayKey } from "./domain/xp";
import { db } from "./admin";

/**
 * Integration tests for task #240 (security/perf audit round 14):
 * activateRestDay.ts had no test coverage at all despite being the sole
 * server-side guard against a client granting itself unlimited free streak
 * protection (see the function's own doc comment -- the client used to write
 * {availableRestDays: <client value> - 1, isRestDayActive: true, ...}
 * directly, with `availableRestDays > 0` enforced nowhere but the UI).
 * These verify the actual enforcement against the real Firestore emulator:
 * the decrement, the zero-balance block, the already-active block, and the
 * stale-restDayDate self-healing race fix (2026-09-18 round 13).
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `activaterestday-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    level: 1,
    xp: 0,
    ...overrides,
  });
  return id;
}

function callableRequest(uid: string): CallableRequest<unknown> {
  return {
    data: {},
    auth: { uid, token: {} as any, rawToken: "" },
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

describe("activateRestDay -- server-side enforcement (task #240)", () => {
  it("rejects an unauthenticated caller", async () => {
    await expect(
      activateRestDay.run({ data: {}, auth: undefined, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<unknown>)
    ).rejects.toThrow();
  });

  it("rejects a caller with no users/{uid} profile", async () => {
    await expect(activateRestDay.run(callableRequest(freshId("ghost")))).rejects.toThrow(/Nie znaleziono profilu/);
  });

  it("activates a rest day, decrementing availableRestDays and stamping today's Warsaw day key", async () => {
    const uid = await seedUser({ availableRestDays: 2 });
    const result = await activateRestDay.run(callableRequest(uid));

    expect(result).toMatchObject({
      availableRestDays: 1,
      isRestDayActive: true,
      restDayDate: getWarsawDayKey(),
    });

    const snap = await db.collection("users").doc(uid).get();
    expect(snap.data()).toMatchObject({
      availableRestDays: 1,
      isRestDayActive: true,
      restDayDate: getWarsawDayKey(),
    });
  });

  it("defaults availableRestDays to 1 when the field is missing entirely", async () => {
    const uid = await seedUser();
    const result = await activateRestDay.run(callableRequest(uid));
    expect((result as { availableRestDays: number }).availableRestDays).toBe(0);
  });

  it("rejects activation when availableRestDays is already 0", async () => {
    const uid = await seedUser({ availableRestDays: 0 });
    await expect(activateRestDay.run(callableRequest(uid))).rejects.toThrow(/Nie masz dostępnych dni regeneracji/);
  });

  it("rejects activation when a rest day is already active for today", async () => {
    const uid = await seedUser({
      availableRestDays: 3,
      isRestDayActive: true,
      restDayDate: getWarsawDayKey(),
    });
    await expect(activateRestDay.run(callableRequest(uid))).rejects.toThrow(/już aktywny/);
  });

  it("treats a stale isRestDayActive (restDayDate not today) as already expired and allows a fresh activation", async () => {
    const uid = await seedUser({
      availableRestDays: 3,
      isRestDayActive: true,
      restDayDate: "2000-01-01",
    });
    const result = await activateRestDay.run(callableRequest(uid));
    expect(result).toMatchObject({
      availableRestDays: 2,
      isRestDayActive: true,
      restDayDate: getWarsawDayKey(),
    });
  });
});

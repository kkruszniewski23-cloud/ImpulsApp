import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { Timestamp } from "firebase-admin/firestore";
import { startFocusSession, endFocusSession } from "./focusSessions";
import { db } from "./admin";

/**
 * Integration tests for task #240 (security/perf audit round 14):
 * focusSessions.ts (startFocusSession/endFocusSession, audit B13) had no test
 * coverage at all despite being the sole server-side guard against a client
 * crediting itself arbitrary focus-time-gated challenge progress (see the
 * file's own doc comment -- PomodoroTimer.tsx used to bump a localStorage
 * counter directly). These verify the actual enforcement against the real
 * Firestore emulator: elapsed time is server-measured, overlapping sessions
 * are capped at one active session per user, and a completed/abandoned
 * session can't be ended again.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `focussessions-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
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

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: {} as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<T>;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

describe("startFocusSession (task #240)", () => {
  it("rejects an unauthenticated caller", async () => {
    await expect(
      startFocusSession.run({
        data: { challengeId: "ch-1" },
        auth: undefined,
        rawRequest: {} as any,
        acceptsStreaming: false,
      } as CallableRequest<unknown>)
    ).rejects.toThrow();
  });

  it("rejects a missing/non-string challengeId", async () => {
    const uid = await seedUser();
    await expect(startFocusSession.run(callableRequest({}, uid))).rejects.toThrow(/challengeId/);
  });

  it("creates a new active session for the given challenge", async () => {
    const uid = await seedUser();
    const result = await startFocusSession.run(callableRequest({ challengeId: "ch-1" }, uid));
    const sessionId = (result as { sessionId: string }).sessionId;

    const snap = await db.collection("users").doc(uid).collection("focusSessions").doc(sessionId).get();
    expect(snap.exists).toBe(true);
    expect(snap.data()).toMatchObject({ challengeId: "ch-1", status: "active" });
  });

  it("abandons a still-active session before starting a new one, capping the user at one active session", async () => {
    const uid = await seedUser();
    const first = await startFocusSession.run(callableRequest({ challengeId: "ch-1" }, uid));
    const firstId = (first as { sessionId: string }).sessionId;

    const second = await startFocusSession.run(callableRequest({ challengeId: "ch-2" }, uid));
    const secondId = (second as { sessionId: string }).sessionId;

    const [firstSnap, secondSnap] = await Promise.all([
      db.collection("users").doc(uid).collection("focusSessions").doc(firstId).get(),
      db.collection("users").doc(uid).collection("focusSessions").doc(secondId).get(),
    ]);
    expect(firstSnap.data()?.status).toBe("abandoned");
    expect(secondSnap.data()?.status).toBe("active");

    const activeSnap = await db
      .collection("users").doc(uid).collection("focusSessions")
      .where("status", "==", "active")
      .get();
    expect(activeSnap.size).toBe(1);
  });
});

describe("endFocusSession (task #240)", () => {
  it("rejects an unauthenticated caller", async () => {
    await expect(
      endFocusSession.run({
        data: { sessionId: "irrelevant" },
        auth: undefined,
        rawRequest: {} as any,
        acceptsStreaming: false,
      } as CallableRequest<unknown>)
    ).rejects.toThrow();
  });

  it("rejects a sessionId that doesn't exist", async () => {
    const uid = await seedUser();
    await expect(
      endFocusSession.run(callableRequest({ sessionId: "nonexistent" }, uid))
    ).rejects.toThrow(/Nie znaleziono sesji/);
  });

  it("credits server-measured elapsed minutes and marks the session completed", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", completed: false, focusMinutesSpent: 0 },
    });
    const start = await startFocusSession.run(callableRequest({ challengeId: "ch-1" }, uid));
    const sessionId = (start as { sessionId: string }).sessionId;

    await sleep(50);
    const end = await endFocusSession.run(callableRequest({ sessionId }, uid));
    const result = end as { elapsedMinutes: number; focusMinutesSpent: number | null; challengeId: string };

    expect(result.challengeId).toBe("ch-1");
    expect(result.elapsedMinutes).toBeGreaterThan(0);
    expect(result.elapsedMinutes).toBeLessThan(1);
    expect(result.focusMinutesSpent).toBe(result.elapsedMinutes);

    const sessionSnap = await db.collection("users").doc(uid).collection("focusSessions").doc(sessionId).get();
    expect(sessionSnap.data()).toMatchObject({ status: "completed" });

    const userSnap = await db.collection("users").doc(uid).get();
    expect(userSnap.data()?.currentChallenge.focusMinutesSpent).toBe(result.elapsedMinutes);
  });

  it("rejects ending the same session twice", async () => {
    const uid = await seedUser({ currentChallenge: { id: "ch-1", completed: false } });
    const start = await startFocusSession.run(callableRequest({ challengeId: "ch-1" }, uid));
    const sessionId = (start as { sessionId: string }).sessionId;

    await endFocusSession.run(callableRequest({ sessionId }, uid));
    await expect(
      endFocusSession.run(callableRequest({ sessionId }, uid))
    ).rejects.toThrow(/już zakończona/);
  });

  it("does not credit focusMinutesSpent when the session's challenge no longer matches currentChallenge", async () => {
    const uid = await seedUser({ currentChallenge: { id: "ch-OTHER", completed: false } });
    const start = await startFocusSession.run(callableRequest({ challengeId: "ch-1" }, uid));
    const sessionId = (start as { sessionId: string }).sessionId;

    const end = await endFocusSession.run(callableRequest({ sessionId }, uid));
    expect((end as { focusMinutesSpent: number | null }).focusMinutesSpent).toBeNull();

    const userSnap = await db.collection("users").doc(uid).get();
    expect(userSnap.data()?.currentChallenge).toMatchObject({ id: "ch-OTHER" });
  });

  it("does not credit focusMinutesSpent when currentChallenge is already completed", async () => {
    const uid = await seedUser({ currentChallenge: { id: "ch-1", completed: true, focusMinutesSpent: 5 } });
    const start = await startFocusSession.run(callableRequest({ challengeId: "ch-1" }, uid));
    const sessionId = (start as { sessionId: string }).sessionId;

    const end = await endFocusSession.run(callableRequest({ sessionId }, uid));
    expect((end as { focusMinutesSpent: number | null }).focusMinutesSpent).toBeNull();

    const userSnap = await db.collection("users").doc(uid).get();
    expect(userSnap.data()?.currentChallenge.focusMinutesSpent).toBe(5);
  });

  it("caps elapsed minutes at MAX_FOCUS_SESSION_MINUTES (180) for a session left running for hours (independent review, 2026-09-07)", async () => {
    const uid = await seedUser({ currentChallenge: { id: "ch-1", completed: false, focusMinutesSpent: 0 } });
    const sessionRef = db.collection("users").doc(uid).collection("focusSessions").doc();
    // Bypasses startFocusSession to directly simulate a session started far
    // longer ago than any real Pomodoro/Forest-lock sitting would run.
    await sessionRef.set({
      challengeId: "ch-1",
      status: "active",
      startedAt: Timestamp.fromMillis(Date.now() - 400 * 60 * 1000),
    });

    const end = await endFocusSession.run(callableRequest({ sessionId: sessionRef.id }, uid));
    const result = end as { elapsedMinutes: number; focusMinutesSpent: number | null };
    expect(result.elapsedMinutes).toBe(180);
    expect(result.focusMinutesSpent).toBe(180);
  });
});

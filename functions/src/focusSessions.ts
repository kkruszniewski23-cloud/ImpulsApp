import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { Timestamp } from "firebase-admin/firestore";
import { db } from "./admin";

/**
 * Server-measured Pomodoro "Forest lock" focus sessions (audit B13).
 * PomodoroTimer.tsx used to bump a localStorage counter
 * (`focus_minutes_spent_<challengeId>`) directly on timer completion, which
 * unlocked any focus-time-gated challenge for a single `localStorage.setItem`
 * call -- no server round-trip at all. Elapsed time here is always the
 * difference between two server timestamps (Timestamp.now(), read at call
 * time on this server, never anything the client sends), so a client can
 * only ever get credited for time that genuinely elapsed between calling
 * startFocusSession and endFocusSession -- there's no way to claim more.
 */

interface StartFocusSessionRequest {
  challengeId: string;
}

export const startFocusSession = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as StartFocusSessionRequest;
  const challengeId = data?.challengeId;
  if (!challengeId || typeof challengeId !== "string") {
    throw new HttpsError("invalid-argument", "Brak challengeId.");
  }

  const sessionRef = db.collection("users").doc(uid).collection("focusSessions").doc();
  await sessionRef.set({
    challengeId,
    status: "active",
    startedAt: Timestamp.now(),
  });

  logger.info(`startFocusSession: ${uid} started session ${sessionRef.id} for challenge ${challengeId}.`);
  return { sessionId: sessionRef.id };
});

interface EndFocusSessionRequest {
  sessionId: string;
}

export const endFocusSession = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as EndFocusSessionRequest;
  const sessionId = data?.sessionId;
  if (!sessionId || typeof sessionId !== "string") {
    throw new HttpsError("invalid-argument", "Brak sessionId.");
  }

  const sessionRef = db.collection("users").doc(uid).collection("focusSessions").doc(sessionId);
  const userRef = db.collection("users").doc(uid);

  const result = await db.runTransaction(async (tx) => {
    const sessionSnap = await tx.get(sessionRef);
    if (!sessionSnap.exists) {
      throw new HttpsError("not-found", "Nie znaleziono sesji skupienia.");
    }
    const session = sessionSnap.data()!;
    if (session.status !== "active") {
      throw new HttpsError("failed-precondition", "Ta sesja skupienia została już zakończona.");
    }

    const userSnap = await tx.get(userRef);
    if (!userSnap.exists) {
      throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    }
    const u = userSnap.data()!;

    const now = Timestamp.now();
    const startedAt = session.startedAt as Timestamp;
    const elapsedMs = now.toMillis() - startedAt.toMillis();
    const elapsedMinutes = Math.max(0, elapsedMs / 60000);

    tx.update(sessionRef, { status: "completed", endedAt: now, elapsedMinutes });

    let focusMinutesSpent: number | null = null;
    const currentChallenge = u.currentChallenge;
    if (currentChallenge && currentChallenge.id === session.challengeId && !currentChallenge.completed) {
      focusMinutesSpent = (currentChallenge.focusMinutesSpent || 0) + elapsedMinutes;
      tx.update(userRef, {
        currentChallenge: { ...currentChallenge, focusMinutesSpent },
      });
    }

    return { elapsedMinutes, focusMinutesSpent, challengeId: session.challengeId as string };
  });

  logger.info(`endFocusSession: ${uid} ended session ${sessionId}, +${result.elapsedMinutes.toFixed(2)} min on challenge ${result.challengeId}.`);
  return result;
});

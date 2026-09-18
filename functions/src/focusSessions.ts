import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { Timestamp } from "firebase-admin/firestore";
import { db, MAX_CALL_INSTANCES } from "./admin";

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

export const startFocusSession = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as StartFocusSessionRequest;
  const challengeId = data?.challengeId;
  if (!challengeId || typeof challengeId !== "string") {
    throw new HttpsError("invalid-argument", "Brak challengeId.");
  }

  const sessionsRef = db.collection("users").doc(uid).collection("focusSessions");

  // audit (post-merge review, finding #4): this used to create a brand-new
  // session doc on every call with no check for one already active. Since
  // endFocusSession credits each session's own independently-measured
  // elapsed time with no cap tying it to real wall-clock time since the
  // challenge was assigned, starting N overlapping sessions and ending them
  // all after T real minutes credited roughly N*T focus minutes instead of
  // T -- each session's own elapsed-time measurement is honest, but nothing
  // stopped there being more than one at once. Abandoning any still-active
  // session for this user before starting a new one caps it at one live
  // session at a time; an abandoned session's status is no longer "active",
  // so a subsequent endFocusSession call on it is rejected below.
  const sessionId = await db.runTransaction(async (tx) => {
    const activeSnap = await tx.get(sessionsRef.where("status", "==", "active"));
    const newSessionRef = sessionsRef.doc();
    const now = Timestamp.now();
    for (const activeDoc of activeSnap.docs) {
      tx.update(activeDoc.ref, { status: "abandoned", endedAt: now });
    }
    tx.set(newSessionRef, {
      challengeId,
      status: "active",
      startedAt: now,
    });
    return newSessionRef.id;
  });

  logger.info(`startFocusSession: ${uid} started session ${sessionId} for challenge ${challengeId}.`);
  return { sessionId };
});

interface EndFocusSessionRequest {
  sessionId: string;
}

// audit (independent review, 2026-09-07): elapsed time was credited with no
// upper bound and no check that the app stayed foregrounded/engaged --
// start a session, background the app for hours, then end it, and the
// "there's no way to claim more than genuinely elapsed" guarantee above
// stops meaning anything a real focus session would produce. No legitimate
// single Pomodoro/Forest-lock sitting runs anywhere near this long.
const MAX_FOCUS_SESSION_MINUTES = 180;

export const endFocusSession = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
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
    const elapsedMinutes = Math.min(MAX_FOCUS_SESSION_MINUTES, Math.max(0, elapsedMs / 60000));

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

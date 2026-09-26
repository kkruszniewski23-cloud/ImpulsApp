/**
 * Server-side port of the duel completion state machine that used to live
 * entirely on the client in ActiveDuelScreen.tsx's saveLogsToFirestore
 * (audit B9/B10: no server ever checked who actually won or guarded against
 * a payout firing twice). Ported carefully rather than copied: the original
 * had a copy-paste bug (audit F2, ActiveDuelScreen.tsx:986) where the
 * "opponent missed their deadline" claim button wrote player1Logs into the
 * player2 slot when the current user was player1, silently destroying
 * player2's log history. That bug is not reproduced here.
 */

export type DailyStatus = "pending" | "submitted_for_review" | "approved" | "rejected" | "missed";
export type DuelPhase = "ONGOING" | "SUDDEN_DEATH" | "COMPLETED";

// Monetization: how many duels a user may have open (not yet `completed` --
// pending invite, pending ultimatum, active, or disputed) at once differs by
// plan. Duels are a viral/social loop (each one invites a friend), so this
// only caps concurrency for the most active players rather than blocking
// dueling outright. See createDuel's own comment for the "any non-completed
// duel counts" definition -- kept here so it's the one place both createDuel
// and its tests agree on what "active" means for this limit.
export const MAX_ACTIVE_DUELS_FREE = 1;
export const MAX_ACTIVE_DUELS_PREMIUM = 5;

export function maxActiveDuelsForTier(isPremium: boolean): number {
  return isPremium ? MAX_ACTIVE_DUELS_PREMIUM : MAX_ACTIVE_DUELS_FREE;
}

// Audit round 16: createDuel accepted any durationDays (1e9 built a logs
// array far past Firestore's 1 MiB doc limit, bricking the duel) and any
// category/verificationType value. The UI only ever offers these.
export const ALLOWED_DUEL_DURATIONS = [1, 7, 30];
export const ALLOWED_VERIFICATION_TYPES = ["PHOTO", "NOTE", "HONOR"];
// How long a submitted proof may wait for the opponent's verdict before the
// submitter can claim it approved (the opponent simply went silent).
export const DUEL_REVIEW_TIMEOUT_MS = 48 * 60 * 60 * 1000;

export function isNonTerminalDuelStatus(status: unknown): boolean {
  return status !== "completed";
}

export interface DailyLog {
  dayNumber: number;
  status: DailyStatus;
  proofUrl?: string;
  proofText?: string;
  rejectReason?: string;
  submittedAt?: string; // when the proof was sent for review (audit round 16: review timeout)
}

export function initLogs(existingLogs: DailyLog[] | undefined, length: number): DailyLog[] {
  const logs: DailyLog[] = existingLogs ? [...existingLogs] : [];
  for (let i = 1; i <= length; i++) {
    if (!logs.find((l) => l.dayNumber === i)) {
      logs.push({ dayNumber: i, status: "pending" });
    }
  }
  return logs.sort((a, b) => a.dayNumber - b.dayNumber);
}

function cleanLog(l: DailyLog): DailyLog {
  const item: DailyLog = { dayNumber: l.dayNumber, status: l.status };
  if (l.proofUrl != null) item.proofUrl = l.proofUrl;
  if (l.proofText != null) item.proofText = l.proofText;
  if (l.rejectReason != null) item.rejectReason = l.rejectReason;
  if (l.submittedAt != null) item.submittedAt = l.submittedAt;
  return item;
}

export interface DuelEvaluationResult {
  nextPhase: DuelPhase;
  nextCurrentDay: number;
  isDuelFinished: boolean;
  winnerId: string;
  winnerName: string;
  player1DailyLogs: DailyLog[];
  player2DailyLogs: DailyLog[];
  player1Progress: number;
  player2Progress: number;
}

/**
 * Re-evaluates a duel's phase/day/completion given the two players' logs
 * after some change (a submission, approval, rejection, or missed-deadline
 * claim). Faithful port of ActiveDuelScreen.tsx's saveLogsToFirestore logic.
 */
export function evaluateDuel(
  durationDays: number,
  currentPhase: DuelPhase,
  currentDay: number,
  player1Id: string,
  player1Name: string,
  player2Id: string,
  player2Name: string,
  p1: DailyLog[],
  p2: DailyLog[]
): DuelEvaluationResult {
  let nextPhase = currentPhase;
  let nextCurrentDay = currentDay;
  let isDuelFinished = false;
  let winnerId = "";
  let winnerName = "";

  const p1ApprovedCount = p1.filter((l) => l.status === "approved").length;
  const p2ApprovedCount = p2.filter((l) => l.status === "approved").length;

  const p1LogsStandard = p1.filter((l) => l.dayNumber <= durationDays);
  const p2LogsStandard = p2.filter((l) => l.dayNumber <= durationDays);
  const finalized = (l: DailyLog) => l.status === "approved" || l.status === "rejected" || l.status === "missed";
  const allP1StandardFinalized = p1LogsStandard.length >= durationDays && p1LogsStandard.every(finalized);
  const allP2StandardFinalized = p2LogsStandard.length >= durationDays && p2LogsStandard.every(finalized);

  if (nextPhase === "ONGOING" && allP1StandardFinalized && allP2StandardFinalized) {
    if (p1ApprovedCount === durationDays && p2ApprovedCount === durationDays) {
      nextPhase = "SUDDEN_DEATH";
      nextCurrentDay = durationDays + 1;
    } else {
      isDuelFinished = true;
      nextPhase = "COMPLETED";
      if (p1ApprovedCount > p2ApprovedCount) {
        winnerId = player1Id;
        winnerName = player1Name;
      } else if (p2ApprovedCount > p1ApprovedCount) {
        winnerId = player2Id;
        winnerName = player2Name;
      } else {
        winnerId = "tie";
        winnerName = "Remis";
      }
    }
  }

  if (nextPhase === "SUDDEN_DEATH") {
    const p1Failed = p1.some((l) => l.dayNumber >= durationDays + 1 && (l.status === "rejected" || l.status === "missed"));
    const p2Failed = p2.some((l) => l.dayNumber >= durationDays + 1 && (l.status === "rejected" || l.status === "missed"));

    if (p1Failed && !p2Failed) {
      isDuelFinished = true;
      nextPhase = "COMPLETED";
      winnerId = player2Id;
      winnerName = player2Name;
    } else if (p2Failed && !p1Failed) {
      isDuelFinished = true;
      nextPhase = "COMPLETED";
      winnerId = player1Id;
      winnerName = player1Name;
    } else if (p1Failed && p2Failed) {
      isDuelFinished = true;
      nextPhase = "COMPLETED";
      winnerId = "tie";
      winnerName = "Remis";
    } else {
      const d1 = p1.find((l) => l.dayNumber === nextCurrentDay);
      const d2 = p2.find((l) => l.dayNumber === nextCurrentDay);
      if (d1?.status === "approved" && d2?.status === "approved") {
        nextCurrentDay += 1;
      }
    }
  }

  const finalP1 = initLogs(p1, nextCurrentDay).map(cleanLog);
  const finalP2 = initLogs(p2, nextCurrentDay).map(cleanLog);
  const progressDenominator = Math.max(durationDays, nextCurrentDay);

  return {
    nextPhase,
    nextCurrentDay,
    isDuelFinished,
    winnerId,
    winnerName,
    player1DailyLogs: finalP1,
    player2DailyLogs: finalP2,
    player1Progress: Math.round((finalP1.filter((l) => l.status === "approved").length / progressDenominator) * 100),
    player2Progress: Math.round((finalP2.filter((l) => l.status === "approved").length / progressDenominator) * 100),
  };
}

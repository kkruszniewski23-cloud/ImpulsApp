import { describe, it, expect } from "vitest";
import {
  initLogs,
  evaluateDuel,
  DailyLog,
  maxActiveDuelsForTier,
  isNonTerminalDuelStatus,
  MAX_ACTIVE_DUELS_FREE,
  MAX_ACTIVE_DUELS_PREMIUM,
} from "./duel";

const P1 = "player-1";
const P2 = "player-2";

function logs(...statuses: DailyLog["status"][]): DailyLog[] {
  return statuses.map((status, i) => ({ dayNumber: i + 1, status }));
}

describe("initLogs", () => {
  it("pads missing days as pending", () => {
    expect(initLogs(undefined, 3)).toEqual([
      { dayNumber: 1, status: "pending" },
      { dayNumber: 2, status: "pending" },
      { dayNumber: 3, status: "pending" },
    ]);
  });

  it("preserves existing entries and sorts by day number", () => {
    const result = initLogs([{ dayNumber: 2, status: "approved" }], 2);
    expect(result).toEqual([
      { dayNumber: 1, status: "pending" },
      { dayNumber: 2, status: "approved" },
    ]);
  });
});

describe("evaluateDuel -- ONGOING phase resolution", () => {
  it("declares player1 the winner on a clean majority", () => {
    const result = evaluateDuel(3, "ONGOING", 1, P1, "Player One", P2, "Player Two", logs("approved", "approved", "approved"), logs("approved", "rejected", "missed"));
    expect(result.isDuelFinished).toBe(true);
    expect(result.nextPhase).toBe("COMPLETED");
    expect(result.winnerId).toBe(P1);
  });

  it("declares a tie on an equal, non-perfect score", () => {
    const result = evaluateDuel(3, "ONGOING", 1, P1, "P1", P2, "P2", logs("approved", "rejected", "approved"), logs("approved", "approved", "missed"));
    expect(result.isDuelFinished).toBe(true);
    expect(result.winnerId).toBe("tie");
    expect(result.winnerName).toBe("Remis");
  });

  it("moves to SUDDEN_DEATH when both players go perfect", () => {
    const result = evaluateDuel(3, "ONGOING", 1, P1, "P1", P2, "P2", logs("approved", "approved", "approved"), logs("approved", "approved", "approved"));
    expect(result.isDuelFinished).toBe(false);
    expect(result.nextPhase).toBe("SUDDEN_DEATH");
    expect(result.nextCurrentDay).toBe(4);
  });

  it("does not finish while logs are still pending/submitted", () => {
    const result = evaluateDuel(3, "ONGOING", 1, P1, "P1", P2, "P2", logs("approved", "submitted_for_review", "pending"), logs("approved", "approved", "pending"));
    expect(result.isDuelFinished).toBe(false);
    expect(result.nextPhase).toBe("ONGOING");
  });
});

describe("evaluateDuel -- SUDDEN_DEATH phase resolution (audit F2 area)", () => {
  it("player2 wins when only player1 fails sudden death", () => {
    const p1 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "missed" as const }];
    const p2 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "pending" as const }];
    const result = evaluateDuel(3, "SUDDEN_DEATH", 4, P1, "P1", P2, "P2", p1, p2);
    expect(result.isDuelFinished).toBe(true);
    expect(result.winnerId).toBe(P2);
  });

  it("player1 wins when only player2 fails sudden death (the exact shape of the F2 bug)", () => {
    // This is the scenario that used to trigger ActiveDuelScreen.tsx's F2 bug:
    // player1 claims player2 missed the deadline. The caller-side bug wrote
    // player1's own logs into the player2 slot; evaluateDuel here only sees
    // already-correctly-assigned p1/p2 arrays, so it has no opportunity to
    // reproduce that mistake -- the fix lives in how submitDuelDay assigns
    // myLogs/opponentLogs to p1Logs/p2Logs, not in this function.
    const p1 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "pending" as const }];
    const p2 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "missed" as const }];
    const result = evaluateDuel(3, "SUDDEN_DEATH", 4, P1, "P1", P2, "P2", p1, p2);
    expect(result.isDuelFinished).toBe(true);
    expect(result.winnerId).toBe(P1);
    // Critically: player1's own day-4 log must be untouched/still pending,
    // not overwritten with player2's "missed" status.
    expect(result.player1DailyLogs.find((l) => l.dayNumber === 4)?.status).toBe("pending");
  });

  it("ties when both players fail on the same sudden-death day", () => {
    const p1 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "missed" as const }];
    const p2 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "rejected" as const }];
    const result = evaluateDuel(3, "SUDDEN_DEATH", 4, P1, "P1", P2, "P2", p1, p2);
    expect(result.winnerId).toBe("tie");
  });

  it("advances to the next sudden-death day when both players survive", () => {
    const p1 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "approved" as const }];
    const p2 = [...logs("approved", "approved", "approved"), { dayNumber: 4, status: "approved" as const }];
    const result = evaluateDuel(3, "SUDDEN_DEATH", 4, P1, "P1", P2, "P2", p1, p2);
    expect(result.isDuelFinished).toBe(false);
    expect(result.nextPhase).toBe("SUDDEN_DEATH");
    expect(result.nextCurrentDay).toBe(5);
  });
});

describe("maxActiveDuelsForTier", () => {
  it("returns 1 for free, 5 for premium", () => {
    expect(maxActiveDuelsForTier(false)).toBe(MAX_ACTIVE_DUELS_FREE);
    expect(maxActiveDuelsForTier(true)).toBe(MAX_ACTIVE_DUELS_PREMIUM);
  });
});

describe("isNonTerminalDuelStatus", () => {
  it("treats every status except 'completed' as still counting toward the limit", () => {
    expect(isNonTerminalDuelStatus("pending")).toBe(true);
    expect(isNonTerminalDuelStatus("pending_ultimatum")).toBe(true);
    expect(isNonTerminalDuelStatus("active")).toBe(true);
    expect(isNonTerminalDuelStatus("disputed")).toBe(true);
  });

  it("excludes 'completed'", () => {
    expect(isNonTerminalDuelStatus("completed")).toBe(false);
  });
});

describe("evaluateDuel -- progress percentages", () => {
  it("computes approved-day percentage against the standard duration", () => {
    const result = evaluateDuel(4, "ONGOING", 1, P1, "P1", P2, "P2", logs("approved", "approved", "pending", "pending"), logs("approved", "pending", "pending", "pending"));
    expect(result.player1Progress).toBe(50);
    expect(result.player2Progress).toBe(25);
  });
});

/**
 * Pure main-character XP/level math (audit H1: extracted out of App.tsx's
 * badge-unlock effect, which re-implemented this inline).
 *
 * Mirrors functions/src/domain/xp.ts's applyMainXp() -- that's the
 * authoritative, server-side version used by completeChallenge and
 * duelActions for anything that touches the account's real xp/level.
 * This client-side twin exists only for the one place App.tsx still awards
 * XP locally without a round trip: badge-unlock bonus XP, which is a
 * client-computed, best-effort convenience update immediately followed by
 * a Firestore write of the result (not a security boundary -- Firestore
 * rules independently validate whatever ends up written). Keep both copies
 * in sync if this math ever changes.
 */

export const XP_PER_LEVEL = 200;

export interface MainXpResult {
  xp: number;
  level: number;
  leveledUp: boolean;
}

/** Remainder-based convention used for the main character xp/level. */
export function applyMainXp(currentXp: number, currentLevel: number, amount: number): MainXpResult {
  let xp = (currentXp || 0) + amount;
  let level = currentLevel || 1;
  let leveledUp = false;

  if (amount >= 0) {
    while (xp >= XP_PER_LEVEL) {
      xp -= XP_PER_LEVEL;
      level += 1;
      leveledUp = true;
    }
  } else {
    while (xp < 0 && level > 1) {
      level -= 1;
      xp += XP_PER_LEVEL;
    }
    if (xp < 0) xp = 0;
  }

  return { xp, level, leveledUp };
}

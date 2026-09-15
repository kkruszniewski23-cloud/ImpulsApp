/**
 * Pure limit logic for the rest-day (streak protection) stockpile: how many
 * `availableRestDays` a user may hold onto at once differs by plan. The
 * underlying earn mechanic (completeChallenge.ts: +1 per 30-day streak
 * milestone) and spend mechanic (activateRestDay.ts: -1 per use) are
 * unchanged -- this only caps how high the stockpile can climb, so a
 * long-streak free user doesn't accumulate an unbounded safety net while a
 * long-streak premium user gets a deeper one. Kept separate from
 * completeChallenge.ts (which needs it) so it can be unit-tested directly.
 */

export const MAX_REST_DAYS_FREE = 1;
export const MAX_REST_DAYS_PREMIUM = 4;

export function maxRestDaysForTier(isPremium: boolean): number {
  return isPremium ? MAX_REST_DAYS_PREMIUM : MAX_REST_DAYS_FREE;
}

export function clampRestDays(availableRestDays: number, isPremium: boolean): number {
  return Math.min(availableRestDays, maxRestDaysForTier(isPremium));
}

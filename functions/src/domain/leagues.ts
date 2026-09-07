// Pure league cohort-ranking/group-sharding math, split out of
// functions/src/leagues.ts (independent review, 2026-09-07) so it can be
// unit-tested without pulling in ./admin's Firebase Admin SDK
// initialization (which needs real credentials/emulator env vars just to
// import, even for functions that never touch Firestore) -- the same
// separation domain/xp.ts and domain/duel.ts already use.

// LeagueScreen.tsx's own explanatory copy already promises "System Lig to
// 30-osobowe cotygodniowe zmagania" -- this was never actually true before
// the 2e29cd4 rewrite (see TARGET_GROUP_SIZE's comment on
// distributeGroupSizes below).
export const TARGET_GROUP_SIZE = 30;

export const TIERS_IN_ORDER = ["BRONZE", "SILVER", "GOLD", "PLATINUM", "DIAMOND"];

export function getPromotedTier(currentTier: string): string {
  const idx = TIERS_IN_ORDER.indexOf(currentTier);
  if (idx === -1) return "BRONZE";
  if (idx === TIERS_IN_ORDER.length - 1) return currentTier;
  return TIERS_IN_ORDER[idx + 1];
}

export function getDemotedTier(currentTier: string): string {
  const idx = TIERS_IN_ORDER.indexOf(currentTier);
  if (idx === -1 || idx === 0) return "BRONZE";
  return TIERS_IN_ORDER[idx - 1];
}

export interface LeagueMember {
  id: string;
  name: string;
  tier: string;
  weeklyXp: number;
  lastXpUpdateWeek: string;
}

export interface RankedMember extends LeagueMember {
  newTier: string;
}

/**
 * Classifies one already-weeklyXp-sorted cohort into promoted/unchanged/
 * demoted, returning each member's new tier.
 *
 * Previously used fixed 5-person zones (`i < 5` promoted, `i >= size - 5`
 * demoted) -- for cohorts of 6-9 members those two zones overlap, and since
 * promotion was checked first (`if`/`else if`), some of the genuinely
 * worst performers (rightfully in the bottom 5 by rank) got PROMOTED
 * instead of demoted purely because their index also satisfied `i < 5`.
 * Confirmed empirically for every size 1-9; only sizes >= 10 ever gave the
 * intended top-5/bottom-5 split. Fixed by scaling the zone size down
 * proportionally (`min(5, floor(size / 2))`), which is mathematically
 * guaranteed to keep the two zones disjoint at every cohort size and
 * reduces to the original top-5/bottom-5 behavior once size >= 10.
 */
export function classifyCohort(sortedMembers: LeagueMember[]): RankedMember[] {
  const size = sortedMembers.length;
  const zoneSize = Math.min(5, Math.floor(size / 2));
  return sortedMembers.map((member, i) => {
    let newTier = member.tier;
    if (zoneSize > 0 && i < zoneSize) {
      newTier = getPromotedTier(member.tier);
    } else if (zoneSize > 0 && i >= size - zoneSize) {
      newTier = getDemotedTier(member.tier);
    }
    return { ...member, newTier };
  });
}

/**
 * Splits `total` members into as-even-as-possible group sizes clustered
 * around TARGET_GROUP_SIZE, instead of e.g. chunks of exactly
 * TARGET_GROUP_SIZE with a small leftover remainder group (28 = 30 + 2).
 * Rounds to the nearest whole number of groups first, then distributes the
 * remainder across them one each, so no group differs from another by more
 * than one member.
 */
export function distributeGroupSizes(total: number): number[] {
  if (total <= 0) return [];
  const numGroups = Math.max(1, Math.round(total / TARGET_GROUP_SIZE));
  const base = Math.floor(total / numGroups);
  const remainder = total % numGroups;
  const sizes: number[] = [];
  for (let g = 0; g < numGroups; g++) {
    sizes.push(base + (g < remainder ? 1 : 0));
  }
  return sizes;
}

/**
 * Guards processWeeklyLeagues' weekly weeklyXp reset against a race
 * (independent review, 2026-09-07): reading every user's weeklyXp during a
 * paginated scan and writing the reset back out later takes real wall-clock
 * time, during which a user's OWN transaction (completeChallenge/
 * awardRewardXp/etc.) can independently roll their weeklyXp over to a LATER
 * week via applyPeriodRollover (domain/xp.ts) -- if that happens before
 * this function's write phase reaches them, their freshly-earned new-week
 * XP must not be reset back to 0 using a stale pre-rollover read.
 *
 * `lastXpUpdateWeek` is stamped by that same rollover logic, so comparing
 * it against the week this run is closing out (`endingWeekKey`, the value
 * of getWeekKey() when the run started) tells us whether the value read
 * for this member is still trustworthy: unset (a legacy/never-awarded
 * account) or equal to endingWeekKey means yes; anything else means the
 * member has already moved on and this run must leave their weeklyXp
 * alone (their tier/group ranking, computed from the possibly-stale read,
 * still applies -- only the live counter is at risk of corruption).
 */
export function shouldResetWeeklyXp(member: Pick<LeagueMember, "lastXpUpdateWeek">, endingWeekKey: string): boolean {
  return member.lastXpUpdateWeek === "" || member.lastXpUpdateWeek === endingWeekKey;
}

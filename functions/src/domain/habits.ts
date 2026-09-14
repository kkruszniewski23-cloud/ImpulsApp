/**
 * Pure limit/freeze logic for the custom-habits feature: 1 habit slot on the
 * free plan, 10 on premium. Kept separate from createHabit.ts and
 * revenueCatWebhook.ts (both of which need it) and from any Firestore/Admin
 * SDK access, so it can be unit-tested directly without the emulator.
 */

export const MAX_HABITS_FREE = 1;
export const MAX_HABITS_PREMIUM = 10;

export function maxHabitsForTier(isPremium: boolean): number {
  return isPremium ? MAX_HABITS_PREMIUM : MAX_HABITS_FREE;
}

export interface HabitActiveRecord {
  id: string;
  createdAt: string;
  active: boolean;
}

export interface HabitActiveChange {
  id: string;
  active: boolean;
}

/**
 * Given a user's existing habits and their (new) premium status, returns
 * only the habits whose `active` field must actually change -- the oldest
 * `maxHabitsForTier(isPremium)` habits (by createdAt) stay/become active,
 * the rest are frozen. Called both when a subscription lapses (freezes the
 * newest habits beyond the free limit) and when it's regained (reactivates
 * everything, since create-time enforcement never lets a user accumulate
 * more than MAX_HABITS_PREMIUM habits in the first place).
 *
 * Oldest-first: the habit a user made first is the one that survives into
 * the free tier if they never had premium, or the one that stays active
 * through a lapse -- a stable, predictable rule rather than picking
 * arbitrarily or by last-modified time.
 */
export function computeActiveStateChanges(
  habits: HabitActiveRecord[],
  isPremium: boolean
): HabitActiveChange[] {
  const limit = maxHabitsForTier(isPremium);
  const sorted = [...habits].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const changes: HabitActiveChange[] = [];
  sorted.forEach((habit, index) => {
    const shouldBeActive = index < limit;
    if (habit.active !== shouldBeActive) {
      changes.push({ id: habit.id, active: shouldBeActive });
    }
  });
  return changes;
}

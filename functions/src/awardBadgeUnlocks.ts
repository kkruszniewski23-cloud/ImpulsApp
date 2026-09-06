import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db } from "./admin";
import { applyXpDelta } from "./domain/xp";
import { BADGE_XP_BONUS } from "./domain/badgeCatalog";

interface ClientBadge {
  id: string;
  unlockedAt?: string;
  [key: string]: unknown;
}

interface AwardBadgeUnlocksRequest {
  badges: ClientBadge[];
}

/**
 * App.tsx's "unified automatic badge monitoring" effect used to write
 * {xp, level, badges} straight to Firestore via updateDoc once
 * checkBadgeUnlocks (src/domain/badges.ts, pure but client-side) decided a
 * badge had newly unlocked. firestore.rules only type-checked xp/level, with
 * no upper bound, so removing them from the client-writable field list
 * (post-merge review finding #3) would otherwise have silently broken badge
 * XP bonuses entirely -- this Cloud Function is what that write now goes
 * through instead.
 *
 * Important, deliberate limitation: this does NOT re-verify *why* a badge
 * unlocked (that unlock-condition evaluation reads `history`/`feedPosts`,
 * which aren't tracked in a server-queryable form yet -- a bigger data-model
 * migration, tracked separately). What it DOES do is stop a client from
 * awarding itself an *arbitrary* amount of XP: only badge ids that exist in
 * BADGE_XP_BONUS (the real, fixed catalog) and are newly transitioning from
 * locked to unlocked in this call ever contribute XP, and the amount is
 * always this server's own fixed value for that badge, never whatever
 * xpBonus the client's own badge object claims. Worst case with this
 * limitation, a client can fraudulently claim it earned a real badge it
 * didn't qualify for -- a bounded, one-time-per-badge amount (a few hundred
 * to a few thousand XP, once each, 25 badges total) -- not the unlimited
 * self-XP-grant the previous direct write allowed.
 */
export const awardBadgeUnlocks = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const proposedBadges = (request.data as AwardBadgeUnlocksRequest)?.badges;
  if (!Array.isArray(proposedBadges)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowa lista odznak.");
  }

  const userRef = db.collection("users").doc(uid);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const userData = snap.data()!;
    const currentBadges: ClientBadge[] = userData.badges || [];
    const currentUnlockedIds = new Set(currentBadges.filter((b) => b.unlockedAt).map((b) => b.id));

    let extraXpEarned = 0;
    for (const badge of proposedBadges) {
      const isKnownBadge = typeof badge?.id === "string" && badge.id in BADGE_XP_BONUS;
      const isNewlyUnlocked = isKnownBadge && !!badge.unlockedAt && !currentUnlockedIds.has(badge.id);
      if (isNewlyUnlocked) {
        extraXpEarned += BADGE_XP_BONUS[badge.id];
      }
    }

    const xpUpdate = extraXpEarned > 0 ? applyXpDelta(userData, extraXpEarned, new Date()) : {};
    const update = {
      badges: proposedBadges,
      ...xpUpdate,
      updatedAt: new Date().toISOString(),
    };
    tx.update(userRef, update);
    return { ...update, extraXpEarned };
  });

  logger.info(`awardBadgeUnlocks: ${uid} awarded ${result.extraXpEarned} XP for badge unlocks.`);
  return result;
});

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

const MAX_PROPOSED_BADGES = 100; // generous headroom over the real ~25-badge catalog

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
 * Deliberate limitation, unchanged from before (post-merge review finding
 * #6 fixed a different problem): this does NOT re-verify *why* a badge
 * unlocked (that unlock-condition evaluation reads `history`/`feedPosts`,
 * which aren't tracked in a server-queryable form yet -- a bigger data-model
 * migration, tracked separately). What it DOES guarantee is that only badge
 * ids in BADGE_XP_BONUS (the real, fixed catalog) ever contribute XP, each
 * exactly once ever, at exactly this server's own fixed amount.
 *
 * audit (post-merge review finding #6): the "once ever" part used to be
 * checked against `userData.badges` -- the very array this function itself
 * overwrites wholesale with whatever the client proposed. Two ways to abuse
 * that: (1) send the same not-yet-unlocked id multiple times in one
 * `badges` array -- the old per-call unlocked-id set was computed once
 * before the loop, so every occurrence counted as "newly unlocked" and each
 * added its bonus again; (2) send a `badges` array that simply OMITS an
 * already-unlocked id -- since that array *was* the source of truth for
 * "already awarded", the next call could then re-claim the same badge's XP
 * again, repeatably. `xpAwardedBadgeIds` below is a separate, server-owned,
 * append-only ledger the client never sees or sends -- membership in it is
 * the only thing that ever decides "already awarded", so neither omitting
 * nor duplicating an id in the client's `badges` payload can replay a
 * reward. The `badges` array itself is still written for display purposes,
 * but reconstructed from the server's own existing entries plus only the
 * ids this call's ledger check actually approved -- an id the client
 * invents (not in BADGE_XP_BONUS) or an already-recorded unlock's
 * unlockedAt/cosmetic fields the client tries to alter are both dropped
 * rather than persisted.
 */
export const awardBadgeUnlocks = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const proposedBadges = (request.data as AwardBadgeUnlocksRequest)?.badges;
  if (!Array.isArray(proposedBadges)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowa lista odznak.");
  }
  if (proposedBadges.length > MAX_PROPOSED_BADGES) {
    throw new HttpsError("invalid-argument", "Zbyt wiele odznak w jednym żądaniu.");
  }

  const userRef = db.collection("users").doc(uid);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const userData = snap.data()!;
    const currentBadges: ClientBadge[] = userData.badges || [];
    const existingById = new Map(currentBadges.map((b) => [b.id, b]));
    const awardedIds: string[] = Array.isArray(userData.xpAwardedBadgeIds) ? userData.xpAwardedBadgeIds : [];
    const alreadyAwarded = new Set(awardedIds);

    // Dedupe by id within this single request (first occurrence wins) so a
    // repeated id in one payload can't count toward extraXpEarned more than
    // once -- membership in `alreadyAwarded` (checked once per unique id
    // below, then immediately added to a local copy) is what actually
    // prevents a repeat, this dedupe just avoids doing the same valid award
    // twice in one pass.
    const seenIds = new Set<string>();
    const nowIso = new Date().toISOString();
    let extraXpEarned = 0;
    const newlyAwardedIds: string[] = [];

    for (const badge of proposedBadges) {
      const id = typeof badge?.id === "string" ? badge.id : null;
      if (!id || seenIds.has(id) || !(id in BADGE_XP_BONUS)) continue;
      seenIds.add(id);
      if (alreadyAwarded.has(id)) continue; // real ledger check -- not the client's own badges array

      if (badge.unlockedAt) {
        extraXpEarned += BADGE_XP_BONUS[id];
        newlyAwardedIds.push(id);
        alreadyAwarded.add(id); // guards against the same id appearing again later in this same array
        // Server-forced unlockedAt (not the client's claimed timestamp) so a
        // fabricated past date can't be used to game any date-based display
        // (e.g. "earned this badge before anyone else"). Title/description/
        // tier/icon still come from the client -- no server copy of that
        // purely cosmetic catalog exists (see badgeCatalog.ts's own
        // comment), and none of it affects XP.
        existingById.set(id, { ...badge, id, unlockedAt: nowIso });
      } else if (!existingById.has(id)) {
        // A genuinely new, still-locked placeholder (e.g. a badge added to
        // the catalog after this account was created) -- cosmetic only,
        // carries no XP, accepted as-is like before.
        existingById.set(id, badge);
      }
      // An id already present in existingById that isn't a new unlock is
      // left untouched: the client's copy of an already-recorded entry
      // (cosmetic fields, or an attempt to alter unlockedAt) is ignored.
    }

    const finalBadges = Array.from(existingById.values());
    const xpUpdate = extraXpEarned > 0 ? applyXpDelta(userData, extraXpEarned, new Date()) : {};
    const update = {
      badges: finalBadges,
      xpAwardedBadgeIds: [...awardedIds, ...newlyAwardedIds],
      ...xpUpdate,
      updatedAt: nowIso,
    };
    tx.update(userRef, update);
    return { ...update, extraXpEarned };
  });

  logger.info(`awardBadgeUnlocks: ${uid} awarded ${result.extraXpEarned} XP for badge unlocks.`);
  return result;
});

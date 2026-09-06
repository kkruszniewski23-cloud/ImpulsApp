import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { FieldPath, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { db } from "./admin";

// audit finding #33: a single unpaginated `.get()` across the whole `users`
// collection pulled every account into one Firestore response and one JS
// array in memory -- mitigated today by `.select()` (only 4 small fields
// per doc) plus generous memory/timeoutSeconds, but the scaling ceiling
// (one Firestore query, one gRPC response, no way to make partial progress)
// remained. This still needs the FULL membership of every league group
// in memory before it can rank anyone (top-5 promotion / bottom-5 demotion
// requires comparing every member of a cohort), so pagination here can't
// reduce peak memory the way it does for read-only/independent-row
// workloads -- it only replaces one large, all-or-nothing query with many
// smaller ones, each individually far less likely to time out or fail.
const USERS_PAGE_SIZE = 1000;

// LeagueScreen.tsx's own explanatory copy already promises "System Lig to
// 30-osobowe cotygodniowe zmagania" -- this was never actually true before
// this fix (see TARGET_GROUP_SIZE's comment on distributeGroupSizes below).
const TARGET_GROUP_SIZE = 30;

const TIERS_IN_ORDER = ["BRONZE", "SILVER", "GOLD", "PLATINUM", "DIAMOND"];

function getPromotedTier(currentTier: string): string {
  const idx = TIERS_IN_ORDER.indexOf(currentTier);
  if (idx === -1) return "BRONZE";
  if (idx === TIERS_IN_ORDER.length - 1) return currentTier;
  return TIERS_IN_ORDER[idx + 1];
}

function getDemotedTier(currentTier: string): string {
  const idx = TIERS_IN_ORDER.indexOf(currentTier);
  if (idx === -1 || idx === 0) return "BRONZE";
  return TIERS_IN_ORDER[idx - 1];
}

interface LeagueMember {
  id: string;
  name: string;
  tier: string;
  weeklyXp: number;
}

interface RankedMember extends LeagueMember {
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
function classifyCohort(sortedMembers: LeagueMember[]): RankedMember[] {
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
function distributeGroupSizes(total: number): number[] {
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
 * Every Sunday 23:59 Europe/Warsaw: ranks each league cohort by weeklyXp,
 * promotes the top / demotes the bottom of each cohort (see
 * classifyCohort), and re-shards every tier's membership into fresh
 * ~30-person groups for the coming week (see distributeGroupSizes).
 *
 * Fixes three bugs found in the pre-migration version (functions/index.js)
 * plus one found in the first Cloud Functions migration of this file:
 * - no `timeZone` meant this ran in UTC, closing the week ~1-2h into Monday
 *   Warsaw time and clawing back XP earned in that window (audit G6).
 * - `batch` was never replaced with a fresh `db.batch()` after `commit()`,
 *   so any cohort large enough to need a second batch would throw
 *   "Cannot modify a WriteBatch that has been committed" and abort the run
 *   partway through, leaving some users reset and others not (audit D3).
 * - every promoted/demoted/unchanged member was always written back to
 *   `${tier}_group_1` -- literally the same single group id for the tier,
 *   forever. With no code anywhere that ever created a `_group_2`, every
 *   account eventually funneled into one of exactly 5 groups total (one
 *   per tier) for the entire app, each capable of growing to any size, at
 *   which point "top 5 / bottom 5" promotion only ever moved 5 people out
 *   of a cohort that could be arbitrarily large -- not the "30-person
 *   weekly cohort" LeagueScreen.tsx's own copy has always described.
 */
export const processWeeklyLeagues = onSchedule(
  // memory/timeoutSeconds give this real headroom over the 256MiB/60s
  // defaults: a full `users` collection scan at tens of thousands of
  // accounts can otherwise OOM or time out mid-run, silently leaving some
  // users reset and others not (audit D13).
  { schedule: "59 23 * * 0", timeZone: "Europe/Warsaw", memory: "1GiB", timeoutSeconds: 300 },
  async () => {
    logger.info("Weekly leagues process triggered at:", new Date().toISOString());

    try {
      // .select() projects only the 4 fields actually read below, instead
      // of pulling every field of every user document (avatarUrl, friends,
      // savedQuotes, badges, ... -- each capped per-field by firestore.rules
      // audit C15, but still sizeable in aggregate across the whole user
      // base) into memory just to discard them (audit D13).
      const groups: Record<string, LeagueMember[]> = {};
      const defaultGroup = "bronze_group_1";
      let totalUsers = 0;
      let lastDoc: QueryDocumentSnapshot | undefined;

      // Paginated by document id (stable, always-indexed cursor) instead of
      // one unbounded .get() -- see the comment on USERS_PAGE_SIZE above.
      for (;;) {
        let pageQuery = db
          .collection("users")
          .select("leagueGroupId", "name", "leagueTier", "weeklyXp")
          .orderBy(FieldPath.documentId())
          .limit(USERS_PAGE_SIZE);
        if (lastDoc) {
          pageQuery = pageQuery.startAfter(lastDoc);
        }
        const page = await pageQuery.get();
        if (page.empty) break;

        page.forEach((docSnap) => {
          const data = docSnap.data();
          const group = data.leagueGroupId || defaultGroup;
          if (!groups[group]) groups[group] = [];
          groups[group].push({
            id: docSnap.id,
            name: data.name || "Gracz",
            tier: data.leagueTier || "BRONZE",
            weeklyXp: data.weeklyXp || 0,
          });
        });
        totalUsers += page.size;
        lastDoc = page.docs[page.docs.length - 1];

        if (page.size < USERS_PAGE_SIZE) break;
      }

      if (totalUsers === 0) {
        logger.info("No registered users found.");
        return;
      }

      // Phase 1: rank each EXISTING cohort by weeklyXp and classify every
      // member's new tier (promoted/unchanged/demoted).
      const rankedByOldGroup: RankedMember[] = [];
      for (const groupId in groups) {
        const sortedMembers = groups[groupId].sort((a, b) => b.weeklyXp - a.weeklyXp);
        logger.info(`Ranked group ${groupId} with ${sortedMembers.length} members.`);
        rankedByOldGroup.push(...classifyCohort(sortedMembers));
      }

      // Phase 2: re-shard every tier's membership (pooled across however
      // many old groups fed into it) into fresh ~TARGET_GROUP_SIZE groups
      // for the coming week, ordered by weeklyXp so similar performers land
      // together rather than purely by registration order.
      const byNewTier: Record<string, RankedMember[]> = {};
      for (const member of rankedByOldGroup) {
        (byNewTier[member.newTier] ??= []).push(member);
      }

      let batch = db.batch();
      let writeCount = 0;

      for (const tier in byNewTier) {
        const tierMembers = byNewTier[tier].sort((a, b) => b.weeklyXp - a.weeklyXp);
        const groupSizes = distributeGroupSizes(tierMembers.length);
        const tierLower = tier.toLowerCase();
        let cursor = 0;

        for (let groupIndex = 0; groupIndex < groupSizes.length; groupIndex++) {
          const newGroupId = `${tierLower}_group_${groupIndex + 1}`;
          const chunk = tierMembers.slice(cursor, cursor + groupSizes[groupIndex]);
          cursor += groupSizes[groupIndex];
          logger.info(`Assigning ${chunk.length} members to ${newGroupId}.`);

          for (const member of chunk) {
            const userRef = db.collection("users").doc(member.id);
            batch.update(userRef, {
              leagueTier: member.newTier,
              leagueGroupId: newGroupId,
              weeklyXp: 0,
              lastLeagueResetAt: new Date().toISOString(),
            });
            writeCount++;

            const notificationId = `notif-league-${member.id}-${Date.now()}`;
            let notifTitle = "🏆 Koniec Sezonu Ligowego!";
            let notifBody = `Dobra robota! Utrzymałeś się w lidze: ${member.tier} zdobywając w sumie ${member.weeklyXp} XP.`;

            if (member.newTier !== member.tier) {
              const promoted = TIERS_IN_ORDER.indexOf(member.newTier) > TIERS_IN_ORDER.indexOf(member.tier);
              notifTitle = promoted ? "🎉 AWANS W LIDZE!" : "🔻 Spadek w lidze";
              notifBody = promoted
                ? `Gratulacje! Zająłeś miejsce w strefie awansu z ${member.weeklyXp} XP i awansowałeś do ligi: ${member.newTier}!`
                : `Niestety wylądowałeś w dolnej strefie spadkowej. W tym tygodniu rywalizujesz w lidze: ${member.newTier}. Walcz dalej!`;
            }

            batch.set(db.collection("notifications").doc(notificationId), {
              id: notificationId,
              recipientId: member.id,
              senderId: "system_league",
              title: notifTitle,
              content: notifBody,
              createdAt: new Date().toISOString(),
              read: false,
              type: "league_announcement",
            });
            writeCount++;

            if (writeCount >= 450) {
              await batch.commit();
              logger.info(`Committed batch of ${writeCount} writes.`);
              batch = db.batch();
              writeCount = 0;
            }
          }
        }
      }

      if (writeCount > 0) {
        await batch.commit();
        logger.info(`Committed remaining ${writeCount} writes.`);
      }

      logger.info("Weekly leagues processed and reset successfully.");
    } catch (err) {
      logger.error("Error executing scheduled leagues function:", err);
    }
  }
);

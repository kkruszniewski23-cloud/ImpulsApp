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

/**
 * Every Sunday 23:59 Europe/Warsaw: ranks each league cohort by weeklyXp,
 * promotes the top 5 / demotes the bottom 5, and resets weeklyXp.
 *
 * Fixes two bugs found in the pre-migration version (functions/index.js):
 * - no `timeZone` meant this ran in UTC, closing the week ~1-2h into Monday
 *   Warsaw time and clawing back XP earned in that window (audit G6).
 * - `batch` was never replaced with a fresh `db.batch()` after `commit()`,
 *   so any cohort large enough to need a second batch would throw
 *   "Cannot modify a WriteBatch that has been committed" and abort the run
 *   partway through, leaving some users reset and others not (audit D3).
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

      let batch = db.batch();
      let writeCount = 0;

      for (const groupId in groups) {
        const sortedMembers = groups[groupId].sort((a, b) => b.weeklyXp - a.weeklyXp);
        const groupSize = sortedMembers.length;
        logger.info(`Processing group ${groupId} with ${groupSize} members.`);

        for (let i = 0; i < groupSize; i++) {
          const member = sortedMembers[i];
          let newTier = member.tier;

          if (i < 5) {
            newTier = getPromotedTier(member.tier);
          } else if (i >= groupSize - 5 && groupSize > 5) {
            newTier = getDemotedTier(member.tier);
          }

          const newGroupId = `${newTier.toLowerCase()}_group_1`;
          const userRef = db.collection("users").doc(member.id);
          batch.update(userRef, {
            leagueTier: newTier,
            leagueGroupId: newGroupId,
            weeklyXp: 0,
            lastLeagueResetAt: new Date().toISOString(),
          });
          writeCount++;

          const notificationId = `notif-league-${member.id}-${Date.now()}`;
          let notifTitle = "🏆 Koniec Sezonu Ligowego!";
          let notifBody = `Dobra robota! Utrzymałeś się w lidze: ${member.tier} zdobywając w sumie ${member.weeklyXp} XP.`;

          if (newTier !== member.tier) {
            const promoted = TIERS_IN_ORDER.indexOf(newTier) > TIERS_IN_ORDER.indexOf(member.tier);
            notifTitle = promoted ? "🎉 AWANS W LIDZE!" : "🔻 Spadek w lidze";
            notifBody = promoted
              ? `Gratulacje! Zająłeś miejsce w TOP 5 z ${member.weeklyXp} XP i awansowałeś do ligi: ${newTier}!`
              : `Niestety wylądowałeś w dolnej strefie spadkowej. W tym tygodniu rywalizujesz w lidze: ${newTier}. Walcz dalej!`;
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

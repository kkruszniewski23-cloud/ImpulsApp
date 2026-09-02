import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { db } from "./admin";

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
  { schedule: "59 23 * * 0", timeZone: "Europe/Warsaw" },
  async () => {
    logger.info("Weekly leagues process triggered at:", new Date().toISOString());

    try {
      const usersSnapshot = await db.collection("users").get();
      if (usersSnapshot.empty) {
        logger.info("No registered users found.");
        return;
      }

      const groups: Record<string, LeagueMember[]> = {};
      const defaultGroup = "bronze_group_1";

      usersSnapshot.forEach((docSnap) => {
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

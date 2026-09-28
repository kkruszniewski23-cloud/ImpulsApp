import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { FieldPath, FieldValue, QueryDocumentSnapshot } from "firebase-admin/firestore";
import { db } from "./admin";
import { getWeekKey } from "./domain/xp";
import { classifyCohort, distributeGroupSizes, shouldResetWeeklyXp, LeagueMember, RankedMember, TIERS_IN_ORDER } from "./domain/leagues";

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
      // The week that's ending right now (this runs Sunday 23:59 Warsaw) --
      // the same key a user's own award transaction stamps into
      // lastXpUpdateWeek via applyXpDelta/applyPeriodRollover (domain/xp.ts)
      // whenever it touches weeklyXp during this week. Used below to detect
      // a user whose own transaction already rolled their weeklyXp over to
      // a later week before this function's write phase reached them
      // (independent review, 2026-09-07 -- see the race comment below).
      const endingWeekKey = getWeekKey();

      // MEDIUM fix (independent audit round 8): nothing stopped two full
      // RUNS of this function from overlapping -- e.g. a manual re-trigger
      // (Cloud Scheduler's own "Run now", or a redeploy replaying a retry)
      // while the real scheduled run for the same week was still mid-flight.
      // Unlike the per-user race the comment below already guards
      // (FieldValue.increment against a live award), two full runs each
      // read the SAME pre-reset weeklyXp independently and each decrement by
      // that same amount, driving it negative -- increment() only protects
      // against a concurrent AWARD, not a concurrent RESET of the same kind.
      // A `create()` on a doc keyed by the week being closed is atomic and
      // fails if a run for this exact week already claimed it, so a second
      // concurrent/duplicate invocation exits immediately instead of
      // double-processing.
      const lockRef = db.collection("league_runs").doc(endingWeekKey);
      try {
        await lockRef.create({ startedAt: new Date().toISOString(), status: "running" });
      } catch (lockErr) {
        logger.warn(
          `processWeeklyLeagues: a run for week ${endingWeekKey} already claimed the lock (in progress or already completed) -- skipping this concurrent/duplicate invocation.`,
          lockErr
        );
        return;
      }

      // MEDIUM fix (independent audit round 9, task #167): everything from
      // here to the "completed" write below used to live in the SAME try
      // block as the lock claim above, all caught by the single outer
      // catch that only logs and returns. That means any error partway
      // through processing (a failed batch commit, a transient Firestore
      // read error, an OOM near the 1GiB ceiling, ...) left the
      // league_runs/{endingWeekKey} doc permanently stuck at
      // status:"running" -- since the lock is claimed via create() (which
      // fails if a doc already exists, regardless of its status field),
      // this didn't just skip the failed run, it permanently blocked every
      // future invocation for that same week, including the manual retries
      // this file's own comments already anticipate ("Cloud Scheduler's
      // own manual trigger, or a redeploy replaying a retry") -- until an
      // operator noticed and deleted the stuck doc by hand in the Firestore
      // console. Wrapping just the processing phase in its own try/catch
      // and deleting the lock on failure restores retriability without
      // weakening the concurrency guard: a genuinely still-running
      // invocation never reaches this catch (it either finishes and writes
      // status:"completed", or the process is still live and holding the
      // lock), so releasing it here only ever un-blocks a run that has
      // actually stopped.
      //
      // This does NOT make a retry fully idempotent on its own -- a batch
      // that already committed before the failure keeps its effects. That
      // is safe by construction for the weeklyXp reset specifically
      // (FieldValue.increment(-member.weeklyXp) against a fresh read on
      // retry only ever removes what THAT read observed, so an
      // already-reset user's near-zero weeklyXp is decremented by ~0 --
      // see the increment() comment further below), but leagueTier/
      // leagueGroupId reassignment and the per-user league_announcement
      // notification are not re-run-safe against a partially-committed
      // prior attempt (a retry re-ranks from each user's already-updated
      // leagueGroupId and could send a second notification to an
      // already-processed user). That tradeoff -- a possible duplicate
      // notification/re-rank on a manual retry after a real failure,
      // instead of an unrecoverable stuck lock requiring manual Firestore
      // surgery -- is the intentional scope of this fix; full retry
      // idempotency for the ranking/notification phase is a separate,
      // larger change.
      try {
        const groups: Record<string, LeagueMember[]> = {};
        const defaultGroup = "bronze_group_1";
        let totalUsers = 0;
        let lastDoc: QueryDocumentSnapshot | undefined;

        // Paginated by document id (stable, always-indexed cursor) instead of
        // one unbounded .get() -- see the comment on USERS_PAGE_SIZE above.
        for (;;) {
          let pageQuery = db
            .collection("users")
            .select("leagueGroupId", "name", "leagueTier", "weeklyXp", "lastXpUpdateWeek", "isBanned")
            .orderBy(FieldPath.documentId())
            .limit(USERS_PAGE_SIZE);
          if (lastDoc) {
            pageQuery = pageQuery.startAfter(lastDoc);
          }
          const page = await pageQuery.get();
          if (page.empty) break;

          page.forEach((docSnap) => {
            const data = docSnap.data();
            // Audit round 18: banned accounts are hidden from every ranking
            // UI but used to still be ranked here -- taking promotion slots
            // from real players and receiving a weekly notification.
            if (data.isBanned === true) return;
            const group = data.leagueGroupId || defaultGroup;
            if (!groups[group]) groups[group] = [];
            groups[group].push({
              id: docSnap.id,
              name: data.name || "Gracz",
              tier: data.leagueTier || "BRONZE",
              // Audit round 19: a NaN/non-number weeklyXp made the sort
              // comparator below return NaN, scrambling the whole group.
              weeklyXp: typeof data.weeklyXp === "number" && Number.isFinite(data.weeklyXp) ? data.weeklyXp : 0,
              lastXpUpdateWeek: data.lastXpUpdateWeek || "",
            });
          });
          totalUsers += page.size;
          lastDoc = page.docs[page.docs.length - 1];

          if (page.size < USERS_PAGE_SIZE) break;
        }

        if (totalUsers === 0) {
          logger.info("No registered users found.");
          await lockRef.set({ completedAt: new Date().toISOString(), status: "completed" }, { merge: true });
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

        // Security/perf audit (2026-09-18): each full batch used to be
        // awaited individually before starting the next one -- at real
        // scale (tens of thousands of accounts, hundreds of batches) that
        // serializes the whole write phase behind one round-trip latency
        // per batch, which can blow the function's own timeoutSeconds
        // budget well before the total data volume would. Batches never
        // touch overlapping documents (each covers a disjoint slice of
        // users/notifications), so there's no correctness reason to
        // serialize them -- only commit throughput to be mindful of.
        // BATCH_CONCURRENCY caps how many commits are ever in flight at
        // once (a wave of BATCH_CONCURRENCY parallel round-trips, not an
        // unbounded fire-all-at-once), which keeps the parallelism gain
        // without risking a burst large enough to get throttled.
        const BATCH_CONCURRENCY = 10;
        let batch = db.batch();
        let writeCount = 0;
        const pendingCommits: Promise<unknown>[] = [];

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
              // Reading the whole `users` collection into memory (above) and
              // writing the reset back out (here) is not instantaneous --
              // paginating alone (audit finding #33) only reduced how much of
              // it happens in one Firestore round-trip, not how long the
              // whole run takes. A concurrent award (completeChallenge/
              // awardRewardXp/etc.) can land on any of these users between
              // their read above and their write here, and a plain
              // `weeklyXp: 0` would silently discard it -- worst case, a user
              // whose own transaction already rolled their weeklyXp over to
              // the NEW week (because this run was still mid-flight when
              // Monday 00:00 Warsaw passed) would have that fresh, genuinely
              // just-earned new-week XP overwritten back to 0 by this stale
              // read. FieldValue.increment(-member.weeklyXp) instead of a
              // hard `0` only ever removes exactly what THIS run itself
              // observed, so any XP awarded after that read (same-week or
              // into the new week) survives as the new week's opening
              // balance. The one gap this alone doesn't close -- a
              // same-user race landing between this doc's read above and
              // this write, where the OTHER writer already reset (not
              // added to) weeklyXp via its own applyPeriodRollover call --
              // is guarded separately via lastXpUpdateWeek below, since that
              // case could otherwise drive the increment negative.
              batch.update(userRef, {
                leagueTier: member.newTier,
                leagueGroupId: newGroupId,
                ...(shouldResetWeeklyXp(member, endingWeekKey) ? { weeklyXp: FieldValue.increment(-member.weeklyXp) } : {}),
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
                const committing = batch;
                const committedCount = writeCount;
                pendingCommits.push(
                  committing.commit().then(() => {
                    logger.info(`Committed batch of ${committedCount} writes.`);
                  })
                );
                if (pendingCommits.length >= BATCH_CONCURRENCY) {
                  await Promise.all(pendingCommits);
                  pendingCommits.length = 0;
                }
                batch = db.batch();
                writeCount = 0;
              }
            }
          }
        }

        if (writeCount > 0) {
          const committedCount = writeCount;
          pendingCommits.push(
            batch.commit().then(() => {
              logger.info(`Committed remaining ${committedCount} writes.`);
            })
          );
        }
        if (pendingCommits.length > 0) {
          await Promise.all(pendingCommits);
        }

        await lockRef.set({ completedAt: new Date().toISOString(), status: "completed" }, { merge: true });
        logger.info("Weekly leagues processed and reset successfully.");
      } catch (processingErr) {
        logger.error(
          `processWeeklyLeagues: run for week ${endingWeekKey} failed after claiming the lock -- releasing it so a manual retry isn't permanently blocked.`,
          processingErr
        );
        try {
          await lockRef.delete();
        } catch (releaseErr) {
          logger.error(
            `processWeeklyLeagues: also failed to release the lock for week ${endingWeekKey} -- a retry will stay blocked until league_runs/${endingWeekKey} is removed manually.`,
            releaseErr
          );
        }
      }
    } catch (err) {
      logger.error("Error executing scheduled leagues function:", err);
    }
  }
);

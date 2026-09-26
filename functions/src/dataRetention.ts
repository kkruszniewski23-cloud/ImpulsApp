import { onSchedule } from "firebase-functions/v2/scheduler";
import { logger } from "firebase-functions";
import { Timestamp, FieldPath, FieldValue } from "firebase-admin/firestore";
import { db } from "./admin";

/**
 * LOW fix (independent audit round 9, task #174): league_runs (one doc per
 * real calendar week processWeeklyLeagues claims a lock for -- see
 * leagues.ts) and users/{uid}/focusSessions (one doc per Pomodoro/Forest-
 * lock session -- see focusSessions.ts) both accumulate forever with
 * nothing ever deleting old entries. Neither is read anywhere once it's
 * served its original purpose: league_runs only ever matters as this
 * week's own concurrency lock/audit record (processWeeklyLeagues only ever
 * reads/writes the CURRENT week's doc, never a historical one), and a
 * completed/abandoned focusSessions doc only matters at the moment
 * endFocusSession credits its elapsed time to the user's currentChallenge
 * -- nothing else in the app reads a focusSessions doc again after that
 * (the only other reader is exportUserData.ts's full RODO export, which
 * these retention windows comfortably outlive). Pure housekeeping/cost
 * cleanup, not a correctness fix -- deleting either collection's old rows
 * changes nothing about any feature's behavior.
 */

// Several months of history -- comfortably longer than any plausible manual
// retry/debugging need for a stuck or failed weekly run (see leagues.ts's
// own lock-release fix, task #167).
const LEAGUE_RUNS_RETENTION_DAYS = 120;
// Comfortably longer than any normal RODO export request turnaround.
const FOCUS_SESSIONS_RETENTION_DAYS = 90;
// Security/perf audit (2026-09-18, round 13): notifications was excluded
// from this cleanup entirely despite being the fastest-growing collection --
// every reaction (awardReactionXp.ts) and every weekly league result
// (leagues.ts) writes one per recipient, with nothing else ever removing
// old rows (exportUserData.ts/deleteUserAccount.ts only ever query it, per-
// user, on RODO export/deletion). A read/react/like notification has no
// realistic value to a user weeks after the fact, and App.tsx's own
// notifications listener already caps itself at the most recent 200 --
// comfortably shorter than this window, so trimming older rows changes
// nothing about what's actually shown.
const NOTIFICATIONS_RETENTION_DAYS = 45;

const BATCH_LIMIT = 450;
const PAGE_SIZE = 500;
// Safety valve on total work per run, not a expected ceiling -- at PAGE_SIZE
// 500 this bounds a single run to 25,000 deletions even if a huge backlog
// exists (e.g. the very first run after this ships), leaving the rest for
// the next scheduled run rather than risking an unbounded-runtime function.
const MAX_PAGES_PER_RUN = 50;

async function deleteInBatches(refs: FirebaseFirestore.DocumentReference[]): Promise<void> {
  let batch = db.batch();
  let count = 0;
  for (const ref of refs) {
    batch.delete(ref);
    count++;
    if (count >= BATCH_LIMIT) {
      await batch.commit();
      batch = db.batch();
      count = 0;
    }
  }
  if (count > 0) {
    await batch.commit();
  }
}

async function deleteOldLeagueRuns(): Promise<number> {
  // league_runs doc ids are getWeekKey()'s own "YYYY-MM-DD" strings (see
  // leagues.ts) -- that fixed-width ISO date shape sorts lexicographically
  // in the same order as chronologically, so a documentId() range query
  // works without needing a separate stored timestamp field or index.
  const cutoffKey = new Date(Date.now() - LEAGUE_RUNS_RETENTION_DAYS * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  let totalDeleted = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const snap = await db
      .collection("league_runs")
      .where(FieldPath.documentId(), "<", cutoffKey)
      .limit(PAGE_SIZE)
      .get();
    if (snap.empty) break;
    await deleteInBatches(snap.docs.map((d) => d.ref));
    totalDeleted += snap.size;
    if (snap.size < PAGE_SIZE) break;
  }
  return totalDeleted;
}

async function deleteOldFocusSessions(): Promise<number> {
  const cutoff = Timestamp.fromMillis(Date.now() - FOCUS_SESSIONS_RETENTION_DAYS * 24 * 60 * 60 * 1000);

  let totalDeleted = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    // endedAt is only ever set once a session leaves "active" (completed or
    // abandoned -- see focusSessions.ts), so this inequality alone already
    // excludes every still-active session without needing a status filter
    // (and without needing a composite index -- a single inequality on one
    // field uses Firestore's automatic single-field index).
    const snap = await db
      .collectionGroup("focusSessions")
      .where("endedAt", "<", cutoff)
      .limit(PAGE_SIZE)
      .get();
    if (snap.empty) break;
    await deleteInBatches(snap.docs.map((d) => d.ref));
    totalDeleted += snap.size;
    if (snap.size < PAGE_SIZE) break;
  }
  return totalDeleted;
}

async function deleteOldNotifications(): Promise<number> {
  // createdAt is a plain ISO-8601 string (new Date().toISOString()) on every
  // writer (awardReactionXp.ts, leagues.ts, App.tsx's client-side comment/
  // friend-request notifications) -- lexicographic string comparison sorts
  // identically to chronological order for that fixed format, same
  // reasoning as deleteOldLeagueRuns' documentId() range query above.
  const cutoffIso = new Date(Date.now() - NOTIFICATIONS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  let totalDeleted = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const snap = await db
      .collection("notifications")
      .where("createdAt", "<", cutoffIso)
      .limit(PAGE_SIZE)
      .get();
    if (snap.empty) break;
    await deleteInBatches(snap.docs.map((d) => d.ref));
    totalDeleted += snap.size;
    if (snap.size < PAGE_SIZE) break;
  }
  return totalDeleted;
}

// Added alongside server.ts's OTP-storage fix (independent review,
// 2026-09-10): otp_verifications/{email} (one doc per in-flight email
// verification -- see server.ts's /api/send-code and /api/verify-code) is a
// NEW collection that accumulates a row for every abandoned registration/
// login attempt (a user who requests a code and never comes back). Unlike
// league_runs/focusSessions above, there's no reason to keep a grace window
// here: expiresAt (a plain epoch-ms number, not a Timestamp -- see
// otpDocRef() in server.ts) already marks the record as permanently unusable
// the moment it passes (verify-code itself deletes an expired doc on the
// next access, but nothing deletes one that's never accessed again), so
// anything past its own expiresAt is deleted outright, no separate
// retention constant needed.
// Also used for email_verifications/{email} (server.ts: short-lived "this
// address just passed OTP" records, same expiresAt shape).
async function deleteExpiredOtpVerifications(collection = "otp_verifications"): Promise<number> {
  const now = Date.now();

  let totalDeleted = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const snap = await db
      .collection(collection)
      .where("expiresAt", "<", now)
      .limit(PAGE_SIZE)
      .get();
    if (snap.empty) break;
    await deleteInBatches(snap.docs.map((d) => d.ref));
    totalDeleted += snap.size;
    if (snap.size < PAGE_SIZE) break;
  }
  return totalDeleted;
}

// Security/perf audit (2026-09-18): server.ts's send-code/verify-code/
// password-reset per-IP+per-email limiters moved from in-memory Maps (which
// leaked memory forever and didn't work across multiple server instances)
// to documents in this collection -- see SERVER_RATE_LIMIT_COLLECTION,
// checkFirestoreRateLimit()/checkFirestoreCooldown() in server.ts. Every
// window/cooldown those helpers enforce is 15 minutes or less, so a doc
// untouched for a full day is definitely done mattering; updatedAt is a
// plain epoch-ms number (Date.now()), not a Timestamp, matching how those
// helpers write it.
const SERVER_RATE_LIMITS_RETENTION_MS = 24 * 60 * 60 * 1000;

async function deleteExpiredServerRateLimits(): Promise<number> {
  const cutoff = Date.now() - SERVER_RATE_LIMITS_RETENTION_MS;

  let totalDeleted = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const snap = await db
      .collection("server_rate_limits")
      .where("updatedAt", "<", cutoff)
      .limit(PAGE_SIZE)
      .get();
    if (snap.empty) break;
    await deleteInBatches(snap.docs.map((d) => d.ref));
    totalDeleted += snap.size;
    if (snap.size < PAGE_SIZE) break;
  }
  return totalDeleted;
}

// Security/perf audit round 14 (task #239): deletions_feedback.userId was
// kept forever with no retention window at all -- unlike every other
// collection in this file, the doc itself has standing analytics/product
// value (see deleteUserAccount.ts's own "kept for retention purposes"
// comment on this exact collection) and must NOT be deleted, only have its
// one directly-identifying field (userId) scrubbed once it's old enough
// that nobody plausibly still needs it tied to an account -- same
// anonymize-in-place shape as deleteUserAccount.ts's own reports.
// reporterName scrub, not the wholesale-delete shape used elsewhere in this
// file. 180 days: comfortably longer than any realistic product-analytics
// review cadence for exit-survey data.
const DELETIONS_FEEDBACK_RETENTION_DAYS = 180;

async function anonymizeOldDeletionsFeedback(): Promise<number> {
  // createdAt is a plain ISO-8601 string (new Date().toISOString(), see
  // App.tsx's account-deletion exit survey write) -- same lexicographic-
  // sorts-as-chronological reasoning as deleteOldNotifications above.
  const cutoffIso = new Date(Date.now() - DELETIONS_FEEDBACK_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();

  let totalAnonymized = 0;
  for (let page = 0; page < MAX_PAGES_PER_RUN; page++) {
    const snap = await db
      .collection("deletions_feedback")
      .where("createdAt", "<", cutoffIso)
      .limit(PAGE_SIZE)
      .get();
    if (snap.empty) break;

    // Only docs that still carry userId need writing -- a prior run may
    // already have scrubbed some of this same page's older rows, and
    // skipping no-op updates keeps this cheap even though (unlike the
    // delete-based functions above) already-processed docs keep matching
    // the createdAt filter forever.
    const toScrub = snap.docs.filter((d) => d.data().userId !== undefined);
    if (toScrub.length > 0) {
      let batch = db.batch();
      let count = 0;
      for (const docSnap of toScrub) {
        batch.update(docSnap.ref, { userId: FieldValue.delete() });
        count++;
        if (count >= BATCH_LIMIT) {
          await batch.commit();
          batch = db.batch();
          count = 0;
        }
      }
      if (count > 0) {
        await batch.commit();
      }
      totalAnonymized += toScrub.length;
    }
    if (snap.size < PAGE_SIZE) break;
  }
  return totalAnonymized;
}

export const cleanupOldOperationalData = onSchedule(
  { schedule: "0 4 * * 0", timeZone: "Europe/Warsaw", memory: "512MiB", timeoutSeconds: 300 },
  async () => {
    logger.info("cleanupOldOperationalData: run triggered at:", new Date().toISOString());
    try {
      const leagueRunsDeleted = await deleteOldLeagueRuns();
      logger.info(`cleanupOldOperationalData: deleted ${leagueRunsDeleted} league_runs doc(s) older than ${LEAGUE_RUNS_RETENTION_DAYS} days.`);
    } catch (err) {
      logger.error("cleanupOldOperationalData: failed while cleaning up league_runs.", err);
    }

    try {
      const focusSessionsDeleted = await deleteOldFocusSessions();
      logger.info(`cleanupOldOperationalData: deleted ${focusSessionsDeleted} focusSessions doc(s) older than ${FOCUS_SESSIONS_RETENTION_DAYS} days.`);
    } catch (err) {
      logger.error("cleanupOldOperationalData: failed while cleaning up focusSessions.", err);
    }

    try {
      const notificationsDeleted = await deleteOldNotifications();
      logger.info(`cleanupOldOperationalData: deleted ${notificationsDeleted} notifications doc(s) older than ${NOTIFICATIONS_RETENTION_DAYS} days.`);
    } catch (err) {
      logger.error("cleanupOldOperationalData: failed while cleaning up notifications.", err);
    }

    try {
      const otpDeleted = await deleteExpiredOtpVerifications();
      logger.info(`cleanupOldOperationalData: deleted ${otpDeleted} expired otp_verifications doc(s).`);
    } catch (err) {
      logger.error("cleanupOldOperationalData: failed while cleaning up otp_verifications.", err);
    }

    try {
      const verifiedDeleted = await deleteExpiredOtpVerifications("email_verifications");
      logger.info(`cleanupOldOperationalData: deleted ${verifiedDeleted} expired email_verifications doc(s).`);
    } catch (err) {
      logger.error("cleanupOldOperationalData: failed while cleaning up email_verifications.", err);
    }

    try {
      const rateLimitsDeleted = await deleteExpiredServerRateLimits();
      logger.info(`cleanupOldOperationalData: deleted ${rateLimitsDeleted} expired server_rate_limits doc(s).`);
    } catch (err) {
      logger.error("cleanupOldOperationalData: failed while cleaning up server_rate_limits.", err);
    }

    try {
      const feedbackAnonymized = await anonymizeOldDeletionsFeedback();
      logger.info(`cleanupOldOperationalData: anonymized userId on ${feedbackAnonymized} deletions_feedback doc(s) older than ${DELETIONS_FEEDBACK_RETENTION_DAYS} days.`);
    } catch (err) {
      logger.error("cleanupOldOperationalData: failed while anonymizing deletions_feedback.", err);
    }
  }
);

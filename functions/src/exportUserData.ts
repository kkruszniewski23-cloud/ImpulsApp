import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as crypto from "crypto";
import type { QuerySnapshot, DocumentSnapshot } from "firebase-admin/firestore";
import { db, MAX_CALL_INSTANCES } from "./admin";

// Firestore Timestamp fields (e.g. rate_limits' serverTimestamp() writes)
// don't round-trip cleanly through an onCall response as-is -- convert them
// to ISO strings so the exported JSON is plain, portable data.
function serialize(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof (value as { toDate?: unknown })?.toDate === "function") {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (Array.isArray(value)) return value.map(serialize);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = serialize(v);
    }
    return out;
  }
  return value;
}

function mapDocs(snap: QuerySnapshot): Array<Record<string, unknown>> {
  return snap.docs.map((d) => ({ id: d.id, ...(serialize(d.data()) as Record<string, unknown>) }));
}

function mapDoc(snap: DocumentSnapshot): Record<string, unknown> | null {
  return snap.exists ? (serialize(snap.data()) as Record<string, unknown>) : null;
}

// Security/perf audit (2026-09-18, round 13): every query in this function
// used to run with no .limit() at all, unlike awardBadgeUnlocks.ts's own
// reads of these same unbounded-growth sources (history, posts). For a
// very old/highly-active account (years of daily completions, thousands of
// reactions/comments across the app) this function's combined result set
// could realistically approach or exceed this handler's memory budget,
// especially with no raised `memory` setting either (see the onCall config
// below). Capped at the same MAX_HISTORY_ENTRIES/MAX_OWN_POSTS
// awardBadgeUnlocks.ts already uses for the two sources shared with it,
// and comparably generous caps for the others that share the same
// unbounded-growth shape (one row added per notification/comment/reaction
// over the life of the account, never pruned by anything but the retention
// job in dataRetention.ts). Unlike a silent truncation, each capped section
// below reports whether it was actually cut off -- RODO Art. 20 is a right
// to receive the data, not a promise this export can hold literally
// everything for an account active long enough; a truncated flag at least
// tells the requester it happened instead of silently looking complete.
const MAX_HISTORY_ENTRIES = 3650;
const MAX_OWN_POSTS = 5000;
const MAX_NOTIFICATIONS = 5000;
const MAX_NOTIFICATION_LOGS = 5000;
const MAX_ELSEWHERE_POSTS = 2000;
const MAX_REACTED_POSTS = 5000;

function truncatedFlag(snap: QuerySnapshot, cap: number): boolean {
  return snap.size >= cap;
}

/**
 * Returns every piece of data Impuls holds about the calling user, in one
 * JSON document (audit E1 / RODO Art. 20 data portability). Always scoped
 * to request.auth.uid -- there's no parameter naming which user to export,
 * so this can only ever return the caller's own data.
 *
 * memory/timeoutSeconds raised (round 13), matching awardBadgeUnlocks.ts's
 * own reasoning: even capped, this reads from ~10 collections/subcollections
 * in parallel for accounts that legitimately have a lot of history.
 */
export const exportUserData = onCall({ memory: "512MiB", timeoutSeconds: 120, maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Musisz być zalogowany.");
  }

  // LOW fix (security/perf audit round 15): trial_starts/{sha256(email)}
  // (claimTrialStartDate.ts's durable anti-reset marker -- see that
  // function's own comment for why it's deliberately keyed by email hash,
  // not uid, and deliberately survives account deletion) was never included
  // here, the same "this export claims to cover every piece of data Impuls
  // holds about the caller, but doesn't" gap every other collection above
  // already got fixed for. Same key derivation as claimTrialStartDate.ts;
  // skipped (not an error) when the token carries no email, matching that
  // function's own fallback for the same rare case.
  const email = request.auth?.token?.email;
  const trialStartsEmailKey = typeof email === "string" && email.trim()
    ? crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex")
    : null;

  const [
    profileSnap,
    piiSnap,
    goalsSnap,
    reflectionsSnap,
    habitsSnap,
    postsSnap,
    dailyTasksSnap,
    dailyReviewsSnap,
    notificationLogsSnap,
    notificationsSnap,
    sentFriendRequestsSnap,
    receivedFriendRequestsSnap,
    duelsAsPlayer1Snap,
    duelsAsPlayer2Snap,
    focusSessionsSnap,
    historySnap,
    badgeProgressSnap,
    reactedPostsSnap,
    rateLimitsSnap,
    blockedUsersSnap,
    revenueCatEventsSnap,
    commentedElsewhereSnap,
    reactedElsewhereSnap,
    reportsFiledSnap,
    trialStartSnap,
    challengeIssuanceSnap,
  ] = await Promise.all([
    db.collection("users").doc(uid).get(),
    db.collection("users").doc(uid).collection("private").doc("pii").get(),
    db.collection("goals").where("userId", "==", uid).get(),
    db.collection("reflections").where("userId", "==", uid).get(),
    db.collection("habits").where("userId", "==", uid).get(),
    // Capped (round 13) -- see MAX_OWN_POSTS's own comment above. No
    // orderBy added alongside .limit(): this equality-only query already
    // runs today on just the automatic single-field index Firestore creates
    // for `authorId`, and pairing an orderBy on a different field would
    // need a composite index this project doesn't currently declare --
    // safer to accept an arbitrary (rather than most-recent) slice when
    // capped than to risk a runtime "missing index" failure in production.
    // Same tradeoff applies to every other capped query below.
    db.collection("posts").where("authorId", "==", uid).limit(MAX_OWN_POSTS).get(),
    db.collection("daily_tasks").where("user_id", "==", uid).get(),
    db.collection("dailyReviews").where("userId", "==", uid).get(),
    db.collection("notification_logs").where("user_id", "==", uid).limit(MAX_NOTIFICATION_LOGS).get(),
    // audit (post-merge review, finding #15): notifications/friend_requests
    // were missing entirely from this export despite deleteUserAccount
    // treating both as belonging to the user (it deletes them on account
    // removal) -- this function's own doc comment claims "every piece of
    // data Impuls holds about the calling user", which wasn't quite true.
    db.collection("notifications").where("recipientId", "==", uid).limit(MAX_NOTIFICATIONS).get(),
    db.collection("friend_requests").where("senderId", "==", uid).get(),
    db.collection("friend_requests").where("receiverId", "==", uid).get(),
    // audit finding #24: duels (contains proofUrl/proofText -- personal data
    // about task completion) and users/{uid}/focusSessions were both missing
    // from this export too, for the same reason as #15 above. Not capped:
    // bounded by tier limits elsewhere (concurrent-duel caps), never grows
    // the way history/posts/notifications do.
    db.collection("duels").where("player1Id", "==", uid).get(),
    db.collection("duels").where("player2Id", "==", uid).get(),
    db.collection("users").doc(uid).collection("focusSessions").get(),
    // audit (independent review, 5th audit round): same "this function's own
    // doc comment promises every piece of data, but doesn't include it" gap
    // as findings #15/#24 above, for the two subcollections the last two
    // rounds introduced -- history (completeChallenge.ts's per-completion
    // timestamps) and private/badgeProgress (awardReactionXp.ts's reaction
    // counters) were never added here. history capped at MAX_HISTORY_ENTRIES
    // (round 13), same cap awardBadgeUnlocks.ts already uses for this exact
    // subcollection.
    db.collection("users").doc(uid).collection("history").limit(MAX_HISTORY_ENTRIES).get(),
    db.collection("users").doc(uid).collection("private").doc("badgeProgress").get(),
    // audit (independent review, 6th audit round): reactedPosts (the
    // per-post marker docs awardReactionXp.ts writes to prevent farming --
    // see its own comment) and rate_limits/{uid} (this user's own rate-limit
    // timestamps/counters) are both deleted by deleteUserAccount.ts but were
    // still missing from this export, same gap as history/badgeProgress
    // before them. Capped at MAX_REACTED_POSTS (round 13) -- one marker doc
    // per distinct post ever reacted to, unbounded over an active account's
    // lifetime.
    db.collection("users").doc(uid).collection("private").doc("badgeProgress").collection("reactedPosts").limit(MAX_REACTED_POSTS).get(),
    db.collection("rate_limits").doc(uid).get(),
    // App Store release readiness review (independent audit round 7):
    // blocked_users (the user-blocking feature added last round) is
    // deleted by deleteUserAccount.ts on both sides (blockerId/blockedId)
    // but was missing here, same gap as every collection above it. Only
    // the caller's own OUTGOING blocks -- matches what firestore.rules'
    // `list` rule already lets the client itself read in bulk (scoped to
    // blockerId == auth.uid); who blocked the caller isn't otherwise
    // exposed to them today, so this export doesn't add a new way to see it.
    db.collection("blocked_users").where("blockerId", "==", uid).get(),
    // MEDIUM/RODO fix (independent audit round 8): revenuecat_processed_events
    // (revenueCatWebhook.ts's per-event dedup record, carrying this uid) is
    // deleted by deleteUserAccount.ts but was missing from this export, same
    // gap as every collection above it.
    db.collection("revenuecat_processed_events").where("uid", "==", uid).get(),
    // RODO fix (independent audit round 8): `posts` above only covers posts
    // this user themselves AUTHORED -- comments/reactions left on OTHER
    // users' posts were never included, despite being personal data about
    // this user (what they wrote, what they reacted to). commentAuthorIds/
    // reactorIds (see firestore.rules' isValidCommentAuthorIds and
    // awardReactionXp.ts) index which posts to even look at.
    // Capped at MAX_ELSEWHERE_POSTS (round 13) -- unbounded for a heavily
    // social account (potentially every public post the user ever commented
    // on or reacted to across the whole app, not just their own).
    db.collection("posts").where("commentAuthorIds", "array-contains", uid).limit(MAX_ELSEWHERE_POSTS).get(),
    db.collection("posts").where("reactorIds", "array-contains", uid).limit(MAX_ELSEWHERE_POSTS).get(),
    // Security/perf audit round 14 (HIGH): `reports` (App.tsx's
    // handleReportPost) was entirely missing from this export despite
    // deleteUserAccount.ts now scrubbing it -- same "own data this export
    // claims to cover but doesn't" gap as findings #15/#24 before it. Only
    // the caller's own OUTGOING reports (reportedBy == uid, the field the
    // create rule itself binds to request.auth.uid), deliberately NOT
    // reports FILED AGAINST this user's own posts (authorOfPostId == uid):
    // exposing who reported you and why is a reporter-safety/anti-
    // retaliation concern this export must not create a new channel for --
    // mirrors the exact same choice already made for blockedUsers above
    // (only the caller's own outgoing blocks, never who blocked them). Not
    // capped: rate-limited to one per 5s at creation, the same order of
    // magnitude as friend_requests/blocked_users above, neither of which is
    // capped either.
    db.collection("reports").where("reportedBy", "==", uid).get(),
    trialStartsEmailKey ? db.collection("trial_starts").doc(trialStartsEmailKey).get() : Promise.resolve(null),
    // Audit round 16: server.ts's record of the challenges issued to this user.
    db.collection("challenge_issuance").doc(uid).get(),
  ]);

  // A duel the user's on either side of should appear once, not duplicated
  // if somehow both fields matched (can't happen via createDuel, which
  // rejects challenging yourself, but this export shouldn't rely on that).
  const duelsById = new Map<string, Record<string, unknown>>();
  for (const d of mapDocs(duelsAsPlayer1Snap)) duelsById.set(d.id as string, d);
  for (const d of mapDocs(duelsAsPlayer2Snap)) duelsById.set(d.id as string, d);

  // Own posts already appear in `posts` above -- exclude them here to avoid
  // duplicating the same comment/reaction data under two different keys.
  // Only this user's OWN comment entries (not the whole post/other people's
  // comments) are surfaced, matching this export's scope everywhere else:
  // the caller's own data, not a copy of someone else's document.
  const commentsOnOtherPosts = commentedElsewhereSnap.docs
    .filter((d) => d.data().authorId !== uid)
    .flatMap((d) => {
      const comments = Array.isArray(d.data().comments) ? d.data().comments : [];
      return comments
        .filter((c: Record<string, unknown>) => c?.authorId === uid)
        .map((c: Record<string, unknown>) => ({ postId: d.id, ...(serialize(c) as Record<string, unknown>) }));
    });

  const reactionsOnOtherPosts = reactedElsewhereSnap.docs
    .filter((d) => d.data().authorId !== uid)
    .flatMap((d) => {
      const reactions: Record<string, unknown> = d.data().reactions || {};
      return Object.keys(reactions)
        .filter((type) => Array.isArray(reactions[type]) && (reactions[type] as string[]).includes(uid))
        .map((reactionType) => ({ postId: d.id, reactionType }));
    });

  // Security/perf audit (2026-09-18, round 13): tells the requester which
  // sections actually hit their cap above, rather than silently looking
  // like a complete export -- see the caps' own comment for why a cap
  // exists here at all. Omitted entirely (not just empty) when nothing was
  // actually truncated, so the common case's JSON stays uncluttered.
  const truncated: Record<string, true> = {};
  if (truncatedFlag(postsSnap, MAX_OWN_POSTS)) truncated.posts = true;
  if (truncatedFlag(notificationLogsSnap, MAX_NOTIFICATION_LOGS)) truncated.notificationLogs = true;
  if (truncatedFlag(notificationsSnap, MAX_NOTIFICATIONS)) truncated.notifications = true;
  if (truncatedFlag(historySnap, MAX_HISTORY_ENTRIES)) truncated.history = true;
  if (truncatedFlag(reactedPostsSnap, MAX_REACTED_POSTS)) truncated.reactedPosts = true;
  if (truncatedFlag(commentedElsewhereSnap, MAX_ELSEWHERE_POSTS)) truncated.commentsOnOtherPosts = true;
  if (truncatedFlag(reactedElsewhereSnap, MAX_ELSEWHERE_POSTS)) truncated.reactionsOnOtherPosts = true;

  return {
    exportedAt: new Date().toISOString(),
    ...(Object.keys(truncated).length > 0 ? { truncated } : {}),
    profile: profileSnap.exists ? { id: profileSnap.id, ...(mapDoc(profileSnap) as Record<string, unknown>) } : null,
    private: mapDoc(piiSnap),
    goals: mapDocs(goalsSnap),
    reflections: mapDocs(reflectionsSnap),
    habits: mapDocs(habitsSnap),
    posts: mapDocs(postsSnap),
    dailyTasks: mapDocs(dailyTasksSnap),
    dailyReviews: mapDocs(dailyReviewsSnap),
    notificationLogs: mapDocs(notificationLogsSnap),
    notifications: mapDocs(notificationsSnap),
    friendRequestsSent: mapDocs(sentFriendRequestsSnap),
    friendRequestsReceived: mapDocs(receivedFriendRequestsSnap),
    duels: Array.from(duelsById.values()),
    focusSessions: mapDocs(focusSessionsSnap),
    history: mapDocs(historySnap),
    badgeProgress: mapDoc(badgeProgressSnap),
    reactedPosts: mapDocs(reactedPostsSnap),
    rateLimits: mapDoc(rateLimitsSnap),
    blockedUsers: mapDocs(blockedUsersSnap),
    revenueCatProcessedEvents: mapDocs(revenueCatEventsSnap),
    commentsOnOtherPosts,
    reactionsOnOtherPosts,
    reportsFiled: mapDocs(reportsFiledSnap),
    trialStart: trialStartSnap ? mapDoc(trialStartSnap) : null,
    challengeIssuance: mapDoc(challengeIssuanceSnap),
  };
});

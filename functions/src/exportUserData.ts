import { onCall, HttpsError } from "firebase-functions/v2/https";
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

/**
 * Returns every piece of data Impuls holds about the calling user, in one
 * JSON document (audit E1 / RODO Art. 20 data portability). Always scoped
 * to request.auth.uid -- there's no parameter naming which user to export,
 * so this can only ever return the caller's own data.
 */
export const exportUserData = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Musisz być zalogowany.");
  }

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
  ] = await Promise.all([
    db.collection("users").doc(uid).get(),
    db.collection("users").doc(uid).collection("private").doc("pii").get(),
    db.collection("goals").where("userId", "==", uid).get(),
    db.collection("reflections").where("userId", "==", uid).get(),
    db.collection("habits").where("userId", "==", uid).get(),
    db.collection("posts").where("authorId", "==", uid).get(),
    db.collection("daily_tasks").where("user_id", "==", uid).get(),
    db.collection("dailyReviews").where("userId", "==", uid).get(),
    db.collection("notification_logs").where("user_id", "==", uid).get(),
    // audit (post-merge review, finding #15): notifications/friend_requests
    // were missing entirely from this export despite deleteUserAccount
    // treating both as belonging to the user (it deletes them on account
    // removal) -- this function's own doc comment claims "every piece of
    // data Impuls holds about the calling user", which wasn't quite true.
    db.collection("notifications").where("recipientId", "==", uid).get(),
    db.collection("friend_requests").where("senderId", "==", uid).get(),
    db.collection("friend_requests").where("receiverId", "==", uid).get(),
    // audit finding #24: duels (contains proofUrl/proofText -- personal data
    // about task completion) and users/{uid}/focusSessions were both missing
    // from this export too, for the same reason as #15 above.
    db.collection("duels").where("player1Id", "==", uid).get(),
    db.collection("duels").where("player2Id", "==", uid).get(),
    db.collection("users").doc(uid).collection("focusSessions").get(),
    // audit (independent review, 5th audit round): same "this function's own
    // doc comment promises every piece of data, but doesn't include it" gap
    // as findings #15/#24 above, for the two subcollections the last two
    // rounds introduced -- history (completeChallenge.ts's per-completion
    // timestamps) and private/badgeProgress (awardReactionXp.ts's reaction
    // counters) were never added here.
    db.collection("users").doc(uid).collection("history").get(),
    db.collection("users").doc(uid).collection("private").doc("badgeProgress").get(),
    // audit (independent review, 6th audit round): reactedPosts (the
    // per-post marker docs awardReactionXp.ts writes to prevent farming --
    // see its own comment) and rate_limits/{uid} (this user's own rate-limit
    // timestamps/counters) are both deleted by deleteUserAccount.ts but were
    // still missing from this export, same gap as history/badgeProgress
    // before them.
    db.collection("users").doc(uid).collection("private").doc("badgeProgress").collection("reactedPosts").get(),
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
    db.collection("posts").where("commentAuthorIds", "array-contains", uid).get(),
    db.collection("posts").where("reactorIds", "array-contains", uid).get(),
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

  return {
    exportedAt: new Date().toISOString(),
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
  };
});

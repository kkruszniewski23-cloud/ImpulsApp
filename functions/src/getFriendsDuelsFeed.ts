import { onCall, HttpsError } from "firebase-functions/v2/https";
import { db, MAX_CALL_INSTANCES } from "./admin";

const FEED_LIMIT = 50;
const FIRESTORE_IN_CHUNK_SIZE = 30;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Replaces DuelsScreen.tsx's old `friendsQuery` (orderBy("updatedAt","desc"),
 * limit(50), no player filter at all) -- despite its "Pojedynki Twoich
 * Znajomych" label, that query was never actually scoped to friends; it
 * returned the 50 most recently updated duels across the ENTIRE app,
 * including strangers' stakes, physical-stake text, and progress
 * (independent review, 2026-09-07).
 *
 * A real fix can't be a client-side Firestore query: firestore.rules can
 * only allow a `list` request when it can prove every possible result
 * satisfies the rule directly from the query's own where() clauses (see
 * this file's sibling comment on the duels `list` rule) -- "is one of the
 * caller's real friends a participant" isn't a fact the query can encode,
 * since friendship lives in a separate collection (friend_requests) the
 * duels rule has no way to join against for a multi-document list. This
 * runs the equivalent join server-side under the Admin SDK instead, the
 * same escape hatch this codebase already uses whenever a read is
 * legitimate but not expressible as a provably-scoped client query
 * (checkNicknameAvailable, exportUserData).
 *
 * Trade-off: this feed is now fetch-on-demand (one callable invocation),
 * not realtime via onSnapshot like the "my duels" list above it stays.
 * Acceptable for a secondary "what are people I know up to" feed section;
 * the primary active/completed duel lists remain fully realtime.
 */
export const getFriendsDuelsFeed = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  // Mirrors recomputeFriendState in App.tsx: a friendship is any
  // friend_requests doc with status=="accepted" where the caller is either
  // party, in either direction. Two participant-scoped queries (provably
  // allowed by firestore.rules too, not just here) instead of one
  // unfiltered scan.
  // App Store release readiness review (independent audit round 7): this
  // server-composed feed had no block-awareness at all, unlike the
  // client's own equivalent filtering for posts/comments (Community.tsx).
  // Both directions matter -- a duel involving someone the caller blocked,
  // or someone who blocked the caller, shouldn't surface here even if the
  // other participant is a genuine mutual friend.
  const [sentSnap, receivedSnap, blockedByMeSnap, blockedMeSnap] = await Promise.all([
    db.collection("friend_requests").where("senderId", "==", uid).where("status", "==", "accepted").get(),
    db.collection("friend_requests").where("receiverId", "==", uid).where("status", "==", "accepted").get(),
    db.collection("blocked_users").where("blockerId", "==", uid).get(),
    db.collection("blocked_users").where("blockedId", "==", uid).get(),
  ]);

  const friendUids = new Set<string>();
  sentSnap.forEach((doc) => {
    const receiverId = doc.data().receiverId;
    if (typeof receiverId === "string") friendUids.add(receiverId);
  });
  receivedSnap.forEach((doc) => {
    const senderId = doc.data().senderId;
    if (typeof senderId === "string") friendUids.add(senderId);
  });

  const blockedUids = new Set<string>();
  blockedByMeSnap.forEach((doc) => {
    const blockedId = doc.data().blockedId;
    if (typeof blockedId === "string") blockedUids.add(blockedId);
  });
  blockedMeSnap.forEach((doc) => {
    const blockerId = doc.data().blockerId;
    if (typeof blockerId === "string") blockedUids.add(blockerId);
  });

  if (friendUids.size === 0) {
    return { duels: [] };
  }

  // Security/perf audit round 14 (task #242): neither of these two queries
  // had a limit() at all -- for a friend with a long duel history (years of
  // completed/cancelled/disputed duels, not just the handful still active),
  // each one read that friend's ENTIRE duels-as-player1/player2 history
  // every single call, even though only the FEED_LIMIT=50 most-recently-
  // updated duels across the whole merged result are ever returned. Cost
  // scaled with total historical duel count per friend chunk, not with the
  // fixed output size. orderBy("updatedAt","desc").limit(FEED_LIMIT) caps
  // each query at exactly the number of candidates that could possibly
  // matter for the final top-FEED_LIMIT slice below -- updatedAt is set by
  // every writer of a duels doc (createDuel/resolveDuelAction/
  // submitDuelDay, the only writers -- firestore.rules' `allow create: if
  // false` makes any other path impossible), so this never silently drops
  // a duel for lacking the field. Needs the composite indexes added to
  // firestore.indexes.json alongside this change.
  const chunks = chunk(Array.from(friendUids), FIRESTORE_IN_CHUNK_SIZE);
  const resultsByChunk = await Promise.all(
    chunks.map((ids) =>
      Promise.all([
        db.collection("duels").where("player1Id", "in", ids).orderBy("updatedAt", "desc").limit(FEED_LIMIT).get(),
        db.collection("duels").where("player2Id", "in", ids).orderBy("updatedAt", "desc").limit(FEED_LIMIT).get(),
      ])
    )
  );

  // HIGH fix (independent audit round 8): this used to spread the entire
  // raw duel document (`{ id: doc.id, ...data }`) into the response --
  // including player1DailyLogs/player2DailyLogs, which carry proofUrl/
  // proofText/rejectReason. firestore.rules' own `duels/{duelId}` `get`/
  // `list` rule comment explicitly says direct client access was locked
  // down to participants+admin BECAUSE it exposes "stakes, physicalStakes,
  // proof photos/text, both players' daily logs" -- this Admin-SDK feed
  // bypasses that rule entirely and was leaking exactly those fields to
  // any FRIEND of either participant, not just the two participants
  // themselves. DuelsScreen.tsx's friends-feed card only ever reads the
  // fields listed below (names/avatars, title/category, stakes, status,
  // progress percentages, winner name) -- daily logs/proof were never
  // actually used by this feed, only accidentally exposed by it.
  function toFeedProjection(id: string, data: FirebaseFirestore.DocumentData) {
    return {
      id,
      player1Id: data.player1Id,
      player1Name: data.player1Name,
      player1Nickname: data.player1Nickname,
      player1Avatar: data.player1Avatar,
      player2Id: data.player2Id,
      player2Name: data.player2Name,
      player2Nickname: data.player2Nickname,
      player2Avatar: data.player2Avatar,
      challengeTitle: data.challengeTitle,
      category: data.category,
      xpPool: data.xpPool,
      player1XpBet: data.player1XpBet,
      player2XpBet: data.player2XpBet,
      physicalStakes: data.physicalStakes,
      status: data.status,
      player1Progress: data.player1Progress,
      player2Progress: data.player2Progress,
      winnerName: data.winnerName,
      updatedAt: data.updatedAt,
      createdAt: data.createdAt,
    };
  }

  const byId = new Map<string, ReturnType<typeof toFeedProjection>>();
  for (const [player1Snap, player2Snap] of resultsByChunk) {
    for (const doc of [...player1Snap.docs, ...player2Snap.docs]) {
      // A duel between two of the caller's own friends would otherwise be
      // counted from both the player1Id and the player2Id "in" query --
      // dedup by doc id. Also exclude duels the caller is themselves a
      // participant in: those already appear in the "my duels" list above,
      // matching the old client-side filter's intent.
      const data = doc.data();
      if (data.player1Id === uid || data.player2Id === uid) continue;
      if (blockedUids.has(data.player1Id) || blockedUids.has(data.player2Id)) continue;
      byId.set(doc.id, toFeedProjection(doc.id, data));
    }
  }

  const duels = Array.from(byId.values()).sort((a, b) => {
    const dateA = (a.updatedAt as string | undefined) || (a.createdAt as string | undefined) || "";
    const dateB = (b.updatedAt as string | undefined) || (b.createdAt as string | undefined) || "";
    return dateB.localeCompare(dateA);
  });

  return { duels: duels.slice(0, FEED_LIMIT) };
});

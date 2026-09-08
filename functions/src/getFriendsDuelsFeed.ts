import { onCall, HttpsError } from "firebase-functions/v2/https";
import { db } from "./admin";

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
export const getFriendsDuelsFeed = onCall(async (request) => {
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

  const chunks = chunk(Array.from(friendUids), FIRESTORE_IN_CHUNK_SIZE);
  const resultsByChunk = await Promise.all(
    chunks.map((ids) =>
      Promise.all([
        db.collection("duels").where("player1Id", "in", ids).get(),
        db.collection("duels").where("player2Id", "in", ids).get(),
      ])
    )
  );

  const byId = new Map<string, FirebaseFirestore.DocumentData>();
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
      byId.set(doc.id, { id: doc.id, ...data });
    }
  }

  const duels = Array.from(byId.values()).sort((a, b) => {
    const dateA = (a.updatedAt as string | undefined) || (a.createdAt as string | undefined) || "";
    const dateB = (b.updatedAt as string | undefined) || (b.createdAt as string | undefined) || "";
    return dateB.localeCompare(dateA);
  });

  return { duels: duels.slice(0, FEED_LIMIT) };
});

import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { FieldValue } from "firebase-admin/firestore";
import { db } from "./admin";
import { applyXpDelta } from "./domain/xp";

const XP_VALUES: Record<string, number> = { like: 1, great: 2, how: 3, exaggeration: 5 };

interface AwardReactionXpRequest {
  postId: string;
  reactionType: "like" | "great" | "how" | "exaggeration";
}

/**
 * Replaces the client-side reactions/XP batch write in App.tsx's
 * handleReactToPost. That write let the reacting user directly `increment()`
 * ANY other user's xp/monthlyXp/weeklyXp by an arbitrary client-chosen
 * amount (firestore.rules used to have a standing clause allowing any
 * signed-in user to touch another user's ['xp','level'] for exactly this
 * feature -- audit B8/F3). Here the XP-per-reaction-type table is a server
 * constant, not something the caller supplies, and the payout goes through
 * applyXpDelta so the remainder/level-up rollover is handled correctly
 * (the old code used a raw `increment()` on `xp`, which never rolled a
 * level up from reactions alone).
 */
export const awardReactionXp = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const data = request.data as AwardReactionXpRequest;
  const postId = data?.postId;
  const reactionType = data?.reactionType;
  if (!postId || !(reactionType in XP_VALUES)) {
    throw new HttpsError("invalid-argument", "Nieprawidłowe dane reakcji.");
  }

  const postRef = db.collection("posts").doc(postId);
  const reactorRef = db.collection("users").doc(uid);
  // audit (independent review, 4th audit round): awardBadgeUnlocks used to
  // have no server-side signal at all for "reactions given" (g_hojny_darczynca,
  // d_serce_spolecznosci) or "distinct authors reacted to" (s_lodolamacz) --
  // it only had the client's own claim that the condition was met, which any
  // caller could fabricate. This doc, off the public users/{uid} document
  // (kept out of it entirely -- audit C15 already flagged the transfer cost
  // every list/get of that widely-shared doc pays for its size) and outside
  // any firestore.rules match block (denied to clients by the top-level
  // deny-by-default), is where that real signal now lives.
  const badgeProgressRef = db.collection("users").doc(uid).collection("private").doc("badgeProgress");

  const result = await db.runTransaction(async (tx) => {
    const [postSnap, reactorSnap, badgeProgressSnap] = await Promise.all([
      tx.get(postRef),
      tx.get(reactorRef),
      tx.get(badgeProgressRef),
    ]);
    if (!postSnap.exists) throw new HttpsError("not-found", "Nie znaleziono wpisu.");
    const post = postSnap.data()!;
    const reactor = reactorSnap.data() || {};
    const badgeProgress = badgeProgressSnap.data() || {};
    const everReactedPostIds: string[] = Array.isArray(badgeProgress.everReactedPostIds) ? badgeProgress.everReactedPostIds : [];

    // audit (independent review, 2026-09-07): "already reacted" used to be
    // keyed on `reactor.nickname`/`name` -- a mutable, non-unique field a
    // user can freely change via a client update. That let the same person
    // re-earn XP for the "same" reaction by changing their nickname between
    // reactions, and caused two users who both fell back to the default
    // "uzytkownik" string to collide (the second one's reaction silently
    // erased the first's and could apply a negative xpChange to an author
    // who did nothing wrong). `uid` is stable and unique per account, so it
    // closes both holes. `activeNick` is kept only for the notification's
    // display text below, never for identity/dedup.
    const activeNick = String(reactor.nickname || reactor.name || "uzytkownik").trim().toLowerCase();

    const rawReactions = post.reactions || {};
    const newReactions: Record<string, string[]> = {};
    for (const key of Object.keys(rawReactions)) {
      newReactions[key] = Array.isArray(rawReactions[key]) ? rawReactions[key] : [];
    }
    if (!newReactions[reactionType]) newReactions[reactionType] = [];

    const hasReacted = newReactions[reactionType].includes(uid);
    let previousReactionType: string | null = null;
    for (const type of Object.keys(newReactions)) {
      if (type !== reactionType && newReactions[type].includes(uid)) {
        previousReactionType = type;
      }
    }

    if (hasReacted) {
      newReactions[reactionType] = newReactions[reactionType].filter((n) => n !== uid);
    } else {
      newReactions[reactionType] = [...newReactions[reactionType].filter((n) => n !== uid), uid];
      if (previousReactionType) {
        newReactions[previousReactionType] = newReactions[previousReactionType].filter((n) => n !== uid);
      }
    }

    const likes = Object.values(newReactions).reduce((acc, arr) => acc + arr.length, 0);

    let xpChange = 0;
    if (hasReacted) {
      xpChange = -XP_VALUES[reactionType];
    } else {
      xpChange = XP_VALUES[reactionType];
      if (previousReactionType) xpChange -= XP_VALUES[previousReactionType];
    }

    const authorId: string | undefined = post.authorId;
    const shouldAwardAuthor = !!authorId && authorId !== uid && xpChange !== 0;
    const authorRef = shouldAwardAuthor ? db.collection("users").doc(authorId!) : null;
    const authorSnap = authorRef ? await tx.get(authorRef) : null;

    tx.update(postRef, { reactions: newReactions, likes });

    // `!hasReacted` here means "was NOT reacted before this call, so this
    // call is adding one" (see the toggle branch above). Gated on
    // everReactedPostIds so re-reacting to a post after having un-reacted
    // from it -- or switching reaction type on a post already reacted to --
    // never counts again: without that gate, toggling one reaction on/off
    // repeatedly against a single post would let a client farm
    // reactionsGivenCount/reactedAuthorIds arbitrarily, defeating the whole
    // point of using them as a badge-unlock signal.
    if (!hasReacted && authorId && authorId !== uid && !everReactedPostIds.includes(postId)) {
      tx.set(
        badgeProgressRef,
        {
          reactionsGivenCount: FieldValue.increment(1),
          reactedAuthorIds: FieldValue.arrayUnion(authorId),
          everReactedPostIds: FieldValue.arrayUnion(postId),
        },
        { merge: true }
      );
    }

    if (authorRef && authorSnap?.exists) {
      tx.update(authorRef, applyXpDelta(authorSnap.data()!, xpChange, new Date()));

      if (!hasReacted) {
        const notifRef = db.collection("notifications").doc();
        const labelMap: Record<string, string> = {
          like: "Polubienie (❤️)",
          great: "Świetnie! (🔥)",
          how: "Ale jak? (🤔)",
          exaggeration: "Przesada (🤯)",
        };
        const content = String(post.content || "");
        tx.set(notifRef, {
          recipientId: authorId,
          senderId: uid,
          senderName: activeNick,
          type: "like",
          postId,
          postContentSnippet: content.length > 40 ? content.substring(0, 40) + "..." : content,
          read: false,
          createdAt: new Date().toISOString(),
          commentText: `Reakcja: ${labelMap[reactionType] || reactionType} (${xpChange > 0 ? "+" : ""}${xpChange} XP)`,
        });
      }
    }

    return { hasReacted: !hasReacted, likes, xpChange: shouldAwardAuthor ? xpChange : 0 };
  });

  logger.info(`awardReactionXp: ${uid} reacted ${reactionType} to post ${postId}.`);
  return result;
});

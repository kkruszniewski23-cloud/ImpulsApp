import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { FieldValue } from "firebase-admin/firestore";
import { db, MAX_CALL_INSTANCES } from "./admin";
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
export const awardReactionXp = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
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
  // audit (independent review, 5th audit round): "has this reactor ever
  // reacted to this post before" used to be a single ever-growing array
  // field (everReactedPostIds) on badgeProgressRef itself -- for a highly
  // engaged multi-year user that could realistically approach Firestore's
  // 1MiB document-size ceiling, and since it shares a transaction with the
  // reaction write itself, hitting that ceiling would start failing
  // awardReactionXp outright (breaking the ability to react to posts at
  // all, not just badge tracking). A tiny marker doc per distinct post,
  // in its own subcollection, carries no such ceiling -- existence alone is
  // all this check needs.
  const reactedPostMarkerRef = badgeProgressRef.collection("reactedPosts").doc(postId);
  // reactedAuthorIds only ever needs to prove ">= 5 distinct authors" for
  // s_lodolamacz -- capped well above that so it can never approach any
  // meaningful size, without needing its own subcollection.
  const MAX_TRACKED_REACTED_AUTHORS = 200;

  const result = await db.runTransaction(async (tx) => {
    const [postSnap, reactorSnap, badgeProgressSnap, reactedPostMarkerSnap] = await Promise.all([
      tx.get(postRef),
      tx.get(reactorRef),
      tx.get(badgeProgressRef),
      tx.get(reactedPostMarkerRef),
    ]);
    if (!postSnap.exists) throw new HttpsError("not-found", "Nie znaleziono wpisu.");
    const post = postSnap.data()!;
    const reactor = reactorSnap.data() || {};
    const badgeProgress = badgeProgressSnap.data() || {};
    const alreadyReactedToThisPostBefore = reactedPostMarkerSnap.exists;
    const reactedAuthorIds: string[] = Array.isArray(badgeProgress.reactedAuthorIds) ? badgeProgress.reactedAuthorIds : [];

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

    // Independent audit round 8: this Admin-SDK call bypasses
    // firestore.rules' own visibility check (the `get`/`list` rules gate
    // reads to public/author/audience-member, but nothing here re-checked
    // that before allowing a reaction) -- a caller with a cached postId
    // from before being removed from a "friends"-tier post's audience (or
    // before it was toggled private) could still react to, and thereby
    // award XP + a notification to, a post they can no longer legitimately
    // see. Gated on `!hasReacted` for the same reason as the block check
    // below: withdrawing an existing reaction is never new contact.
    const audience: string[] = Array.isArray(post.audience) ? post.audience : [];
    const canSeePost = post.visibility === "public" || authorId === uid || audience.includes(uid);
    if (!hasReacted && !canSeePost) {
      throw new HttpsError("permission-denied", "Nie możesz zareagować na ten wpis.");
    }

    // App Store release readiness review (independent audit round 7): this
    // Admin-SDK call bypasses firestore.rules' own isBlocked() check (only
    // wired into the client-facing comment-append/friend_requests/
    // notifications create rules), so without this, a blocked user could
    // still react to -- and thereby award XP and send a notification to --
    // the blocker's post, or vice versa. Gated on `!hasReacted` (this call
    // is adding a new reaction, not removing an existing one) so a user who
    // reacted before a block can still withdraw that reaction afterwards --
    // only NEW contact is what blocking is meant to stop.
    if (!hasReacted && authorId && authorId !== uid) {
      const [blockSnapA, blockSnapB] = await Promise.all([
        tx.get(db.collection("blocked_users").doc(`block_${uid}_${authorId}`)),
        tx.get(db.collection("blocked_users").doc(`block_${authorId}_${uid}`)),
      ]);
      if (blockSnapA.exists || blockSnapB.exists) {
        throw new HttpsError("permission-denied", "Nie możesz zareagować na ten wpis.");
      }
    }

    const shouldAwardAuthor = !!authorId && authorId !== uid && xpChange !== 0;
    const authorRef = shouldAwardAuthor ? db.collection("users").doc(authorId!) : null;
    const authorSnap = authorRef ? await tx.get(authorRef) : null;

    // RODO fix (independent audit round 8): reactorIds tracks every uid
    // CURRENTLY present in any reaction-type array on this post, so
    // deleteUserAccount.ts/exportUserData.ts can find (and scrub, or
    // export) this user's own reactions left on someone ELSE's post --
    // previously only posts the user themselves AUTHORED were covered by
    // either flow. Recomputed fresh from newReactions on every call (not an
    // ever-growing arrayUnion) so it stays an accurate reflection of who
    // currently has an active reaction, self-correcting whenever one is
    // withdrawn by the toggle-off branch above.
    const reactorIds = Array.from(new Set(Object.values(newReactions).flat()));

    tx.update(postRef, { reactions: newReactions, likes, reactorIds });

    // `!hasReacted` here means "was NOT reacted before this call, so this
    // call is adding one" (see the toggle branch above). Gated on the
    // reactedPosts marker doc so re-reacting to a post after having
    // un-reacted from it -- or switching reaction type on a post already
    // reacted to -- never counts again: without that gate, toggling one
    // reaction on/off repeatedly against a single post would let a client
    // farm reactionsGivenCount/reactedAuthorIds arbitrarily, defeating the
    // whole point of using them as a badge-unlock signal.
    if (!hasReacted && authorId && authorId !== uid && !alreadyReactedToThisPostBefore) {
      tx.set(reactedPostMarkerRef, { reactedAt: new Date().toISOString() });
      tx.set(
        badgeProgressRef,
        {
          reactionsGivenCount: FieldValue.increment(1),
          ...(reactedAuthorIds.length < MAX_TRACKED_REACTED_AUTHORS
            ? { reactedAuthorIds: FieldValue.arrayUnion(authorId) }
            : {}),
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

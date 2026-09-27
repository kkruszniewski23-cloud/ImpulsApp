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

  // Decision after audit round 16: reactions move XP to another account, so
  // throwaway accounts with unverified emails must not be able to farm it.
  if (request.auth?.token?.email_verified !== true) {
    throw new HttpsError("failed-precondition", "Potwierdź swój adres e-mail, aby reagować na wpisy.");
  }

  const data = request.data as AwardReactionXpRequest;
  const postId = data?.postId;
  const reactionType = data?.reactionType;
  // Audit round 18: `in` also matched inherited keys ("toString",
  // "constructor"), which crashed further down with an internal error.
  if (
    typeof postId !== "string" ||
    !postId ||
    typeof reactionType !== "string" ||
    !Object.prototype.hasOwnProperty.call(XP_VALUES, reactionType)
  ) {
    throw new HttpsError("invalid-argument", "Nieprawidłowe dane reakcji.");
  }

  // Security/perf audit round 14 (task #241): unlike completeChallenge.ts's
  // daily completion cap or duelActions.ts's createDuel cooldown, this
  // callable had no rate limit of any kind -- call frequency itself was
  // unbounded. The reactedPosts marker further down already stops badge-
  // progress farming, but nothing stopped a scripted client from toggling
  // one reaction on/off against a single post as fast as the network
  // allows: every ADD half of that cycle sends the post's author a fresh
  // notification (see the notification step below), so an unrate-limited
  // loop is a direct notification-spam vector against whoever authored a
  // post the caller can see -- independent of any XP/badge gain, which
  // nets to zero over a full toggle cycle. A short sliding window (not a
  // once-a-day cap) is used here since reacting is a much higher-frequency,
  // completely normal action than completing a challenge -- this only
  // needs to catch a tight automated loop, not bound a whole day's browsing.
  // Uses the same rate_limits/{uid} doc every other per-caller limiter in
  // this codebase writes to; new field names here need no firestore.rules
  // change since that match block's update rule validates only the diff of
  // CHANGED keys (round-8 fix), not the full resulting document -- an
  // Admin-SDK-only field a client write never touches simply never enters
  // that write's diff.
  const MAX_REACTIONS_PER_WINDOW = 30;
  const REACTION_WINDOW_MS = 60 * 1000;
  const reactionLimitRef = db.collection("rate_limits").doc(uid);
  await db.runTransaction(async (tx) => {
    const limitSnap = await tx.get(reactionLimitRef);
    const limitData = limitSnap.data() || {};
    const now = Date.now();
    const windowStart = limitData.reactionWindowStartedAt;
    const sameWindow = typeof windowStart === "number" && now - windowStart < REACTION_WINDOW_MS;
    const countInWindow = sameWindow ? (limitData.reactionWindowCount || 0) : 0;
    if (countInWindow >= MAX_REACTIONS_PER_WINDOW) {
      throw new HttpsError("resource-exhausted", "Zbyt wiele reakcji w krótkim czasie. Spróbuj ponownie za chwilę.");
    }
    tx.set(
      reactionLimitRef,
      { reactionWindowStartedAt: sameWindow ? windowStart : now, reactionWindowCount: countInWindow + 1 },
      { merge: true }
    );
  });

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

  // Perf/architecture fix (security/perf audit, deferred item #1): the post
  // document is the one genuinely hot document in this flow -- an
  // arbitrarily popular post can get many concurrent reactions from
  // different users, all contending for this exact doc inside a
  // transaction. Everything below used to live in that SAME transaction:
  // the reactor's own nickname, the author's XP balance (a SEPARATE
  // document that can itself be hot if the author is popular), badge
  // bookkeeping, and the notification. That meant every retry Firestore
  // forced due to post contention also re-read/re-wrote all of those
  // unrelated documents, and a conflict on the AUTHOR's doc alone could
  // make the whole reaction fail even though the reactor did nothing wrong.
  // The transaction below is now pared down to the minimum that actually
  // needs to be atomic with the post write: reading+recomputing the post's
  // reaction fields, and the blocked_users check (cheap, keyed per
  // blocker/blockee pair, essentially never contended -- but it must
  // complete before the write commits, so it stays inside). Everything
  // else that doesn't need read-modify-write consistency WITH the post
  // write happens afterwards, decoupled, and is best-effort: a failure
  // there is logged, never surfaced to the reactor, since the reaction
  // itself has already committed by that point.
  const [reactionResult, reactorSnap] = await Promise.all([
    db.runTransaction(async (tx) => {
      const postSnap = await tx.get(postRef);
      if (!postSnap.exists) throw new HttpsError("not-found", "Nie znaleziono wpisu.");
      const post = postSnap.data()!;

      const rawReactions = post.reactions || {};
      const newReactions: Record<string, string[]> = {};
      for (const key of Object.keys(rawReactions)) {
        newReactions[key] = Array.isArray(rawReactions[key]) ? rawReactions[key] : [];
      }
      if (!newReactions[reactionType]) newReactions[reactionType] = [];

      // audit (independent review, 2026-09-07): dedup/toggle is keyed on the
      // stable, unique `uid` (never a mutable nickname -- see the historical
      // note this comment used to carry, still true, just no longer local to
      // this function since `activeNick` moved out to the notification step).
      const wasAlreadyReacted = newReactions[reactionType].includes(uid);
      let previousReactionType: string | null = null;
      for (const type of Object.keys(newReactions)) {
        if (type !== reactionType && newReactions[type].includes(uid)) {
          previousReactionType = type;
        }
      }

      if (wasAlreadyReacted) {
        newReactions[reactionType] = newReactions[reactionType].filter((n) => n !== uid);
      } else {
        newReactions[reactionType] = [...newReactions[reactionType].filter((n) => n !== uid), uid];
        if (previousReactionType) {
          newReactions[previousReactionType] = newReactions[previousReactionType].filter((n) => n !== uid);
        }
      }

      const likes = Object.values(newReactions).reduce((acc, arr) => acc + arr.length, 0);

      let xpChange = 0;
      if (wasAlreadyReacted) {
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
      // see. Gated on "adding a reaction" for the same reason as the block
      // check below: withdrawing an existing reaction is never new contact.
      const audience: string[] = Array.isArray(post.audience) ? post.audience : [];
      const canSeePost = post.visibility === "public" || authorId === uid || audience.includes(uid);
      if (!wasAlreadyReacted && !canSeePost) {
        throw new HttpsError("permission-denied", "Nie możesz zareagować na ten wpis.");
      }

      // App Store release readiness review (independent audit round 7): this
      // Admin-SDK call bypasses firestore.rules' own isBlocked() check (only
      // wired into the client-facing comment-append/friend_requests/
      // notifications create rules), so without this, a blocked user could
      // still react to -- and thereby award XP and send a notification to --
      // the blocker's post, or vice versa. Gated on "adding a reaction" (not
      // removing one) so a user who reacted before a block can still
      // withdraw that reaction afterwards -- only NEW contact is what
      // blocking is meant to stop. These two docs are keyed per
      // (blocker,blockee) pair, so unlike postRef they're never a
      // contention risk -- they stay in this transaction purely because the
      // check has to happen before the write commits, not for perf reasons.
      if (!wasAlreadyReacted && authorId && authorId !== uid) {
        const [blockSnapA, blockSnapB] = await Promise.all([
          tx.get(db.collection("blocked_users").doc(`block_${uid}_${authorId}`)),
          tx.get(db.collection("blocked_users").doc(`block_${authorId}_${uid}`)),
        ]);
        if (blockSnapA.exists || blockSnapB.exists) {
          throw new HttpsError("permission-denied", "Nie możesz zareagować na ten wpis.");
        }
      }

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

      return {
        hasReacted: !wasAlreadyReacted,
        likes,
        xpChange,
        authorId,
        postContent: String(post.content || ""),
      };
    }),
    reactorRef.get(),
  ]);

  const { hasReacted, likes, xpChange, authorId, postContent } = reactionResult;
  const isNewReaction = hasReacted; // final state true == this call just added a reaction (see toggle logic above)
  const shouldAwardAuthor = !!authorId && authorId !== uid && xpChange !== 0;

  // From here on, the reaction itself has already committed -- every step
  // below is best-effort and must never turn into a failure the reactor
  // sees, so each is caught and logged independently instead of letting one
  // failure take the others (or the whole call) down with it.
  let authorDocExists = false;
  if (shouldAwardAuthor && authorId) {
    const authorRef = db.collection("users").doc(authorId);
    try {
      authorDocExists = await db.runTransaction(async (tx) => {
        const authorSnap = await tx.get(authorRef);
        if (!authorSnap.exists) return false;
        tx.update(authorRef, applyXpDelta(authorSnap.data()!, xpChange, new Date()));
        return true;
      });
    } catch (err) {
      logger.error(`awardReactionXp: failed to award ${xpChange} XP to author ${authorId} for post ${postId}.`, err);
    }
  }

  // `isNewReaction` here means "this call just added a reaction" (see the
  // toggle logic above). Gated on the reactedPosts marker doc, re-checked
  // fresh inside this small transaction, so re-reacting to a post after
  // having un-reacted from it -- or switching reaction type on a post
  // already reacted to -- never counts again: without that gate, toggling
  // one reaction on/off repeatedly against a single post would let a client
  // farm reactionsGivenCount/reactedAuthorIds arbitrarily, defeating the
  // whole point of using them as a badge-unlock signal. reactedPostMarkerRef/
  // badgeProgressRef are keyed per reactor, not per post, so unlike postRef
  // they're not a contention risk -- this is split out purely to keep them
  // off the hot post document's transaction.
  if (isNewReaction && authorId && authorId !== uid) {
    try {
      await db.runTransaction(async (tx) => {
        const [markerSnap, badgeProgressSnap] = await Promise.all([tx.get(reactedPostMarkerRef), tx.get(badgeProgressRef)]);
        if (markerSnap.exists) return;
        const badgeProgress = badgeProgressSnap.data() || {};
        const reactedAuthorIds: string[] = Array.isArray(badgeProgress.reactedAuthorIds) ? badgeProgress.reactedAuthorIds : [];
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
      });
    } catch (err) {
      logger.error(`awardReactionXp: failed to record badge progress for ${uid} reacting to post ${postId}.`, err);
    }
  }

  if (isNewReaction && authorDocExists && authorId) {
    try {
      const reactor = reactorSnap.data() || {};
      const activeNick = String(reactor.nickname || reactor.name || "uzytkownik").trim().toLowerCase();
      const labelMap: Record<string, string> = {
        like: "Polubienie (❤️)",
        great: "Świetnie! (🔥)",
        how: "Ale jak? (🤔)",
        exaggeration: "Przesada (🤯)",
      };
      await db.collection("notifications").doc().set({
        recipientId: authorId,
        senderId: uid,
        senderName: activeNick,
        type: "like",
        postId,
        postContentSnippet: postContent.length > 40 ? postContent.substring(0, 40) + "..." : postContent,
        read: false,
        createdAt: new Date().toISOString(),
        commentText: `Reakcja: ${labelMap[reactionType] || reactionType} (${xpChange > 0 ? "+" : ""}${xpChange} XP)`,
      });
    } catch (err) {
      logger.error(`awardReactionXp: failed to create notification for author ${authorId} (post ${postId}).`, err);
    }
  }

  logger.info(`awardReactionXp: ${uid} reacted ${reactionType} to post ${postId}.`);
  return { hasReacted, likes, xpChange: shouldAwardAuthor ? xpChange : 0 };
});

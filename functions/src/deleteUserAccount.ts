import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { FieldValue } from "firebase-admin/firestore";
import type { Query } from "firebase-admin/firestore";
import { db, authAdmin, storageBucket, MAX_CALL_INSTANCES } from "./admin";
import { applyXpDelta } from "./domain/xp";

const BATCH_LIMIT = 450;
const ACTIVE_DUEL_STATUSES = new Set(["pending", "active", "pending_ultimatum", "disputed"]);

/**
 * audit (independent review, 2026-09-07): deleting a user's account while
 * they had an active/pending duel left the OTHER participant permanently
 * stuck -- no one can ever authenticate as the deleted party again to
 * approve/reject a submission or accept/decline an ultimatum, and every
 * payout path in duelActions.ts (submitDuelDay, surrender,
 * adminResolveDuel) reads BOTH participants' user docs via getUserOrThrow,
 * so once one no longer exists the whole transaction throws "not-found" --
 * including for actions the survivor tries to take on their own. Resolve
 * every such duel now, while both docs still exist: refund the survivor
 * whatever XP they genuinely have at risk and close the duel out.
 *
 * Queries by a single equality field only (no composite index needed,
 * mirrors deleteQuery's own single-field scans below) and filters status in
 * memory -- this runs once per account deletion, not on a hot path.
 */
async function resolveDuelsForDeletedUser(uid: string): Promise<void> {
  const [asP1, asP2] = await Promise.all([
    db.collection("duels").where("player1Id", "==", uid).get(),
    db.collection("duels").where("player2Id", "==", uid).get(),
  ]);
  const duelRefs = [...asP1.docs, ...asP2.docs]
    .filter((d) => ACTIVE_DUEL_STATUSES.has(d.data().status))
    .map((d) => d.ref);

  for (const duelRef of duelRefs) {
    await db.runTransaction(async (tx) => {
      const duelSnap = await tx.get(duelRef);
      if (!duelSnap.exists) return; // deleted/resolved concurrently
      const duel = duelSnap.data()!;
      if (!ACTIVE_DUEL_STATUSES.has(duel.status)) return; // already finalized since the query above

      const isP1 = duel.player1Id === uid;
      const survivorId: string | undefined = isP1 ? duel.player2Id : duel.player1Id;
      const nowIso = new Date().toISOString();

      if (!survivorId) {
        tx.update(duelRef, { status: "completed", winnerId: "cancelled", winnerName: "Anulowano (konto usunięte)", updatedAt: nowIso });
        return;
      }

      // Give the survivor back their OWN bet -- not the deleted user's,
      // which is moot since that account is gone regardless. A still-
      // "pending" (never accepted) invite is the one exception: only
      // player1's bet was actually debited at creation time (accept_invite
      // is what debits player2), so if the deleted user was player1,
      // player2 never paid anything and gets nothing back here.
      let refund = isP1 ? (duel.player2XpBet || 0) : (duel.player1XpBet || 0);
      if (duel.status === "pending" && isP1) {
        refund = 0;
      }
      // An unmatched raise the survivor themselves proposed was already
      // debited from them and never folded into either XpBet above --
      // same treatment as resolveDuelAction's surrender/adminResolveDuel.
      if (duel.status === "pending_ultimatum" && duel.lastActionBy === survivorId) {
        refund += duel.proposedAddedXp || 0;
      }

      if (refund > 0) {
        const survivorRef = db.collection("users").doc(survivorId);
        const survivorSnap = await tx.get(survivorRef);
        if (survivorSnap.exists) {
          tx.update(survivorRef, applyXpDelta(survivorSnap.data()!, refund, new Date()));
        }
      }
      tx.update(duelRef, {
        status: "completed",
        winnerId: "cancelled",
        winnerName: "Anulowano (drugi gracz usunął konto)",
        updatedAt: nowIso,
      });
    });
  }
}

/**
 * RODO fix (independent audit round 8): posts.comments/reactions the
 * deleted user left on OTHER users' posts used to survive account deletion
 * entirely -- this function (and exportUserData.ts) only ever handled posts
 * the user themselves AUTHORED (deleted wholesale below). commentAuthorIds/
 * reactorIds (see firestore.rules' isValidCommentAuthorIds and
 * awardReactionXp.ts) index which posts to even look at, since Firestore
 * can't query "does this array-of-maps field contain authorId==X" or
 * "does this map-of-arrays field have X in any value array" directly.
 * Posts this user themselves authored are skipped here -- they're deleted
 * wholesale by the authorId query below, and touching them here first would
 * race with that delete.
 */
async function scrubCommentsAndReactionsForDeletedUser(uid: string): Promise<void> {
  const [commentedSnap, reactedSnap] = await Promise.all([
    db.collection("posts").where("commentAuthorIds", "array-contains", uid).get(),
    db.collection("posts").where("reactorIds", "array-contains", uid).get(),
  ]);

  const postRefsToScrub = [
    ...new Map<string, FirebaseFirestore.DocumentReference>(
      [...commentedSnap.docs, ...reactedSnap.docs]
        .filter((doc) => doc.data().authorId !== uid)
        .map((doc) => [doc.id, doc.ref])
    ).values(),
  ];

  async function scrubOnePost(ref: FirebaseFirestore.DocumentReference): Promise<void> {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return; // deleted concurrently
      const data = snap.data()!;
      const update: Record<string, unknown> = {};

      const oldComments: Array<{ authorId?: string }> = Array.isArray(data.comments) ? data.comments : [];
      const keptComments = oldComments.filter((c) => c?.authorId !== uid);
      if (keptComments.length !== oldComments.length) {
        update.comments = keptComments;
        update.commentsCount = FieldValue.increment(keptComments.length - oldComments.length);
        update.commentAuthorIds = FieldValue.arrayRemove(uid);
      }

      const oldReactions: Record<string, string[]> = data.reactions || {};
      if (Object.values(oldReactions).some((arr) => Array.isArray(arr) && arr.includes(uid))) {
        const newReactions: Record<string, string[]> = {};
        for (const key of Object.keys(oldReactions)) {
          newReactions[key] = (Array.isArray(oldReactions[key]) ? oldReactions[key] : []).filter((id) => id !== uid);
        }
        update.reactions = newReactions;
        update.likes = Object.values(newReactions).reduce((acc, arr) => acc + arr.length, 0);
        update.reactorIds = FieldValue.arrayRemove(uid);
      }

      if (Object.keys(update).length > 0) {
        tx.update(ref, update as FirebaseFirestore.UpdateData<FirebaseFirestore.DocumentData>);
      }
    });
  }

  // Security/perf audit round 14 (HIGH): this used to be one sequentially-
  // awaited transaction per matching post -- for a heavily social account
  // (the exact scale exportUserData.ts's own MAX_ELSEWHERE_POSTS=2000 cap
  // anticipates for this same query pair), that's potentially thousands of
  // ~50-150ms round trips end to end, a real contributor to this function
  // timing out mid-cleanup. Chunked with bounded concurrency, mirroring
  // streakReminders.ts's own SEND_CONCURRENCY pattern -- but Promise.all,
  // not Promise.allSettled: unlike a best-effort push notification, a failed
  // scrub here MUST still abort the whole account deletion (this function's
  // own doc comment: "if anything fails, the account simply isn't deleted
  // yet, never a state where Auth says gone but Firestore still has data").
  // Deliberately NOT capping the underlying commentAuthorIds/reactorIds
  // queries themselves the way exportUserData.ts caps its read-only export
  // of the same two collections -- a truncated EXPORT is an honest, flagged
  // partial view of data that's still fully present to re-export later; a
  // truncated DELETE would silently leave this user's comments/reactions on
  // posts past the cap forever after the caller believes their account (and
  // everything tied to it) is gone, an actual RODO Art. 17 regression rather
  // than a UX compromise. Raising this function's own timeoutSeconds/memory
  // below, together with this chunked concurrency, is the safe way to buy
  // headroom without trading away completeness.
  const SCRUB_CONCURRENCY = 50;
  for (let start = 0; start < postRefsToScrub.length; start += SCRUB_CONCURRENCY) {
    const chunk = postRefsToScrub.slice(start, start + SCRUB_CONCURRENCY);
    await Promise.all(chunk.map(scrubOnePost));
  }
}

/**
 * Security/perf audit round 14 (HIGH, RODO Art. 17): `reports` (App.tsx's
 * handleReportPost) was entirely untouched by account deletion -- a deleted
 * user's own filed reports kept their real reporterName (a plaintext display
 * name) forever, admin-readable, with no owner.
 *
 * Deliberately does NOT delete the report docs themselves, nor touch
 * reportedBy/reporterId -- mirrors deletions_feedback's own already-
 * documented choice ("kept for retention purposes") rather than
 * friend_requests' wholesale delete: unlike a friend request, a report is
 * ongoing moderation evidence about POTENTIALLY A DIFFERENT, still-active
 * account (authorOfPostId), and erasing it outright would remove that
 * evidence. reportedBy/reporterId are left as the now-orphaned uid (dead
 * the instant authAdmin.deleteUser(uid) runs later in this same flow, and
 * Firebase Auth never reissues a deleted uid) -- the same "harmless
 * dangling reference" shape deletions_feedback.userId already has (tracked
 * separately as its own follow-up). Only reporterName -- the one field here
 * that's unambiguously a real person's identifying display name -- is
 * scrubbed. AdminPanel.tsx already renders `d.reporterName || "Anonim"`,
 * so this needs no client-side change.
 */
async function scrubReportsFiledByDeletedUser(uid: string): Promise<void> {
  const snapshot = await db.collection("reports").where("reportedBy", "==", uid).get();
  let batch = db.batch();
  let count = 0;
  for (const doc of snapshot.docs) {
    batch.update(doc.ref, { reporterName: "Użytkownik usunięty" });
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

/**
 * Security/perf audit round 14 (LOW, RODO Art. 17, task #246): matches the
 * scope decision documented where this is called from below -- notifications
 * this user SENT (senderId == uid, e.g. a like/comment/friend-request
 * notification delivered to someone else) were left completely untouched by
 * account deletion, same gap as reports had before scrubReportsFiledByDeletedUser
 * above. Deliberately does NOT delete these notification docs: they belong
 * to the RECIPIENT's own inbox/history, a different (often still-active)
 * account, and erasing them would take away that person's own notification
 * history over something they didn't do. senderId is left as the now-
 * orphaned uid (same harmless dangling-reference reasoning as reports.
 * reportedBy above -- Firebase Auth never reissues a deleted uid). Only
 * senderName -- the one field here that's unambiguously a real person's
 * plaintext display name -- is scrubbed; App.tsx renders `notif.senderName`
 * directly with no fallback needed, so this needs no client-side change.
 */
async function scrubNotificationsSentByDeletedUser(uid: string): Promise<void> {
  const snapshot = await db.collection("notifications").where("senderId", "==", uid).get();
  let batch = db.batch();
  let count = 0;
  for (const doc of snapshot.docs) {
    batch.update(doc.ref, { senderName: "Użytkownik usunięty" });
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

async function deleteQuery(query: Query): Promise<void> {
  const snapshot = await query.get();
  let batch = db.batch();
  let count = 0;
  for (const doc of snapshot.docs) {
    batch.delete(doc.ref);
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

/**
 * Deletes everything belonging to the calling user -- Firestore documents
 * across every collection that references them, their Storage folder, and
 * finally their Firebase Auth account -- as one server-side operation using
 * the Admin SDK (audit E2).
 *
 * The previous client-side version (App.tsx) ran ~7 sequential deleteDoc
 * round trips, each catching and only logging its own error (never
 * propagating it), and then called the client SDK's deleteUser()
 * unconditionally regardless of whether any of those steps had actually
 * failed. So a partially-failed cleanup still ended with the account gone
 * from Auth while some of its data stayed in Firestore forever -- orphaned,
 * since there was no longer any authenticated owner who could pass
 * isOwner(userId) to delete it themselves.
 *
 * Here, the Auth account is deleted LAST, after every Firestore/Storage
 * cleanup step above it has actually succeeded (a thrown error anywhere
 * above stops execution before reaching it). If anything fails, the account
 * simply isn't deleted yet, and the client surfaces an error asking the
 * user to retry -- never a state where Auth says "gone" but Firestore still
 * has data with no owner.
 *
 * memory/timeoutSeconds raised (security/perf audit round 14), matching
 * exportUserData.ts's own reasoning exactly: this function reads/deletes
 * across the same ~15+ collections/subcollections for one account, several
 * genuinely unbounded (a heavily social account's comments/reactions left on
 * other people's posts) -- the onCall v2 defaults (256MiB/60s) were sized
 * for a single-document read/write, not this.
 */
export const deleteUserAccount = onCall({ memory: "512MiB", timeoutSeconds: 120, maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) {
    throw new HttpsError("unauthenticated", "Musisz być zalogowany.");
  }

  try {
    // audit finding #23: nicknames/{nicknameLower} (the atomic reservation
    // doc from post-merge review finding #12 -- its id IS the nickname) was
    // never released on account deletion, since firestore.rules denies
    // update/delete on it to every client and deleteUserAccount didn't touch
    // it either -- a deleted user's nickname stayed reserved forever, unable
    // to be reused even by that same person registering again. Read it
    // before deleting the users/{uid} doc below, and only delete the
    // reservation if it still actually points at this uid (it always should,
    // but this is an Admin SDK write with no rules backstop, so it's worth
    // double-checking before deleting someone else's reservation).
    const userSnapForNickname = await db.collection("users").doc(uid).get();
    const nicknameLower = userSnapForNickname.data()?.nicknameLowercase;
    if (typeof nicknameLower === "string" && nicknameLower) {
      const nicknameRef = db.collection("nicknames").doc(nicknameLower);
      const nicknameSnap = await nicknameRef.get();
      if (nicknameSnap.exists && nicknameSnap.data()?.uid === uid) {
        await nicknameRef.delete();
      }
    }
    // HIGH fix (independent audit round 8): the lookup above only finds a
    // reservation reachable through THIS user's own users/{uid} doc -- it
    // does nothing for a nickname reserved via App.tsx's reserveNickname()
    // (a plain, unauthenticated-by-rules-alone create on /nicknames/{nick})
    // when registration was then abandoned before the matching users/{uid}
    // doc was ever created. That's every deleted account that never
    // finished signing up, and firestore.rules' `update`/`delete` on
    // /nicknames denied everyone but this Cloud Function, so such a
    // reservation stayed squatted forever even after the Auth account
    // itself was gone. A direct query by uid catches it regardless of
    // whether users/{uid} ever existed.
    await deleteQuery(db.collection("nicknames").where("uid", "==", uid));

    // Resolve any in-progress duels BEFORE deleting anything else, while
    // both this user's and the survivor's docs still exist (see the
    // function's own comment for why this can't happen after the fact).
    await resolveDuelsForDeletedUser(uid);

    // RODO fix (independent audit round 8): scrub this user's own comments/
    // reactions off OTHER people's posts before those posts' authors keep
    // them forever with no owner. Run before the authorId-scoped posts
    // delete below, same reasoning as resolveDuelsForDeletedUser above --
    // see the function's own comment for why it skips this user's own posts.
    await scrubCommentsAndReactionsForDeletedUser(uid);

    // RODO fix (security/perf audit round 14): scrub the reporterName off
    // reports this user filed -- see scrubReportsFiledByDeletedUser's own
    // comment for why the report itself is kept, not deleted.
    await scrubReportsFiledByDeletedUser(uid);

    // RODO fix (security/perf audit round 14, task #246): scrub senderName
    // off notifications this user SENT to someone else -- see
    // scrubNotificationsSentByDeletedUser's own comment for why the
    // recipient's notification itself is kept, not deleted, unlike the
    // recipientId-scoped delete just below (this user's OWN inbox).
    await scrubNotificationsSentByDeletedUser(uid);

    // `duels` themselves are left as completed/cancelled records (not
    // deleted) once resolveDuelsForDeletedUser above has run -- deleting
    // them outright would erase the survivor's own duel history.
    // `deletions_feedback` is the exit-survey record this same deletion flow
    // just wrote, kept for retention purposes.
    await Promise.all([
      deleteQuery(db.collection("goals").where("userId", "==", uid)),
      deleteQuery(db.collection("reflections").where("userId", "==", uid)),
      deleteQuery(db.collection("habits").where("userId", "==", uid)),
      deleteQuery(db.collection("daily_tasks").where("user_id", "==", uid)),
      deleteQuery(db.collection("dailyReviews").where("userId", "==", uid)),
      deleteQuery(db.collection("notification_logs").where("user_id", "==", uid)),
      deleteQuery(db.collection("notifications").where("recipientId", "==", uid)),
      deleteQuery(db.collection("friend_requests").where("senderId", "==", uid)),
      deleteQuery(db.collection("friend_requests").where("receiverId", "==", uid)),
      deleteQuery(db.collection("posts").where("authorId", "==", uid)),
      // App Store release readiness review (independent audit round 7):
      // blocked_users (the user-blocking feature added last round) is
      // keyed by blockerId/blockedId, the exact same shape as
      // friend_requests' senderId/receiverId pair right above -- both
      // directions need a sweep, or a deleted account's own "who I
      // blocked" list persists forever (a RODO erasure gap for the
      // deleter's own data), and its uid lingers indefinitely in a
      // still-active user's "Zablokowani użytkownicy" list, pointing at
      // nobody.
      deleteQuery(db.collection("blocked_users").where("blockerId", "==", uid)),
      deleteQuery(db.collection("blocked_users").where("blockedId", "==", uid)),
      // MEDIUM/RODO fix (independent audit round 8): revenuecat_processed_events
      // (revenueCatWebhook.ts's per-event dedup record, keyed by RevenueCat's
      // own event id, carrying this uid) was never swept -- a deleted
      // account's full purchase/subscription-event history stayed in
      // Firestore forever with no owner.
      deleteQuery(db.collection("revenuecat_processed_events").where("uid", "==", uid)),
      // audit finding #17: users/{uid}/focusSessions is a subcollection --
      // deleting the parent users/{uid} doc below does NOT cascade-delete it
      // in Firestore, so it must be cleared explicitly or it's orphaned forever.
      deleteQuery(db.collection("users").doc(uid).collection("focusSessions")),
      // audit (independent review, 5th audit round): users/{uid}/history
      // (completeChallenge.ts's per-completion timestamp record, added two
      // rounds ago) is the exact same kind of subcollection as focusSessions
      // above and got the exact same oversight -- never added here, so a
      // deleted account's full completion history was left orphaned forever
      // instead of being swept like every other subcollection.
      deleteQuery(db.collection("users").doc(uid).collection("history")),
      // reactedPosts is itself a subcollection of the badgeProgress doc
      // deleted just below -- deleting that parent doc doesn't cascade to
      // this either, same reasoning as focusSessions/history above.
      deleteQuery(db.collection("users").doc(uid).collection("private").doc("badgeProgress").collection("reactedPosts")),
    ]);

    // audit (independent review, 5th audit round): users/{uid}/private/badgeProgress
    // (awardReactionXp.ts's reaction-activity counters, added last round) is
    // a sibling of private/pii below and needs the exact same explicit
    // delete -- it was never added when that doc was introduced, so it was
    // left behind by every account deletion since.
    await db.collection("users").doc(uid).collection("private").doc("badgeProgress").delete();
    await db.collection("users").doc(uid).collection("private").doc("pii").delete();
    await db.collection("rate_limits").doc(uid).delete();
    await db.collection("users").doc(uid).delete();

    try {
      // Every storage.rules prefix actually scoped to this user's uid --
      // avatars/ and duel-proofs/ used to be missed here (independent
      // review, 2026-09-07): both are owner-write-scoped by
      // avatars/{userId}/... and duel-proofs/{userId}/... (see
      // storage.rules), separate top-level prefixes from users/{userId}/,
      // so sweeping only the latter left every deleted account's avatar
      // and duel-proof photos orphaned in Storage indefinitely.
      const filesByPrefix = await Promise.all([
        storageBucket.getFiles({ prefix: `users/${uid}/` }),
        storageBucket.getFiles({ prefix: `avatars/${uid}/` }),
        storageBucket.getFiles({ prefix: `duel-proofs/${uid}/` }),
      ]);
      const files = filesByPrefix.flatMap(([prefixFiles]) => prefixFiles);
      await Promise.all(files.map((file) => file.delete()));
    } catch (storageErr) {
      // Storage cleanup failing (e.g. empty/never-created folder) shouldn't
      // block account deletion the way a Firestore failure should -- there's
      // no ownership concept for orphaned Storage files the way there is for
      // Firestore docs gated by isOwner(userId).
      logger.warn(`Storage cleanup failed for ${uid} (continuing):`, storageErr);
    }

    await authAdmin.deleteUser(uid);

    return { success: true };
  } catch (err) {
    logger.error(`Account deletion failed for ${uid}:`, err);
    throw new HttpsError(
      "internal",
      "Nie udało się w pełni usunąć konta. Spróbuj ponownie później lub skontaktuj się z pomocą techniczną."
    );
  }
});

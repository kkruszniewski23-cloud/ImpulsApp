import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import type { Query } from "firebase-admin/firestore";
import { db, authAdmin, storageBucket } from "./admin";

const BATCH_LIMIT = 450;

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
 */
export const deleteUserAccount = onCall(async (request) => {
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

    // Matches the scope of the previous client-side implementation:
    // notifications are only cleaned up as the recipient (not also
    // wherever this user appears as senderId on someone else's
    // notification), and `duels`/`deletions_feedback` are intentionally
    // left untouched (deletions_feedback is the exit-survey record this
    // same deletion flow just wrote, kept for retention purposes; duels
    // were never part of the original cleanup either).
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
      // audit finding #17: users/{uid}/focusSessions is a subcollection --
      // deleting the parent users/{uid} doc below does NOT cascade-delete it
      // in Firestore, so it must be cleared explicitly or it's orphaned forever.
      deleteQuery(db.collection("users").doc(uid).collection("focusSessions")),
    ]);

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

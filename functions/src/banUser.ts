import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, authAdmin, isAdminUser, MAX_CALL_INSTANCES } from "./admin";

interface BanUserRequest {
  targetUid: string;
}

/**
 * Admin-only account ban (independent round-9 audit, closing a HIGH finding
 * from the previous round's own review): AdminPanel.tsx's handleBanAndDelete
 * used to write users/{uid}.isBanned = true directly via a client-side
 * writeBatch -- nothing server-side ever checked that field. firestore.rules
 * never referenced isBanned at all (deliberately excluded from the
 * owner-writable field list so a banned account couldn't un-ban itself, but
 * nothing else read it either), and no Cloud Function checked it, so a
 * banned account's still-valid ID token kept working for every direct
 * Firestore write AND every onCall function (posting, commenting, reacting,
 * dueling, ...) completely unaffected. The ban only ever signed the account
 * out of ITS OWN client UI, via App.tsx's onSnapshot listener on its own
 * users/{uid} doc -- a scripted client bypassing the app entirely, still
 * holding a valid token, would never even see that.
 *
 * Disabling the actual Firebase Auth account -- the SDK's own purpose-built
 * mechanism for exactly this -- plus revoking its refresh tokens makes the
 * ban a real, unavoidable lockout once its CURRENT ID token's own natural
 * lifetime (<=1h) elapses: a disabled account can never obtain a new ID
 * token again (no refresh, no re-login), at which point every further
 * Firestore write and onCall function call fails outright with no valid
 * credential at all. This needed no firestore.rules or per-function
 * authorization changes -- deliberately: touching every write path across
 * the app to check a custom claim would have been a far larger, riskier
 * change for the same practical outcome, and this app's Auth accounts are
 * already 1:1 with a single Firestore users/{uid} profile, so disabling the
 * Auth account IS disabling the account.
 *
 * isBanned is still written to Firestore too, unchanged in meaning, purely
 * for the existing immediate same-session UI kick (App.tsx) and for
 * AdminPanel.tsx's/UserProfileModal.tsx's own display of the flag -- neither
 * of those UI-only uses needed to change.
 */
export const banUser = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  if (!isAdminUser(request.auth)) {
    throw new HttpsError("permission-denied", "Ta operacja wymaga uprawnień administratora.");
  }

  const data = request.data as BanUserRequest;
  const targetUid = data?.targetUid;
  if (!targetUid || typeof targetUid !== "string") {
    throw new HttpsError("invalid-argument", "Brak targetUid.");
  }
  if (targetUid === request.auth!.uid) {
    throw new HttpsError("invalid-argument", "Nie możesz zbanować samego siebie.");
  }

  try {
    await authAdmin.updateUser(targetUid, { disabled: true });
  } catch (err) {
    const code = (err as { code?: string })?.code;
    if (code === "auth/user-not-found") {
      throw new HttpsError("not-found", "Nie znaleziono konta użytkownika do zbanowania.");
    }
    throw err;
  }
  // Best-effort: the account is already disabled (the actual lockout) even
  // if revoking currently-live refresh tokens somehow fails -- Firebase
  // won't issue this account a NEW one either way, so a stale one is only
  // ever usable until its own natural expiry regardless.
  await authAdmin.revokeRefreshTokens(targetUid).catch((err) => {
    logger.warn(`banUser: revokeRefreshTokens failed for ${targetUid} (account is still disabled):`, err);
  });
  await db.collection("users").doc(targetUid).set({ isBanned: true }, { merge: true });

  logger.info(`banUser: admin ${request.auth!.uid} banned ${targetUid}.`);
  return { success: true };
});

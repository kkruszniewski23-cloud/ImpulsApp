import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db, authAdmin, isAdminUser, MAX_CALL_INSTANCES } from "./admin";
import { resolveDuelsForUnavailableUser } from "./duelResolution";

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
 *
 * MEDIUM fix (security/perf audit round 15): a disabled-Auth-account ban is
 * the exact same "can never authenticate again" state deleteUserAccount.ts
 * already handles for its own case -- and there is no unbanUser anywhere in
 * this codebase, so a ban is effectively permanent. Without resolving the
 * banned user's active/pending duels here too, the other participant was
 * left stuck exactly the way account deletion used to leave them: unable to
 * ever get an accept_ultimatum/approve/reject response, with only
 * report_dispute (manual admin resolution) as an escape hatch instead of
 * this automatic one. Reuses the same resolveDuelsForUnavailableUser this
 * function's sibling already relies on (see duelResolution.ts) -- refunds
 * the survivor's own stake and closes each such duel out immediately.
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

  // MEDIUM fix (security/perf audit round 15): see this function's own doc
  // comment above. Not best-effort -- unlike revokeRefreshTokens, a failure
  // here means a duel partner stays genuinely stuck, so it's allowed to
  // throw and surface to the calling admin. Safe to retry the whole call if
  // it does: every step above it is already idempotent (disabling an
  // already-disabled account, re-revoking tokens, re-merging isBanned), and
  // this function's own duel query only ever matches duels still in an
  // active/pending status, so an already-resolved duel is never touched
  // twice.
  await resolveDuelsForUnavailableUser(targetUid, "banned");

  logger.info(`banUser: admin ${request.auth!.uid} banned ${targetUid}.`);
  return { success: true };
});

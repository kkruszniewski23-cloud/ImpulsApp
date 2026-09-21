import { onCall, HttpsError } from "firebase-functions/v2/https";
import * as crypto from "crypto";
import { db, MAX_CALL_INSTANCES } from "./admin";

/**
 * Security/perf audit (2026-09-18, round 13): App.tsx's registration flow
 * (handleOnboardingComplete and the Google/Apple sign-in path) wrote
 * `trialStartDate: new Date().toISOString()` directly into the new
 * users/{uid} doc at account creation -- firestore.rules makes that field
 * immutable afterward (round-12 fix), which closes reusing the SAME account
 * for another free trial, but does nothing once the account itself is
 * deleted. deleteUserAccount.ts removes the whole users/{uid} doc; a user
 * who deletes their account and registers again with the SAME email gets a
 * brand-new uid and a brand-new trialStartDate, resetting the trial
 * indefinitely.
 *
 * This callable is the one place trialStartDate is decided now: called once,
 * right before the client writes its new users/{uid} doc, with the caller's
 * own verified ID token email (never a client-supplied string) as the only
 * identity it trusts. trial_starts/{sha256(email)} is a durable marker
 * outside users/{uid} entirely -- deleteUserAccount.ts never touches it (by
 * design: unlike every other per-user collection this codebase cleans up on
 * deletion, this one is deliberately NOT keyed by uid and must survive
 * account deletion for this fix to mean anything). First call for an email
 * claims today as its trialStartDate; every later call (a genuinely new
 * signup, or the same email re-registering after deleting) gets that
 * original date back, so a re-registered account's trial reads as already
 * expired instead of restarting.
 *
 * No email on the token at all (a handful of unusual auth configurations)
 * falls back to a fresh, unlinked trialStartDate -- there's no identifier to
 * dedupe against in that case, same tradeoff every email-keyed collection in
 * this codebase already accepts (see otp_verifications/revenuecat_processed_events).
 */
export const claimTrialStartDate = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const email = request.auth?.token?.email;
  if (typeof email !== "string" || !email.trim()) {
    return { trialStartDate: new Date().toISOString() };
  }

  const emailKey = crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
  const ref = db.collection("trial_starts").doc(emailKey);

  const trialStartDate = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.data()?.trialStartDate;
    if (typeof existing === "string") {
      return existing;
    }
    const now = new Date().toISOString();
    tx.set(ref, { trialStartDate: now }, { merge: true });
    return now;
  });

  return { trialStartDate };
});

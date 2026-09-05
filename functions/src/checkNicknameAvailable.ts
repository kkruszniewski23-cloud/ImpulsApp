import { onCall, HttpsError } from "firebase-functions/v2/https";
import { db } from "./admin";

/**
 * Found while live-testing account registration against the Firestore
 * emulator: Onboarding.tsx's client-side nickname-availability check queries
 * /users directly, but firestore.rules requires isSignedIn() to list that
 * collection -- and this check necessarily runs before the account (and its
 * auth session) exists. Every single call has always failed with
 * permission-denied in production, so nickname uniqueness was never actually
 * enforced before account creation; two people could register the same
 * nickname and only find out from broken friend requests/duels/mentions
 * later. A callable running under the Admin SDK sidesteps the client rules
 * entirely, so it works for a not-yet-authenticated caller.
 *
 * Advisory only, same as the check it replaces -- it doesn't atomically
 * reserve the nickname, so a genuine race between two signups for the same
 * nickname is still possible in principle. No auth/App Check requirement is
 * enforced here since the whole point is to work pre-signup; basic input
 * validation is the only abuse guard.
 */
export const checkNicknameAvailable = onCall(async (request) => {
  const nickname = request.data?.nickname;
  if (typeof nickname !== "string") {
    throw new HttpsError("invalid-argument", "Nickname jest wymagany.");
  }

  const normalized = nickname.trim().toLowerCase();
  if (normalized.length < 3 || normalized.length > 30) {
    throw new HttpsError("invalid-argument", "Nieprawidłowy format nicku.");
  }

  const snap = await db.collection("users").where("nicknameLowercase", "==", normalized).limit(1).get();
  return { available: snap.empty };
});

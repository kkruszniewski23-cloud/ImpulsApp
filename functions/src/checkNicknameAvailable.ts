import { onCall, HttpsError } from "firebase-functions/v2/https";
import { db, MAX_CALL_INSTANCES } from "./admin";

// audit finding #35: this endpoint has no auth requirement by design (it
// must work before the caller has an account), which also means it has no
// per-user identity to rate-limit by -- the only signal available is the
// caller's IP. Per-instance, in-memory Map, same tradeoff every other rate
// limiter in this codebase already accepts (server.ts's send-code/
// password-reset/Gemini limiters, functions/src/duelActions.ts's
// createDuel): not shared across concurrently warm instances, but still a
// real bound on a single scripted client hammering this from one IP,
// closing the cheapest version of the cost/enumeration vector the audit
// flagged. The window is short and the cap generous enough that normal
// onboarding (typing a few nickname attempts) never gets close to it.
const nicknameCheckAttemptsByIp = new Map<string, { count: number; windowStart: number }>();
const NICKNAME_CHECK_IP_WINDOW_MS = 60 * 1000;
const NICKNAME_CHECK_IP_MAX = 20;

function checkIpRateLimit(ip: string): boolean {
  const now = Date.now();
  const rec = nicknameCheckAttemptsByIp.get(ip);
  if (!rec || now - rec.windowStart > NICKNAME_CHECK_IP_WINDOW_MS) {
    nicknameCheckAttemptsByIp.set(ip, { count: 1, windowStart: now });
    return true;
  }
  if (rec.count >= NICKNAME_CHECK_IP_MAX) return false;
  rec.count += 1;
  return true;
}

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
 * enforced here since the whole point is to work pre-signup; input
 * validation and a per-IP rate limit (audit finding #35) are the abuse
 * guards.
 */
// MEDIUM fix (independent audit round 8): the fallback used to take the raw,
// unstripped x-forwarded-for header value as-is (not even split on comma) --
// entirely client-controlled, so a script could reset its own rate-limit
// bucket on every single call just by varying that one header, defeating the
// limiter completely. This was originally fixed to take the LAST hop,
// reasoning by analogy with server.ts's own `trust proxy: 1` fix (audit
// finding #8) for its Cloud Run deployment, where GFE was verified to
// APPEND the real connecting IP to whatever the client already sent.
//
// MEDIUM fix (independent audit round 9, task #169): that analogy doesn't
// hold for Cloud Functions v2's own ingress, which is NOT the same as a raw
// Cloud Run service's default GFE behavior -- Google's own Cloud Functions
// documentation ("Request Headers in Cloud Functions") states this header
// is CONSTRUCTED by Cloud Functions itself: "The first IP in this list is
// generally the IP of the client that created the request, and the
// subsequent IPs provide information about proxy servers that also handled
// the request" -- i.e. client first, Google's own internal hops after, not
// "whatever the client sent, plus one real hop appended at the end". The
// App Engine equivalent doc describes the identical client-first shape.
// Taking the LAST hop under that model reads an attacker-controlled trailer
// as the trusted value -- the exact bypass this rate limit exists to close.
// No live Cloud Functions endpoint was reachable from this environment to
// confirm by direct probe (unlike server.ts's Cloud Run finding, which was
// verified against a simulated instance); this fix follows Google's own
// product-specific documentation for Cloud Functions rather than the Cloud
// Run analogy that turns out not to apply here. request.rawRequest.ip
// (checked first, before this fallback ever runs) is Express's own
// trust-proxy-aware resolution and is unaffected by this function either way.
function clientIpFromForwardedFor(header: unknown): string {
  if (typeof header !== "string" || !header.trim()) return "unknown";
  const hops = header.split(",").map((h) => h.trim()).filter(Boolean);
  return hops.length > 0 ? hops[0] : "unknown";
}

export const checkNicknameAvailable = onCall({ maxInstances: MAX_CALL_INSTANCES }, async (request) => {
  const ip = request.rawRequest.ip || clientIpFromForwardedFor(request.rawRequest.headers["x-forwarded-for"]);
  if (!checkIpRateLimit(ip)) {
    throw new HttpsError("resource-exhausted", "Zbyt wiele zapytań. Spróbuj ponownie za chwilę.");
  }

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

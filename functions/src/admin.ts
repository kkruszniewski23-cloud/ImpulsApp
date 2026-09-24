import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { getAuth } from "firebase-admin/auth";
import { getStorage } from "firebase-admin/storage";

const app = getApps().length === 0 ? initializeApp() : getApps()[0];

// This project's Firestore uses a non-default named database (created via AI
// Studio), not "(default)". getFirestore(app) without this ID silently
// connects to the empty default database -- every read/write would appear to
// succeed while touching a database nobody uses. Matches firebase-applet-config.json's
// `firestoreDatabaseId`; kept as a constant here (not a secret) because Cloud
// Functions only deploys the contents of this `functions/` directory, so a
// relative import reaching outside it would not be packaged at deploy time.
export const FIRESTORE_DATABASE_ID = "ai-studio-f680c667-a822-416e-bd4c-82eacf1f67dd";

export const db = getFirestore(app, FIRESTORE_DATABASE_ID);
export const messaging = getMessaging(app);
export const authAdmin = getAuth(app);
export const storageBucket = getStorage(app).bucket();

// Mirrors isAdmin() in firestore.rules exactly -- kept in sync manually since
// rules and Cloud Functions can't share code. If this allowlist ever changes,
// update both places together.
const ADMIN_EMAILS = ["krzychuproplay@gmail.com", "k.kruszniewski23@gmail.com", "piotreksowul@gmail.com"];
const ADMIN_UID = "GuPt0JwGrvVRntj5gVAVDcKQZgP2";

// Security/perf audit (2026-09-18): none of this project's onCall/onRequest
// functions set maxInstances -- Cloud Functions Gen2 scales a function with
// no cap up toward the regional per-function ceiling (~1000 instances) on
// its own. A sudden burst of real traffic hitting the same handful of
// write-heavy functions (e.g. a push notification landing for a large slice
// of the user base at once, each opening the app and completing today's
// challenge/reacting to a post within the same minute) can otherwise spin up
// thousands of concurrent instances, all hammering Firestore (and, for the
// functions that touch a single shared document under contention -- see
// awardReactionXp.ts's own comment -- making that contention worse) with no
// upper bound on cost or blast radius. This is a shared, generous-but-finite
// ceiling for every onCall handler in this project; onSchedule functions
// (one deliberate invocation per run) and revenueCatWebhook (its own,
// smaller external-traffic ceiling) are exempt.
// Production deploy finding (2026-09-24): 300 exceeded this project's
// default Cloud Run regional CPU quota (200 vCPU in us-central1) on its
// own -- every onCall function declaring maxInstances: 300 at the default
// 1 vCPU/instance was rejected outright ("Max instances must be set to 200
// or fewer to set the requested total CPU", CpuAllocPerProjectRegion
// requested 300 vCPU > allowed 200 vCPU), blocking deployment entirely.
// Lowered well under that ceiling; still generous for this app's realistic
// early traffic. Raise again only alongside an approved Cloud Run CPU quota
// increase for this project/region.
export const MAX_CALL_INSTANCES = 80;

// Security/perf audit (2026-09-18, round 13): the shared MAX_CALL_INSTANCES
// above assumes every onCall handler costs roughly the same per invocation --
// true for the single-doc-read/write functions it was sized for, but not for
// awardBadgeUnlocks, which can read up to MAX_HISTORY_ENTRIES + MAX_OWN_POSTS
// (8650) documents in its worst case (a user crossing a history-/post-backed
// badge threshold for the first time). At the shared cap of 300, a burst
// hitting that worst case on every concurrent call is ~2.6M reads in one
// window (~$900-950) -- disproportionate to what this one function's cost
// profile can justify. A much lower, dedicated ceiling still comfortably
// covers realistic concurrent usage (few users cross a badge threshold in
// the exact same instant) while bounding the worst-case burst to ~260k
// reads (~$90).
export const MAX_CALL_INSTANCES_EXPENSIVE_READ = 30;

export function isAdminUser(
  auth: { uid: string; token?: { email?: string; email_verified?: boolean } } | undefined
): boolean {
  if (!auth) return false;
  // audit finding #32: require email_verified on the email-match branch --
  // defense-in-depth against a token whose `email` claim matches an admin
  // address but was never actually confirmed as belonging to that inbox
  // (e.g. a self-service email/password signup that hasn't completed this
  // app's own verification flow yet). The ADMIN_UID fallback is unaffected,
  // since it isn't based on the email claim at all.
  return (!!auth.token?.email && !!auth.token?.email_verified && ADMIN_EMAILS.includes(auth.token.email)) || auth.uid === ADMIN_UID;
}

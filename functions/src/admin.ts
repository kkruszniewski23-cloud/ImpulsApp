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

export function isAdminUser(auth: { uid: string; token?: { email?: string } } | undefined): boolean {
  if (!auth) return false;
  return (!!auth.token?.email && ADMIN_EMAILS.includes(auth.token.email)) || auth.uid === ADMIN_UID;
}

import { initializeApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaV3Provider } from "firebase/app-check";
import { getAuth, GoogleAuthProvider, OAuthProvider } from "firebase/auth";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache
} from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getFunctions } from "firebase/functions";
import firebaseConfig from "../firebase-applet-config.json";

// Initialize Firebase App
export const app = initializeApp(firebaseConfig);

// audit C16: App Check attests that a Firestore/Storage/Functions request
// actually comes from this app (a real browser running our JS, verified via
// reCAPTCHA v3), not a script replaying a stolen/legit auth token directly
// against the API. This only prepares the client -- Firestore/Storage/
// Functions still accept requests with no App Check token at all until
// "Enforce" is turned on for each product in Firebase Console
// (https://console.firebase.google.com/project/<project>/appcheck).
// Do NOT flip that switch until this code has actually reached most of the
// live install base: on web that means this bundle has been deployed and
// users have reloaded; on Android/iOS it means an app-store release has
// gone out and most installs have updated. Turning enforcement on before
// then 403s every request from every user still on the old bundle/build --
// there is no plugin here to attest native app integrity (that would need
// @capacitor-firebase/app-check wired to Play Integrity/App Attest, a
// separate native rebuild), so this covers web and any Capacitor WebView
// context reCAPTCHA can load in, not a true native attestation.
const recaptchaSiteKey = import.meta.env.VITE_RECAPTCHA_V3_SITE_KEY as string | undefined;
if (recaptchaSiteKey) {
  if (import.meta.env.DEV) {
    // Firebase's local-dev bypass: sends a registered debug token instead of
    // solving a real reCAPTCHA challenge on localhost. Register the token
    // Firebase prints to the console on first run via
    // `firebase appcheck:debugtokens:create`, or hardcode a persistent one
    // in VITE_APPCHECK_DEBUG_TOKEN so it doesn't rotate every session.
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN =
      (import.meta.env.VITE_APPCHECK_DEBUG_TOKEN as string | undefined) || true;
  }
  initializeAppCheck(app, {
    provider: new ReCaptchaV3Provider(recaptchaSiteKey),
    isTokenAutoRefreshEnabled: true
  });
} else if (import.meta.env.DEV) {
  console.warn("[AppCheck] VITE_RECAPTCHA_V3_SITE_KEY not set -- App Check is disabled. See .env.example.");
}

// Initialize Services with robust multi-environment caching support.
// In sandboxed frames (like shared AI Studio viewports) and private browsing tabs,
// standard IndexedDB access is buggy or restricted, causing browser/asynchronous errors like
// "Connection to Indexed Database server lost". We default to memoryLocalCache to
// guarantee a flawless, high-fidelity experience across all testing environments (including Android and iOS).
let firestoreDb;
try {
  firestoreDb = initializeFirestore(app, {
    localCache: memoryLocalCache({})
  }, firebaseConfig.firestoreDatabaseId);
} catch (e) {
  console.error("Critical error: Failed to initialize Firestore with memory cache:", e);
  // Legacy fallback
  firestoreDb = initializeFirestore(app, {}, firebaseConfig.firestoreDatabaseId);
}

export const db = firestoreDb;
export const auth = getAuth(app);
export const storage = getStorage(app);
export const functions = getFunctions(app);
export const googleProvider = new GoogleAuthProvider();
export const appleProvider = new OAuthProvider("apple.com");

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  }
}

/**
 * Handle custom errors throwing structured JSON for Firebase
 */
export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid || null,
      email: auth.currentUser?.email || null,
      emailVerified: auth.currentUser?.emailVerified || null,
      isAnonymous: auth.currentUser?.isAnonymous || null,
      tenantId: auth.currentUser?.tenantId || null,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

import { initializeApp } from "firebase/app";
import { initializeAppCheck, CustomProvider, ReCaptchaV3Provider } from "firebase/app-check";
import { FirebaseAppCheck } from "@capacitor-firebase/app-check";
import { getAuth, GoogleAuthProvider, OAuthProvider } from "firebase/auth";
import {
  initializeFirestore,
  memoryLocalCache,
  persistentLocalCache,
  persistentMultipleTabManager
} from "firebase/firestore";
import { getStorage } from "firebase/storage";
import { getFunctions } from "firebase/functions";
import firebaseConfig from "../firebase-applet-config.json";
import { isNativeApp } from "./utils/api";

// Initialize Firebase App
export const app = initializeApp(firebaseConfig);

// audit C16: App Check attests that a Firestore/Storage/Functions request
// actually comes from this app -- a real device running the real app,
// verified via Play Integrity (Android) / App Attest or DeviceCheck (iOS) /
// reCAPTCHA v3 (web) -- not a script replaying a stolen/legit auth token
// directly against the API. This only prepares the client -- Firestore/
// Storage/Functions still accept requests with no App Check token at all
// until "Enforce" is turned on per product in Firebase Console
// (Project -> App Check -> Apps), which is a Console-only action with no
// CLI/API path. Do NOT flip that switch until this code has actually
// reached most of the live install base: on web that means this bundle has
// been deployed and users have reloaded; on Android/iOS it means an
// app-store release has gone out and most installs have updated.
// Enforcing early 403s every request from every user still on the old
// bundle/build.
//
// @capacitor-firebase/app-check bridges the *native* SDKs (Play Integrity/
// App Attest) into a CustomProvider for the JS SDK below, so
// initializeAppCheck() here is what actually makes every Firestore/
// Storage/Functions call from this app attach a token, on every platform.
// On Android this needs android/app/google-services.json (already present)
// and no further native config; on iOS it additionally needs a
// GoogleService-Info.plist added to the Xcode project (not present in this
// repo yet) before App Attest/DeviceCheck can work there -- until then the
// plugin's native call will fail silently into "no token", same as before
// this change, so it's safe to ship regardless.
// Security/perf audit (2026-09-18): FirebaseAppCheck.getToken() below is a
// native Capacitor plugin call with no timeout of its own -- the same class
// of "can simply never resolve" risk already fixed elsewhere this round
// (src/utils/pushNotificationUtils.ts audit finding #42,
// src/utils/revenueCatService.ts). Harmless today since Enforce is off (the
// SDK just proceeds without a token on any failure/rejection here -- see
// this file's own comment below), but this exact getToken callback is what
// the Firebase SDK calls before EVERY Firestore/Storage/Functions request
// once Enforce is turned on for real -- at that point a hung native bridge
// here would freeze the entire app's networking, not just App Check.
// Timing it out now means Enforce can be turned on later without this
// becoming a new failure mode to discover then.
const APP_CHECK_TOKEN_TIMEOUT_MS = 8000;
function withAppCheckTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`FirebaseAppCheck.getToken() timed out after ${APP_CHECK_TOKEN_TIMEOUT_MS}ms.`));
    }, APP_CHECK_TOKEN_TIMEOUT_MS);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

async function initAppCheck() {
  try {
    const recaptchaSiteKey = import.meta.env.VITE_RECAPTCHA_V3_SITE_KEY as string | undefined;
    if (!isNativeApp() && !recaptchaSiteKey) {
      if (import.meta.env.DEV) {
        console.warn("[AppCheck] VITE_RECAPTCHA_V3_SITE_KEY not set -- App Check disabled on web. See .env.example.");
      }
      return;
    }

    const debugToken = import.meta.env.DEV
      ? ((import.meta.env.VITE_APPCHECK_DEBUG_TOKEN as string | undefined) || true)
      : undefined;

    await FirebaseAppCheck.initialize({
      // Native (Android/iOS): omit provider entirely -- the plugin selects
      // Play Integrity / App Attest-DeviceCheck automatically. Web: reCAPTCHA
      // v3 needs the site key explicitly.
      provider: isNativeApp() ? undefined : new ReCaptchaV3Provider(recaptchaSiteKey!),
      debugToken
    });

    initializeAppCheck(app, {
      provider: new CustomProvider({
        getToken: async () => {
          const result = await withAppCheckTimeout(FirebaseAppCheck.getToken());
          return {
            token: result.token,
            expireTimeMillis: result.expireTimeMillis ?? Date.now() + 60 * 60 * 1000
          };
        }
      }),
      isTokenAutoRefreshEnabled: true
    });
  } catch (err) {
    // Never let App Check setup block the app from loading -- worst case is
    // just no token attached, identical to before this change existed.
    console.error("[AppCheck] Failed to initialize:", err);
  }
}
void initAppCheck();

// Initialize Services with robust multi-environment caching support.
// In sandboxed frames (like shared AI Studio viewports) and private browsing tabs,
// standard IndexedDB access is buggy or restricted, causing browser/asynchronous errors like
// "Connection to Indexed Database server lost". memoryLocalCache sidesteps that entirely on
// web -- but it also means zero offline persistence there: any read/write attempted without
// connectivity fails outright, and nothing survives a reload (audit finding, 2026-09-18).
// The native app (Capacitor/iOS/Android) never runs inside one of those sandboxed/private
// contexts and has stable IndexedDB, so it gets real offline support via persistentLocalCache
// instead -- queued writes and cached reads survive a lost connection and an app restart.
let firestoreDb;
try {
  firestoreDb = initializeFirestore(app, {
    localCache: isNativeApp()
      ? persistentLocalCache({ tabManager: persistentMultipleTabManager() })
      : memoryLocalCache({})
  }, firebaseConfig.firestoreDatabaseId);
} catch (e) {
  console.error("Critical error: Failed to initialize Firestore with preferred cache, falling back to memory cache:", e);
  try {
    firestoreDb = initializeFirestore(app, {
      localCache: memoryLocalCache({})
    }, firebaseConfig.firestoreDatabaseId);
  } catch (e2) {
    console.error("Critical error: Failed to initialize Firestore with memory cache:", e2);
    // Legacy fallback
    firestoreDb = initializeFirestore(app, {}, firebaseConfig.firestoreDatabaseId);
  }
}

export const db = firestoreDb;
export const auth = getAuth(app);
export const storage = getStorage(app);
export const functions = getFunctions(app);

// Security/perf audit (2026-09-18, round 13): httpsCallable's own default
// timeout is 70s (firebase/functions' HttpsCallableOptions) -- every onCall
// call site across the app relied on that default, so a genuinely stuck
// request (a bad connection, an instance stuck cold-starting) left whatever
// UI triggered it spinning for over a minute with no feedback, the same
// class of problem round 12 already fixed for the native RevenueCat/push
// plugin calls and the Gemini fetch (see revenueCatService.ts's withTimeout
// and App.tsx's generateNewChallenge AbortController). httpsCallable
// supports an explicit `timeout` option directly (no manual Promise.race
// wrapper needed, unlike a plain fetch/plugin call) -- passed as the third
// argument: httpsCallable(functions, "name", { timeout: CALLABLE_TIMEOUT_MS }).
// Deliberately NOT applied to awardBadgeUnlocks: that function's own
// onCall config raises timeoutSeconds to 120 for its worst-case history/
// posts scan, so a shorter client timeout would abort a call that's still
// genuinely working server-side -- the SDK's 70s default is already the
// closest safe approximation available without risking that regression.
export const CALLABLE_TIMEOUT_MS = 30000;
// exportUserData/deleteUserAccount have no raised server-side timeout
// (Cloud Functions' own 60s default), but can legitimately take close to
// that long for a very old/active account (many collections, no per-query
// limit yet -- see exportUserData.ts's own comment). Matches the server's
// own budget instead of cutting a slow-but-succeeding call off early.
export const CALLABLE_TIMEOUT_MS_LONG = 60000;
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
 * Logs a structured Firestore error for diagnostics. Every one of its ~22
 * call sites is the last statement inside a catch block, usually followed
 * by nothing further in that function -- but a few catch blocks do have
 * cleanup or a user-facing triggerAlert() after this call, and this used to
 * throw, which unwound past that code every time (an unhandled rejection in
 * async callers, since nothing wraps these in an outer try/catch): the user
 * saw no error message and the app failed silently (audit F12). This only
 * logs now -- callers decide what, if anything, to do next.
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
}

/**
 * Security/perf audit (2026-09-18, round 13): persistentLocalCache queues a
 * write made while offline and resolves/rejects its Promise only once the
 * write is actually acknowledged by the backend -- for a write gated by
 * passesRateLimit() (comments, posts, reports, friend requests), that
 * acknowledgment can arrive well after the original tap, once connectivity
 * returns, and be a rejection: the rule compares against request.time (the
 * actual commit time), not when the user was offline and tapped the button.
 * Every one of those write paths already had a catch block and a generic
 * "spróbuj ponownie" message -- this only replaces that message for the one
 * error code (permission-denied) a rate-limit/rules rejection actually
 * surfaces as, so the user gets an explanation that points at the real
 * cause instead of a generic "try again" that doesn't explain why a normal-
 * looking action just failed.
 */
export function describeWriteFailure(error: unknown, fallback: string): string {
  const code = (error as { code?: string } | null)?.code;
  if (code === "permission-denied") {
    return "❌ Ten zapis został odrzucony (możliwe zbyt częste zmiany, np. po powrocie z trybu offline). Odczekaj chwilę i spróbuj ponownie.";
  }
  return fallback;
}

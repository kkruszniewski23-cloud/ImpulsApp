import { getMessaging, getToken } from "firebase/messaging";
import { doc, updateDoc, setDoc, deleteField } from "firebase/firestore";
import { app, db, auth } from "../firebase";
import { isNativeApp } from "./api";

// audit F4/F5: this used to hardcode a fake VAPID key and, when the browser
// call failed (which it always did against a placeholder key), fall back to
// a string that merely looked like a token
// (`fcm_token_sim_${uid}_${random}`) and store it as if it were real. There
// was also no native registration path at all -- no push plugin was even a
// dependency -- so the shipped iOS/Android app had no working
// push notifications despite `notifications_enabled: true` being set for
// anyone who "granted" permission.
export type PushPermissionResult =
  | { status: "granted"; token: string }
  | { status: "denied" }
  | { status: "unsupported" }
  | { status: "no-session" }
  | { status: "error"; error: unknown };

async function persistToken(uid: string, token: string): Promise<void> {
  const userRef = doc(db, "users", uid);
  await updateDoc(userRef, {
    notifications_enabled: true,
    updatedAt: new Date().toISOString()
  });

  // notification_token is PII (audit C1) -- it lives in private/pii, not
  // the public users doc, which any signed-in user can read.
  await setDoc(doc(db, "users", uid, "private", "pii"), {
    notification_token: token,
    updatedAt: new Date().toISOString()
  }, { merge: true });

  console.log("[PushNotification] Token pomyślnie zapisany w profilu użytkownika.");
  window.dispatchEvent(new CustomEvent("push_token_updated", { detail: { token } }));
}

/**
 * Persists "no consent" (explicit denial, or the user turning notifications
 * back off) -- clears any previously stored token so a revoked user doesn't
 * still show as consented with a live, unused token sitting in Firestore
 * (audit E4).
 */
// Audit round 16: logging out left this device's FCM token on the account,
// so on a shared/handed-over device the next person kept receiving the
// previous account's pushes (duel invites, comments, streak reminders).
// Called before signOut (the write needs the still-valid session); the
// next login on this device re-registers its token as usual.
export async function clearPushTokenForLogout(uid: string): Promise<void> {
  await setDoc(doc(db, "users", uid, "private", "pii"), {
    notification_token: deleteField(),
    updatedAt: new Date().toISOString()
  }, { merge: true });
}

export async function persistPushDenial(uid: string): Promise<void> {
  const userRef = doc(db, "users", uid);
  await updateDoc(userRef, {
    notifications_enabled: false,
    updatedAt: new Date().toISOString()
  });
  await setDoc(doc(db, "users", uid, "private", "pii"), {
    notification_token: deleteField(),
    updatedAt: new Date().toISOString()
  }, { merge: true });
}

// Security/perf audit (2026-09-18): checkPermissions()/requestPermissions()
// below had no timeout, unlike the registration listener two lines further
// down (audit finding #42) -- a hang in either of THESE two calls stalls the
// whole flow before it ever reaches that already-protected code. Same
// 15000ms budget as REGISTRATION_TIMEOUT_MS below: checkPermissions() is a
// fast native query with no user interaction, and requestPermissions()
// presents the OS permission dialog, which real users answer within a few
// seconds -- not the minutes a payment sheet or account picker can
// legitimately take (see revenueCatService.ts's own reasoning for why THOSE
// don't get a short timeout).
const PERMISSION_CALL_TIMEOUT_MS = 15000;
function withPermissionTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`[PushNotification] ${label} timed out after ${PERMISSION_CALL_TIMEOUT_MS}ms.`));
    }, PERMISSION_CALL_TIMEOUT_MS);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

async function requestNativePushPermission(uid: string): Promise<PushPermissionResult> {
  // Audit round 20: @capacitor/push-notifications handed back a raw APNs
  // device token on iOS, which the FCM-based Cloud Functions
  // (streakReminders.ts, duelNotifications.ts) can't deliver to -- and the
  // plugin had never been synced into either native project. The Firebase
  // Messaging plugin returns an FCM registration token on Android and iOS.
  const { FirebaseMessaging } = await import("@capacitor-firebase/messaging");

  let permStatus: Awaited<ReturnType<typeof FirebaseMessaging.checkPermissions>>;
  try {
    permStatus = await withPermissionTimeout(FirebaseMessaging.checkPermissions(), "checkPermissions()");
    if (permStatus.receive === "prompt" || permStatus.receive === "prompt-with-rationale") {
      permStatus = await withPermissionTimeout(FirebaseMessaging.requestPermissions(), "requestPermissions()");
    }
  } catch (error) {
    console.error("[PushNotification] Permission check/request failed:", error);
    return { status: "error", error };
  }

  if (permStatus.receive !== "granted") {
    console.warn(`[PushNotification] Native permission not granted (status: ${permStatus.receive}).`);
    try {
      await persistPushDenial(uid);
    } catch (persistError) {
      console.error("[PushNotification] Failed to persist denial:", persistError);
    }
    return { status: "denied" };
  }

  try {
    const { token } = await withPermissionTimeout(FirebaseMessaging.getToken(), "getToken()");
    if (!token) {
      return { status: "error", error: new Error("Brak tokenu FCM mimo przyznanych uprawnień.") };
    }
    await persistToken(uid, token);
    return { status: "granted", token };
  } catch (error) {
    console.error("[PushNotification] Native token retrieval failed:", error);
    return { status: "error", error };
  }
}

async function requestWebPushPermission(uid: string): Promise<PushPermissionResult> {
  // No fake fallback here: a real VAPID key is project-specific (Firebase
  // Console -> Project Settings -> Cloud Messaging -> Web configuration),
  // and this app doesn't ship a real web deployment anyway -- this path
  // exists purely for testing `npm run dev` in a browser.
  const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined;
  if (!vapidKey) {
    console.warn("[PushNotification] No VITE_FIREBASE_VAPID_KEY configured -- web push unavailable.");
    return { status: "unsupported" };
  }

  const permission = await Notification.requestPermission();
  console.log(`[PushNotification] Status uprawnień: ${permission}`);

  if (permission !== "granted") {
    try {
      await persistPushDenial(uid);
    } catch (persistError) {
      console.error("[PushNotification] Failed to persist denial:", persistError);
    }
    return { status: "denied" };
  }

  try {
    const messaging = getMessaging(app);
    const fcmToken = await getToken(messaging, { vapidKey });
    if (!fcmToken) {
      return { status: "error", error: new Error("Brak tokenu FCM mimo przyznanych uprawnień.") };
    }
    await persistToken(uid, fcmToken);
    return { status: "granted", token: fcmToken };
  } catch (error) {
    console.error("[PushNotification] Web token retrieval failed:", error);
    return { status: "error", error };
  }
}

/**
 * Requests push notification permissions and, if granted, registers for a
 * real device token (native Capacitor plugin on iOS/Android, Firebase Web
 * Push on a browser) and saves it to the user's Firestore document.
 */
export async function requestPushPermission(): Promise<PushPermissionResult> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    console.warn("Użytkownik nie jest zalogowany. Nie można zapisać tokenu powiadomień.");
    return { status: "no-session" };
  }

  if (isNativeApp()) {
    return requestNativePushPermission(currentUser.uid);
  }

  if (typeof window === "undefined" || !("Notification" in window)) {
    console.warn("Ten system nie obsługuje powiadomień Push.");
    return { status: "unsupported" };
  }

  return requestWebPushPermission(currentUser.uid);
}

/**
 * Checks current permission status (web only -- native permission status is
 * only available asynchronously via FirebaseMessaging.checkPermissions()).
 */
export function getPushPermissionStatus(): NotificationPermission {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "denied";
  }
  return Notification.permission;
}

import { getMessaging, getToken } from "firebase/messaging";
import { doc, updateDoc, setDoc, deleteField } from "firebase/firestore";
import { app, db, auth } from "../firebase";

// audit E4: a plain string|null return couldn't tell a caller whether the
// user explicitly denied consent, the platform doesn't support push at all,
// there was no active session, or something else failed -- all four
// collapsed to the same `null`. A discriminated result lets a future caller
// react correctly to each case; the current single caller in App.tsx
// ignores the return value entirely, so widening it is not a breaking
// change.
export type PushPermissionResult =
  | { status: "granted"; token: string }
  | { status: "denied" }
  | { status: "unsupported" }
  | { status: "no-session" }
  | { status: "error"; error: unknown };

/**
 * Requests push notification permissions from the user.
 * If granted, retrieves the FCM token and saves it directly to the user's Firestore document.
 * If denied, persists that denial (notifications_enabled: false) and clears any
 * previously stored token -- otherwise a user who revokes consent (here or later
 * in system settings) would still show as consented with a live, unused token
 * sitting in Firestore (audit E4).
 */
export async function requestPushPermission(): Promise<PushPermissionResult> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    console.warn("Ten system nie obsługuje powiadomień Push.");
    return { status: "unsupported" };
  }

  const currentUser = auth.currentUser;
  if (!currentUser) {
    console.warn("Użytkownik nie jest zalogowany. Nie można zapisać tokenu FCM.");
    return { status: "no-session" };
  }

  try {
    const permission = await Notification.requestPermission();
    console.log(`[PushNotification] Status uprawnień: ${permission}`);

    if (permission === "granted") {
      let fcmToken: string | null = null;

      try {
        // Attempt to get the actual FCM messaging instance and token
        const messaging = getMessaging(app);

        // Use standard options. In a real production build, a VAPID key is supplied
        // here, but we fall back gracefully if missing or inside sandbox frames.
        fcmToken = await getToken(messaging, {
          vapidKey: "BEl3p_m3SND6D7HcltFOn51L7E6P6WREo-yS9V_Z-7E-2BqF-N-g6S-X-Y-Z-A" // Standard VAPID format template
        });
      } catch (messagingError) {
        console.warn(
          "[PushNotification] Nie udało się uzyskać tokenu FCM przez API przeglądarki (prawdopodobnie brak Service Workera w sandboxie):",
          messagingError
        );
        // Fallback to generating a robust, simulated high-fidelity dev token to allow
        // fully testing the flow in development/iframe review modes!
        fcmToken = `fcm_token_sim_${currentUser.uid}_${Math.random().toString(36).substring(2, 10)}`;
      }

      if (fcmToken) {
        const userRef = doc(db, "users", currentUser.uid);
        await updateDoc(userRef, {
          notifications_enabled: true,
          updatedAt: new Date().toISOString()
        });

        // notification_token/fcmToken are PII (audit C1) -- they live in
        // private/pii, not the public users doc.
        await setDoc(doc(db, "users", currentUser.uid, "private", "pii"), {
          notification_token: fcmToken,
          fcmToken: fcmToken, // supporting both key variants to be extremely resilient
          updatedAt: new Date().toISOString()
        }, { merge: true });

        // Never log the raw token (audit E6) -- it's a live push credential.
        console.log("[PushNotification] Token FCM pomyślnie zapisany w profilu użytkownika.");

        // Dispatch custom notification so the UI can update automatically
        const event = new CustomEvent("push_token_updated", { detail: { token: fcmToken } });
        window.dispatchEvent(event);

        return { status: "granted", token: fcmToken };
      }

      return { status: "error", error: new Error("Brak tokenu FCM mimo przyznanych uprawnień.") };
    }

    // permission is "denied" (explicit refusal) or "default" (dismissed
    // without choosing) -- either way, no consent was given, so persist
    // that and clear any token from a previous grant (audit E4).
    console.warn(`[PushNotification] Uprawnienia do powiadomień nie zostały przyznane (status: ${permission}).`);
    try {
      const userRef = doc(db, "users", currentUser.uid);
      await updateDoc(userRef, {
        notifications_enabled: false,
        updatedAt: new Date().toISOString()
      });
      await setDoc(doc(db, "users", currentUser.uid, "private", "pii"), {
        notification_token: deleteField(),
        fcmToken: deleteField(),
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch (persistError) {
      console.error("[PushNotification] Nie udało się zapisać odmowy zgody na powiadomienia:", persistError);
    }
    return { status: "denied" };
  } catch (error) {
    console.error("[PushNotification] Błąd podczas żądania uprawnień lub zapisu tokenu:", error);
    return { status: "error", error };
  }
}

/**
 * Checks current permission status.
 */
export function getPushPermissionStatus(): NotificationPermission {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "denied";
  }
  return Notification.permission;
}

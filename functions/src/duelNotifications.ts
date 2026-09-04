import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { logger } from "firebase-functions";
import { db, messaging, FIRESTORE_DATABASE_ID } from "./admin";

/**
 * Fires when a duel's status transitions to 'pending_ultimatum' (a player
 * raised the stake) and pushes an FCM notification to the other player.
 *
 * Must pin `database` explicitly: Firestore triggers default to listening
 * on "(default)", and this project has no default database (only the named
 * one), so an unpinned trigger fails deployment outright (a 404 looking up
 * "(default)" while resolving the trigger's region) rather than silently
 * listening to the wrong place.
 */
export const onDuelStakeRaised = onDocumentUpdated({ document: "duels/{duelId}", database: FIRESTORE_DATABASE_ID }, async (event) => {
  const beforeData = event.data?.before.data();
  const afterData = event.data?.after.data();
  if (!beforeData || !afterData) {
    return null;
  }

  const becamePendingUltimatum =
    beforeData.status !== "pending_ultimatum" && afterData.status === "pending_ultimatum";
  if (!becamePendingUltimatum) {
    return null;
  }

  const lastActionBy = afterData.lastActionBy;
  if (!lastActionBy) {
    logger.warn("lastActionBy is missing in the updated duel document.");
    return null;
  }

  const targetUserId = lastActionBy === afterData.player1Id ? afterData.player2Id : afterData.player1Id;
  const challengerName = lastActionBy === afterData.player1Id ? afterData.player1Name : afterData.player2Name;
  if (!targetUserId) {
    logger.warn("Could not determine target user ID.");
    return null;
  }

  try {
    const userDoc = await db.collection("users").doc(targetUserId).get();
    if (!userDoc.exists) {
      logger.warn(`User profile for target user ${targetUserId} does not exist.`);
      return null;
    }

    const userData = userDoc.data() ?? {};
    // audit C1: notification_token/fcmToken live in private/pii now, not the
    // public users doc.
    const piiDoc = await db.collection("users").doc(targetUserId).collection("private").doc("pii").get();
    const piiData = piiDoc.data() ?? {};
    const fcmToken = piiData.notification_token || piiData.fcmToken;
    // Strict === true, not !== false: notifications_enabled is only ever
    // set to true by requestPushPermission() in
    // src/utils/pushNotificationUtils.ts, after the user has actually
    // granted the OS notification permission -- an account that has never
    // touched that flow has the field undefined, which is "no consent
    // given" and must not be read as "consent, unless revoked" (audit E3:
    // this was the only code path that actually sends a real FCM push, and
    // treating missing consent as granted pushed notifications to users who
    // never opted in, with no legal basis under RODO art. 6).
    const notificationsEnabled = userData.notifications_enabled === true;

    if (!fcmToken || !notificationsEnabled) {
      return null;
    }

    const message = {
      token: fcmToken,
      notification: {
        title: "⚡ Stawka w górę!",
        body: `${challengerName || "Twój rywal"} podbił stawkę w Waszym pojedynku! Reaguj, albo stracisz XP!`,
      },
      data: {
        type: "duel_ultimatum",
        duelId: event.params.duelId,
      },
    };

    const response = await messaging.send(message);

    const logId = `log-fcm-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    await db.collection("notification_logs").doc(logId).set({
      id: logId,
      user_id: targetUserId,
      notification_type: "duel_ultimatum",
      title: message.notification.title,
      body: message.notification.body,
      sent_at: new Date().toISOString(),
      opened: false,
      fcm_message_id: response,
    });

    return response;
  } catch (error) {
    logger.error(`Error sending FCM push notification to user ${targetUserId}:`, error);
    return null;
  }
});

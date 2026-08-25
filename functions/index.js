const { onDocumentUpdated } = require("firebase-functions/v2/firestore");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const admin = require("firebase-admin");

// Initialize Firebase Admin SDK
admin.initializeApp();

/**
 * Cloud Function triggered when a duel document is updated in Firestore.
 * Automatically checks if status changed to 'pending_ultimatum' (opponent raised the stake)
 * and sends a real Firebase Cloud Messaging (FCM) Push Notification to the target defender.
 */
exports.onDuelStakeRaised = onDocumentUpdated("duels/{duelId}", async (event) => {
  const beforeData = event.data.before.data();
  const afterData = event.data.after.data();

  // If no data is returned, exit
  if (!beforeData || !afterData) {
    console.log("No data available for before or after state.");
    return null;
  }

  // Check if status changed to 'pending_ultimatum'
  const becamePendingUltimatum = 
    beforeData.status !== "pending_ultimatum" && 
    afterData.status === "pending_ultimatum";

  if (!becamePendingUltimatum) {
    console.log(`Status did not change to pending_ultimatum (current status: ${afterData.status})`);
    return null;
  }

  // Who raised the stake (lastActionBy)
  const lastActionBy = afterData.lastActionBy;
  if (!lastActionBy) {
    console.warn("lastActionBy is missing in the updated duel document.");
    return null;
  }

  // The targeted opponent is the one who DID NOT raise the stake
  const targetUserId = (lastActionBy === afterData.player1Id) ? afterData.player2Id : afterData.player1Id;
  const challengerName = (lastActionBy === afterData.player1Id) ? afterData.player1Name : afterData.player2Name;

  if (!targetUserId) {
    console.warn("Could not determine target user ID.");
    return null;
  }

  console.log(`Duel stake raised in duel ${event.params.duelId} by user ${lastActionBy}. Target recipient: ${targetUserId}`);

  try {
    // 1. Fetch targeted user's profile to retrieve their FCM Token
    const userDoc = await admin.firestore().collection("users").doc(targetUserId).get();

    if (!userDoc.exists) {
      console.warn(`User profile for target user ${targetUserId} does not exist.`);
      return null;
    }

    const userData = userDoc.data();
    
    // Retrieve fcmToken or notification_token
    const fcmToken = userData.fcmToken || userData.notification_token;
    const notificationsEnabled = userData.notifications_enabled !== false; // defaults to true unless explicitly disabled

    if (!fcmToken) {
      console.warn(`No FCM Token found in target user's profile: ${targetUserId}`);
      return null;
    }

    if (!notificationsEnabled) {
      console.log(`User ${targetUserId} has disabled push notifications.`);
      return null;
    }

    // 2. Prepare the push notification message
    const message = {
      token: fcmToken,
      notification: {
        title: "⚡ Stawka w górę!",
        body: `${challengerName || "Twój rywal"} podbił stawkę w Waszym pojedynku! Reaguj, albo stracisz XP!`
      },
      data: {
        type: "duel_ultimatum",
        duelId: event.params.duelId,
        click_action: "FLUTTER_NOTIFICATION_CLICK" // standard action for routing
      }
    };

    // 3. Send the message using Firebase Admin messaging
    const response = await admin.messaging().send(message);
    console.log(`Successfully sent FCM message to user ${targetUserId}. Message ID: ${response}`);
    
    // 4. Log this in the application's global notification logs
    const logId = `log-fcm-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    await admin.firestore().collection("notification_logs").doc(logId).set({
      id: logId,
      user_id: targetUserId,
      notification_type: "duel_ultimatum",
      title: message.notification.title,
      body: message.notification.body,
      sent_at: new Date().toISOString(),
      opened: false,
      fcm_message_id: response
    });

    return response;
  } catch (error) {
    console.error(`Error sending FCM push notification to user ${targetUserId}:`, error);
    return null;
  }
});

/**
 * Scheduled Cloud Function running every Sunday at 23:59.
 * 1. Groups all registered users by their active leagueGroupId.
 * 2. Ranks players in each bracket by their weeklyXp descending.
 * 3. Promotes the Top 5 players to the next higher league tier.
 * 4. Demotes the Bottom 5 players to the next lower league tier.
 * 5. Re-allocates them to their new cohort groups.
 * 6. Resets weeklyXp to 0 for all participants.
 */
exports.processWeeklyLeagues = onSchedule("59 23 * * 0", async (event) => {
  console.log("Weekly leagues process triggered at:", new Date().toISOString());

  const db = admin.firestore();
  
  try {
    // 1. Fetch all users
    const usersSnapshot = await db.collection("users").get();
    if (usersSnapshot.empty) {
      console.log("No registered users found.");
      return null;
    }

    // Map all users and group them by leagueGroupId
    const groups = {};
    const defaultGroup = "bronze_group_1";

    usersSnapshot.forEach(docSnap => {
      const data = docSnap.data();
      const userId = docSnap.id;
      const group = data.leagueGroupId || defaultGroup;
      const tier = data.leagueTier || "BRONZE";
      const weeklyXp = data.weeklyXp || 0;

      if (!groups[group]) {
        groups[group] = [];
      }

      groups[group].push({
        id: userId,
        name: data.name || "Gracz",
        tier,
        weeklyXp,
        currentGroupId: group
      });
    });

    const TIERS_IN_ORDER = ["BRONZE", "SILVER", "GOLD", "PLATINUM", "DIAMOND"];

    const batch = db.batch();
    let writeCount = 0;

    // Helper to get upgraded tier
    const getPromotedTier = (currentTier) => {
      const idx = TIERS_IN_ORDER.indexOf(currentTier);
      if (idx === -1) return "BRONZE";
      if (idx === TIERS_IN_ORDER.length - 1) return currentTier; // Diamond stays Diamond
      return TIERS_IN_ORDER[idx + 1];
    };

    // Helper to get downgraded tier
    const getDemotedTier = (currentTier) => {
      const idx = TIERS_IN_ORDER.indexOf(currentTier);
      if (idx === -1 || idx === 0) return "BRONZE"; // Bronze stays Bronze
      return TIERS_IN_ORDER[idx - 1];
    };

    // Process each competitive cohort
    for (const groupId in groups) {
      const groupMembers = groups[groupId];
      
      // Sort members descending by weeklyXp
      const sortedMembers = groupMembers.sort((a, b) => b.weeklyXp - a.weeklyXp);
      const groupSize = sortedMembers.length;

      console.log(`Processing group ${groupId} with ${groupSize} members.`);

      for (let i = 0; i < groupSize; i++) {
        const member = sortedMembers[i];
        let newTier = member.tier;
        
        // Define promotion / demotion logic
        if (i < 5) {
          // Top 5 -> Promotion
          newTier = getPromotedTier(member.tier);
        } else if (i >= groupSize - 5 && groupSize > 5) {
          // Bottom 5 -> Demotion
          newTier = getDemotedTier(member.tier);
        }

        // Assign to new group based on new tier (simple cohort grouping)
        // In full production, this would partition users dynamically. Here, we group them cleanly.
        const newGroupId = `${newTier.toLowerCase()}_group_1`;

        const userRef = db.collection("users").doc(member.id);
        batch.update(userRef, {
          leagueTier: newTier,
          leagueGroupId: newGroupId,
          weeklyXp: 0,
          lastLeagueResetAt: new Date().toISOString()
        });

        writeCount++;

        // Send a celebratory or motivational inside-app notification
        const notificationId = `notif-league-${member.id}-${Date.now()}`;
        const notificationRef = db.collection("notifications").doc(notificationId);

        let notifTitle = "🏆 Koniec Sezonu Ligowego!";
        let notifBody = "Twój tygodniowy ranking został podsumowany. Twój tygodniowy XP został zresetowany.";

        if (newTier !== member.tier) {
          const idxOld = TIERS_IN_ORDER.indexOf(member.tier);
          const idxNew = TIERS_IN_ORDER.indexOf(newTier);
          if (idxNew > idxOld) {
            notifTitle = "🎉 AWANS W LIDZE!";
            notifBody = `Gratulacje! Zająłeś miejsce w TOP 5 z ${member.weeklyXp} XP i awansowałeś do ligi: ${newTier}!`;
          } else {
            notifTitle = "🔻 Spadek w lidze";
            notifBody = `Niestety wylądowałeś w dolnej strefie spadkowej. W tym tygodniu rywalizujesz w lidze: ${newTier}. Walcz dalej!`;
          }
        } else {
          notifBody = `Dobra robota! Utrzymałeś się w lidze: ${member.tier} zdobywając w sumie ${member.weeklyXp} XP.`;
        }

        batch.set(notificationRef, {
          id: notificationId,
          recipientId: member.id,
          senderId: "system_league",
          title: notifTitle,
          content: notifBody,
          createdAt: new Date().toISOString(),
          read: false,
          type: "league_announcement"
        });

        writeCount++;

        // Commit in chunks of 450 to avoid Firestore's 500-write batch limit
        if (writeCount >= 450) {
          await batch.commit();
          console.log(`Committed batch of ${writeCount} writes.`);
          writeCount = 0;
        }
      }
    }

    // Commit any remaining writes
    if (writeCount > 0) {
      await batch.commit();
      console.log(`Committed remaining ${writeCount} writes.`);
    }

    console.log("Weekly leagues processed and reset successfully.");
    return null;
  } catch (err) {
    console.error("Error executing scheduled leagues function:", err);
    return null;
  }
});

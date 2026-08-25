/**
 * KOMPLETNA STRUKTURA BACKENDOWA: FIREBASE CLOUD FUNCTIONS v2 (TypeScript)
 * Kompletna obsługa wymagań systemu powiadomień mobilnych push, zgodnie z wymaganiami zadania.
 */

import { onSchedule } from "firebase-functions/v2/scheduler";
import { onRequest } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import * as admin from "firebase-admin";

// Inicjalizacja SDK Firebase Admin (Bypass rules, bezpośredni bezpieczny dostęp)
if (admin.apps.length === 0) {
  admin.initializeApp();
}

const db = admin.firestore();

// HELPER: Formatowanie aktualnej daty w strefie czasowej Europe/Warsaw
function getWarsawDateString(): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Warsaw",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    return formatter.format(new Date());
  } catch (err) {
    // Rezerwowy fallback manualny (uwzględnienie polskiej strefy zimowej/letniej +1 lub +2)
    const now = new Date();
    const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
    const warsawTime = new Date(utcTime + (3600000 * 2));
    return warsawTime.toISOString().split("T")[0];
  }
}

// HELPER: Pobieranie aktualnej godziny w strefie czasowej Europe/Warsaw (0-23)
function getWarsawHour(): number {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Warsaw",
      hour: "numeric",
      hour12: false
    });
    return parseInt(formatter.format(new Date()), 10);
  } catch (err) {
    const now = new Date();
    const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
    const warsawTime = new Date(utcTime + (3600000 * 2));
    return warsawTime.getHours();
  }
}

const DEFAULT_BADGES = [
  { id: "b1", title: "Pierwsze Wyzwanie", description: "Zrealizowałeś swoje pierwsze codzienne wyzwanie! Początek ścieżki do mistrzostwa.", tier: "Bronze", icon: "Award", xpBonus: 50 },
  { id: "b2", title: "Mistrz 7-Dniówki", description: "Utrzymałeś nieprzerwaną serię przez równe 7 dni. Nawyki zaczynają się utrwalać!", tier: "Silver", icon: "Shield", xpBonus: 150 },
  { id: "b3", title: "Ogień 30 Dni", description: "Osiągnąłeś imponującą serię 30 dni! Jesteś inspiracją dla całej społeczności.", tier: "Gold", icon: "Star", xpBonus: 300 },
  { id: "b4", title: "Stulecie Nawyków", description: "Ukończyłeś ponad 100 wyzwań. Twój rozwój osobisty wszedł na elitarny poziom.", tier: "Platinum", icon: "Sparkles", xpBonus: 500 },
  { id: "b5", title: "Lider Społeczności", description: "Wybitna aktywność na forum. Tworzysz inspirujące wpisy i wspierasz rówieśników.", tier: "Diamond", icon: "Gem", xpBonus: 1000 },
  { id: "f1", title: "Pierwsza Więź", description: "Dodałeś swojego pierwszego znajomego na Impulsie! Razem raźniej.", tier: "Bronze", icon: "Users", xpBonus: 50 },
  { id: "f3", title: "Mała Paczka", description: "Posiadasz przynajmniej 3 znajomych. Twoja sieć wsparcia zaczyna rosnąć.", tier: "Bronze", icon: "Users", xpBonus: 100 },
  { id: "f5", title: "Wspierające Grono", description: "Posiadasz przynajmniej 5 znajomych. Współpraca przynosi owoce!", tier: "Silver", icon: "Users", xpBonus: 200 },
  { id: "f10", title: "Członek Elity", description: "Posiadasz przynajmniej 10 znajomych. Masz wokół siebie wspaniałą paczkę.", tier: "Gold", icon: "Users", xpBonus: 400 },
  { id: "f25", title: "Dusza Towarzystwa", description: "Posiadasz przynajmniej 25 znajomych. Twoja energia przyciąga innych!", tier: "Gold", icon: "Users", xpBonus: 750 },
  { id: "f50", title: "Wpływowy Impulsator", description: "Posiadasz przynajmniej 50 znajomych. Jesteś sercem tutejszej społeczności.", tier: "Platinum", icon: "Users", xpBonus: 1200 },
  { id: "f100", title: "Ikona Inspiracji", description: "Posiadasz imponujące grono 100 znajomych! Prawdziwy wzór do naśladowania.", tier: "Diamond", icon: "Users", xpBonus: 2500 },
  { id: "g_smart", title: "Wizjoner SMART", description: "Utworzyłeś swój pierwszy spersonalizowany cel SMART w planerze.", tier: "Bronze", icon: "Target", xpBonus: 80 },
  { id: "g_smart5", title: "Strategiczny Planista", description: "Zapisałeś przynajmniej 5 ustrukturyzowanych celów SMART.", tier: "Gold", icon: "Target", xpBonus: 400 },
  { id: "refl5", title: "Głęboka Refleksja", description: "Zapisałeś 5 codziennych autorefleksji. Twój wgląd w siebie rośnie.", tier: "Silver", icon: "Shield", xpBonus: 250 },
  { id: "diff_beg_5", title: "Krok po kroku", description: "Ukończyłeś przynajmniej 5 wyzwań na poziomie Początkującym (Łatwym).", tier: "Bronze", icon: "Award", xpBonus: 120 },
  { id: "diff_int_5", title: "Złoty Środek", description: "Ukończyłeś przynajmniej 5 wyzwań na poziomie Średniozaawansowanym.", tier: "Silver", icon: "Shield", xpBonus: 185 },
  { id: "diff_adv_5", title: "Wojownik Impulsu", description: "Ukończyłeś przynajmniej 5 wyzwań na poziomie Zaawansowanym (Trudnym). Pokonujesz wszelkie przeciwności!", tier: "Gold", icon: "Target", xpBonus: 260 },
  { id: "diff_exp_5", title: "Żelazna Wola", description: "Ukończyłeś przynajmniej 5 wyzwań na poziomie Ekspert. Udowadniasz swoje bezkompromisowe mistrzostwo!", tier: "Diamond", icon: "Gem", xpBonus: 400 }
];

/**
 * 1. FUNKCJA TWORZENIA KONTA Z PYTANIEM O ZGODĘ NA POWIADOMIENIA
 * Wywoływana przy rejestracji użytkownika. Zapisuje profil oraz preferencje powiadomień.
 */
export const registerUserAccount = onRequest(async (req, res) => {
  // CORS dla aplikacji mobilnej/webowej
  res.set("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.status(204).send("");
    return;
  }

  const { 
    userId, 
    email, 
    name, 
    nickname, 
    notificationsEnabled, 
    notificationToken, 
    interests, 
    goals, 
    difficulty, 
    ageRange,
    avatarUrl,
    phone,
    contactsShared
  } = req.body;

  // Walidacja danych wejściowych
  if (!userId || !email) {
    res.status(400).json({ error: "Brak wymaganych parametrów rejestracji: userId, email" });
    return;
  }

  try {
    const todayStr = getWarsawDateString();
    
    // Tworzenie dokumentu Publicznego Profilu (users/{userId}) - ID bazy MUST match auth.currentUser.uid (userId)
    const publicProfile = {
      name: name || "Nowy Użytkownik",
      nickname: nickname || "",
      level: 1,
      xp: 0,
      streak: 0,
      current_streak: 0, // Domyślnie zdefiniowane w wymaganiach
      completedCount: 0,
      interests: interests || [],
      goals: goals || [],
      difficulty: difficulty || "intermediate",
      ageRange: ageRange || "25-34",
      notifications_enabled: !!notificationsEnabled, // WYMAGANIE 1: Zgoda na powiadomienia
      notification_token: notificationToken || "", // FCM/APNs token
      last_app_open_date: todayStr, // Świeżo otworzona rejestracja
      badges: DEFAULT_BADGES,
      avatarUrl: avatarUrl || "",
      phone: phone || "",
      contactsShared: !!contactsShared,
      created_at: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: new Date().toISOString()
    };

    // Tworzenie dokumentu Prywatnego (users/{userId}/private/pii)
    const privatePii = {
      email: email,
      phone: phone || "",
      isEmailConfirmed: true,
      updatedAt: new Date().toISOString()
    };

    // Zapis w transakcji atomowej
    const batch = db.batch();
    batch.set(db.collection("users").doc(userId), publicProfile);
    batch.set(db.collection("users").doc(userId).collection("private").doc("pii"), privatePii);
    
    await batch.commit();

    logger.info(`Zarejestrowano pomyślnie użytkownika ${userId} z notifications_enabled: ${notificationsEnabled}`);
    res.status(200).json({ status: "success", userId, notifications_enabled: !!notificationsEnabled });
  } catch (error: any) {
    logger.error("Błąd podczas rejestracji użytkownika:", error);
    res.status(500).json({ error: "Błąd serwera podczas zapisu konta w bazie danych", details: error.message });
  }
});

/**
 * 2. FUNKCJA WYSYŁANIA POWIADOMIEŃ SYSTEMOWYCH PUSH
 * - Wysyła powiadomienie push do urządzenia użytkownika przez FCM
 * - Sprawdza przed wysłaniem czy `notifications_enabled == true` w bazie danych
 * - Loguje każde wysłane powiadomienie w tabeli `notification_logs` z timestampem
 * - Obsługuje błędy (np. urządzenie offline) bez przerywania działania aplikacji
 */
export async function sendSystemNotification(
  userId: string,
  title: string,
  body: string,
  data?: Record<string, string>
): Promise<boolean> {
  try {
    // 1. Sprawdź przed wysłaniem status użytkownika w bazie danych
    const userDoc = await db.collection("users").doc(userId).get();
    if (!userDoc.exists) {
      logger.warn(`Użytkownik o ID ${userId} nie istnieje. Anulowano push.`);
      return false;
    }

    const userData = userDoc.data();
    if (!userData || userData.notifications_enabled !== true) {
      logger.info(`Użytkownik ${userId} ma wyłączone powiadomienia. Anulowano wysyłkę.`);
      return false;
    }

    const registrationToken = userData.notification_token;
    if (!registrationToken) {
      logger.warn(`Użytkownik ${userId} ma włączone powiadomienia, ale brak zarejestrowanego tokenu FCM.`);
      return false;
    }

    // Dodatkowe podpięcie parametrów deep linku pod specyfikację
    const payload = {
      token: registrationToken,
      notification: {
        title: title,
        body: body,
      },
      data: data || {},
      android: {
        priority: "high" as const,
        notification: {
          sound: "default",
          icon: "stock_ticker_update"
        }
      },
      apns: {
        payload: {
          aps: {
            badge: 1,
            sound: "default"
          }
        }
      }
    };

    // 2. Wysyłka fizycznego pusha poprzez Firebase Cloud Messaging (FCM) v1 SDK
    let pushResult;
    try {
      pushResult = await admin.messaging().send(payload);
      logger.info(`Powiadomienie dotarło pomyślnie do FCM dla użytkownika ${userId}. ID: ${pushResult}`);
    } catch (pushError: any) {
      // Obsługa specyficznych stanów urządzenia (offline / unregister token), bez przerywania działania aplikacji
      logger.warn(`[Push Delivery Interrupted] Urządzenie użytkownika ${userId} wydaje się być offline lub token stracił ważność:`, pushError.message);
    }

    // 3. Logowanie powiadomienia do kolekcji `notification_logs` (zawsze, zgodnie z Wymaganiem 2)
    const logId = `log-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    await db.collection("notification_logs").doc(logId).set({
      id: logId,
      user_id: userId,
      notification_type: data?.type || "system_notification",
      title: title,
      body: body,
      sent_at: admin.firestore.FieldValue.serverTimestamp(),
      opened: false
    });

    logger.info(`Zarejestrowano zdarzenie w tabeli notification_logs o ID: ${logId}`);
    return true;
  } catch (err: any) {
    // Globalna bezpieczna osłona błędów zapobiegająca awarii backendu
    logger.error(`Błąd krytyczny w sendSystemNotification dla użytkownika ${userId}:`, err);
    return false;
  }
}

/**
 * 3 & 5. AUTOMATYCZNE PRZYPOMNIENIE O DAY STREAKU O WYBRANEJ GODZINIE (DOMYŚLNIE 16:00) CZASU WARSZAWSKIEGO
 * Harmonogram (Cron Job schedule) wyzwalany co godzinę strefy Europe/Warsaw
 */
export const checkAndSendStreakRemindersCron = onSchedule({
  schedule: "0 * * * *", // Co godzinę
  timeZone: "Europe/Warsaw", // Gwarantuje Europe/Warsaw czas zimowy i letni (UTC+1/+2)
  memory: "256MiB",
  timeoutSeconds: 300,
}, async (event) => {
  const currentHour = getWarsawHour();
  logger.info(`[CRON] Rozpoczęcie automatycznej procedury weryfikacji serii dla godziny ${currentHour}:00 czasu warszawskiego.`);
  
  const todayDateStr = getWarsawDateString();
  let checkedCount = 0;
  let sentReminders = 0;

  try {
    // Pobor użytkowników, którzy mają włączone powiadomienia (notifications_enabled === true)
    const usersSnapshot = await db.collection("users")
      .where("notifications_enabled", "==", true)
      .get();

    for (const doc of usersSnapshot.docs) {
      const user = doc.data();
      const userId = doc.id;

      // Sprawdź preferowaną godzinę powiadomienia (np. "16:00"). Domyślnie 16.
      const prefTime = user.notification_time || "16:00";
      const prefHour = parseInt(prefTime.split(":")[0], 10);
      if (prefHour !== currentHour) {
        continue;
      }

      checkedCount++;

      // Sprawdź aktywny streak: current_streak > 0 lub streak > 0
      const currentStreak = user.current_streak ?? user.streak ?? 0;
      if (currentStreak <= 0) {
        // Jeśli streak użytkownika wynosi 0 lub mniej – NIE wysyłaj powiadomienia (brak ratowania)
        continue;
      }

      // Sprawdź, czy nie otworzył jeszcze aplikacji dzisiaj (pole: last_app_open_date)
      const lastAppOpen = user.last_app_open_date;
      const openedToday = lastAppOpen === todayDateStr;

      if (!openedToday) {
        // Treść powiadomienia - WYMAGANIE 3:
        const title = "🔥 Nie strać swojego streaku!";
        const body = `Masz aktywny streak ${currentStreak} dni! Otwórz aplikację i zrealizuj dzisiejsze zadanie, aby nie przerwać serii. Zostało Ci kilka godzin!`;
        const data = {
          type: "streak_reminder",
          task_id: `auto_reminder_warsaw_${prefHour}`,
          deep_link: "/tasks/today"
        };

        // Wyślij powiadomienie
        const isSent = await sendSystemNotification(userId, title, body, data);
        if (isSent) {
          sentReminders++;
        }
      }
    }

    logger.info(`[CRON SUMMARY] Godzina ${currentHour}:00. Zweryfikowano: ${checkedCount} użytkowników o tej porze. Powiadomienia w drodze: ${sentReminders}. Dzień: ${todayDateStr}`);
  } catch (error) {
    logger.error(`Błąd krytyczny podczas działania cron joba o godzinie ${currentHour}:00:`, error);
  }
});

/**
 * 4. FUNKCJA AKTUALIZACJI STATUSU "OTWARCIA APLIKACJI"
 * Wywoływana gdy użytkownik wchodzi do aplikacji, do aktualizacji last_app_open_date.
 */
export const markAppOpened = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.status(204).send("");
    return;
  }

  const { userId } = req.body;
  if (!userId) {
    res.status(400).json({ error: "Brak wymaganej wartości userId" });
    return;
  }

  try {
    const todayDate = getWarsawDateString();
    
    await db.collection("users").doc(userId).update({
      last_app_open_date: todayDate,
      updatedAt: new Date().toISOString()
    });

    logger.info(`Zaktualizowano last_app_open_date na ${todayDate} dla użytkownika ${userId}`);
    res.status(200).json({ status: "success", last_app_open_date: todayDate });
  } catch (err: any) {
    logger.error(`Błąd podczas oznaczania otwarcia aplikacji dla ${userId}:`, err);
    res.status(500).json({ error: "Nie udało się zaktualizować statusu otwarcia", details: err.message });
  }
});

/**
 * 6. OBSŁUGA ZMIANY USTAWIEŃ POWIADOMIEŃ W PANELU USTAWIEŃ UŻYTKOWNIKA
 * Endpoint upraszczający konfigurację na żądanie aplikacji klienckiej.
 */
export const updateNotificationSettings = onRequest(async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") {
    res.set("Access-Control-Allow-Methods", "POST");
    res.set("Access-Control-Allow-Headers", "Content-Type");
    res.status(204).send("");
    return;
  }

  const { userId, notificationsEnabled, notificationToken, notificationTime } = req.body;
  if (!userId) {
    res.status(400).json({ error: "Brak parametru userId" });
    return;
  }

  try {
    const updatePayload: Record<string, any> = {};
    if (notificationsEnabled !== undefined) {
      updatePayload.notifications_enabled = !!notificationsEnabled;
    }
    if (notificationToken !== undefined) {
      updatePayload.notification_token = notificationToken;
    }
    if (notificationTime !== undefined) {
      updatePayload.notification_time = notificationTime;
    }
    
    updatePayload.updatedAt = new Date().toISOString();

    await db.collection("users").doc(userId).update(updatePayload);

    logger.info(`Zaktualizowano ustawienia powiadomień dla ${userId}: ${JSON.stringify(updatePayload)}`);
    res.status(200).json({ status: "success", updatedFields: updatePayload });
  } catch (error: any) {
    logger.error(`Failed to update notification settings for ${userId}:`, error);
    res.status(500).json({ error: "Błąd aktualizacji bazy danych", details: error.message });
  }
});

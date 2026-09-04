import { 
  doc, 
  getDoc, 
  setDoc, 
  updateDoc, 
  collection, 
  addDoc, 
  serverTimestamp, 
  getDocs, 
  query, 
  where 
} from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "../firebase";

/**
 * Returns YYYY-MM-DD formatted date string in Europe/Warsaw time zone
 */
export function getWarsawDateString(): string {
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Warsaw",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    });
    return formatter.format(new Date());
  } catch (error) {
    // Fallback if env doesn't support DateTimeFormat timezone
    const now = new Date();
    const WarsawOffsetHours = 2; // Warsaw offset (either +1 or +2), approximate fallbacks
    const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
    const warsawTime = new Date(utcTime + (3600000 * WarsawOffsetHours));
    return warsawTime.toISOString().split("T")[0];
  }
}

/**
 * Returns current hour (0-23) in Europe/Warsaw time zone
 */
export function getWarsawHour(): number {
  try {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: "Europe/Warsaw",
      hour: "numeric",
      hour12: false
    });
    return parseInt(formatter.format(new Date()), 10);
  } catch (error) {
    const now = new Date();
    const WarsawOffsetHours = 2;
    const utcTime = now.getTime() + now.getTimezoneOffset() * 60000;
    const warsawTime = new Date(utcTime + (3600000 * WarsawOffsetHours));
    return warsawTime.getHours();
  }
}

/**
 * WYMAGANIE 4: Aktualizacja statusu "otwarcia aplikacji"
 * Gdy użytkownik otworzy aplikację danego dnia, zaktualizuj pole `last_app_open_date` na bieżącą datę (strefa Europe/Warsaw)
 */
export async function markAppOpened(userId: string): Promise<string> {
  const todayDate = getWarsawDateString();
  const path = `users/${userId}`;
  try {
    const userRef = doc(db, "users", userId);
    await updateDoc(userRef, {
      last_app_open_date: todayDate,
      updatedAt: new Date().toISOString()
    });
    console.log(`[NotificationService] Zaktualizowano last_app_open_date na: ${todayDate} dla ${userId}`);
    return todayDate;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
    return todayDate;
  }
}

/**
 * WYMAGANIE 2: Funkcja wysyłania powiadomień systemowych
 * - Wysyła powiadomienie push do urządzenia użytkownika (Capacitor/FCM)
 * - Sprawdza przed wysłaniem czy `notifications_enabled == true` w bazie danych
 * - Loguje każde wysłane powiadomienie w tabeli `notification_logs` z timestampem
 * - Obsługuje błędy (np. urządzenie offline) bez przerywania działania aplikacji
 */
export async function sendSystemNotification(
  userId: string,
  title: string,
  body: string,
  data?: Record<string, any>
): Promise<boolean> {
  const userPath = `users/${userId}`;
  const logsPath = "notification_logs";

  try {
    // 1. Sprawdź czy użytkownik istnieje i czy ma włączone powiadomienia
    const userRef = doc(db, "users", userId);
    const userSnap = await getDoc(userRef);
    
    if (!userSnap.exists()) {
      console.warn(`[NotificationService] Nie znaleziono użytkownika: ${userId}.`);
      return false;
    }

    const userData = userSnap.data();
    // Explicit opt-in (audit E3/E4): only true after the user actually
    // granted the OS permission (see pushNotificationUtils.ts). Missing or
    // false both mean "no consent" -- functionally identical to `?? false`
    // here, spelled out to match the same fix in duelNotifications.ts.
    const notificationsEnabled = userData.notifications_enabled === true;

    if (!notificationsEnabled) {
      console.log(`[NotificationService] Pominiecie wysyłki do ${userId} - powiadomienia są wyłączone.`);
      return false;
    }

    // Never log the raw FCM/APNs token (audit E6) -- it's a live push credential.
    const hasToken = !!userData.notification_token;

    // 2. Symuluj wysyłkę push (w rzeczywistej aplikacji tutaj następuje strzał do Firebase Cloud Messaging admin SDK lub systemowych powiadomień mobilnych)
    console.log(`[NotificationPush] Sending push to user ${userId} (has token: ${hasToken})`);
    console.log(`[NotificationPush] Tytuł: ${title} | Treść: ${body} | Dane: ${JSON.stringify(data)}`);

    // Wyzwalamy też globalne zdarzenie, by nasza aplikacja mogła odebrać "push" 
    // w locie i pokazać użytkownikowi piękny natywny banner wewnątrz platformy developerskiej!
    if (typeof window !== "undefined") {
      const pushEvent = new CustomEvent("mobile_push_notification_received", {
        detail: {
          title,
          body,
          data,
          sentAt: new Date().toISOString()
        }
      });
      window.dispatchEvent(pushEvent);
    }

    // 3. Loguje każde wysłane powiadomienie w tabeli `notification_logs` z timestampem
    const logId = `log-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    await setDoc(doc(db, "notification_logs", logId), {
      id: logId,
      user_id: userId,
      notification_type: data?.type || "system_notification",
      title: title,
      body: body,
      sent_at: new Date().toISOString(),
      opened: false
    });

    console.log(`[NotificationService] Pomyślnie zalogowano powiadomienie w notification_logs: ${logId}`);
    return true;
  } catch (error) {
    // Obsługuje błędy (np. urządzenie offline) bez przerywania działania aplikacji
    console.error("[NotificationService] Błąd wysyłania lub rejestracji powiadomienia (offline/db):", error);
    return false;
  }
}

/**
 * WYMAGANIE 3 & ZADANIA DOMOWE:
 * Pozwala zasymulować i uruchomić mechanizm przypomnień bezpośrednio z UI dla testów i weryfikacji.
 * checkAndSendStreakReminders()
 */
export async function checkAndSendStreakReminders(): Promise<{ processed: number; sent: number }> {
  let processed = 0;
  let sent = 0;
  const todayDate = getWarsawDateString();
  const currentHour = getWarsawHour();

  try {
    console.log(`[NotificationService] Rozpoczynam sprawdzanie przypomnień o streaku na dzień: ${todayDate} (Aktualna godzina: ${currentHour}:00)`);
    const usersQuery = query(collection(db, "users"));
    const snapshot = await getDocs(usersQuery);

    for (const d of snapshot.docs) {
      const user = d.data();
      const userId = d.id;

      // Sprawdź czy ma włączone powiadomienia
      const hasNotifications = user.notifications_enabled === true;
      if (!hasNotifications) continue;

      // Sprawdź czy preferowana godzina przypomnienia zgadza się z aktualną godziną
      const prefTime = user.notification_time || "16:00";
      const prefHour = parseInt(prefTime.split(":")[0], 10);
      if (prefHour !== currentHour) {
        continue;
      }

      processed++;

      // Sprawdź czy ma aktywny streak (streak > 0 lub current_streak > 0)
      const currentStreak = user.current_streak ?? user.streak ?? 0;
      const hasActiveStreak = currentStreak > 0;
      if (!hasActiveStreak) continue;

      // Sprawdź czy NIE otworzył jeszcze aplikacji dzisiaj
      const lastOpenDate = user.last_app_open_date;
      const openedToday = lastOpenDate === todayDate;

      if (!openedToday) {
        // Użytkownik spełnia wszystkie kryteria! Wyślij powiadomienie
        // Treść powiadomienia z Wymagania 3:
        const title = "🔥 Nie strać swojego streaku!";
        const message = `Masz aktywny streak ${currentStreak} dni! Otwórz aplikację i zrealizuj dzisiejsze zadanie, aby nie przerwać serii. Zostało Ci kilka godzin!`;
        const extraData = {
          type: "streak_reminder",
          task_id: `auto_reminder_${prefHour}`,
          deep_link: "/tasks/today"
        };

        const success = await sendSystemNotification(userId, title, message, extraData);
        if (success) {
          sent++;
        }
      }
    }

    console.log(`[NotificationService] Zakończono sprawdzanie przypomnień o streaku. Przetworzono: ${processed}, Wysyłek: ${sent}`);
    return { processed, sent };
  } catch (error) {
    console.error("[NotificationService] Błąd w checkAndSendStreakReminders:", error);
    return { processed, sent };
  }
}

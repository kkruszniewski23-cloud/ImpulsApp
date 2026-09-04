import { doc, updateDoc } from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "../firebase";

/**
 * Returns YYYY-MM-DD formatted date string in Europe/Warsaw time zone.
 *
 * No try/catch fallback here on purpose (audit G5): the old one hardcoded
 * UTC+2 year-round, wrong for the ~5 months/year Warsaw runs on UTC+1, and
 * on top of that ran the result back through toISOString(), which converts
 * back to UTC and undoes the offset it just added -- the "fallback" value
 * was actually just UTC, not Warsaw. Intl.DateTimeFormat with an IANA time
 * zone is supported in every runtime this app actually ships on (evergreen
 * browsers, Capacitor's WebViews, Node), so the fallback never ran anyway;
 * it just masked what would otherwise have been a loud, fixable error.
 */
export function getWarsawDateString(): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  return formatter.format(new Date());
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


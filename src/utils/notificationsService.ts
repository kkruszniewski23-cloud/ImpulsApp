import { doc, updateDoc } from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "../firebase";
// audit finding #39: this file used to carry its own third, independent
// reimplementation of the exact same Europe/Warsaw day-key logic already in
// dateUtils.ts's getWarsawDayKey (itself a mirror of
// functions/src/domain/xp.ts's server-side copy, audit G4/G5) -- a
// redundant duplicate within the SAME client package, unlike the
// client/server split, which is deliberate (see dateUtils.ts's own header).
import { getWarsawDayKey } from "./dateUtils";

/**
 * WYMAGANIE 4: Aktualizacja statusu "otwarcia aplikacji"
 * Gdy użytkownik otworzy aplikację danego dnia, zaktualizuj pole `last_app_open_date` na bieżącą datę (strefa Europe/Warsaw)
 */
export async function markAppOpened(userId: string): Promise<string> {
  const todayDate = getWarsawDayKey();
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


import { onCall, HttpsError } from "firebase-functions/v2/https";
import { logger } from "firebase-functions";
import { db } from "./admin";
import { getWarsawDayKey } from "./domain/xp";

/**
 * Replaces the client-side updateDoc in StreakCounterWidget.tsx's
 * handleActivateRestDay, which wrote
 * {availableRestDays: <client value - 1>, isRestDayActive: true, restDayDate: <any>}
 * directly to Firestore -- the `availableRestDays > 0` check was only ever a
 * client-side UI guard, never enforced by firestore.rules, so any signed-in
 * user could grant themselves infinite streak protection for free by
 * calling updateDoc directly.
 *
 * Also fixes a dormant bug in the value being replaced: the client wrote
 * `new Date().toDateString()` (e.g. "Fri Sep 06 2026") but every comparison
 * against it (App.tsx's "is this rest day still for today?" checks) compares
 * against getWarsawDayKey() (e.g. "2026-09-06") -- those two formats can
 * never be equal, so a just-activated rest day looked "expired" again the
 * very next time those checks ran (e.g. on the next app reload the same
 * day). Using getWarsawDayKey() here for both makes the comparison actually
 * work.
 */
export const activateRestDay = onCall(async (request) => {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "Musisz być zalogowany.");

  const userRef = db.collection("users").doc(uid);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userRef);
    if (!snap.exists) throw new HttpsError("not-found", "Nie znaleziono profilu użytkownika.");
    const data = snap.data()!;

    if (data.isRestDayActive) {
      throw new HttpsError("failed-precondition", "Dzień regeneracji jest już aktywny!");
    }
    const availableRestDays = data.availableRestDays ?? 1;
    if (availableRestDays <= 0) {
      throw new HttpsError("failed-precondition", "Nie masz dostępnych dni regeneracji!");
    }

    const now = new Date();
    const update = {
      availableRestDays: availableRestDays - 1,
      isRestDayActive: true,
      restDayDate: getWarsawDayKey(now),
      updatedAt: now.toISOString(),
    };
    tx.update(userRef, update);
    return update;
  });

  logger.info(`activateRestDay: ${uid} activated a rest day.`);
  return result;
});

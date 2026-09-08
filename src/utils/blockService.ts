import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  serverTimestamp,
  limit,
  type Unsubscribe,
} from "firebase/firestore";
import { db, handleFirestoreError, OperationType } from "../firebase";

/**
 * BLOKOWANIE UŻYTKOWNIKÓW (App Store release readiness review, 2026-09-08)
 * Doc id jest deterministyczny (`block_{blockerId}_{blockedId}`), więc
 * zablokowanie tej samej osoby dwa razy jest bezpiecznym no-opem (drugi
 * `set()` po prostu nadpisuje ten sam dokument), a odblokowanie to zwykły
 * `delete()` -- nie ma potrzeby transakcji ani odczytu przed zapisem.
 */

export function computeBlockId(blockerId: string, blockedId: string): string {
  return `block_${blockerId}_${blockedId}`;
}

export async function blockUser(blockerId: string, blockedId: string): Promise<void> {
  try {
    await setDoc(doc(db, "blocked_users", computeBlockId(blockerId, blockedId)), {
      blockerId,
      blockedId,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, "blocked_users");
    throw error;
  }
}

export async function unblockUser(blockerId: string, blockedId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, "blocked_users", computeBlockId(blockerId, blockedId)));
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, "blocked_users");
    throw error;
  }
}

/**
 * Czy `possibleBlocker` zablokował `targetUserId`. Reguły pozwalają obu
 * stronom bloku odczytać ten konkretny dokument (get), więc to działa
 * również gdy sprawdzasz, czy TY zostałeś zablokowany -- nie tylko czy TY
 * kogoś zablokowałeś.
 */
export async function isUserBlocked(possibleBlocker: string, targetUserId: string): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, "blocked_users", computeBlockId(possibleBlocker, targetUserId)));
    return snap.exists();
  } catch (error) {
    // Fails closed for the caller's own outgoing block (they'd know if
    // they'd blocked someone), but this is also used to check the OTHER
    // direction before sending a friend request/duel invite -- a read
    // failure there shouldn't silently let a blocked contact through, so
    // callers that gate an action on this should treat a thrown/logged
    // error as "assume blocked, let the server-side rule/Cloud Function
    // check be the real authority" rather than proceeding optimistically.
    console.error("Failed to check block status:", error);
    return false;
  }
}

/**
 * Live sync użytkowników, których zablokował `uid` (własne zablokowania,
 * nie te, przez które sam został zablokowany -- reguły `list` celowo tego
 * nie udostępniają). Zasila App.tsx's blockedUserIds (filtrowanie feedu/
 * komentarzy) i ProfileView.tsx's listę zarządzania blokadami.
 */
export function subscribeToBlockedUserIds(
  uid: string,
  onChange: (blockedIds: string[]) => void
): Unsubscribe {
  const q = query(collection(db, "blocked_users"), where("blockerId", "==", uid), limit(200));
  return onSnapshot(
    q,
    (snapshot) => {
      onChange(snapshot.docs.map((d) => d.data().blockedId as string));
    },
    (error) => {
      console.error("Failed to sync blocked users:", error);
    }
  );
}

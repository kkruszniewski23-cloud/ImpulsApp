import {
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc,
  limit,
  Firestore
} from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType } from "../firebase";

/**
 * ARCHITEKTURA BAZY DANYCH - WYDAJNA WYSZUKIWARKA PO NICKU (Prefiks)
 * Wykonuje indeksowane zapytanie do Firestore oparte na przedziale znaków.
 * Przykładowo dla zapytania "bar" wyszuka wszystkie nicki od "bar" do "bar".
 * Jest to zapytanie o złożoności O(log N) zoptymalizowane pod kątem baz NoSQL.
 *
 * @param searchNickname wpisany fragment nicku
 */
export async function searchUsersByNicknameFromDB(searchNickname: string): Promise<any[]> {
  const qClean = searchNickname.trim().toLowerCase();
  if (!qClean) return [];

  if (!auth.currentUser) {
    console.debug("User is not signed in. Skipping Firestore user prefix search lookup.");
    return [];
  }

  const usersRef = collection(db, "users");

  // Zapytanie oparte na przedziałach (prefix query) w Firestore
  const q = query(
    usersRef,
    where("nicknameLowercase", ">=", qClean),
    where("nicknameLowercase", "<=", qClean + ""),
    limit(15)
  );

  try {
    const querySnapshot = await getDocs(q);
    const matchedUsers: any[] = [];
    querySnapshot.forEach((docSnap) => {
      const data = docSnap.data();
      matchedUsers.push({
        id: docSnap.id,
        name: data.name,
        nickname: data.nickname || "",
        level: data.level || 1,
        xp: data.xp || 0,
        category: data.interests?.[0] || "Rozwój",
        friends: data.friends || [],
        premiumPlan: data.premiumPlan || "free",
        isPremium: data.premiumPlan === "premium"
      });
    });
    return matchedUsers;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, "users_search");
    return [];
  }
}

/**
 * SPECJALISTYCZNE ZAPYTANIE O PROFIL UŻYTKOWNIKA (Zoptymalizowane)
 * Pobiera profil użytkownika na podstawie ID lub dokładnego nicku, pobierając
 * tylko niezbędne atrybuty: Nickname, Poziom, XP oraz Odznaki.
 *
 * @param identifierIdOrNick ID użytkownika lub jego Nickname
 */
export async function getDetailedUserProfile(identifierIdOrNick: string): Promise<any> {
  const cleanId = identifierIdOrNick.trim();
  if (!cleanId) return null;

  if (!auth.currentUser) {
    return null;
  }

  try {
    // 1. Spróbuj pobrać dokument bezpośrednio po UID (najszybsza operacja O(1))
    const userDocRef = doc(db, "users", cleanId);
    const userSnap = await getDoc(userDocRef);

    if (userSnap.exists()) {
      const d = userSnap.data();
      return {
        id: userSnap.id,
        name: d.name,
        nickname: d.nickname || "",
        level: d.level || 1,
        xp: d.xp || 0,
        badges: d.badges || [],
        interests: d.interests || [],
        goals: d.goals || []
      };
    }

    // 2. Jeśli nie znaleziono po UID, wyszukaj po dokładnym polu nickname
    // (nicknameLowercase, nie nickname -- ten sam błąd co w wyszukiwarce
    // prefiksowej powyżej, audit F6).
    const usersRef = collection(db, "users");
    const q = query(usersRef, where("nicknameLowercase", "==", cleanId.toLowerCase()), limit(1));
    const querySnap = await getDocs(q);

    if (!querySnap.empty) {
      const docSnap = querySnap.docs[0];
      const d = docSnap.data();
      return {
        id: docSnap.id,
        name: d.name,
        nickname: d.nickname || "",
        level: d.level || 1,
        xp: d.xp || 0,
        badges: d.badges || [],
        interests: d.interests || [],
        goals: d.goals || []
      };
    }

    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `users/profile/${cleanId}`);
    return null;
  }
}

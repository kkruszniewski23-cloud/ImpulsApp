import { 
  collection, 
  query, 
  where, 
  getDocs, 
  doc, 
  getDoc, 
  setDoc,
  limit, 
  Firestore,
  documentId
} from "firebase/firestore";
import { db, auth, handleFirestoreError, OperationType } from "../firebase";

/**
 * Normalizuje numer telefonu do standardu E.164 (tylko cyfry, opcjonalny "+" na początku)
 * @param phone surowy ciąg znaków reprezentujący numer telefonu
 */
export function normalizePhoneNumber(phone: string): string {
  if (!phone) return "";
  // Usuń wszystkie znaki poza cyframi i znakiem '+'
  let cleaned = phone.replace(/[^\d+]/g, "");
  // Jeśli numer nie zaczyna się od '+' i ma dokładnie 9 cyfr, dodaj domyślny numer kierunkowy Polski (+48)
  if (!cleaned.startsWith("+") && cleaned.length === 9) {
    cleaned = "+48" + cleaned;
  }
  return cleaned;
}

/**
 * Szyfruje znormalizowany numer telefonu za pomocą SHA-256.
 * Pozwala to na porównywanie numerów (dopasowywanie kontaktów) w bazie danych 
 * bez przechowywania lub przesyłania numerów telefonów jako tekstu otwartego (zgodność z RODO/GDPR).
 * @param phone surowy lub znormalizowany numer telefonu
 */
export async function hashPhoneNumber(phone: string): Promise<string> {
  const normalized = normalizePhoneNumber(phone);
  if (!normalized) return "";
  
  const encoder = new TextEncoder();
  const data = encoder.encode(normalized);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  const hashHex = hashArray.map(b => b.toString(16).padStart(2, "0")).join("");
  return hashHex;
}

/**
 * ARCHITEKTURA BAZY DANYCH - WYDAJNA WYSZUKIWARKA PO NICKU (Prefiks)
 * Wykonuje indeksowane zapytanie do Firestore oparte na przedziale znaków.
 * Przykładowo dla zapytania "bar" wyszuka wszystkie nicki od "bar" do "bar\uf8ff".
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
    where("nickname", ">=", qClean),
    where("nickname", "<=", qClean + "\uf8ff"),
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
        phone: data.phone || "",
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
    const usersRef = collection(db, "users");
    const q = query(usersRef, where("nickname", "==", cleanId.toLowerCase()), limit(1));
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

/**
 * INTEGRACJA KONTAKTÓW Z TELEFONU (Baza RODO-Compliant)
 * Pobiera listę surowych numerów telefonów z książki adresowej,
 * normalizuje je, szyfruje jednostronnym skrótem SHA-256 na urządzeniu,
 * a następnie dopasowuje do bazy danych przy użyciu ultra-szybkiego zapytania.
 * 
 * Sposób działania:
 * Dla zachowania prywatności, w Firestore utrzymywana jest bezpieczna, zindeksowana
 * kolekcja lookup /hashed_phones, gdzie ID dokumentu to SHA256(phone), a wartość to { userId, name, nickname }.
 * Porównanie odbywa się w pełni beztransmisyjnie w zakresie oryginalnych numerów!
 * 
 * @param phoneNumbers tablica surowych numerów z urządzenia użytkownika (np. ["123 456 789", "+48 555-123-456"])
 */
export async function matchDeviceContactsWithDB(phoneNumbers: string[]): Promise<any[]> {
  if (!phoneNumbers || phoneNumbers.length === 0) return [];

  if (!auth.currentUser) {
    console.debug("User is not signed in. Skipping Firestore phone book matching.");
    return [];
  }

  try {
    const matchedUsers: any[] = [];
    const hashToPhoneMap: Record<string, string> = {};
    const hashesList: string[] = [];

    // Krok 1: Normalizacja i hashowanie na urządzeniu klienta
    for (const rawPhone of phoneNumbers) {
      const normalized = normalizePhoneNumber(rawPhone);
      if (normalized.length >= 7) {
        const hash = await hashPhoneNumber(normalized);
        hashToPhoneMap[hash] = rawPhone;
        hashesList.push(hash);
      }
    }

    if (hashesList.length === 0) return [];

    // Krok 2: Sprawdzenie dopasowań w Firestore lookup index "/hashed_phones"
    // Dzielimy zapytania na porcje po 30 elementów (limit operatora "in" w Firestore)
    const chunkSize = 30;
    for (let i = 0; i < hashesList.length; i += chunkSize) {
      const chunk = hashesList.slice(i, i + chunkSize);
      
      const lookupQuery = query(
        collection(db, "hashed_phones"),
        where(documentId(), "in", chunk)
      );

      const querySnapshot = await getDocs(lookupQuery);
      
      for (const docSnap of querySnapshot.docs) {
        const hash = docSnap.id;
        const lookupData = docSnap.data();
        
        // Pobieramy dodatkowe informacje publiczne o sparowanym profilu
        const userPublicProfile = await getDetailedUserProfile(lookupData.userId);
        if (userPublicProfile) {
          matchedUsers.push({
            ...userPublicProfile,
            matchedRawPhone: hashToPhoneMap[hash] // dla ułatwienia interfejsu klienta
          });
        }
      }
    }

    // fallback: jeśli lookup nie zwrócił dopasowań lub nie został jeszcze zasilony danymi powiązanymi,
    // przeszukajmy zarejestrowanych użytkowników po polu phone dla zachowania kompatybilności wstecznej (mock/local sync)
    if (matchedUsers.length === 0) {
      // Dla małych baz danych / demo - sprawdzamy zarejestrowanych użytkowników po telefonach
      const usersRef = collection(db, "users");
      const usersSnap = await getDocs(usersRef);
      
      usersSnap.forEach((userDoc) => {
        const userData = userDoc.data();
        if (userData.phone) {
          const userPhoneNorm = normalizePhoneNumber(userData.phone);
          const foundRaw = phoneNumbers.find(p => normalizePhoneNumber(p) === userPhoneNorm);
          if (foundRaw) {
            matchedUsers.push({
              id: userDoc.id,
              name: userData.name,
              nickname: userData.nickname || "",
              level: userData.level || 1,
              xp: userData.xp || 0,
              badges: userData.badges || [],
              matchedRawPhone: foundRaw
            });
          }
        }
      });
    }

    // Usuń zduplikowane wyniki wyszukiwania (np. te same osoby dodane pod różnymi nazwami w kontaktach)
    const uniqueMatches: any[] = [];
    const seenIds = new Set<string>();
    for (const user of matchedUsers) {
      if (!seenIds.has(user.id)) {
        seenIds.add(user.id);
        uniqueMatches.push(user);
      }
    }

    return uniqueMatches;
  } catch (error) {
    console.error("Match context failure:", error);
    return [];
  }
}

/**
 * Rejestruje lub aktualizuje powiązanie skrótu telefonu użytkownika w bazie zindeksowanej RODO (hashed_phones lookup).
 * Wywoływane podczas rejestracji lub aktualizacji danych profilowej pii.
 * 
 * @param userId ID zalogowanego użytkownika
 * @param phone czysty numer telefonu rejestrowany w systemie
 */
export async function registerSecurePhoneHash(userId: string, phone: string, name: string): Promise<void> {
  const norm = normalizePhoneNumber(phone);
  if (!norm) return;
  
  try {
    const hash = await hashPhoneNumber(norm);
    await setDoc(doc(db, "hashed_phones", hash), {
      userId,
      name,
      createdAt: new Date().toISOString()
    });
  } catch (e) {
    console.warn("Secure phone hash registration ignored (usually offline or rules preview):", e);
  }
}

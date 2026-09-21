import React, { useState, useEffect } from "react";
import { 
  Plus, 
  X, 
  Check, 
  Search, 
  Trophy 
} from "lucide-react";
import { db, auth, functions, OperationType, handleFirestoreError, CALLABLE_TIMEOUT_MS } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { feedback } from "../utils/feedbackUtils";
import Modal from "./Modal";
import DuelAvatar from "./DuelAvatar";
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  getDocs,
  limit,
  QueryDocumentSnapshot,
  DocumentData
} from "firebase/firestore";

interface CreateDuelModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUserXp: number;
  onOpenNotifications: (text: string) => void;
}

export default function CreateDuelModal({ 
  isOpen, 
  onClose,
  currentUserXp,
  onOpenNotifications
}: CreateDuelModalProps) {
  // Form State
  const [newDuelOpponent, setNewDuelOpponent] = useState<string>("");
  const [newDuelChallenge, setNewDuelChallenge] = useState<string>("");
  const [newDuelXpStake, setNewDuelXpStake] = useState<number>(100);
  const [newDuelPhysicalStake, setNewDuelPhysicalStake] = useState<string>("");
  const [durationDays, setDurationDays] = useState<1 | 7 | 30>(1);
  const [verificationType, setVerificationType] = useState<'photo' | 'note' | 'honor'>('photo');
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const isOnline = useOnlineStatus();

  // Friends and Users Search State
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [friendsList, setFriendsList] = useState<Array<{ uid: string; name: string; nickname: string; avatarUrl: string; totalXP: number }>>([]);
  const [usersMap, setUsersMap] = useState<Record<string, { name: string; nickname: string; avatarUrl: string; totalXP: number }>>({});

  // Fetch and filter friends dynamically
  useEffect(() => {
    if (!isOpen || !auth.currentUser) return;
    const uid = auth.currentUser.uid;

    const userDocRef = doc(db, "users", uid);
    const unsubscribeUser = onSnapshot(userDocRef, async (userSnap) => {
      if (!userSnap.exists()) {
        setFriendsList([]);
        setUsersMap({});
        return;
      }
      const userData = userSnap.data();
      const rawFriendsList: string[] = userData.friends || [];
      const friendNicknames = Array.from(
        new Set(rawFriendsList.map(f => f.toLowerCase().trim()).filter(Boolean))
      );

      if (friendNicknames.length === 0) {
        setFriendsList([]);
        setUsersMap({});
        return;
      }

      // audit I4: this used to fetch an arbitrary 50-document slice of the
      // whole `users` collection (avatarUrl included, up to 2MB base64 each)
      // on every open, then throw away everything that wasn't actually a
      // friend -- and any friend not among those 50 simply never showed up
      // at all. newDuelOpponent can only ever be set from this friends list
      // (see the click handler below), so querying by the friend nicknames
      // the user's own doc already names is both cheaper and more correct.
      // Firestore's "in" operator caps at 30 values per query, so a large
      // friends list is split into chunks and fetched in parallel.
      try {
        const usersRef = collection(db, "users");
        const CHUNK_SIZE = 30;
        const chunks: string[][] = [];
        for (let i = 0; i < friendNicknames.length; i += CHUNK_SIZE) {
          chunks.push(friendNicknames.slice(i, i + CHUNK_SIZE));
        }

        const snapshots = await Promise.all(
          chunks.map(chunk => getDocs(query(usersRef, where("nicknameLowercase", "in", chunk), limit(CHUNK_SIZE))))
        );

        const newUsersMap: Record<string, { name: string; nickname: string; avatarUrl: string; totalXP: number }> = {};
        const matchingFriends: Array<{ uid: string; name: string; nickname: string; avatarUrl: string; totalXP: number }> = [];

        snapshots.forEach((snapshot) => {
          snapshot.forEach((docSnap) => {
            if (docSnap.id === uid) return;
            const data = docSnap.data();
            const computedTotalXP = data.totalXP !== undefined
              ? data.totalXP
              : ((data.level || 1) - 1) * 200 + (data.xp || 0);
            const entry = {
              name: data.name || data.nickname || "Użytkownik",
              nickname: data.nickname || "uzytkownik",
              avatarUrl: data.avatarUrl || data.photoURL || "",
              totalXP: computedTotalXP
            };
            newUsersMap[docSnap.id] = entry;
            matchingFriends.push({ uid: docSnap.id, ...entry });
          });
        });

        setUsersMap(newUsersMap);
        setFriendsList(matchingFriends);
      } catch (err) {
        console.error("Failed to fetch friends' user docs in CreateDuelModal:", err);
      }
    }, (err) => {
      console.error("Failed to fetch user doc in CreateDuelModal:", err);
    });

    return () => unsubscribeUser();
  }, [isOpen]);

  // Reset form when closed
  useEffect(() => {
    if (!isOpen) {
      setSearchQuery("");
      setNewDuelOpponent("");
      setNewDuelChallenge("");
      setNewDuelXpStake(100);
      setNewDuelPhysicalStake("");
      setDurationDays(1);
      setVerificationType("photo");
      setIsSubmitting(false);
    }
  }, [isOpen]);

  const filteredFriends = friendsList.filter((friend) =>
    friend.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
    friend.nickname.toLowerCase().includes(searchQuery.toLowerCase())
  );

  // Find selected rival in usersMap
  const selectedRivalData = (Object.entries(usersMap) as Array<[string, { name: string; nickname: string; avatarUrl: string; totalXP: number }]>).find(
    ([_, u]) => u.nickname.toLowerCase().trim() === newDuelOpponent.toLowerCase().trim()
  );

  const selectedRival = selectedRivalData ? {
    uid: selectedRivalData[0],
    name: selectedRivalData[1].name,
    nickname: selectedRivalData[1].nickname,
    totalXP: selectedRivalData[1].totalXP
  } : null;

  // Max wager calculation. Found while live-testing duel creation: this used
  // to floor the limit at 50 unconditionally (Math.max(50, ...)), so
  // challenging a friend with less than 50 XP showed a seemingly valid
  // "Limit: 50 XP" slider whose minimum value the opponent could never
  // actually afford -- createDuel's own server-side balance check (correctly)
  // rejected every such attempt with "Ten użytkownik ma za mało XP", but
  // nothing in the UI explained why or prevented trying. rawMaxLimit is the
  // real, unfloored ceiling; canAffordMinStake gates the slider/submit on it.
  const rawMaxLimit = selectedRival ? Math.min(currentUserXp, selectedRival.totalXP) : currentUserXp;
  const canAffordMinStake = rawMaxLimit >= 50;
  const maxLimit = Math.max(50, rawMaxLimit);

  // Auto-capping wager. Deliberately reacts only to rawMaxLimit changing --
  // newDuelXpStake changes on every slider drag, and adding it here would
  // re-run this clamp check (and re-render) on every single drag step
  // instead of just when the ceiling itself moves.
  useEffect(() => {
    if (newDuelXpStake > rawMaxLimit) {
      setNewDuelXpStake(rawMaxLimit);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawMaxLimit]);

  const getCategoryForChallenge = (challenge: string): string => {
    const cLower = challenge.toLowerCase();
    if (cLower.includes("książki") || cLower.includes("czytanie")) return "Edukacja";
    if (cLower.includes("trening") || cLower.includes("siłowy") || cLower.includes("pomp")) return "Sport";
    if (cLower.includes("medytacja") || cLower.includes("oddechowe") || cLower.includes("uważn")) return "Uważność";
    if (cLower.includes("skupieniu") || cLower.includes("deep work") || cLower.includes("zero soc")) return "Praca";
    if (cLower.includes("prysznic") || cLower.includes("hartujący")) return "Dyscyplina";
    return "Rozwój";
  };

  const callCreateDuel = httpsCallable(functions, "createDuel", { timeout: CALLABLE_TIMEOUT_MS });

  const handleCreateDuel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!auth.currentUser || isSubmitting) return;

    if (!newDuelChallenge.trim()) {
      onOpenNotifications("⚠️ Wpisz nazwę wyzwania lub wybierz szybki szablon!");
      return;
    }

    if (!newDuelOpponent.trim()) {
      onOpenNotifications("⚠️ Podaj nazwę użytkownika lub wybierz znajomego!");
      return;
    }

    // Instant client-side feedback only -- createDuel re-checks both
    // balances authoritatively server-side (audit B11/B12). Debiting the
    // stake and creating the duel used to be two separate, uncoordinated
    // writes here (onAddXp + addDoc, no rollback if the second failed); the
    // Cloud Function now does both in one transaction.
    if (currentUserXp < newDuelXpStake) {
      onOpenNotifications("❌ Masz za mało XP, by założyć się o tyle punktów!");
      return;
    }

    // Security/perf audit (2026-09-18, round 13): fail fast instead of
    // letting the opponent lookup + createDuel call hang for ~70s before the
    // SDK's default timeout surfaces a generic error -- see
    // useOnlineStatus's own comment for why this is best-effort, not
    // authoritative.
    if (!isOnline) {
      onOpenNotifications("Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.");
      return;
    }

    setIsSubmitting(true);
    try {
      const usersRef = collection(db, "users");
      const trimmedLower = newDuelOpponent.trim().toLowerCase();
      // audit (independent review, 6th audit round): `nickname` is stored in
      // its ORIGINAL case (only `nicknameLowercase` is normalized), while
      // this input is always lowercased before querying -- so the old
      // query order (`nickname` first) could only ever match an opponent
      // whose nickname happened to already be all-lowercase, meaning
      // "Wyślij wyzwanie" paid for two sequential Firestore round-trips on
      // essentially every click before falling through to the query that
      // actually works. Trying `nicknameLowercase` first fixes the common
      // case; `nickname` stays as a fallback for the (unlikely, but
      // possible for a legacy/edge-case doc) chance it's set without a
      // matching `nicknameLowercase`.
      const q = query(usersRef, where("nicknameLowercase", "==", trimmedLower), limit(1));
      const querySnapshot = await getDocs(q);

      let opponentDoc: QueryDocumentSnapshot<DocumentData> | null = null;
      if (querySnapshot.empty) {
        const q2 = query(usersRef, where("nickname", "==", trimmedLower), limit(1));
        const q2Snap = await getDocs(q2);
        if (q2Snap.empty) {
          onOpenNotifications("❌ Nie znaleziono użytkownika o takim pseudonimie!");
          return;
        }
        opponentDoc = q2Snap.docs[0];
      } else {
        opponentDoc = querySnapshot.docs[0];
      }

      const opponentData = opponentDoc.data();
      const opponentId = opponentDoc.id;

      if (opponentId === auth.currentUser.uid) {
        onOpenNotifications("❌ Nie możesz wyzwać samego siebie!");
        return;
      }

      const opponentTotalXP = opponentData.totalXP !== undefined
        ? opponentData.totalXP
        : ((opponentData.level || 1) - 1) * 200 + (opponentData.xp || 0);

      if (opponentTotalXP < newDuelXpStake) {
        onOpenNotifications("❌ Ten użytkownik ma za mało całkowitego XP, aby podjąć to wyzwanie.");
        return;
      }

      await callCreateDuel({
        opponentId,
        challengeTitle: newDuelChallenge,
        category: getCategoryForChallenge(newDuelChallenge),
        stakeXp: newDuelXpStake,
        physicalStake: newDuelPhysicalStake.trim(),
        durationDays,
        verificationType,
      });

      feedback.medium();
      feedback.playNotify();

      onOpenNotifications(`⚔️ Wyzwanie wysłane do @${opponentData.nickname}! Pojedynek oczekuje na akceptację.`);
      onClose();
    } catch (error: any) {
      if (error?.code?.startsWith("functions/")) {
        onOpenNotifications(`❌ ${error?.message || "Nie udało się utworzyć pojedynku."}`);
      } else {
        handleFirestoreError(error, OperationType.CREATE, "duels");
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen) return null;

  const verificationLabels = {
    photo: "📸 Zdjęcie / Zrzut ekranu",
    note: "📝 Krótka notatka / Opis",
    honor: "🤝 Na słowo honoru"
  };

  return (
    <Modal
      onClose={onClose}
      ariaLabel="Utwórz nowy pojedynek 1v1"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-fadeIn"
    >
      <div className="w-full max-w-sm bg-slate-900 border border-slate-850 rounded-[28px] p-5 shadow-2xl relative space-y-4 text-left max-h-[90vh] overflow-y-auto scrollbar-none">

        <button
          type="button"
          onClick={onClose}
          aria-label="Zamknij"
          className="absolute top-4 right-4 text-slate-400 hover:text-white cursor-pointer p-1"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="space-y-1">
          <h3 className="text-base font-black text-white flex items-center gap-2">
            <Plus className="w-5 h-5 text-indigo-400 shrink-0" />
            Utwórz nowy pojedynek 1v1
          </h3>
          <p className="text-xs text-slate-400 leading-normal break-words whitespace-normal">
            Zasady są proste: obaj robicie codzienne zadanie i rywalizujecie ze sobą!
          </p>
        </div>

        <form onSubmit={handleCreateDuel} className="space-y-4">
          
          {/* Opponent Input */}
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="duel-opponent-search" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
                🔍 Szukaj znajomego do pojedynku
              </label>
              <div className="relative">
                <span className="absolute inset-y-0 left-0 flex items-center pl-3 pointer-events-none">
                  <Search className="w-4 h-4 text-slate-500" />
                </span>
                <input
                  id="duel-opponent-search"
                  type="text"
                  placeholder="Wpisz imię lub nick..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-3 py-2.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              {/* audit H5: labels a list of buttons, not one input -- heading
                  + role="group"/aria-labelledby instead of htmlFor. */}
              <div id="lbl-duel-friend-list" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
                👥 Wybierz rywala z listy znajomych
              </div>
              <div role="group" aria-labelledby="lbl-duel-friend-list" className="max-h-36 overflow-y-auto space-y-1.5 pr-1 scrollbar-thin">
                {filteredFriends.length > 0 ? (
                  filteredFriends.map((friend) => {
                    const isSelected = newDuelOpponent.toLowerCase() === friend.nickname.toLowerCase();
                    return (
                      <button
                        key={friend.uid}
                        type="button"
                        onClick={() => {
                          feedback.selection();
                          feedback.playTap();
                          setNewDuelOpponent(friend.nickname);
                        }}
                        className={`w-full flex items-center justify-between p-2 rounded-xl transition-all border ${
                          isSelected 
                            ? "bg-indigo-600/20 border-indigo-500 text-white" 
                            : "bg-slate-950/40 border-slate-900 text-slate-300 hover:bg-slate-800/40 hover:border-slate-800"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <DuelAvatar 
                            src={friend.avatarUrl} 
                            name={friend.name} 
                            borderColorClass={isSelected ? "border-indigo-400" : "border-slate-800"} 
                            className="w-8 h-8"
                          />
                          <div className="text-left min-w-0 leading-tight">
                            <p className="text-xs font-bold truncate">{friend.name}</p>
                            <p className="text-[10px] text-slate-500 font-mono truncate">
                              @{friend.nickname} | <span className="text-indigo-400 font-bold">{friend.totalXP.toLocaleString()} XP</span>
                            </p>
                          </div>
                        </div>
                        {isSelected && (
                          <Check className="w-4 h-4 text-indigo-400 shrink-0 mr-1" />
                        )}
                      </button>
                    );
                  })
                ) : (
                  <p className="text-xs text-slate-500 text-center py-4 bg-slate-950/20 rounded-xl border border-dashed border-slate-900 leading-normal break-words whitespace-normal px-2">
                    Brak dopasowanych znajomych z XP.
                  </p>
                )}
              </div>
            </div>

            {newDuelOpponent && (
              <div className="bg-indigo-500/10 border border-indigo-500/20 rounded-xl p-2.5 flex items-center justify-between">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
                  Wybrany rywal:
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-extrabold text-indigo-400 font-mono">
                    @{newDuelOpponent}
                  </span>
                  {selectedRival && (
                    <span className="text-[10px] bg-indigo-500/20 text-indigo-300 px-2 py-0.5 rounded-full font-bold">
                      {selectedRival.totalXP.toLocaleString()} XP
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Challenge Title */}
          <div className="space-y-1.5">
            <div className="flex justify-between items-center">
              <label htmlFor="duel-challenge-title" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
                🎯 Nazwa wyzwania rozwojowego
              </label>
              <span className="text-[10px] text-slate-500 font-mono">
                {newDuelChallenge.length}/60
              </span>
            </div>
            <input
              id="duel-challenge-title"
              type="text"
              maxLength={60}
              placeholder="Wpisz własną nazwę wyzwania..."
              value={newDuelChallenge}
              onChange={(e) => setNewDuelChallenge(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
            />

            {/* Dropdown select */}
            <div className="space-y-1 pt-1.5">
              <span className="text-[9px] text-slate-500 block font-sans">
                Wybierz propozycję wyzwania:
              </span>
              <select
                onChange={(e) => {
                  if (e.target.value) {
                    feedback.selection();
                    feedback.playTap();
                    setNewDuelChallenge(e.target.value);
                  }
                }}
                value={
                  [
                    "Trening 45 min",
                    "10 000 kroków",
                    "Zero social mediów",
                    "Zimny prysznic rano",
                    "Rozciąganie pleców przez 15 min",
                    "Brak słodyczy przez 24h",
                    "3 litry wody dziennie",
                    "Zero fast-foodów",
                    "Bieganie 5 km rano",
                    "Praca 3 sesje Pomodoro (75 min)",
                    "Planowanie kolejnego dnia wieczorem",
                    "Czyste biurko i pulpit",
                    "1 godzina głębokiej pracy bez powiadomień",
                    "Przeczytanie 15 stron książki",
                    "Napisanie planu tygodniowego",
                    "Medytacja 10 min rano",
                    "Praktyka wdzięczności (zapisanie 3 rzeczy)",
                    "Pobudka o 6:00 rano",
                    "Nauka języka obcego przez 20 min",
                    "Zapisanie refleksji w dzienniku",
                    "Wyłączenie ekranów 1h przed snem"
                  ].includes(newDuelChallenge)
                    ? newDuelChallenge
                    : ""
                }
                className="w-full bg-slate-950 border border-slate-850 rounded-lg px-2.5 py-1.5 text-xs text-slate-300 font-bold focus:outline-none focus:border-indigo-500 cursor-pointer h-9"
              >
                <option value="">-- Wybierz z listy --</option>
                <optgroup label="🏃‍♂️ Zdrowie i Kondycja" className="bg-slate-950 text-xs">
                  <option value="Trening 45 min">Trening 45 min</option>
                  <option value="10 000 kroków">10 000 kroków</option>
                  <option value="Zimny prysznic rano">Zimny prysznic rano</option>
                  <option value="Rozciąganie pleców przez 15 min">Rozciąganie pleców przez 15 min</option>
                  <option value="Brak słodyczy przez 24h">Brak słodyczy przez 24h</option>
                  <option value="3 litry wody dziennie">3 litry wody dziennie</option>
                  <option value="Zero fast-foodów">Zero fast-foodów</option>
                  <option value="Bieganie 5 km rano">Bieganie 5 km rano</option>
                </optgroup>
                <optgroup label="⏱️ Skupienie i Produktywność" className="bg-slate-950 text-xs">
                  <option value="Zero social mediów">Zero social mediów</option>
                  <option value="Praca 3 sesje Pomodoro (75 min)">Praca 3 sesje Pomodoro (75 min)</option>
                  <option value="Planowanie kolejnego dnia wieczorem">Planowanie kolejnego dnia wieczorem</option>
                  <option value="Czyste biurko i pulpit">Czyste biurko i pulpit</option>
                  <option value="1 godzina głębokiej pracy bez powiadomień">1 godzina głębokiej pracy bez powiadomień</option>
                  <option value="Przeczytanie 15 stron książki">Przeczytanie 15 stron książki</option>
                  <option value="Napisanie planu tygodniowego">Napisanie planu tygodniowego</option>
                </optgroup>
                <optgroup label="🧘‍♂️ Uważność i Rozwój" className="bg-slate-950 text-xs">
                  <option value="Medytacja 10 min rano">Medytacja 10 min rano</option>
                  <option value="Praktyka wdzięczności (zapisanie 3 rzeczy)">Praktyka wdzięczności (zapisanie 3 rzeczy)</option>
                  <option value="Pobudka o 6:00 rano">Pobudka o 6:00 rano</option>
                  <option value="Nauka języka obcego przez 20 min">Nauka języka obcego przez 20 min</option>
                  <option value="Zapisanie refleksji w dzienniku">Zapisanie refleksji w dzienniku</option>
                  <option value="Wyłączenie ekranów 1h przed snem">Wyłączenie ekranów 1h przed snem</option>
                </optgroup>
              </select>
            </div>
          </div>

          {/* A. Duration Selector */}
          <div className="space-y-1.5">
            <div id="lbl-duel-duration" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
              ⏱️ Czas trwania pojedynku
            </div>
            <div role="group" aria-labelledby="lbl-duel-duration" className="grid grid-cols-3 gap-2">
              {([1, 7, 30] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => {
                    feedback.selection();
                    feedback.playTap();
                    setDurationDays(days);
                  }}
                  className={`py-2 rounded-xl text-xs font-bold transition-all border text-center ${
                    durationDays === days
                      ? "bg-indigo-600 border-indigo-500 text-white"
                      : "bg-slate-950 border-slate-850 text-slate-400 hover:bg-slate-800/40"
                  }`}
                >
                  {days === 1 ? "1 dzień" : `${days} dni`}
                </button>
              ))}
            </div>
          </div>

          {/* B. Verification Type Selector */}
          <div className="space-y-1.5">
            <div id="lbl-duel-verification" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
              ✅ Typ wymaganej weryfikacji
            </div>
            <div role="group" aria-labelledby="lbl-duel-verification" className="flex flex-col gap-1.5">
              {(["photo", "note", "honor"] as const).map((type) => (
                <button
                  key={type}
                  type="button"
                  onClick={() => {
                    feedback.selection();
                    feedback.playTap();
                    setVerificationType(type);
                  }}
                  className={`flex items-center gap-2.5 p-2.5 rounded-xl text-xs font-bold transition-all border text-left ${
                    verificationType === type
                      ? "bg-indigo-600/20 border-indigo-500 text-indigo-400"
                      : "bg-slate-950/40 border-slate-900 text-slate-400 hover:bg-slate-800/20"
                  }`}
                >
                  <span className="flex-1">{verificationLabels[type]}</span>
                  {verificationType === type && (
                    <Check className="w-4 h-4 text-indigo-400 shrink-0" />
                  )}
                </button>
              ))}
            </div>
          </div>

          {/* XP Stake Slider */}
          <div className="space-y-2">
            <div className="flex justify-between items-center">
              <label htmlFor="duel-xp-stake" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
                💰 Zakład XP (od każdego gracza)
              </label>
              {selectedRival && canAffordMinStake && (
                <span className="text-[9px] bg-slate-950 text-slate-500 px-2 py-0.5 rounded font-bold">
                  Limit: {maxLimit} XP
                </span>
              )}
            </div>
            {selectedRival && !canAffordMinStake ? (
              <p className="text-[10px] text-rose-400 leading-normal font-medium bg-rose-950/20 border border-rose-500/20 rounded-xl p-3">
                @{selectedRival.nickname} ma za mało XP ({selectedRival.totalXP} XP), aby przyjąć jakikolwiek zakład (minimum 50 XP).
              </p>
            ) : (
              <>
                <div className="flex items-center justify-between bg-slate-950 px-3 py-2.5 rounded-xl border border-slate-800">
                  <span className="text-[11px] text-slate-400 font-bold">Wkład własny:</span>
                  <span className="text-xs font-black text-white">{newDuelXpStake} XP</span>
                </div>
                <input
                  id="duel-xp-stake"
                  type="range"
                  min="50"
                  max={maxLimit}
                  step="50"
                  value={newDuelXpStake}
                  onChange={(e) => {
                    feedback.light();
                    feedback.playTap();
                    setNewDuelXpStake(parseInt(e.target.value));
                  }}
                  className="w-full accent-indigo-500 h-1 bg-slate-950 rounded-lg appearance-none cursor-pointer"
                />
                <p className="text-[9px] text-slate-500 leading-normal font-medium break-words whitespace-normal">
                  Pula po akceptacji rywala wyniesie <strong className="text-indigo-400">{newDuelXpStake * 2} XP</strong>.
                </p>
              </>
            )}
          </div>

          {/* Physical Stake Text with Predefined Chips */}
          <div className="space-y-1.5">
            <label htmlFor="duel-physical-stake" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
              🤝 Stawka fizyczna / zobowiązanie (opcjonalne)
            </label>
            <input
              id="duel-physical-stake"
              type="text"
              placeholder="Np. Przegrany stawia dobrą kawę rano"
              value={newDuelPhysicalStake}
              onChange={(e) => setNewDuelPhysicalStake(e.target.value)}
              maxLength={200}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
            />
            
            {/* Dropdown select */}
            <div className="space-y-1 pt-1.5">
              <span className="text-[9px] text-slate-500 block font-sans">
                Wybierz stawkę (zobowiązanie):
              </span>
              <select
                onChange={(e) => {
                  if (e.target.value) {
                    feedback.selection();
                    feedback.playTap();
                    setNewDuelPhysicalStake(e.target.value);
                  }
                }}
                value={
                  [
                    "☕ Dobra kawa",
                    "🍕 Obiad",
                    "🍰 Domowe ciasto",
                    "🍦 Puchar lodów",
                    "🥤 Zdrowe smoothie",
                    "🍩 Pudełko pączków",
                    "🏋️‍♂️ 100 pompek",
                    "🏃‍♂️ Wspólny bieg 5 km",
                    "🧘‍♀️ 30 minut rozciągania",
                    "🤸‍♂️ Zrobienie stania na rękach",
                    "🚲 Wspólna wycieczka rowerowa",
                    "🧹 Umycie okien",
                    "🧹 Sprzątanie pokoju",
                    "🚗 Umycie auta wygranego",
                    "🛒 Zrobienie zakupów",
                    "💻 Pomoc techniczna (1h)",
                    "🧺 Prasowanie ubrań wygranego",
                    "🎬 Kupienie biletów do kina",
                    "🃏 Noszenie śmiesznego ubrania (1h)",
                    "🎤 Zaśpiewanie karaoke"
                  ].includes(newDuelPhysicalStake)
                    ? newDuelPhysicalStake
                    : ""
                }
                className="w-full bg-slate-950 border border-slate-850 rounded-lg px-2.5 py-1.5 text-xs text-slate-300 font-bold focus:outline-none focus:border-indigo-500 cursor-pointer h-9"
              >
                <option value="">-- Wybierz stawkę --</option>
                <optgroup label="🍕 Jedzenie i Napoje" className="bg-slate-950 text-xs">
                  <option value="☕ Dobra kawa">☕ Dobra kawa</option>
                  <option value="🍕 Obiad">🍕 Obiad</option>
                  <option value="🍰 Domowe ciasto">🍰 Domowe ciasto</option>
                  <option value="🍦 Puchar lodów">🍦 Puchar lodów</option>
                  <option value="🥤 Zdrowe smoothie">🥤 Zdrowe smoothie</option>
                  <option value="🍩 Pudełko pączków">🍩 Pudełko pączków</option>
                </optgroup>
                <optgroup label="🏋️‍♂️ Wysiłek i Sport" className="bg-slate-950 text-xs">
                  <option value="🏋️‍♂️ 100 pompek">🏋️‍♂️ 100 pompek</option>
                  <option value="🏃‍♂️ Wspólny bieg 5 km">🏃‍♂️ Wspólny bieg 5 km</option>
                  <option value="🧘‍♀️ 30 minut rozciągania">🧘‍♀️ 30 minut rozciągania</option>
                  <option value="🤸‍♂️ Zrobienie stania na rękach">🤸‍♂️ Zrobienie stania na rękach</option>
                  <option value="🚲 Wspólna wycieczka rowerowa">🚲 Wspólna wycieczka rowerowa</option>
                </optgroup>
                <optgroup label="🧹 Prace i Pomoc" className="bg-slate-950 text-xs">
                  <option value="🧹 Umycie okien">🧹 Umycie okien</option>
                  <option value="🧹 Sprzątanie pokoju">🧹 Sprzątanie pokoju</option>
                  <option value="🚗 Umycie auta wygranego">🚗 Umycie auta wygranego</option>
                  <option value="🛒 Zrobienie zakupów">🛒 Zrobienie zakupów</option>
                  <option value="💻 Pomoc techniczna (1h)">💻 Pomoc techniczna (1h)</option>
                  <option value="🧺 Prasowanie ubrań wygranego">🧺 Prasowanie ubrań wygranego</option>
                </optgroup>
                <optgroup label="🎉 Inne wyzwania" className="bg-slate-950 text-xs">
                  <option value="🎬 Kupienie biletów do kina">🎬 Kupienie biletów do kina</option>
                  <option value="🃏 Noszenie śmiesznego ubrania (1h)">🃏 Noszenie śmiesznego ubrania (1h)</option>
                  <option value="🎤 Zaśpiewanie karaoke">🎤 Zaśpiewanie karaoke</option>
                </optgroup>
              </select>
            </div>
          </div>

          {/* D. Dynamic Summary Card */}
          <div className="bg-emerald-950/15 border border-emerald-500/20 p-3 rounded-2xl space-y-1">
            <p className="text-[10px] font-black uppercase text-emerald-400 tracking-wider flex items-center gap-1.5">
              <Trophy className="w-3.5 h-3.5 text-emerald-400" /> Podsumowanie wyzwania
            </p>
            <div className="text-[11px] text-slate-300 leading-normal break-words whitespace-normal">
              Rywale: <span className="font-bold text-white">Ty</span> vs <span className="font-bold text-white">{newDuelOpponent ? `@${newDuelOpponent}` : "?"}</span> | 
              Czas: <span className="font-bold text-white">{durationDays} dni</span> | 
              Wkład: <span className="font-bold text-white">{newDuelXpStake} XP</span> (Pula: <span className="font-bold text-white">{newDuelXpStake * 2} XP</span>) | 
              Weryfikacja: <span className="font-bold text-white">{verificationLabels[verificationType]}</span>
            </div>
          </div>

          {/* Submit/Cancel Buttons */}
          <div className="flex gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 rounded-xl border border-slate-800 text-slate-400 hover:text-white text-xs font-bold transition-all cursor-pointer text-center min-h-[44px]"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !canAffordMinStake}
              className="flex-1 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-xs py-3 rounded-xl cursor-pointer shadow-md transition-all text-center min-h-[44px]"
            >
              {isSubmitting ? "Wysyłanie..." : "Wyślij wyzwanie"}
            </button>
          </div>

        </form>
      </div>
    </Modal>
  );
}

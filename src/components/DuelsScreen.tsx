import React, { useState, useEffect, useRef, memo } from "react";
import Modal from "./Modal";
import {
  Shield,
  Users,
  Trophy,
  Zap,
  Plus,
  X,
  Check,
  AlertTriangle,
  TrendingUp,
  Crown,
  HelpCircle,
  Clock,
  Lock
} from "lucide-react";
import { db, auth, functions, OperationType, handleFirestoreError, CALLABLE_TIMEOUT_MS } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import { feedback } from "../utils/feedbackUtils";
import CreateDuelModal from "./CreateDuelModal";
import ActiveDuelScreen from "./ActiveDuelScreen";
import DuelAvatar from "./DuelAvatar";
import {
  collection,
  query,
  where,
  or,
  onSnapshot,
  doc,
  writeBatch,
  serverTimestamp,
  getDocs,
  limit,
  documentId
} from "firebase/firestore";

interface FirestoreDuel {
  id: string;
  player1Id: string;
  player1Name: string;
  player1Nickname: string;
  player1Avatar?: string;
  player1Level?: number;
  player1Streak?: number;
  player1Progress: number;

  player2Id: string;
  player2Name: string;
  player2Nickname: string;
  player2Avatar?: string;
  player2Level?: number;
  player2Streak?: number;
  player2Progress: number;

  challengeTitle: string;
  category: string;
  xpPool: number;
  player1XpBet: number;
  player2XpBet: number;
  physicalStakes: string[];
  status: "pending" | "pending_ultimatum" | "active" | "completed" | "disputed";
  lastActionBy?: string;
  proposedAddedXp?: number;
  proposedReward?: string;
  raisedAt?: string;
  winnerId?: string;
  winnerName?: string;
  startedAt?: string;
  minimumDurationHours?: number;
  createdAt?: string;
  updatedAt?: string;
  durationDays?: number;
  verificationType?: string;
  player1DailyLogs?: any[];
  player2DailyLogs?: any[];
  disputeReason?: string;
  disputeReportedBy?: string;
}

interface DuelsScreenProps {
  userXp: number;
  onOpenNotifications: (text: string) => void;
}

// Mirrors functions/src/duelActions.ts EARLY_SURRENDER_WINDOW_MS: surrender
// within 24h of the start cancels the duel and refunds both stakes.
function isEarlySurrender(duel: { startedAt?: string }): boolean {
  const started = duel.startedAt ? new Date(duel.startedAt).getTime() : NaN;
  return Number.isFinite(started) && Date.now() - started < 24 * 60 * 60 * 1000;
}

function DuelsScreen({ userXp, onOpenNotifications }: DuelsScreenProps) {
  const [loading, setLoading] = useState<boolean>(true);
  const [activeDuels, setActiveDuels] = useState<FirestoreDuel[]>([]);
  const [myCompletedDuels, setMyCompletedDuels] = useState<FirestoreDuel[]>([]);
  const [friendsDuels, setFriendsDuels] = useState<FirestoreDuel[]>([]);

  // Modal State
  const [showRaiseModal, setShowRaiseModal] = useState<boolean>(false);
  const [xpRaiseAmount, setXpRaiseAmount] = useState<number>(100);
  const [selectedPredefinedReward, setSelectedPredefinedReward] = useState<string>("Kawa");
  const [customRewardInput, setCustomRewardInput] = useState<string>("");
  const [selectedDuelId, setSelectedDuelId] = useState<string | null>(null);

  const [showCreateDuelModal, setShowCreateDuelModal] = useState<boolean>(false);
  const [viewingActiveDuel, setViewingActiveDuel] = useState<FirestoreDuel | null>(null);

  // F18: dispute report modal state
  const [showDisputeModal, setShowDisputeModal] = useState<boolean>(false);
  const [disputeDuelId, setDisputeDuelId] = useState<string | null>(null);
  const [disputeReasonInput, setDisputeReasonInput] = useState<string>("");

  // Map of duel-participant uid -> display name/avatar, populated on demand
  // below once the duel lists have loaded.
  const [usersMap, setUsersMap] = useState<Record<string, { name: string; nickname: string; avatarUrl: string }>>({});

  // Real-time Firestore Listeners (The duels collection)
  useEffect(() => {
    if (!auth.currentUser) {
      setLoading(false);
      return;
    }
    const uid = auth.currentUser.uid;

    const duelsRef = collection(db, "duels");

    // audit I3: this used to listen to the entire duels collection with no
    // filter just to derive "my duels" by filtering client-side -- every
    // signed-in user downloaded every duel in the app (including strangers'
    // stakes and nicknames) on every load, and every write to any duel
    // re-sent the whole snapshot to every connected client. `q` was already
    // built correctly (server-side filtered to just this user) and simply
    // never used.
    const q = query(
      duelsRef,
      or(where("player1Id", "==", uid), where("player2Id", "==", uid)),
      limit(100)
    );
    const unsubscribeMine = onSnapshot(q, (snapshot) => {
      const list: FirestoreDuel[] = [];
      snapshot.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() } as FirestoreDuel);
      });
      list.sort((a, b) => {
        const dateA = a.updatedAt || a.createdAt || "";
        const dateB = b.updatedAt || b.createdAt || "";
        return dateB.localeCompare(dateA);
      });
      setActiveDuels(list.filter(d => d.status !== "completed"));
      setMyCompletedDuels(list.filter(d => d.status === "completed"));
      setLoading(false);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "duels");
      setLoading(false);
    });

    // "Friends' duels" feed: used to be orderBy("updatedAt","desc"),
    // limit(50) with no player filter at all -- despite the "Pojedynki
    // Twoich Znajomych" label, that showed the 50 most recently updated
    // duels app-wide, not actual friends (independent review,
    // 2026-09-07). Real friend-scoping isn't expressible as a client
    // Firestore query (see firestore.rules' duels `list` rule comment), so
    // this now calls a Cloud Function that does the friend_requests join
    // server-side under the Admin SDK. Trade-off: fetch-on-demand instead
    // of realtime -- refetches on mount only, unlike the "my duels"
    // listener above.
    const callGetFriendsDuelsFeed = httpsCallable(functions, "getFriendsDuelsFeed", { timeout: CALLABLE_TIMEOUT_MS });
    callGetFriendsDuelsFeed()
      .then((response) => {
        const result = response.data as { duels: FirestoreDuel[] };
        setFriendsDuels(result.duels || []);
      })
      .catch((error) => {
        handleFirestoreError(error, OperationType.GET, "getFriendsDuelsFeed");
      });

    return () => {
      unsubscribeMine();
    };
  }, []);

  // audit I4: this used to grab an arbitrary limit(50) slice of the whole
  // `users` collection once on mount -- most of those 50 had nothing to do
  // with this account's duels, and any participant not among them silently
  // fell back to a raw uid instead of a name/avatar. Once the duel lists
  // above have loaded, the exact set of participant uids is already known;
  // fetch only those, in parallel chunks of <=30 (Firestore's "in" cap), and
  // skip any uid already cached from a previous run of this effect.
  //
  // attemptedIdsRef (independent round-9 audit): this used to compute
  // idsToFetch as "needed but not already a key in usersMap" and depend on
  // usersMap itself -- the exact same unbounded-refetch-loop bug already
  // fixed in AdminPanel.tsx's DuelsManager (independent audit round 7).
  // A duel referencing a uid with no users/{uid} doc (a deleted account --
  // deleteUserAccount.ts deliberately keeps completed/cancelled duel
  // records around for the survivor, uid and all) never gets a key added to
  // usersMap, so every .then() still produces a content-different-but-
  // reference-different usersMap update (even chunks with nothing new still
  // spread into a new object), which re-triggers this same effect, which
  // sees that id still "not fetched" and re-fetches it forever, one
  // round-trip per render, for as long as this screen stays mounted.
  // Tracking attempted ids separately (regardless of whether the fetch
  // actually found a doc) lets idsToFetch converge to empty, and dropping
  // usersMap from the dependency array means this effect only reacts to the
  // duel lists actually introducing new participant ids, not to its own
  // writes.
  const attemptedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const neededIds = new Set<string>();
    [...activeDuels, ...myCompletedDuels, ...friendsDuels].forEach((d) => {
      if (d.player1Id) neededIds.add(d.player1Id);
      if (d.player2Id) neededIds.add(d.player2Id);
    });

    const idsToFetch = Array.from(neededIds).filter((id) => !attemptedIdsRef.current.has(id));
    if (idsToFetch.length === 0) return;
    idsToFetch.forEach((id) => attemptedIdsRef.current.add(id));

    const CHUNK_SIZE = 30;
    const chunks: string[][] = [];
    for (let i = 0; i < idsToFetch.length; i += CHUNK_SIZE) {
      chunks.push(idsToFetch.slice(i, i + CHUNK_SIZE));
    }

    Promise.all(
      chunks.map((chunk) =>
        getDocs(query(collection(db, "users"), where(documentId(), "in", chunk), limit(CHUNK_SIZE)))
      )
    ).then((snapshots) => {
      const found = snapshots.some((snapshot) => !snapshot.empty);
      if (!found) return;
      setUsersMap((prev) => {
        const next = { ...prev };
        snapshots.forEach((snapshot) => {
          snapshot.forEach((docSnap) => {
            const data = docSnap.data();
            next[docSnap.id] = {
              name: data.name || data.nickname || "Użytkownik",
              nickname: data.nickname || "uzytkownik",
              avatarUrl: data.avatarUrl || data.photoURL || ""
            };
          });
        });
        return next;
      });
    }).catch((error) => {
      console.error("Error fetching users map in DuelsScreen:", error);
    });
  }, [activeDuels, myCompletedDuels, friendsDuels]);

  // Helper function to update opponent XP
  // Every action below is now a call to a Cloud Function (resolveDuelAction)
  // instead of a direct Firestore write: it's the function, not the client,
  // that debits/credits XP and flips duel status now (audit B9/B10 -- a
  // player could previously declare themselves the winner and set an
  // arbitrary pool directly). userXp pre-checks stay as instant client-side
  // feedback; the function re-checks authoritatively regardless.
  const callDuelAction = httpsCallable(functions, "resolveDuelAction", { timeout: CALLABLE_TIMEOUT_MS });
  const isOnline = useOnlineStatus();

  // Security/perf audit (2026-09-18, round 13): fail fast instead of letting
  // a duel action hang for ~70s before the SDK's default timeout surfaces a
  // generic error -- see useOnlineStatus's own comment for why this is
  // best-effort, not authoritative. Every handler below already funnels
  // through callDuelAction and already catches on `error?.message`, so
  // throwing a shaped error here surfaces the right text through each
  // existing catch block without touching them individually.
  const callDuelActionGuarded = (data: unknown): ReturnType<typeof callDuelAction> => {
    if (!isOnline) {
      return Promise.reject({ message: "Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie." });
    }
    return callDuelAction(data);
  };

  // HIGH fix (security/perf audit round 15): this was the one mutating duel
  // action in this file missing the pendingDuelActionIdsRef guard every
  // sibling action (handleAcceptUltimatum, handleSurrender,
  // handleReportDispute, handleAcceptInvite, handleDeclineInvite,
  // handleCancelChallenge below) already has -- a double-tap on "Zatwierdź
  // podbicie" (plausible exactly on the slow connection that causes
  // double-taps) could fire two concurrent raise_stake calls before the
  // first resolves and the modal closes.
  const handleRaiseStake = async (duelId: string, addedXp: number, customReward: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    if (userXp < addedXp) {
      onOpenNotifications("❌ Masz za mało XP, aby podbić stawkę o tyle punktów!");
      return;
    }

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "raise_stake", addedXp, customReward });
      feedback.medium();
      feedback.playNotify();
      onOpenNotifications(`🚀 ${response.data?.message || "Podbiłeś stawkę!"}`);
      setShowRaiseModal(false);
      setSelectedDuelId(null);
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się podbić stawki."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  const handleAcceptUltimatum = async (duelId: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    const duel = activeDuels.find(d => d.id === duelId);
    if (duel && userXp < (duel.proposedAddedXp || 0)) {
      onOpenNotifications("❌ Masz za mało XP, by wyrównać podbicie rywala!");
      return;
    }

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "accept_ultimatum" });
      feedback.success();
      feedback.playSuccess();
      onOpenNotifications(`⚔️ ${response.data?.message || "Zaakceptowałeś ultimatum!"}`);
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się zaakceptować ultimatum."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  // Audit round 16: withdraw_raise -- the rival has 24h to answer a raise;
  // after that the raiser can take it back instead of the duel staying
  // frozen forever (see duelActions.ts).
  const handleWithdrawRaise = async (duelId: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "withdraw_raise" });
      onOpenNotifications(`↩️ ${response.data?.message || "Wycofałeś podbicie."}`);
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się wycofać podbicia."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  const handleSurrender = async (duelId: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "surrender" });
      feedback.warning();
      feedback.playWarning();
      onOpenNotifications(`🏳️ ${response.data?.message || "Poddałeś pojedynek."}`);
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się poddać pojedynku."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  const handleReportDispute = async (duelId: string, reason: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "report_dispute", reason });
      feedback.warning();
      feedback.playWarning();
      onOpenNotifications(`⚖️ ${response.data?.message || "Zgłoszono spór."}`);
      setShowDisputeModal(false);
      setDisputeDuelId(null);
      setDisputeReasonInput("");
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się zgłosić sporu."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  // Security/perf audit (2026-09-18, round 13): firestore.rules now rate-
  // limits this write to once per 3s (see that rule's own comment) --
  // dragging the range input below fires onChange on every step, so writing
  // on every single event would mostly hit permission-denied (harmless,
  // just console noise -- see handleFirestoreError) but could also drop the
  // LAST value of a fast drag entirely if it landed inside the cooldown
  // window right after an earlier step's write. Debouncing the actual write
  // coalesces a drag into one write of the final value, comfortably inside
  // the rate limit for any realistic interaction.
  // Security/perf audit round 14 (MEDIUM): handleAcceptInvite/
  // handleDeclineInvite/handleCancelChallenge/handleAcceptUltimatum/
  // handleSurrender/handleReportDispute had no in-flight guard, unlike
  // App.tsx's handleReactToPost (pendingReactionPostIdsRef) or AdminPanel's
  // actionInProgress -- their buttons weren't disabled while a call was
  // pending either. duelActions.ts (Cloud Function) is already transaction-
  // safe against this (it re-checks duel.status inside the transaction, so
  // a rapid double-tap can't double-process -- no double payout, no double
  // status transition), so this is UX polish only: without it, a fast
  // second tap on an already-in-flight action gets rejected with a
  // failed-precondition error toast ("Ten pojedynek nie oczekuje już na
  // akceptację" etc.) for an action that, in fact, already succeeded via
  // the first call. Mirrors pendingReactionPostIdsRef's exact shape: a
  // Set of duelIds with an in-flight action, since at most one of these
  // six mutually-exclusive actions can sensibly apply to a given duel at
  // a time.
  const pendingDuelActionIdsRef = useRef<Set<string>>(new Set());

  const progressDebounceTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  useEffect(() => {
    const timers = progressDebounceTimers.current;
    return () => {
      Object.values(timers).forEach(clearTimeout);
    };
  }, []);
  const handleUpdateProgress = (duelId: string, progress: number) => {
    if (!auth.currentUser) return;
    const duel = activeDuels.find(d => d.id === duelId);
    if (!duel) return;

    if (progressDebounceTimers.current[duelId]) {
      clearTimeout(progressDebounceTimers.current[duelId]);
    }
    progressDebounceTimers.current[duelId] = setTimeout(async () => {
      if (!auth.currentUser) return;
      try {
        const isPlayer1 = duel.player1Id === auth.currentUser.uid;
        const duelRef = doc(db, "duels", duelId);
        // audit (independent review, 2026-09-07): firestore.rules' update rule
        // for duels intentionally allows ONLY player1Progress/player2Progress
        // (a cosmetic legacy slider) -- writing `updatedAt` alongside it here
        // made every single progress update fail with permission-denied,
        // since diff().affectedKeys() then included a key outside hasOnly().
        //
        // Batched with the rate_limits/{uid}.lastDuelProgressAt stamp (round
        // 13), same pattern as posts/comments/notifications above.
        const progressBatch = writeBatch(db);
        progressBatch.update(duelRef, {
          [isPlayer1 ? "player1Progress" : "player2Progress"]: progress
        });
        progressBatch.set(doc(db, "rate_limits", auth.currentUser.uid), { lastDuelProgressAt: serverTimestamp() }, { merge: true });
        await progressBatch.commit();

        feedback.light();
        feedback.playTap();
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `duels/${duelId}`);
      }
    }, 500);
  };

  const handleAcceptInvite = async (duelId: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    const duel = activeDuels.find(d => d.id === duelId);
    if (duel && userXp < duel.player2XpBet) {
      onOpenNotifications("❌ Masz za mało XP, aby zaakceptować to wyzwanie!");
      return;
    }

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "accept_invite" });
      feedback.success();
      feedback.playSuccess();
      onOpenNotifications(`⚔️ ${response.data?.message || "Zaakceptowałeś pojedynek!"}`);
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się zaakceptować pojedynku."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  const handleDeclineInvite = async (duelId: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "decline_invite" });
      feedback.warning();
      feedback.playWarning();
      onOpenNotifications(`❌ ${response.data?.message || "Odrzuciłeś wyzwanie."}`);
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się odrzucić wyzwania."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  const handleCancelChallenge = async (duelId: string) => {
    if (!auth.currentUser) return;
    if (pendingDuelActionIdsRef.current.has(duelId)) return;

    pendingDuelActionIdsRef.current.add(duelId);
    try {
      const response: any = await callDuelActionGuarded({ duelId, action: "cancel" });
      feedback.warning();
      feedback.playWarning();
      onOpenNotifications(`✅ ${response.data?.message || "Anulowano wyzwanie."}`);
    } catch (error: any) {
      onOpenNotifications(`❌ ${error?.message || "Nie udało się anulować wyzwania."}`);
    } finally {
      pendingDuelActionIdsRef.current.delete(duelId);
    }
  };

  const handleRaiseSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDuelId) return;
    const rewardToAdd = customRewardInput.trim() !== "" ? customRewardInput.trim() : selectedPredefinedReward;
    handleRaiseStake(selectedDuelId, xpRaiseAmount, rewardToAdd);
  };

  if (loading) {
    return (
      <div className="w-full h-64 flex flex-col items-center justify-center text-slate-400 gap-3 font-sans">
        <div className="w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
        <span className="text-xs font-bold uppercase tracking-wider font-mono">Ładowanie pojedynków...</span>
      </div>
    );
  }

  if (!auth.currentUser) {
    return (
      <div className="p-6 text-center text-slate-400 font-sans">
        <Lock className="w-8 h-8 mx-auto mb-2 text-indigo-400" />
        <p className="text-sm">Zaloguj się, aby brać udział w pojedynkach 1v1 PvP!</p>
      </div>
    );
  }

  return (
    <div className="w-full max-w-md mx-auto space-y-5 px-3 py-4 font-sans animate-fadeIn">
      
      {/* Header and explanation */}
      <div className="p-5 rounded-3xl bg-slate-900 border border-slate-800/80 shadow-lg relative overflow-hidden flex flex-col items-center text-center gap-4">
        <div className="absolute top-0 right-0 w-48 h-48 bg-indigo-500/5 rounded-full blur-2xl pointer-events-none" />
        
        {/* Trophy icon container */}
        <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center justify-center shrink-0 shadow-md">
          <Trophy className="w-7 h-7" />
        </div>

        {/* Text description */}
        <div className="space-y-2 w-full min-w-0">
          <span className="inline-block text-[10px] font-bold text-indigo-400 bg-indigo-500/10 px-3 py-1 rounded-full border border-indigo-500/20 tracking-wider uppercase font-mono">
            Elitarna Ścieżka Rozwoju • PvP
          </span>
          <h2 className="text-lg font-black text-white tracking-tight break-words whitespace-normal">
            Pojedynki 1v1: Osobiste Mistrzostwo
          </h2>
          <p className="text-xs text-slate-400 leading-relaxed break-words whitespace-normal">
            Rzuć wyzwanie znajomym. Załóż się o punkty doświadczenia XP oraz fizyczne nagrody. <strong>Zwycięzca zgarnia całą pulę!</strong>
          </p>
        </div>

        {/* Create Duel Button */}
        <div className="w-full pt-1">
          <button
            type="button"
            onClick={() => setShowCreateDuelModal(true)}
            className="w-full justify-center flex items-center gap-2 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs py-3 px-5 rounded-xl cursor-pointer shadow-md transition-all active:scale-95 min-h-[44px]"
          >
            <Plus className="w-4 h-4 shrink-0" />
            <span className="whitespace-nowrap">Utwórz nowy pojedynek</span>
          </button>
        </div>
      </div>

      {/* Main Stack: Active Duel & Sidebars stacked vertically */}
      <div className="flex flex-col gap-5">
        
        <div className="flex flex-col gap-3">
          <h3 className="text-xs font-extrabold text-slate-400 font-mono tracking-wider uppercase flex items-center gap-1.5">
            <Zap className="w-3.5 h-3.5 text-amber-500 shrink-0 animate-pulse" />
            Pojedynki w toku
          </h3>
        </div>

        {/* Real Dynamic PvP rendering */}
        {activeDuels.length > 0 ? (
          activeDuels.map((duel) => {
            const isPlayer1 = duel.player1Id === auth.currentUser?.uid;
            
            // Resolve Me vs Opponent details dynamically with live fallback
            const myLiveUser = usersMap[isPlayer1 ? duel.player1Id : duel.player2Id];
            const opponentLiveUser = usersMap[isPlayer1 ? duel.player2Id : duel.player1Id];

            const myName = myLiveUser?.name || (isPlayer1 ? duel.player1Name : duel.player2Name);

            const myAvatar = myLiveUser?.avatarUrl || (isPlayer1 ? duel.player1Avatar : duel.player2Avatar);
            const myLevel = isPlayer1 ? duel.player1Level : duel.player2Level;
            const myStreak = isPlayer1 ? duel.player1Streak : duel.player2Streak;
            const myProgress = isPlayer1 ? duel.player1Progress : duel.player2Progress;

            const opponentName = opponentLiveUser?.name || (isPlayer1 ? duel.player2Name : duel.player1Name);
            const opponentNickname = opponentLiveUser?.nickname || (isPlayer1 ? duel.player2Nickname : duel.player1Nickname);
            const opponentAvatar = opponentLiveUser?.avatarUrl || (isPlayer1 ? duel.player2Avatar : duel.player1Avatar);
            const opponentLevel = isPlayer1 ? duel.player2Level : duel.player1Level;
            const opponentStreak = isPlayer1 ? duel.player2Streak : duel.player1Streak;
            const opponentProgress = isPlayer1 ? duel.player2Progress : duel.player1Progress;

            const lastActionByNickname = duel.lastActionBy === duel.player1Id ? duel.player1Nickname : duel.player2Nickname;

            return (
              <div key={duel.id} className="p-4 rounded-3xl bg-slate-900 border-2 border-indigo-500/40 shadow-lg relative overflow-hidden flex flex-col gap-5">
                
                {/* Background glowing effects */}
                <div className="absolute -top-12 -left-12 w-48 h-48 bg-indigo-600/10 rounded-full blur-3xl pointer-events-none" />
                <div className="absolute -bottom-12 -right-12 w-48 h-48 bg-red-600/5 rounded-full blur-3xl pointer-events-none" />

                {/* Opponents profile heads-up match */}
                <div className="flex items-center justify-between gap-2 relative z-10 w-full">
                  
                  {/* Me */}
                  <div className="flex flex-col items-center gap-1.5 flex-1 min-w-0 text-center">
                    <div className="relative">
                      <DuelAvatar 
                        src={myAvatar} 
                        name={myName || "Ty"} 
                        borderColorClass="border-indigo-500" 
                        className="w-12 h-12"
                      />
                      <span className="absolute -bottom-1 -right-1 bg-indigo-600 text-[8px] px-1.5 py-0.5 rounded-full font-mono font-bold text-white border border-slate-900">
                        LVL {myLevel || 1}
                      </span>
                    </div>
                    <div className="w-full min-w-0">
                      <h4 className="text-xs font-black text-white truncate">{myName}</h4>
                      <span className="text-[9px] text-indigo-400 font-bold font-mono block">Streak: {myStreak || 0} dni</span>
                    </div>
                  </div>

                  {/* VS Badge */}
                  <div className="w-9 h-9 rounded-full bg-slate-950 border border-slate-800/80 flex items-center justify-center shrink-0">
                    <span className="text-xs font-black text-red-500 font-mono italic animate-pulse">VS</span>
                  </div>

                  {/* Opponent */}
                  <div className="flex flex-col items-center gap-1.5 flex-1 min-w-0 text-center">
                    <div className="relative">
                      <DuelAvatar 
                        src={opponentAvatar} 
                        name={opponentName || "Rywal"} 
                        borderColorClass="border-rose-500" 
                        className="w-12 h-12"
                      />
                      <span className="absolute -bottom-1 -left-1 bg-rose-600 text-[8px] px-1.5 py-0.5 rounded-full font-mono font-bold text-white border border-slate-900">
                        LVL {opponentLevel || 1}
                      </span>
                    </div>
                    <div className="w-full min-w-0">
                      <h4 className="text-xs font-black text-white truncate">{opponentName}</h4>
                      <span className="text-[9px] text-rose-400 font-bold font-mono block">Streak: {opponentStreak || 0} dni</span>
                    </div>
                  </div>

                </div>

                {/* Task Title Under Duel */}
                <div className="bg-slate-950 p-4 rounded-2xl border border-slate-800/60 text-center space-y-2">
                  <span className="text-[9px] font-mono font-bold text-slate-500 uppercase tracking-widest block">
                    WYBRANE WYZWANIE POJEDYNKU
                  </span>
                  <h3 className="text-sm font-black text-white break-words whitespace-normal leading-snug">
                    {duel.challengeTitle}
                  </h3>
                  <p className="text-[10px] text-slate-400 leading-normal break-words whitespace-normal">
                    Kategoria: <strong className="text-indigo-400">{duel.category}</strong>. System automatycznie weryfikuje ukończenie na podstawie Dziennika.
                  </p>
                </div>

                {/* Prize Pool Section */}
                <div className="p-4 rounded-2xl bg-slate-950 border border-indigo-500/30 text-center space-y-4 relative overflow-hidden shadow-inner">
                  <div className="absolute top-0 inset-x-0 h-[1px] bg-gradient-to-r from-transparent via-indigo-500 to-transparent" />
                  
                  <span className="text-[10px] font-bold text-indigo-400 uppercase tracking-wider font-mono flex items-center justify-center gap-1.5 leading-normal">
                    <Crown className="w-3.5 h-3.5 text-amber-400 animate-bounce shrink-0" />
                    Zwycięzca zgarnia całą pulę
                  </span>

                  {/* Massive total XP pool */}
                  <div className="py-1">
                    <div className="inline-flex items-center gap-2 bg-indigo-500/10 border border-indigo-500/20 rounded-2xl px-5 py-3 shadow-md">
                      <span className="text-2xl font-black tracking-tight text-white">
                        💰 {duel.xpPool} XP
                      </span>
                    </div>
                    <div className="flex flex-col gap-1 mt-3 text-[10px] font-mono text-slate-500">
                      <span>Twój wkład: <strong className="text-indigo-400 font-bold">{isPlayer1 ? duel.player1XpBet : duel.player2XpBet} XP</strong></span>
                      <span>Wkład rywala: <strong className="text-rose-400 font-bold">{isPlayer1 ? duel.player2XpBet : duel.player1XpBet} XP</strong></span>
                    </div>
                  </div>

                  {/* Accumulated physical stakes */}
                  {duel.physicalStakes && duel.physicalStakes.length > 0 && (
                    <div className="border-t border-slate-900/85 pt-3.5 space-y-2">
                      <h5 className="text-[10px] font-bold text-slate-500 uppercase tracking-widest font-mono">
                        Stawka fizyczna / zobowiązania:
                      </h5>
                      <div className="flex flex-wrap justify-center gap-1.5">
                        {duel.physicalStakes.map((stake, idx) => (
                          <span 
                            key={idx} 
                            className="px-2.5 py-1.5 rounded-full bg-slate-900 border border-slate-800 text-[10px] font-bold text-slate-300 flex items-center gap-1 shadow-sm break-words whitespace-normal"
                          >
                            🤝 {stake}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                </div>

                {/* Conditional State Rendering */}
                {duel.status === "pending" ? (
                  // 1. Pending Invite State
                  !isPlayer1 ? (
                    <div className="p-4 rounded-2xl bg-indigo-950/40 border border-indigo-500/30 space-y-3">
                      <div className="text-center space-y-1">
                        <h4 className="text-xs font-bold text-indigo-300 uppercase tracking-wider font-mono">Otrzymałeś wyzwanie!</h4>
                        <p className="text-xs text-slate-400">Dołącz do pojedynku o stawkę <strong>{duel.player2XpBet} XP</strong>!</p>
                      </div>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => handleAcceptInvite(duel.id)}
                          className="flex-grow bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer shadow-md min-h-[44px]"
                        >
                          Akceptuj
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeclineInvite(duel.id)}
                          className="flex-grow bg-slate-950 hover:bg-rose-950 border border-slate-800 text-slate-400 hover:text-rose-200 font-bold text-xs py-3 px-3 rounded-xl cursor-pointer min-h-[44px]"
                        >
                          Odrzuć
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 rounded-2xl bg-slate-950 border border-slate-850 text-center space-y-3">
                      <div className="space-y-1">
                        <Clock className="w-5 h-5 text-amber-500 mx-auto animate-pulse" />
                        <h4 className="text-xs font-bold text-slate-400">Oczekiwanie na akceptację</h4>
                        <p className="text-[10px] text-slate-500 leading-normal">
                          @{opponentNickname} musi zaakceptować Twoje wyzwanie, abyście mogli rozpocząć walkę.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleCancelChallenge(duel.id)}
                        className="w-full bg-slate-900 hover:bg-rose-950/40 border border-slate-800 hover:border-rose-500/30 text-rose-400 font-bold text-xs py-2.5 px-3 rounded-xl cursor-pointer transition-all text-center min-h-[44px] flex items-center justify-center gap-1.5"
                      >
                        <X className="w-4.5 h-4.5 shrink-0" />
                        <span>Anuluj wyzwanie</span>
                      </button>
                    </div>
                  )
                ) : duel.status === "pending_ultimatum" ? (
                  // 2. Pending Ultimatum State
                  duel.lastActionBy !== auth.currentUser?.uid ? (
                    <div className="p-4 rounded-2xl bg-rose-950/40 border border-rose-500/30 space-y-3.5 animate-fadeIn relative overflow-hidden">
                      <div className="absolute top-0 right-0 w-32 h-32 bg-rose-500/5 rounded-full blur-2xl pointer-events-none" />
                      
                      <div className="flex gap-2.5 items-start">
                        <div className="w-8 h-8 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center shrink-0">
                          <AlertTriangle className="w-4 h-4 text-rose-400 animate-bounce" />
                        </div>
                        <div className="space-y-1 min-w-0 flex-1">
                          <h4 className="text-[10px] font-black text-rose-200 uppercase tracking-wider font-mono">
                            🔥 RYWAL PODNOSI STAWKĘ!
                          </h4>
                          <p className="text-[11px] text-slate-300 leading-normal break-words whitespace-normal">
                            @{lastActionByNickname} podbija o: <strong className="text-amber-300">+{duel.proposedAddedXp} XP</strong> oraz dodaje stawkę: <strong className="text-amber-300">"{duel.proposedReward}"</strong>!
                          </p>
                          <p className="text-[10px] text-rose-300/80 italic break-words whitespace-normal">
                            Nieakceptowanie oznacza natychmiastowe poddanie i utratę {isPlayer1 ? duel.player1XpBet : duel.player2XpBet} XP.
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-col gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleAcceptUltimatum(duel.id)}
                          className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer shadow-md transition-all text-center flex flex-col items-center justify-center min-h-[44px]"
                        >
                          <span>AKCEPTUJĘ PODBICIE</span>
                          <span className="text-[8px] font-normal text-emerald-100 font-mono mt-0.5">
                            (Dolicz {duel.proposedAddedXp} XP)
                          </span>
                        </button>
                        
                        <button
                          type="button"
                          onClick={() => handleSurrender(duel.id)}
                          className="w-full bg-slate-950 hover:bg-rose-950/40 border border-slate-800 hover:border-rose-500/30 text-slate-400 hover:text-rose-200 font-bold text-xs py-2.5 px-3 rounded-xl cursor-pointer transition-all text-center min-h-[44px]"
                        >
                          {isEarlySurrender(duel) ? "Poddaję się (pojedynek zostanie anulowany, stawki wracają)" : `Poddaję się (Tracę ${isPlayer1 ? duel.player1XpBet : duel.player2XpBet} XP)`}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 rounded-2xl bg-slate-950 border border-indigo-500/20 text-center space-y-1">
                      <Clock className="w-5 h-5 text-indigo-400 mx-auto animate-pulse" />
                      <h4 className="text-xs font-bold text-indigo-300">Oczekiwanie na decyzję rywala</h4>
                      <p className="text-[10px] text-slate-400 animate-pulse">
                        Zaproponowałeś podbicie o +{duel.proposedAddedXp} XP i nagrodę "{duel.proposedReward}".
                      </p>
                      {Date.now() - new Date(duel.raisedAt || duel.updatedAt || Date.now()).getTime() >= 24 * 60 * 60 * 1000 && (
                        <button
                          type="button"
                          onClick={() => handleWithdrawRaise(duel.id)}
                          className="mt-2 w-full bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 font-bold text-[11px] py-2.5 px-3 rounded-xl cursor-pointer transition-all min-h-[44px]"
                        >
                          Rywal nie odpowiada od 24h -- wycofaj podbicie (+{duel.proposedAddedXp} XP)
                        </button>
                      )}
                    </div>
                  )
                ) : duel.status === "disputed" ? (
                  // Dispute reported: frozen until an admin resolves it via
                  // adminResolveDuel -- resolveDuelAction/submitDuelDay both
                  // require status "active"/"pending_ultimatum", so no
                  // further gameplay/XP actions are possible from here.
                  <div className="p-4 rounded-2xl bg-amber-950/20 border border-amber-500/30 text-center space-y-2">
                    <AlertTriangle className="w-5 h-5 text-amber-400 mx-auto" />
                    <h4 className="text-xs font-bold text-amber-300">Zgłoszono spór</h4>
                    <p className="text-[10px] text-slate-400 leading-normal break-words whitespace-normal">
                      Ten pojedynek czeka na rozstrzygnięcie przez administratora. Do tego czasu nie można wykonywać żadnych akcji.
                    </p>
                    {duel.disputeReason && (
                      <p className="text-[10px] text-slate-500 italic break-words whitespace-normal">"{duel.disputeReason}"</p>
                    )}
                  </div>
                ) : (
                  // 3. Active State
                  <>
                    {/* Progress Bars of both users */}
                    <div className="space-y-4">
                      {duel.durationDays ? (
                        <>
                          <div className="space-y-2">
                            <div className="flex justify-between text-[11px] font-bold text-slate-400">
                              <span>Twoje postępy: <strong className="text-white">Wykonano {(isPlayer1 ? (duel.player1DailyLogs || []) : (duel.player2DailyLogs || [])).filter(l => l.status === 'approved').length}/{duel.durationDays} dni</strong></span>
                              <span className="text-emerald-400">Panel weryfikacji</span>
                            </div>
                            <div className="w-full bg-slate-950 h-2.5 rounded-full overflow-hidden border border-slate-900">
                              <div 
                                className="bg-emerald-400 h-full rounded-full transition-all duration-500" 
                                style={{ width: `${Math.min(100, (((isPlayer1 ? (duel.player1DailyLogs || []) : (duel.player2DailyLogs || [])).filter(l => l.status === 'approved').length) / duel.durationDays) * 100)}%` }}
                              />
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex justify-between text-[11px] font-bold text-slate-400">
                              <span>Postępy @{opponentNickname}: <strong className="text-white">Wykonano {(isPlayer1 ? (duel.player2DailyLogs || []) : (duel.player1DailyLogs || [])).filter(l => l.status === 'approved').length}/{duel.durationDays} dni</strong></span>
                              <span className="text-rose-400">Rywal</span>
                            </div>
                            <div className="w-full bg-slate-950 h-2.5 rounded-full overflow-hidden border border-slate-900">
                              <div 
                                className="bg-rose-500 h-full rounded-full transition-all duration-500" 
                                style={{ width: `${Math.min(100, (((isPlayer1 ? (duel.player2DailyLogs || []) : (duel.player1DailyLogs || [])).filter(l => l.status === 'approved').length) / duel.durationDays) * 100)}%` }}
                              />
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="space-y-2">
                            <div className="flex justify-between text-[11px] font-bold text-slate-400">
                              <span>Twoje postępy: <strong className="text-white">{myProgress}%</strong></span>
                              <span>Przesuń, by zaktualizować</span>
                            </div>
                            <input 
                              type="range"
                              min="0"
                              max="100"
                              step="5"
                              value={myProgress}
                              onChange={(e) => handleUpdateProgress(duel.id, parseInt(e.target.value))}
                              className="w-full accent-indigo-500 h-1.5 bg-slate-950 rounded-lg appearance-none cursor-pointer"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex justify-between text-[11px] font-bold text-slate-400">
                              <span>Postępy @{opponentNickname}: <strong className="text-white">{opponentProgress}%</strong></span>
                              <span>Zadanie w toku</span>
                            </div>
                            <div className="w-full bg-slate-950 h-2 rounded-full overflow-hidden border border-slate-900">
                              <div 
                                className="bg-rose-500 h-full rounded-full transition-all duration-500" 
                                style={{ width: `${opponentProgress}%` }}
                              />
                            </div>
                          </div>
                        </>
                      )}
                    </div>

                    {/* Action Buttons for Active Duel */}
                    <div className="flex flex-col gap-2.5 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setViewingActiveDuel(duel);
                        }}
                        className="w-full bg-gradient-to-r from-emerald-600 to-emerald-500 hover:from-emerald-500 hover:to-emerald-400 text-white font-extrabold text-xs py-3.5 px-4 rounded-xl cursor-pointer shadow-lg transition-all text-center uppercase tracking-wider min-h-[44px] flex items-center justify-center gap-1.5 animate-pulse"
                      >
                        📅 Dziennik weryfikacji (Wykonano {(isPlayer1 ? (duel.player1DailyLogs || []) : (duel.player2DailyLogs || [])).filter(l => l.status === 'approved').length}/{duel.durationDays || 7})
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDuelId(duel.id);
                          setXpRaiseAmount(Math.max(1, Math.min(userXp, 100)));
                          setCustomRewardInput("");
                          setSelectedPredefinedReward("☕ Dobra kawa");
                          setShowRaiseModal(true);
                        }}
                        className="w-full bg-slate-950 border border-indigo-500/30 hover:border-indigo-500 text-indigo-400 hover:text-white font-bold text-xs py-3 px-4 rounded-xl cursor-pointer transition-all text-center uppercase tracking-wider min-h-[44px] flex items-center justify-center"
                      >
                        🚀 Podbij stawkę
                      </button>

                      <button
                        type="button"
                        onClick={() => handleSurrender(duel.id)}
                        className="w-full bg-slate-950 hover:bg-rose-950/40 border border-slate-850 hover:border-rose-500/30 text-slate-400 hover:text-rose-200 font-bold text-xs py-2.5 px-3 rounded-xl cursor-pointer transition-all text-center min-h-[44px]"
                      >
                        {isEarlySurrender(duel) ? "Poddaj się (anulowanie, stawki wracają)" : `Poddaj się (Tracę ${isPlayer1 ? duel.player1XpBet : duel.player2XpBet} XP)`}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setDisputeDuelId(duel.id);
                          setDisputeReasonInput("");
                          setShowDisputeModal(true);
                        }}
                        className="w-full bg-transparent hover:bg-amber-950/20 border border-transparent hover:border-amber-500/20 text-slate-600 hover:text-amber-400 font-bold text-[10px] py-2 px-3 rounded-xl cursor-pointer transition-all text-center flex items-center justify-center gap-1.5"
                      >
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        Zgłoś spór
                      </button>
                    </div>
                  </>
                )}

              </div>
            );
          })
        ) : (
          <div className="p-6 rounded-3xl bg-slate-900 border border-slate-800/80 shadow-md text-center space-y-4">
            <div className="w-12 h-12 rounded-full bg-indigo-500/10 text-indigo-400 flex items-center justify-center mx-auto">
              <Check className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <h4 className="text-sm font-bold text-white">Brak aktywnego pojedynku</h4>
              <p className="text-xs text-slate-400 max-w-xs mx-auto leading-relaxed">
                Nie masz jeszcze żadnych aktywnych pojedynków. Wyzwij kogoś z zespołu!
              </p>
            </div>
          </div>
        )}

        {/* Twoje Saldo Pojedynkowe Card */}
        <div className="p-5 rounded-3xl bg-slate-900 border border-slate-800/80 space-y-4">
          <h4 className="text-xs font-bold text-slate-400 font-mono uppercase tracking-wider">
            Twoje Saldo Pojedynkowe
          </h4>
          <div className="grid grid-cols-2 gap-3">
            <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-900 text-left space-y-1 min-w-0">
              <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider block truncate">Dostępne XP</span>
              <span className="text-base font-black text-indigo-400 block truncate">{userXp} XP</span>
            </div>
            <div className="bg-slate-950 p-3.5 rounded-2xl border border-slate-900 text-left space-y-1 min-w-0">
              <span className="text-[9px] text-slate-500 font-bold uppercase tracking-wider block truncate">Zamrożone</span>
              <span className="text-base font-black text-rose-400 block truncate">
                {activeDuels.reduce((sum, d) => {
                  const isPlayer1 = d.player1Id === auth.currentUser?.uid;
                  return sum + (isPlayer1 ? d.player1XpBet : d.player2XpBet);
                }, 0)} XP
              </span>
            </div>
          </div>
        </div>

        {/* Section 1: Moje Pozostałe Pojedynki (Completed / History) */}
        <div className="p-5 rounded-3xl bg-slate-900 border border-slate-800/80 space-y-4">
          <div className="space-y-1">
            <h4 className="text-xs font-bold text-indigo-400 font-mono uppercase tracking-wider flex items-center gap-1.5">
              <Shield className="w-4 h-4 shrink-0 text-indigo-400" />
              Moje Pozostałe Pojedynki
            </h4>
            <p className="text-[11px] text-slate-400 leading-normal">
              Zmagania 1v1, które zostały zakończone.
            </p>
          </div>

          <div className="space-y-3">
            {myCompletedDuels.map((d) => {
              const isPlayer1 = d.player1Id === auth.currentUser?.uid;
              const opponentLiveUser = usersMap[isPlayer1 ? d.player2Id : d.player1Id];
              const opponentName = opponentLiveUser?.name || (isPlayer1 ? d.player2Name : d.player1Name);
              const opponentNickname = opponentLiveUser?.nickname || (isPlayer1 ? d.player2Nickname : d.player1Nickname);
              const opponentAvatar = opponentLiveUser?.avatarUrl || (isPlayer1 ? d.player2Avatar : d.player1Avatar);
              const isIWinner = d.winnerId === auth.currentUser?.uid;

              return (
                <div key={d.id} className="p-4 bg-slate-950 rounded-2xl border border-slate-900/80 flex flex-col gap-3 text-left min-w-0 transition-all hover:border-slate-800">
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <DuelAvatar 
                        src={opponentAvatar} 
                        name={opponentName || "Rywal"} 
                        borderColorClass="border-indigo-500/30" 
                        className="w-7 h-7"
                      />
                      <div className="min-w-0 leading-tight">
                        <span className="text-xs font-extrabold text-white block truncate">Ty vs {opponentName}</span>
                        <span className="text-[9px] text-slate-500 font-mono block">@{opponentNickname}</span>
                      </div>
                    </div>
                    {isIWinner ? (
                      <span className="text-[9px] font-bold text-emerald-500 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20 shrink-0 flex items-center gap-1">
                        <Trophy className="w-3 h-3 text-emerald-400 shrink-0" />
                        Wygrana
                      </span>
                    ) : d.winnerId === "declined" ? (
                      <span className="text-[9px] font-bold text-slate-500 bg-slate-500/10 px-2.5 py-1 rounded-full border border-slate-500/20 shrink-0">
                        Odrzucone
                      </span>
                    ) : d.winnerId === "cancelled" ? (
                      // Audit round 17: surrender within 24h -> stakes refunded.
                      <span className="text-[9px] font-bold text-slate-400 bg-slate-500/10 px-2.5 py-1 rounded-full border border-slate-500/20 shrink-0">
                        Anulowany
                      </span>
                    ) : d.winnerId === "tie" ? (
                      // Audit round 17: a tie used to be shown as "Przegrana".
                      <span className="text-[9px] font-bold text-amber-400 bg-amber-500/10 px-2.5 py-1 rounded-full border border-amber-500/20 shrink-0">
                        Remis
                      </span>
                    ) : (
                      <span className="text-[9px] font-bold text-rose-500 bg-rose-500/10 px-2.5 py-1 rounded-full border border-rose-500/20 shrink-0">
                        Przegrana
                      </span>
                    )}
                  </div>

                  <p className="text-xs text-slate-300 font-semibold break-words whitespace-normal leading-normal">
                    🎯 {d.challengeTitle}
                  </p>

                  <div className="flex justify-between items-center text-[10px] text-slate-500 font-mono border-t border-slate-900/60 pt-2.5 gap-2">
                    <span className="truncate">Kategoria: <strong className="text-slate-400">{d.category}</strong></span>
                    <span className="shrink-0 font-bold text-indigo-400">
                      🏆 {isIWinner
                        ? `+${d.xpPool} XP`
                        : d.winnerId === "cancelled"
                          ? "zwrot stawki"
                          : d.winnerId === "tie"
                            ? `+${Math.floor((d.xpPool || 0) / 2)} XP`
                            : "0 XP"}
                    </span>
                  </div>
                </div>
              );
            })}

            {myCompletedDuels.length === 0 && (
              <p className="text-xs text-slate-500 text-center py-2 italic">Brak ukończonych pojedynków.</p>
            )}
          </div>
        </div>

        {/* Section 2: Pojedynki Znajomych */}
        <div className="p-5 rounded-3xl bg-slate-900 border border-slate-800/80 space-y-4">
          <div className="space-y-1">
            <h4 className="text-xs font-bold text-amber-400 font-mono uppercase tracking-wider flex items-center gap-1.5">
              <Users className="w-4 h-4 shrink-0 text-amber-400" />
              Pojedynki Twoich Znajomych
            </h4>
            <p className="text-[11px] text-slate-400 leading-normal">
              Obserwuj rywalizację i postępy innych członków społeczności.
            </p>
          </div>

          <div className="space-y-3.5">
            {friendsDuels.map((fd) => {
              const p1Live = usersMap[fd.player1Id];
              const p2Live = usersMap[fd.player2Id];

              const p1Name = p1Live?.name || fd.player1Name;
              const p1Nickname = p1Live?.nickname || fd.player1Nickname;
              const p1Avatar = p1Live?.avatarUrl || fd.player1Avatar;

              const p2Name = p2Live?.name || fd.player2Name;
              const p2Nickname = p2Live?.nickname || fd.player2Nickname;
              const p2Avatar = p2Live?.avatarUrl || fd.player2Avatar;

              return (
                <div key={fd.id} className="p-4 bg-slate-950 rounded-2xl border border-slate-900/80 flex flex-col gap-3 text-left min-w-0 transition-all hover:border-slate-800 relative overflow-hidden">
                  
                  {/* Header: User A vs User B */}
                  <div className="flex items-center justify-between gap-1.5 w-full border-b border-slate-900/50 pb-2.5">
                    
                    {/* User A */}
                    <div className="flex items-center gap-1.5 flex-1 min-w-0">
                      <DuelAvatar 
                        src={p1Avatar} 
                        name={p1Name || "Gracz 1"} 
                        borderColorClass="border-slate-800" 
                        className="w-6 h-6"
                      />
                      <span className="text-[11px] font-bold text-slate-300 truncate font-mono">@{p1Nickname}</span>
                    </div>

                    <div className="text-[9px] font-black text-rose-500/70 font-mono italic px-1 shrink-0">VS</div>

                    {/* User B */}
                    <div className="flex items-center gap-1.5 flex-1 min-w-0 justify-end text-right">
                      <span className="text-[11px] font-bold text-slate-300 truncate font-mono">@{p2Nickname}</span>
                      <DuelAvatar 
                        src={p2Avatar} 
                        name={p2Name || "Gracz 2"} 
                        borderColorClass="border-slate-800" 
                        className="w-6 h-6"
                      />
                    </div>

                  </div>

                  {/* Challenge Title */}
                  <div className="space-y-1">
                    <p className="text-xs text-white font-bold break-words whitespace-normal leading-snug">
                      {fd.challengeTitle}
                    </p>
                    <span className="inline-block text-[9px] font-bold text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/15 font-mono">
                      {fd.category}
                    </span>
                  </div>

                  {/* Stakes block */}
                  <div className="p-2.5 rounded-xl bg-slate-900 border border-slate-850/60 flex flex-col gap-1 text-[10px] text-slate-400 font-mono">
                    <div className="flex justify-between items-center">
                      <span>Zakład:</span>
                      <span className="font-bold text-amber-400">💰 {fd.xpPool} XP ({fd.player1XpBet} / os.)</span>
                    </div>
                    {fd.physicalStakes && fd.physicalStakes.length > 0 && (
                      <div className="flex justify-between items-center border-t border-slate-950/40 pt-1 mt-1">
                        <span>Stawka fizyczna:</span>
                        <span className="font-bold text-slate-300 truncate max-w-[160px]">{fd.physicalStakes.join(", ")}</span>
                      </div>
                    )}
                  </div>

                  {/* Progress (if active) */}
                  {fd.status === "active" && (
                    <div className="space-y-2 pt-1 border-t border-slate-900/50">
                      <div className="flex justify-between text-[9px] font-mono text-slate-500">
                        <span>Postęp @{p1Nickname}: <strong>{fd.player1Progress}%</strong></span>
                        <span>@{p2Nickname}: <strong>{fd.player2Progress}%</strong></span>
                      </div>
                      
                      {/* Dual visual progress bar */}
                      <div className="relative w-full bg-slate-900 h-2.5 rounded-full overflow-hidden flex border border-slate-850/40">
                        <div className="bg-gradient-to-r from-indigo-600 to-indigo-500 h-full rounded-l-full transition-all duration-500" style={{ width: `${(fd.player1Progress || 0) / 2}%` }} />
                        <div className="w-[2px] bg-slate-950 z-10 shrink-0" />
                        <div className="bg-gradient-to-l from-rose-600 to-rose-500 h-full rounded-r-full transition-all duration-500 ml-auto" style={{ width: `${(fd.player2Progress || 0) / 2}%` }} />
                      </div>
                    </div>
                  )}

                  {/* Status Badges */}
                  <div className="flex justify-between items-center text-[10px] text-slate-500 font-mono pt-1">
                    <span>Status:</span>
                    {fd.status === "active" ? (
                      <span className="text-[9px] font-bold text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded-full border border-indigo-500/20 shrink-0 flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-ping shrink-0" />
                        W toku
                      </span>
                    ) : fd.status === "pending" ? (
                      <span className="text-[9px] font-bold text-amber-500 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20 shrink-0">
                        Oczekuje
                      </span>
                    ) : fd.status === "pending_ultimatum" ? (
                      <span className="text-[9px] font-bold text-red-500 bg-red-500/10 px-2 py-0.5 rounded-full border border-red-500/20 shrink-0">
                        Ultimatum
                      </span>
                    ) : fd.status === "disputed" ? (
                      <span className="text-[9px] font-bold text-amber-500 bg-amber-500/10 px-2 py-0.5 rounded-full border border-amber-500/20 shrink-0">
                        Spór
                      </span>
                    ) : (
                      <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20 shrink-0 flex items-center gap-1">
                        👑 Koniec (Wygrał: {fd.winnerName || "Rywal"})
                      </span>
                    )}
                  </div>

                </div>
              );
            })}

            {friendsDuels.length === 0 && (
              <p className="text-xs text-slate-500 text-center py-2 italic">Brak pojedynków znajomych.</p>
            )}
          </div>
        </div>

        {/* Tips Box */}
        <div className="p-4 bg-slate-900 border border-slate-850 rounded-3xl text-left space-y-2 relative overflow-hidden">
          <h5 className="text-[10px] font-bold text-indigo-400 uppercase tracking-widest font-mono flex items-center gap-1.5">
            <HelpCircle className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            Porada Mentora
          </h5>
          <p className="text-[11px] text-slate-500 leading-relaxed break-words whitespace-normal">
            Nie bój się podbijać stawki, jeśli jesteś absolutnie pewien swoich możliwości. 
            Rywalizacja to najlepszy katalizator samodyscypliny i ciągłego samodoskonalenia. 
            Zadbaj o to, aby nagroda fizyczna była zabawna i motywująca dla obu stron!
          </p>
        </div>

      </div>

      {/* Raise Stake Modal */}
      {showRaiseModal && (
        <Modal
          onClose={() => {
            setShowRaiseModal(false);
            setSelectedDuelId(null);
          }}
          ariaLabel="Podbij stawkę pojedynku"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-fadeIn"
        >
          <div className="w-full max-w-sm bg-slate-900 border border-slate-850 rounded-[28px] p-5 shadow-2xl relative space-y-5 text-left max-h-[90vh] overflow-y-auto scrollbar-none">

            <button
              type="button"
              onClick={() => {
                setShowRaiseModal(false);
                setSelectedDuelId(null);
              }}
              aria-label="Zamknij"
              className="absolute top-4 right-4 text-slate-400 hover:text-white cursor-pointer p-1"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="space-y-1.5">
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <TrendingUp className="w-5 h-5 text-indigo-400 shrink-0" />
                Podbij stawkę pojedynku
              </h3>
              <p className="text-xs text-slate-400 leading-normal break-words whitespace-normal">
                Podbij stawkę o dodatkowe XP oraz fizyczną nagrodę. Rywal będzie musiał wyrównać stawkę lub natychmiast się poddać.
              </p>
            </div>

            <form onSubmit={handleRaiseSubmit} className="space-y-4">
              
              {/* XP Slider Input */}
              <div role="group" aria-labelledby="lbl-raise-xp" className="space-y-2.5">
                <div id="lbl-raise-xp" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
                  💰 Dodatkowe XP do postawienia
                </div>
                <div className="flex items-center justify-between bg-slate-950 px-3.5 py-2.5 rounded-xl border border-slate-800">
                  <span className="text-[11px] font-bold text-slate-400">Stawiasz dodatkowo:</span>
                  <span className="text-xs font-black text-white">+{xpRaiseAmount} XP</span>
                </div>
                
                {/* slider */}
                <div className="flex items-center gap-3 py-1">
                  <span className="text-[10px] text-slate-500 font-mono">1 XP</span>
                  <input 
                    type="range"
                    min="1"
                    max={Math.max(1, userXp)}
                    step={Math.max(1, userXp) > 20 ? 10 : 1}
                    value={Math.min(xpRaiseAmount, Math.max(1, userXp))}
                    onChange={(e) => setXpRaiseAmount(parseInt(e.target.value))}
                    className="flex-1 accent-indigo-500 h-1 bg-slate-950 rounded-lg appearance-none cursor-pointer"
                  />
                  <span className="text-[10px] text-slate-500 font-mono">{userXp} XP (Limit)</span>
                </div>

                <div className="flex justify-between items-center text-[10px] text-slate-400 font-medium">
                  <span>Szybkie kwoty:</span>
                  {userXp > 0 && (
                    <button
                      type="button"
                      onClick={() => setXpRaiseAmount(userXp)}
                      className="text-[9px] font-bold text-indigo-400 hover:text-indigo-300 transition-all cursor-pointer"
                    >
                      Maksymalnie ({userXp} XP)
                    </button>
                  )}
                </div>

                <div className="grid grid-cols-4 gap-1.5">
                  {[50, 100, 250, 500].map((preset) => {
                    const isDisabled = preset > userXp;
                    return (
                      <button
                        key={preset}
                        type="button"
                        disabled={isDisabled}
                        onClick={() => setXpRaiseAmount(preset)}
                        className={`py-2 px-1.5 rounded-xl text-[10px] font-bold border transition-all ${
                          isDisabled
                            ? "bg-slate-950/40 text-slate-700 border-slate-950/20 cursor-not-allowed"
                            : xpRaiseAmount === preset
                              ? "bg-indigo-500/10 text-indigo-400 border-indigo-500/20 cursor-pointer"
                              : "bg-slate-950 text-slate-500 border-slate-900 hover:text-white cursor-pointer"
                        }`}
                      >
                        +{preset}
                      </button>
                    );
                  })}
                </div>

                {/* Explicit warning label */}
                <div className="p-3 rounded-xl bg-rose-950/20 border border-rose-500/20 flex gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                  <span className="text-[10px] text-rose-400 leading-normal font-medium break-words whitespace-normal">
                    Zwycięzca zgarnia całą pulę XP. Przegrany traci postawione punkty.
                  </span>
                </div>
              </div>

              {/* Reward selection & input */}
              <div role="group" aria-labelledby="lbl-raise-reward" className="space-y-2">
                <div id="lbl-raise-reward" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
                  🤝 Dodaj stawkę fizyczną / zobowiązanie
                </div>

                {/* Predefined dropdown */}
                <select
                  value={selectedPredefinedReward}
                  onChange={(e) => setSelectedPredefinedReward(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer h-9"
                >
                  <optgroup label="🍕 Jedzenie i Napoje" className="bg-slate-950 text-xs text-slate-300">
                    <option value="☕ Dobra kawa">☕ Dobra kawa</option>
                    <option value="🍕 Obiad">🍕 Obiad</option>
                    <option value="🍰 Domowe ciasto">🍰 Domowe ciasto</option>
                    <option value="🍦 Puchar lodów">🍦 Puchar lodów</option>
                    <option value="🥤 Zdrowe smoothie">🥤 Zdrowe smoothie</option>
                    <option value="🍩 Pudełko pączków">🍩 Pudełko pączków</option>
                  </optgroup>
                  <optgroup label="🏋️‍♂️ Wysiłek i Sport" className="bg-slate-950 text-xs text-slate-300">
                    <option value="🏋️‍♂️ 100 pompek">🏋️‍♂️ 100 pompek</option>
                    <option value="🏃‍♂️ Wspólny bieg 5 km">🏃‍♂️ Wspólny bieg 5 km</option>
                    <option value="🧘‍♀️ 30 minut rozciągania">🧘‍♀️ 30 minut rozciągania</option>
                    <option value="🤸‍♂️ Zrobienie stania na rękach">🤸‍♂️ Zrobienie stania na rękach</option>
                    <option value="🚲 Wspólna wycieczka rowerowa">🚲 Wspólna wycieczka rowerowa</option>
                  </optgroup>
                  <optgroup label="🧹 Prace i Pomoc" className="bg-slate-950 text-xs text-slate-300">
                    <option value="🧹 Umycie okien">🧹 Umycie okien</option>
                    <option value="🧹 Sprzątanie pokoju">🧹 Sprzątanie pokoju</option>
                    <option value="🚗 Umycie auta wygranego">🚗 Umycie auta wygranego</option>
                    <option value="🛒 Zrobienie zakupów">🛒 Zrobienie zakupów</option>
                    <option value="💻 Pomoc techniczna (1h)">💻 Pomoc techniczna (1h)</option>
                    <option value="🧺 Prasowanie ubrań wygranego">🧺 Prasowanie ubrań wygranego</option>
                  </optgroup>
                  <optgroup label="🎉 Inne wyzwania" className="bg-slate-950 text-xs text-slate-300">
                    <option value="🎬 Kupienie biletów do kina">🎬 Kupienie biletów do kina</option>
                    <option value="🃏 Noszenie śmiesznego ubrania (1h)">🃏 Noszenie śmiesznego ubrania (1h)</option>
                    <option value="🎤 Zaśpiewanie karaoke">🎤 Zaśpiewanie karaoke</option>
                    <option value="👑 Tydzień mówienia 'mój mistrzu'">👑 Tydzień mówienia 'mój mistrzu'</option>
                  </optgroup>
                  <optgroup label="✏️ Własna stawka" className="bg-slate-950 text-xs text-slate-300">
                    <option value="Custom">Inna (wpisz poniżej)... ✏️</option>
                  </optgroup>
                </select>

                {/* Custom text field input */}
                <div className="space-y-1">
                  <span className="text-[9px] text-slate-500 block font-sans">
                    Lub wpisz własną nagrodę/karę...
                  </span>
                  <input
                    type="text"
                    maxLength={100}
                    placeholder="Np. Myjesz mi auto przez miesiąc, Robisz 50 pompek..."
                    value={customRewardInput}
                    onChange={(e) => {
                      setCustomRewardInput(e.target.value);
                    }}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500"
                  />
                </div>
              </div>

              <div className="flex gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowRaiseModal(false);
                    setSelectedDuelId(null);
                  }}
                  className="flex-1 py-3 rounded-xl border border-slate-800 text-slate-400 hover:text-white text-xs font-bold transition-all cursor-pointer text-center min-h-[44px]"
                >
                  Anuluj
                </button>
                <button
                  type="submit"
                  className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs py-3 rounded-xl cursor-pointer shadow-md transition-all text-center min-h-[44px]"
                >
                  Zatwierdź podbicie
                </button>
              </div>

            </form>

          </div>
        </Modal>
      )}

      {/* Report Dispute Modal */}
      {showDisputeModal && disputeDuelId && (
        <Modal
          onClose={() => {
            setShowDisputeModal(false);
            setDisputeDuelId(null);
          }}
          ariaLabel="Zgłoś spór"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4 animate-fadeIn"
        >
          <div className="w-full max-w-sm bg-slate-900 border border-slate-850 rounded-[28px] p-5 shadow-2xl relative space-y-5 text-left max-h-[90vh] overflow-y-auto scrollbar-none">

            <button
              type="button"
              onClick={() => {
                setShowDisputeModal(false);
                setDisputeDuelId(null);
              }}
              aria-label="Zamknij"
              className="absolute top-4 right-4 text-slate-400 hover:text-white cursor-pointer p-1"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="space-y-1.5">
              <h3 className="text-base font-black text-white flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
                Zgłoś spór
              </h3>
              <p className="text-xs text-slate-400 leading-normal break-words whitespace-normal">
                Pojedynek zostanie zamrożony do czasu rozstrzygnięcia przez administratora. Opisz krótko, na czym polega problem.
              </p>
            </div>

            <div className="space-y-2">
              <textarea
                maxLength={500}
                rows={4}
                placeholder="Np. Rywal nie odpowiada, przesłany dowód budzi wątpliwości..."
                value={disputeReasonInput}
                onChange={(e) => setDisputeReasonInput(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2.5 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-amber-500 resize-none"
              />
            </div>

            <div className="flex gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowDisputeModal(false);
                  setDisputeDuelId(null);
                }}
                className="flex-1 py-3 rounded-xl border border-slate-800 text-slate-400 hover:text-white text-xs font-bold transition-all cursor-pointer text-center min-h-[44px]"
              >
                Anuluj
              </button>
              <button
                type="button"
                disabled={!disputeReasonInput.trim()}
                onClick={() => handleReportDispute(disputeDuelId, disputeReasonInput)}
                className="flex-1 bg-amber-600 hover:bg-amber-500 disabled:opacity-40 disabled:cursor-not-allowed text-white font-bold text-xs py-3 rounded-xl cursor-pointer shadow-md transition-all text-center min-h-[44px]"
              >
                Zgłoś spór
              </button>
            </div>

          </div>
        </Modal>
      )}

      {/* Create New Duel Modal */}
      <CreateDuelModal
        isOpen={showCreateDuelModal}
        onClose={() => setShowCreateDuelModal(false)}
        currentUserXp={userXp}
        onOpenNotifications={onOpenNotifications}
      />

      {/* Active Duel Detail & Verification Screen */}
      {viewingActiveDuel && (
        <ActiveDuelScreen
          duel={activeDuels.find(d => d.id === viewingActiveDuel.id) || viewingActiveDuel}
          onClose={() => setViewingActiveDuel(null)}
          onOpenNotifications={onOpenNotifications}
        />
      )}

    </div>
  );
}

export default memo(DuelsScreen);

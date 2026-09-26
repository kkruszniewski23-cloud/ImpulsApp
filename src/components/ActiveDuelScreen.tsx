import React, { useState, useEffect, memo } from "react";
import Modal from "./Modal";
import { 
  X, 
  Check, 
  ThumbsUp, 
  Award, 
  Clock, 
  Sparkles, 
  AlertCircle, 
  ChevronLeft, 
  CheckCircle2, 
  AlertTriangle,
  Upload,
  Info,
  Lock
} from "lucide-react";
import { auth, functions, storage, CALLABLE_TIMEOUT_MS } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { feedback } from "../utils/feedbackUtils";
import { useOnlineStatus } from "../hooks/useOnlineStatus";

type VerificationType = 'PHOTO' | 'NOTE' | 'HONOR';
type DailyStatus = 'pending' | 'submitted_for_review' | 'approved' | 'rejected' | 'missed';
type DuelPhase = 'ONGOING' | 'SUDDEN_DEATH' | 'COMPLETED';

interface DailyLog {
  dayNumber: number;
  status: DailyStatus;
  proofUrl?: string; // Dla zdjęć
  proofText?: string; // Dla notatek
  rejectReason?: string; // Dla odrzuceń przez arbitraż
  submittedAt?: string; // Kiedy wysłano dowód (limit 48h na weryfikację)
}

// Mirrors functions/src/domain/duel.ts's DUEL_REVIEW_TIMEOUT_MS.
const DUEL_REVIEW_TIMEOUT_MS = 48 * 60 * 60 * 1000;

interface ActiveDuelScreenProps {
  duel: {
    id: string;
    player1Id: string;
    player1Name: string;
    player1Nickname: string;
    player1Avatar?: string;
    player2Id: string;
    player2Name: string;
    player2Nickname: string;
    player2Avatar?: string;
    challengeTitle: string;
    category: string;
    durationDays?: number; // fallback to 7 if undefined
    verificationType?: string; // 'photo' | 'note' | 'honor' / upper
    player1DailyLogs?: DailyLog[];
    player2DailyLogs?: DailyLog[];
    phase?: DuelPhase;
    currentDay?: number;
    xpPool?: number;
    startedAt?: string;
  };
  onClose: () => void;
  onOpenNotifications: (text: string) => void;
}

function ActiveDuelScreen({ duel, onClose, onOpenNotifications }: ActiveDuelScreenProps) {
  const currentUserId = auth.currentUser?.uid;
  
  // Normalize parameters
  const durationDays = duel.durationDays || 7;
  const rawVerification = (duel.verificationType || 'HONOR').toUpperCase();
  const verificationType: VerificationType = 
    rawVerification === 'PHOTO' || rawVerification === 'NOTE' || rawVerification === 'HONOR'
      ? rawVerification
      : 'HONOR';

  const isPlayer1 = duel.player1Id === currentUserId;

  // Initialize logs if missing
  const initLogs = (existingLogs?: DailyLog[], length: number = Math.max(durationDays, duel.currentDay || 1)): DailyLog[] => {
    const logs: DailyLog[] = existingLogs ? [...existingLogs] : [];
    for (let i = 1; i <= length; i++) {
      const found = logs.find(l => l.dayNumber === i);
      if (!found) {
        logs.push({
          dayNumber: i,
          status: 'pending'
        });
      }
    }
    return logs.sort((a, b) => a.dayNumber - b.dayNumber);
  };

  const [player1Logs, setPlayer1Logs] = useState<DailyLog[]>(() => initLogs(duel.player1DailyLogs));
  const [player2Logs, setPlayer2Logs] = useState<DailyLog[]>(() => initLogs(duel.player2DailyLogs));

  // Keep state in sync with Firestore updates
  useEffect(() => {
    setPlayer1Logs(initLogs(duel.player1DailyLogs));
    setPlayer2Logs(initLogs(duel.player2DailyLogs));
    // initLogs isn't memoized, but its only real inputs (durationDays,
    // which is just duel.durationDays || 7, and duel.currentDay) are
    // already listed below -- adding the function itself would only make
    // this re-run on every render since its reference changes every time.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [duel.player1DailyLogs, duel.player2DailyLogs, duel.durationDays, duel.currentDay]);

  // Track currently selected day to view/action
  const [selectedDay, setSelectedDay] = useState<number>(() => Math.max(1, duel.currentDay || 1));
  
  // Keep selectedDay in sync if currentDay changes
  useEffect(() => {
    if (duel.currentDay) {
      setSelectedDay(duel.currentDay);
    }
  }, [duel.currentDay]);

  // Track the current date and time for unlocking/gating calculations
  const [nowDate, setNowDate] = useState<Date>(new Date());
  useEffect(() => {
    const interval = setInterval(() => {
      setNowDate(new Date());
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  const startedAtStr = duel.startedAt;
  let unlockedDayMax = 1;
  let targetUnlockDate: Date | null = null;

  if (startedAtStr) {
    const startedDate = new Date(startedAtStr);
    const diffMs = nowDate.getTime() - startedDate.getTime();
    const daysElapsed = Math.floor(diffMs / (24 * 60 * 60 * 1000));
    unlockedDayMax = Math.max(1, daysElapsed + 1);
    
    if (selectedDay > unlockedDayMax) {
      targetUnlockDate = new Date(startedDate.getTime() + (selectedDay - 1) * 24 * 60 * 60 * 1000);
    }
  }

  const getUnlockCountdown = (targetDate: Date) => {
    const diff = targetDate.getTime() - nowDate.getTime();
    if (diff <= 0) return "teraz";
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const mins = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    const secs = Math.floor((diff % (1000 * 60)) / 1000);
    if (hours > 24) {
      const days = Math.floor(hours / 24);
      const remHours = hours % 24;
      return `${days} dni, ${remHours} godz.`;
    }
    if (hours > 0) {
      return `${hours} godz. ${mins} min.`;
    }
    return `${mins} min. ${secs} sek.`;
  };

  // Form submission states
  const [proofText, setProofText] = useState<string>("");
  const [proofUrl, setProofUrl] = useState<string>("");
  const [isUploading, setIsUploading] = useState<boolean>(false);

  // Reject Modal State
  const [showRejectModal, setShowRejectModal] = useState<boolean>(false);
  const [rejectReason, setRejectReason] = useState<string>("");
  const [rejectDayNum, setRejectDayNum] = useState<number | null>(null);

  // Determine roles for the selected day
  // My log list vs Opponent's log list
  const myLogs = isPlayer1 ? player1Logs : player2Logs;
  const opponentLogs = isPlayer1 ? player2Logs : player1Logs;

  const currentMyDayLog = myLogs.find(l => l.dayNumber === selectedDay) || { dayNumber: selectedDay, status: 'pending' as DailyStatus };
  const currentOpponentDayLog = opponentLogs.find(l => l.dayNumber === selectedDay) || { dayNumber: selectedDay, status: 'pending' as DailyStatus };

  // Helper: approved count for both players
  const myApprovedCount = myLogs.filter(l => l.status === 'approved').length;
  const opponentApprovedCount = opponentLogs.filter(l => l.status === 'approved').length;

  // Retrieve current phase and day
  const duelPhase: DuelPhase = duel.phase || 'ONGOING';
  const currentChallengeDay: number = duel.currentDay || 1;

  // Every mutation below is now a call to the submitDuelDay Cloud Function
  // instead of the client computing the phase/winner transition itself and
  // writing it straight to Firestore. The server re-derives everything from
  // users/{uid}.currentChallenge-equivalent duel state (it reads the duel
  // doc itself, never trusts log arrays from the caller) and is the only
  // thing that can now pay out the XP pool (audit B9/B10). Once the call
  // resolves, the `duel` prop update flowing down from the parent's
  // Firestore listener refreshes player1Logs/player2Logs via the effect
  // above -- no local log bookkeeping is needed here any more.
  const callDuelDay = httpsCallable(functions, "submitDuelDay", { timeout: CALLABLE_TIMEOUT_MS });
  const isOnline = useOnlineStatus();

  // MEDIUM fix (security/perf audit round 15): none of the five duel-day
  // actions (submit/approve/reject/claim_missed_self/claim_missed_opponent)
  // had any guard against a double tap -- every one of them fires this same
  // submitDuelDay callable, so a second click before the first's response
  // came back could fire the same action twice (e.g. two "approve" calls,
  // or a race between "approve" and "reject" on the same day). Guarding
  // centrally here, since every action already routes through this one
  // function, covers all five call sites (and their buttons, via
  // isSubmittingAction below) with a single flag.
  const [isSubmittingAction, setIsSubmittingAction] = useState(false);

  const submitDayAction = async (
    action: "submit" | "approve" | "reject" | "claim_missed_self" | "claim_missed_opponent" | "claim_review_timeout",
    dayNumber: number,
    extra?: { proofUrl?: string; proofText?: string; rejectReason?: string }
  ) => {
    if (isSubmittingAction) return false;
    // Security/perf audit (2026-09-18, round 13): fail fast instead of
    // letting a duel action hang for ~70s before the SDK's default timeout
    // surfaces a generic error -- see useOnlineStatus's own comment for why
    // this is best-effort, not authoritative. Centralized here since every
    // duel-day action (submit/approve/reject/claim) already routes through
    // this one helper.
    if (!isOnline) {
      onOpenNotifications("Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.");
      return false;
    }
    setIsSubmittingAction(true);
    try {
      const response: any = await callDuelDay({ duelId: duel.id, action, dayNumber, ...extra });
      const msg = response.data?.message;
      if (msg) onOpenNotifications(msg);
      if (response.data?.isDuelFinished) {
        feedback.playLevelUp();
      }
      return true;
    } catch (err: any) {
      console.error(`submitDuelDay(${action}) failed:`, err);
      onOpenNotifications(`❌ ${err?.message || "Wystąpił błąd zapisu w chmurze."}`);
      return false;
    } finally {
      setIsSubmittingAction(false);
    }
  };

  // Submit my daily proof
  const handleSendProof = async () => {
    if (selectedDay > unlockedDayMax) {
      onOpenNotifications("❌ Ten dzień jest jeszcze zablokowany!");
      return;
    }
    if (verificationType === 'PHOTO' && !proofUrl) {
      onOpenNotifications("❌ Proszę dodać lub wybrać zdjęcie potwierdzające wykonanie zadania!");
      return;
    }
    if (verificationType === 'NOTE' && !proofText.trim()) {
      onOpenNotifications("❌ Proszę wpisać notatkę z realizacji zadania!");
      return;
    }

    const ok = await submitDayAction("submit", selectedDay, {
      proofUrl: verificationType === 'PHOTO' ? proofUrl : undefined,
      proofText: verificationType === 'NOTE' ? proofText.trim() : undefined,
    });
    if (ok) {
      setProofText("");
      setProofUrl("");
      feedback.success();
      feedback.playSuccess();
    }
  };

  // Verifier actions
  const handleApproveDay = async (dayNum: number) => {
    const ok = await submitDayAction("approve", dayNum);
    if (ok) {
      feedback.heavy();
      feedback.playLevelUp();
    }
  };

  const handleOpenRejectModal = (dayNum: number) => {
    setRejectDayNum(dayNum);
    setRejectReason("");
    setShowRejectModal(true);
  };

  const handleRejectSubmit = async () => {
    if (!rejectReason.trim()) {
      onOpenNotifications("❌ Podanie powodu odrzucenia jest wymagane!");
      return;
    }
    if (rejectDayNum === null) return;

    setShowRejectModal(false);
    const ok = await submitDayAction("reject", rejectDayNum, { rejectReason: rejectReason.trim() });
    if (ok) {
      feedback.warning();
      feedback.playWarning();
    }
  };

  // audit (post-merge review finding #13): this used to read the raw camera
  // file straight to a base64 data: URI (reader.readAsDataURL(file), no
  // resize/compression at all) and store that whole string as proofUrl --
  // embedded directly inside the duels/{id} document's player*DailyLogs
  // array. A single uncompressed phone photo (2-5 MB) already risks
  // exceeding Firestore's 1 MiB per-document limit on its own once base64
  // overhead is added; a multi-day PHOTO-verified duel accumulates one such
  // string per day in the SAME document, so even a modest per-photo size
  // would add up over a long duel. Fixed the way ProfileView.tsx's avatar
  // upload already does it (audit C4): scale down via canvas and upload the
  // compressed blob to Firebase Storage, storing only the resulting
  // download URL (a short string) as proofUrl -- the actual image bytes
  // never touch Firestore at all, so document size is now independent of
  // how many days' worth of photos a duel accumulates. Unlike the avatar
  // flow this doesn't crop to a square: a habit-completion photo isn't
  // reliably square-framed, so this only caps the longest side, preserving
  // the original aspect ratio.
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!auth.currentUser) {
      onOpenNotifications("❌ Musisz być zalogowany, aby dodać zdjęcie.");
      return;
    }

    setIsUploading(true);
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onerror = () => {
        setIsUploading(false);
        onOpenNotifications("❌ Nie udało się odczytać wybranego obrazu. Spróbuj innego pliku.");
      };
      img.onload = () => {
        const MAX_DIMENSION = 1280;
        const scale = Math.min(1, MAX_DIMENSION / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          setIsUploading(false);
          onOpenNotifications("❌ Błąd przetwarzania obrazu.");
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        canvas.toBlob(async (blob) => {
          if (!blob || !auth.currentUser) {
            setIsUploading(false);
            return;
          }
          try {
            // Path must be duel-proofs/{userId}/{file} -- storage.rules
            // scopes write access to the owner by the first path segment
            // after "duel-proofs/", same convention as avatars/{userId}/.
            const storageRef = ref(storage, `duel-proofs/${auth.currentUser.uid}/${duel.id}-${selectedDay}-${Date.now()}.jpg`);
            // audit runda 10 (MEDIUM): storage.rules' read rule for this path
            // used to be "any signed-in app user", wider than the "both duel
            // participants" it was meant to allow -- the path itself
            // (duel-proofs/{uploaderUid}/...) has no duelId to look up the
            // opponent from, and Storage Rules' firestore.get() cross-service
            // lookup only ever targets the (default) Firestore database, not
            // the named one this project actually uses (see
            // firebase-applet-config.json's firestoreDatabaseId) -- so a
            // Firestore-backed participant check would silently fail to
            // resolve for everyone, not just tighten access. Recording the
            // opponent's uid as object metadata at upload time lets the rule
            // narrow the read check using only Storage's own native
            // resource.metadata, no cross-service call needed.
            const opponentUid = isPlayer1 ? duel.player2Id : duel.player1Id;
            await uploadBytes(storageRef, blob, { customMetadata: { duelOpponentUid: opponentUid } });
            const downloadURL = await getDownloadURL(storageRef);
            setProofUrl(downloadURL);
            feedback.light();
          } catch (err) {
            console.error("Error uploading duel proof photo to Firebase Storage:", err);
            onOpenNotifications("❌ Błąd podczas wgrywania zdjęcia do chmury.");
          } finally {
            setIsUploading(false);
          }
        }, "image/jpeg", 0.75);
      };
      img.src = event.target?.result as string;
    };
    reader.onerror = () => {
      setIsUploading(false);
      onOpenNotifications("❌ Błąd wczytywania pliku.");
    };
    reader.readAsDataURL(file);
  };

  return (
    <Modal
      onClose={onClose}
      ariaLabel="Szczegóły pojedynku"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/95 backdrop-blur-md p-4 overflow-y-auto font-sans"
    >
      <div className="w-full max-w-md bg-slate-900 border-2 border-indigo-500/30 rounded-[32px] p-6 shadow-2xl space-y-6 my-auto relative overflow-hidden">
        
        {/* Ambient top glowing circles */}
        <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/10 rounded-full blur-2xl pointer-events-none" />
        <div className="absolute top-0 left-0 w-32 h-32 bg-emerald-500/5 rounded-full blur-2xl pointer-events-none" />

        {/* Header navigation bar */}
        <div className="flex items-center justify-between border-b border-slate-800/80 pb-4 relative z-10">
          <button 
            onClick={onClose}
            className="flex items-center gap-1.5 text-slate-400 hover:text-white transition-colors text-xs font-bold cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Powrót</span>
          </button>
          <div className="text-right">
            {duelPhase === 'SUDDEN_DEATH' ? (
              <>
                <span className="text-[9px] font-mono font-bold text-rose-500 uppercase tracking-widest block animate-pulse">
                  💀 DOGRYWKA PvP
                </span>
                <span className="text-xs font-black text-rose-400">Dzień {currentChallengeDay}</span>
              </>
            ) : (
              <>
                <span className="text-[9px] font-mono font-bold text-indigo-400 uppercase tracking-widest block">
                  DZIENNIK ZADANIA PvP
                </span>
                <span className="text-xs text-slate-400">Pojedynek na {durationDays} dni</span>
              </>
            )}
          </div>
        </div>

        {/* Challenge title card banner */}
        <div className={`p-4 rounded-2xl border relative z-10 space-y-1 ${
          duelPhase === 'SUDDEN_DEATH' 
            ? "bg-red-950/40 border-red-500/50" 
            : "bg-slate-950 border-slate-800/60"
        }`}>
          <div className="flex items-center gap-1">
            {duelPhase === 'SUDDEN_DEATH' ? (
              <AlertTriangle className="w-3.5 h-3.5 text-red-500 animate-bounce" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-amber-500 animate-pulse" />
            )}
            <span className={`text-[10px] font-mono font-bold uppercase tracking-wider ${
              duelPhase === 'SUDDEN_DEATH' ? "text-red-400" : "text-slate-400"
            }`}>
              {duelPhase === 'SUDDEN_DEATH' ? "💀 Nagła Śmierć" : "Aktywne wyzwanie"}
            </span>
          </div>
          <h3 className="text-sm font-black text-white leading-snug">
            {duel.challengeTitle}
          </h3>
          <p className="text-[10px] text-slate-400 leading-relaxed">
            Metoda weryfikacji: <strong className={duelPhase === 'SUDDEN_DEATH' ? "text-red-400" : "text-indigo-400"}>
              {verificationType === 'PHOTO' ? "📸 Zdjęcie / Zrzut" : verificationType === 'NOTE' ? "📝 Krótka notatka" : "🤝 Słowo honoru"}
            </strong>
          </p>
        </div>

        {/* Sudden Death alert banner */}
        {duelPhase === 'SUDDEN_DEATH' && (
          <div className="bg-red-950 border-2 border-red-500 p-3 rounded-2xl flex items-center gap-2.5 animate-pulse relative z-10">
            <AlertTriangle className="w-5 h-5 text-red-500 shrink-0" />
            <p className="text-[11px] font-extrabold text-red-200 uppercase tracking-wide leading-tight">
              ☠️ Tryb Nagłej Śmierci! Pierwszy błąd oznacza przegraną.
            </p>
          </div>
        )}

        {/* Global Progress Trackers (format X/Y) */}
        <div className="grid grid-cols-2 gap-3.5 relative z-10">
          <div className={`p-3 rounded-2xl text-center space-y-1 ${
            duelPhase === 'SUDDEN_DEATH' 
              ? "bg-red-950/20 border border-red-500/20" 
              : "bg-slate-950/80 border border-slate-850"
          }`}>
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Twój postęp</span>
            <span className={`text-sm font-black block font-mono ${
              duelPhase === 'SUDDEN_DEATH' ? "text-emerald-400" : "text-emerald-400 text-lg"
            }`}>
              {duelPhase === 'SUDDEN_DEATH' ? `Przetrwano dni: ${myApprovedCount}` : `Wykonano ${myApprovedCount}/${durationDays}`}
            </span>
            <div className="w-full bg-slate-900 h-1 rounded-full overflow-hidden mt-1.5">
              <div 
                className="bg-emerald-400 h-full rounded-full transition-all duration-300" 
                style={{ width: `${duelPhase === 'SUDDEN_DEATH' ? 100 : (myApprovedCount / durationDays) * 100}%` }}
              />
            </div>
          </div>

          <div className={`p-3 rounded-2xl text-center space-y-1 ${
            duelPhase === 'SUDDEN_DEATH' 
              ? "bg-red-950/20 border border-red-500/20" 
              : "bg-slate-950/80 border border-slate-850"
          }`}>
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">Postęp rywala</span>
            <span className={`text-sm font-black block font-mono ${
              duelPhase === 'SUDDEN_DEATH' ? "text-rose-400" : "text-rose-400 text-lg"
            }`}>
              {duelPhase === 'SUDDEN_DEATH' ? `Przetrwano dni: ${opponentApprovedCount}` : `Wykonano ${opponentApprovedCount}/${durationDays}`}
            </span>
            <div className="w-full bg-slate-900 h-1 rounded-full overflow-hidden mt-1.5">
              <div 
                className="bg-rose-400 h-full rounded-full transition-all duration-300" 
                style={{ width: `${duelPhase === 'SUDDEN_DEATH' ? 100 : (opponentApprovedCount / durationDays) * 100}%` }}
              />
            </div>
          </div>
        </div>

        {/* Horizontal Calendar / Day Navigator selector */}
        <div className="space-y-2 relative z-10">
          <div id="lbl-duel-day-selector" className="text-[10px] font-bold text-slate-500 uppercase tracking-wider font-mono">
            Wybierz dzień wyzwania:
          </div>
          <div role="group" aria-labelledby="lbl-duel-day-selector" className="flex gap-2 overflow-x-auto pb-2 scrollbar-thin scrollbar-thumb-slate-800">
            {Array.from({ length: Math.max(durationDays, currentChallengeDay) }, (_, idx) => {
              const dayNum = idx + 1;
              const isSelected = selectedDay === dayNum;
              const isLocked = dayNum > unlockedDayMax;
              
              if (isLocked) {
                return (
                  <button
                    key={dayNum}
                    onClick={() => setSelectedDay(dayNum)}
                    className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition-all shrink-0 min-w-[54px] flex flex-col items-center gap-1.5 cursor-pointer ${
                      isSelected 
                        ? "bg-indigo-600 border-indigo-400 text-white shadow-md shadow-indigo-600/20" 
                        : "bg-slate-950/40 border-slate-900 text-slate-600 hover:border-slate-800 hover:text-slate-400"
                    }`}
                  >
                    <span>Dzień {dayNum}</span>
                    <Lock className={`w-3 h-3 ${isSelected ? "text-white" : "text-slate-600"}`} />
                  </button>
                );
              }

              // Determine state of this day for background styling colors
              const myDay = myLogs.find(l => l.dayNumber === dayNum);
              const oppDay = opponentLogs.find(l => l.dayNumber === dayNum);

              let dotColor = "bg-slate-800";
              if (myDay?.status === "approved" && oppDay?.status === "approved") {
                dotColor = "bg-emerald-500";
              } else if (myDay?.status === "submitted_for_review" || oppDay?.status === "submitted_for_review") {
                dotColor = "bg-amber-500 animate-pulse";
              } else if (myDay?.status === "rejected" || oppDay?.status === "rejected") {
                dotColor = "bg-red-500";
              } else if (myDay?.status === "missed" || oppDay?.status === "missed") {
                dotColor = "bg-red-600";
              }

              return (
                <button
                  key={dayNum}
                  onClick={() => setSelectedDay(dayNum)}
                  className={`px-3 py-2.5 rounded-xl border text-xs font-bold transition-all shrink-0 min-w-[54px] flex flex-col items-center gap-1.5 cursor-pointer ${
                    isSelected 
                      ? "bg-indigo-600 border-indigo-400 text-white shadow-md shadow-indigo-600/20" 
                      : "bg-slate-950 border-slate-850 text-slate-400 hover:border-slate-800 hover:text-white"
                  }`}
                >
                  <span>Dzień {dayNum}</span>
                  <span className={`w-2 h-2 rounded-full ${dotColor}`} />
                </button>
              );
            })}
          </div>
        </div>

        {/* Dynamic workspace based on Selected Day */}
        <div className="bg-slate-950 rounded-2xl border border-slate-850 p-4 space-y-5 relative z-10">
          <div className="flex items-center justify-between border-b border-slate-900 pb-3">
            <span className="text-xs font-black text-white uppercase tracking-wider font-mono">
              🔍 {selectedDay > durationDays ? `Szczóły: Dzień ${selectedDay} (DOGRYWKA)` : `Szczegóły: Dzień ${selectedDay} z ${durationDays}`}
            </span>
            <span className={`text-[10px] px-2.5 py-1 rounded-full font-bold ${
              selectedDay > durationDays 
                ? "bg-red-950 border border-red-900 text-red-400 animate-pulse uppercase tracking-wide font-extrabold" 
                : "bg-slate-900 border border-slate-850 text-slate-400"
            }`}>
              {selectedDay > durationDays ? "💀 DOGRYWKA" : `Krok ${selectedDay}/${durationDays}`}
            </span>
          </div>

          {/* TWO MAIN CARDS: My Status & Opponent Verification */}
          {selectedDay > unlockedDayMax ? (
            <div className="flex flex-col items-center justify-center p-8 text-center border border-slate-800/80 bg-slate-900/20 rounded-2xl space-y-4 py-12 relative overflow-hidden">
              <div className="w-14 h-14 rounded-full bg-slate-900 flex items-center justify-center border border-slate-800 text-indigo-400 shadow-md">
                <Lock className="w-6 h-6 animate-pulse" />
              </div>
              <div className="space-y-1.5 max-w-sm">
                <h4 className="text-sm font-bold text-slate-200">Dzień {selectedDay} jest jeszcze zablokowany</h4>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Kolejne dni wyzwania odblokowują się automatycznie po upływie 24 godzin od startu pojedynku.
                </p>
              </div>
              {targetUnlockDate && (
                <div className="bg-indigo-500/5 border border-indigo-500/15 rounded-xl px-4 py-2 text-xs text-indigo-300 font-mono flex items-center gap-1.5 shadow-sm">
                  <Clock className="w-4 h-4 text-indigo-400" />
                  <span>Odblokowanie za: <strong>{getUnlockCountdown(targetUnlockDate)}</strong></span>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              
              {/* 1. MY LOG (Dodawanie dowodu) */}
              <div className="space-y-3 p-3 bg-slate-900/60 rounded-xl border border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-indigo-400 font-mono uppercase tracking-wider">
                    Twoja realizacja (Wykonujący)
                  </span>
                  
                  {/* Status Badge */}
                  {currentMyDayLog.status === 'approved' && (
                    <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> Zatwierdzono
                    </span>
                  )}
                  {currentMyDayLog.status === 'submitted_for_review' && (
                    <span className="text-[9px] font-bold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse">
                      <Clock className="w-3 h-3" /> Oczekuje na weryfikację
                    </span>
                  )}
                  {currentMyDayLog.status === 'rejected' && (
                    <span className="text-[9px] font-bold text-rose-400 bg-rose-500/10 border border-rose-500/20 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" /> Odrzucono
                    </span>
                  )}
                  {currentMyDayLog.status === 'missed' && (
                    <span className="text-[9px] font-bold text-red-500 bg-red-500/10 border border-red-500/20 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Przegapiono
                    </span>
                  )}
                  {currentMyDayLog.status === 'pending' && (
                    <span className="text-[9px] font-bold text-slate-500 bg-slate-500/5 border border-slate-800 px-2 py-0.5 rounded-full">
                      Do zrobienia
                    </span>
                  )}
                </div>

                {/* Rejected reason banner if rejected */}
                {currentMyDayLog.status === 'rejected' && currentMyDayLog.rejectReason && (
                  <div className="bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-lg text-rose-400 text-[11px] leading-relaxed flex gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="font-bold uppercase tracking-wide text-[9px] font-mono">Powód odrzucenia:</p>
                      <p className="italic break-words whitespace-normal font-medium">"{currentMyDayLog.rejectReason}"</p>
                    </div>
                  </div>
                )}

                {/* Inputs based on current status */}
                {(currentMyDayLog.status === 'pending' || currentMyDayLog.status === 'rejected') ? (
                  <div className="space-y-3.5 pt-1">
                    
                    {/* Photo proof selector */}
                    {verificationType === 'PHOTO' && (
                      <div className="space-y-3">
                        <div className="flex gap-2">
                          {/* Real file input styled nicely */}
                          <label className="flex-1 flex flex-col items-center justify-center p-3 border-2 border-dashed border-slate-800 hover:border-indigo-500 bg-slate-950 hover:bg-indigo-950/10 rounded-xl cursor-pointer transition-all text-center group min-h-[70px]">
                            <input 
                              type="file" 
                              accept="image/*" 
                              onChange={handleFileChange} 
                              className="hidden" 
                            />
                            <Upload className="w-5 h-5 text-slate-400 group-hover:text-indigo-400 mb-1" />
                            <span className="text-[10px] text-slate-400 font-medium">Kliknij, aby dodać zdjęcie</span>
                          </label>
                        </div>

                        {/* Display Selected Preview Image */}
                        {proofUrl && (
                          <div className="relative rounded-xl border border-slate-800 overflow-hidden bg-slate-950 h-32 w-full shadow-inner flex items-center justify-center">
                            <img src={proofUrl} alt="Podgląd dowodu" className="w-full h-full object-cover" />
                            <button
                              type="button"
                              onClick={() => setProofUrl("")}
                              className="absolute top-2 right-2 p-1 rounded-full bg-black/80 hover:bg-black text-slate-400 hover:text-white transition-all cursor-pointer"
                            >
                              <X className="w-4.5 h-4.5" />
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Note input field */}
                    {verificationType === 'NOTE' && (
                      <div className="space-y-1">
                        <textarea
                          value={proofText}
                          onChange={(e) => setProofText(e.target.value)}
                          placeholder="Wpisz krótki opis wykonanego zadania (np. 'Zrobione 45 minut cardio, średnie tętno 135 bpm')"
                          className="w-full bg-slate-950 border border-slate-800 focus:border-indigo-500 text-white rounded-xl p-3 text-xs leading-relaxed outline-none min-h-[72px] resize-none"
                        />
                      </div>
                    )}

                    {/* Honor verification explanation */}
                    {verificationType === 'HONOR' && (
                      <p className="text-xs text-slate-400 leading-normal flex gap-1.5 items-start bg-indigo-500/5 border border-indigo-500/10 p-2.5 rounded-lg">
                        <Info className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
                        <span>Słowo honoru! Kliknij przycisk poniżej, aby zadeklarować uczciwe wykonanie dzisiejszego zadania.</span>
                      </p>
                    )}

                    {/* Action CTA Button */}
                    <button
                      type="button"
                      onClick={handleSendProof}
                      disabled={isUploading || isSubmittingAction}
                      className="w-full py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 active:scale-[0.98] text-white font-black text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md shadow-indigo-950/40 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {isUploading || isSubmittingAction ? (
                        <span>Przetwarzanie...</span>
                      ) : (
                        <>
                          <ThumbsUp className="w-4 h-4" />
                          <span>{currentMyDayLog.status === 'rejected' ? 'Zgłoś ponownie do weryfikacji' : 'Potwierdzam wykonanie'}</span>
                        </>
                      )}
                    </button>

                    {duelPhase === 'SUDDEN_DEATH' && (
                      <button
                        type="button"
                        disabled={isSubmittingAction}
                        onClick={async () => {
                          if (confirm("Czy na pewno chcesz zgłosić spóźnienie/przegranie terminu? Spowoduje to natychmiastową przegraną!")) {
                            await submitDayAction("claim_missed_self", selectedDay);
                          }
                        }}
                        className="w-full py-2.5 rounded-xl bg-slate-950 hover:bg-slate-900 border border-red-500/30 text-rose-400 font-bold text-[11px] uppercase tracking-wider transition-all cursor-pointer mt-2 disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        ⏳ Zgłoś spóźnienie (Przegapiono termin)
                      </button>
                    )}

                  </div>
                ) : (
                  <div className="pt-2 text-center text-xs text-slate-500">
                    {currentMyDayLog.status === 'submitted_for_review' && (
                      <p className="animate-pulse flex items-center justify-center gap-1.5">
                        <Clock className="w-4 h-4 text-amber-500" />
                        Oczekiwanie na ruch przeciwnika...
                      </p>
                    )}
                    {currentMyDayLog.status === 'submitted_for_review' && currentMyDayLog.submittedAt &&
                      Date.now() - new Date(currentMyDayLog.submittedAt).getTime() >= DUEL_REVIEW_TIMEOUT_MS && (
                      <button
                        type="button"
                        disabled={isSubmittingAction}
                        onClick={async () => { await submitDayAction("claim_review_timeout", selectedDay); }}
                        className="mt-2 w-full py-2.5 rounded-xl bg-slate-950 hover:bg-slate-900 border border-amber-500/30 text-amber-300 font-bold text-[11px] uppercase tracking-wider transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        Rywal nie zweryfikował w 48h -- zalicz dzień
                      </button>
                    )}
                    {currentMyDayLog.status === 'approved' && (
                      <p className="text-emerald-400 font-bold flex items-center justify-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        Ukończyłeś i zatwierdziłeś to zadanie!
                      </p>
                    )}
                    {currentMyDayLog.status === 'missed' && (
                      <p className="text-red-500 font-bold flex items-center justify-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-red-500" />
                        Przegapiłeś termin tego zadania!
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* 2. OPPONENT LOG VIEW & ACTIONS (Weryfikowanie) */}
              <div className="space-y-3 p-3 bg-slate-900/60 rounded-xl border border-slate-800/80">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-rose-400 font-mono uppercase tracking-wider">
                    {/* Was always duel.player2Nickname regardless of who's
                        viewing -- correct for player1, but showed player2's
                        own nickname to player2 instead of their actual
                        opponent's (independent review, 2026-09-07). Matches
                        the isPlayer1-branching pattern already used for
                        opponent nickname elsewhere, e.g. DuelsScreen.tsx. */}
                    Realizacja rywala (@{isPlayer1 ? duel.player2Nickname : duel.player1Nickname})
                  </span>
                  
                  {/* Status Badge */}
                  {currentOpponentDayLog.status === 'approved' && (
                    <span className="text-[9px] font-bold text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> Zatwierdzone
                    </span>
                  )}
                  {currentOpponentDayLog.status === 'submitted_for_review' && (
                    <span className="text-[9px] font-bold text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-full flex items-center gap-1 animate-pulse">
                      <Clock className="w-3 h-3" /> Do weryfikacji
                    </span>
                  )}
                  {currentOpponentDayLog.status === 'rejected' && (
                    <span className="text-[9px] font-bold text-rose-400 bg-rose-500/10 border border-rose-500/20 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3" /> Odrzucone
                    </span>
                  )}
                  {currentOpponentDayLog.status === 'missed' && (
                    <span className="text-[9px] font-bold text-red-500 bg-red-500/10 border border-red-500/20 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <Clock className="w-3 h-3" /> Przegapiono
                    </span>
                  )}
                  {currentOpponentDayLog.status === 'pending' && (
                    <span className="text-[9px] font-bold text-slate-500 bg-slate-500/5 border border-slate-800 px-2 py-0.5 rounded-full">
                      Brak dowodu
                    </span>
                  )}
                </div>

                {/* Show Proof content */}
                {(currentOpponentDayLog.status === 'submitted_for_review' || currentOpponentDayLog.status === 'approved' || currentOpponentDayLog.status === 'rejected') ? (
                  <div className="space-y-3.5 pt-1">
                    
                    {/* Photo Proof */}
                    {verificationType === 'PHOTO' && currentOpponentDayLog.proofUrl && (
                      <button
                        type="button"
                        className="relative rounded-xl border border-slate-800 overflow-hidden bg-slate-950 h-32 w-full p-0 cursor-zoom-in"
                        onClick={() => {
                          // audit (post-merge review finding #12): this used
                          // to build the new window's whole page via
                          // document.write with proofUrl interpolated
                          // straight into an HTML string. proofUrl comes from
                          // Firestore (written by submitDuelDay, which only
                          // checks it's non-empty -- not that it's actually
                          // an image URL) and the new window has a live
                          // window.opener, so a proofUrl crafted to close the
                          // <img> tag early (e.g. `"><script>...`) would have
                          // executed arbitrary script there. Building the
                          // element via the DOM instead and assigning `.src`
                          // as a property (never parsed as markup) makes this
                          // safe regardless of what proofUrl contains -- the
                          // same way the thumbnail <img> above already
                          // renders it safely through React.
                          const w = window.open();
                          if (w && currentOpponentDayLog.proofUrl) {
                            w.document.title = "Dowód rywala";
                            w.document.body.style.margin = "0";
                            w.document.body.style.background = "#000";
                            const img = w.document.createElement("img");
                            img.src = currentOpponentDayLog.proofUrl;
                            img.style.maxWidth = "100%";
                            img.style.height = "auto";
                            img.style.display = "block";
                            w.document.body.appendChild(img);
                          }
                        }}
                      >
                        <img
                          src={currentOpponentDayLog.proofUrl}
                          alt="Dowód rywala"
                          className="w-full h-full object-cover"
                        />
                      </button>
                    )}

                    {/* Note Proof */}
                    {verificationType === 'NOTE' && currentOpponentDayLog.proofText && (
                      <div className="bg-slate-950 border border-slate-850 p-3 rounded-xl text-xs text-slate-300 leading-relaxed font-medium italic break-words whitespace-normal shadow-inner">
                        "{currentOpponentDayLog.proofText}"
                      </div>
                    )}

                    {/* Honor verification confirmation text */}
                    {verificationType === 'HONOR' && (
                      <div className="bg-slate-950 border border-slate-850 p-2.5 rounded-xl text-xs text-slate-400 font-mono text-center flex items-center justify-center gap-1.5 shadow-inner">
                        <Award className="w-4 h-4 text-amber-500 shrink-0" />
                        <span>Zrobione na słowo honoru.</span>
                      </div>
                    )}

                    {/* Opponent rejected explanation banner */}
                    {currentOpponentDayLog.status === 'rejected' && currentOpponentDayLog.rejectReason && (
                      <div className="bg-rose-500/10 border border-rose-500/20 p-2.5 rounded-lg text-rose-400 text-[11px] leading-relaxed flex gap-2">
                        <AlertCircle className="w-4 h-4 shrink-0 text-rose-400 mt-0.5" />
                        <div className="min-w-0 flex-1">
                          <p className="font-bold uppercase tracking-wide text-[9px] font-mono">Powód odrzucenia:</p>
                          <p className="italic break-words whitespace-normal font-medium">"{currentOpponentDayLog.rejectReason}"</p>
                        </div>
                      </div>
                    )}

                    {/* Approval Actions buttons if submitted_for_review */}
                    {currentOpponentDayLog.status === 'submitted_for_review' && (
                      <div className="flex gap-2.5 pt-1.5">
                        {/* Approve button */}
                        <button
                          type="button"
                          disabled={isSubmittingAction}
                          onClick={() => handleApproveDay(selectedDay)}
                          className="flex-1 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer transition-all flex items-center justify-center gap-1.5 shadow-md shadow-emerald-950/40 disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          <Check className="w-4 h-4" />
                          <span>Zatwierdź</span>
                        </button>

                        {/* Reject button */}
                        <button
                          type="button"
                          disabled={isSubmittingAction}
                          onClick={() => handleOpenRejectModal(selectedDay)}
                          className="flex-1 bg-rose-600 hover:bg-rose-500 active:scale-[0.98] text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer transition-all flex items-center justify-center gap-1.5 shadow-md shadow-rose-950/40 disabled:opacity-60 disabled:cursor-not-allowed"
                        >
                          <X className="w-4 h-4" />
                          <span>Odrzuć</span>
                        </button>
                      </div>
                    )}

                  </div>
                ) : (
                  <div className="text-center pt-1 space-y-3">
                    <p className="text-xs text-slate-500">
                      {currentOpponentDayLog.status === 'missed' 
                        ? "Przeciwnik przegapił termin dla tego dnia." 
                        : `Przeciwnik nie dostarczył jeszcze dowodu dla Dnia ${selectedDay}.`}
                    </p>
                    {duelPhase !== 'COMPLETED' && currentOpponentDayLog.status === 'pending' && (
                      <button
                        type="button"
                        disabled={isSubmittingAction}
                        onClick={async () => {
                          if (confirm(duelPhase === 'SUDDEN_DEATH'
                            ? `Czy upłynął już termin 24h na dodanie dowodu przez rywala? Kliknięcie zakończy pojedynek Twoim zwycięstwem!`
                            : `Czy upłynął już termin 24h na dodanie dowodu przez rywala? Dzień zostanie oznaczony jako przegapiony przez rywala.`)) {
                            await submitDayAction("claim_missed_opponent", selectedDay);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-950/40 hover:bg-red-950 border border-red-500/40 text-red-400 text-[10px] font-extrabold uppercase tracking-wide cursor-pointer transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>{duelPhase === 'SUDDEN_DEATH' ? 'Rywal spóźnił się (Claim Victory)' : 'Rywal przegapił termin'}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

            </div>
          )}

        </div>

      </div>

      {/* REJECT DIALOG POPUP MODAL */}
      {showRejectModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/85 backdrop-blur-md p-4 animate-fadeIn font-sans">
          <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-3xl p-5 shadow-2xl space-y-4 my-auto relative text-left">
            <h3 className="text-sm font-black text-white uppercase tracking-tight flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 text-rose-500" />
              <span>Podaj Powód Odrzucenia</span>
            </h3>
            
            <p className="text-[11px] text-slate-400 leading-normal">
              Opisz krótko przeciwnikowi, dlaczego weryfikacja Dnia {rejectDayNum} została odrzucona (np. niewyraźne zdjęcie lub nieprawidłowa data).
            </p>

            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Wymagane: dlaczego odrzucasz dowód?"
              className="w-full bg-slate-950 border border-slate-850 focus:border-indigo-500 text-white rounded-xl p-3 text-xs leading-relaxed outline-none min-h-[80px] resize-none"
            />

            <div className="flex gap-2.5 pt-1">
              <button
                type="button"
                disabled={isSubmittingAction}
                onClick={handleRejectSubmit}
                className="flex-1 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer shadow-md shadow-rose-950/40 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                Potwierdź odrzucenie
              </button>

              <button
                type="button"
                onClick={() => setShowRejectModal(false)}
                className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs py-3 px-3 rounded-xl cursor-pointer"
              >
                Anuluj
              </button>
            </div>
          </div>
        </div>
      )}

    </Modal>
  );
}

export default memo(ActiveDuelScreen);

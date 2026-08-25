import React, { useState, useEffect } from "react";
import { 
  X, 
  Check, 
  Camera, 
  FileText, 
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
import { db, auth } from "../firebase";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { feedback } from "../utils/feedbackUtils";
import { isNativeApp } from "../utils/api";
import { getWeekKey } from "../utils/dateUtils";

type VerificationType = 'PHOTO' | 'NOTE' | 'HONOR';
type DailyStatus = 'pending' | 'submitted_for_review' | 'approved' | 'rejected' | 'missed';
type DuelPhase = 'ONGOING' | 'SUDDEN_DEATH' | 'COMPLETED';

interface DailyLog {
  dayNumber: number;
  status: DailyStatus;
  proofUrl?: string; // Dla zdjęć
  proofText?: string; // Dla notatek
  rejectReason?: string; // Dla odrzuceń przez arbitraż
}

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

export default function ActiveDuelScreen({ duel, onClose, onOpenNotifications }: ActiveDuelScreenProps) {
  const currentUserId = auth.currentUser?.uid;
  
  // Normalize parameters
  const durationDays = duel.durationDays || 7;
  const rawVerification = (duel.verificationType || 'HONOR').toUpperCase();
  const verificationType: VerificationType = 
    rawVerification === 'PHOTO' || rawVerification === 'NOTE' || rawVerification === 'HONOR'
      ? rawVerification
      : 'HONOR';

  const isPlayer1 = duel.player1Id === currentUserId;
  const isPlayer2 = duel.player2Id === currentUserId;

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

  // Helper function to update user XP
  const awardXpToUserLocal = async (targetUserId: string, amount: number) => {
    try {
      const userRef = doc(db, "users", targetUserId);
      const userSnap = await getDoc(userRef);
      if (userSnap.exists()) {
        const uData = userSnap.data();
        let totalXP = (uData.xp || 0) + amount;
        let newLevel = uData.level || 1;
        const XP_PER_LEVEL = 200;
        
        if (amount > 0) {
          while (totalXP >= XP_PER_LEVEL) {
            totalXP -= XP_PER_LEVEL;
            newLevel += 1;
          }
        }

        const currentMonthStr = new Date().toISOString().substring(0, 7);
        const isSameMonth = uData.lastXpUpdateMonth === currentMonthStr;
        const newMonthlyXp = isSameMonth 
          ? Math.max(0, (uData.monthlyXp || 0) + amount) 
          : Math.max(0, amount);

        const currentWeekStr = getWeekKey();
        const isSameWeek = uData.lastXpUpdateWeek === currentWeekStr;
        const newWeeklyXp = isSameWeek 
          ? Math.max(0, (uData.weeklyXp || 0) + amount) 
          : Math.max(0, amount);

        await updateDoc(userRef, {
          xp: totalXP,
          level: newLevel,
          monthlyXp: newMonthlyXp,
          lastXpUpdateMonth: currentMonthStr,
          weeklyXp: newWeeklyXp,
          lastXpUpdateWeek: currentWeekStr,
          updatedAt: new Date().toISOString()
        });
      }
    } catch (err) {
      console.error("Failed to award XP to user:", targetUserId, err);
    }
  };

  // Save changes to Firestore helper and evaluate sudden death rules
  const saveLogsToFirestore = async (p1: DailyLog[], p2: DailyLog[]) => {
    try {
      let nextPhase: DuelPhase = duel.phase || 'ONGOING';
      let nextCurrentDay: number = duel.currentDay || 1;
      let isDuelFinished = false;
      let winnerId = "";
      let winnerName = "";

      const p1ApprovedCount = p1.filter(l => l.status === 'approved').length;
      const p2ApprovedCount = p2.filter(l => l.status === 'approved').length;

      // Check if all durationDays logs are finalized (not pending, not submitted_for_review)
      const p1LogsStandard = p1.filter(l => l.dayNumber <= durationDays);
      const p2LogsStandard = p2.filter(l => l.dayNumber <= durationDays);

      const allP1StandardFinalized = p1LogsStandard.length >= durationDays && p1LogsStandard.every(l => l.status === 'approved' || l.status === 'rejected' || l.status === 'missed');
      const allP2StandardFinalized = p2LogsStandard.length >= durationDays && p2LogsStandard.every(l => l.status === 'approved' || l.status === 'rejected' || l.status === 'missed');

      // 1. Check if we need to transition to SUDDEN_DEATH or COMPLETED from ONGOING
      if (nextPhase === 'ONGOING') {
        if (allP1StandardFinalized && allP2StandardFinalized) {
          if (p1ApprovedCount === durationDays && p2ApprovedCount === durationDays) {
            nextPhase = 'SUDDEN_DEATH';
            nextCurrentDay = durationDays + 1; // e.g. 8
            onOpenNotifications("💀 REMIS po regulaminowym czasie! Obaj gracze osiągnęli 100% skuteczności. Pojedynek przechodzi w tryb NAGŁEJ ŚMIERCI!");
            feedback.playLevelUp();
          } else {
            // Automatic evaluation! Duel is completed.
            isDuelFinished = true;
            nextPhase = 'COMPLETED';
            if (p1ApprovedCount > p2ApprovedCount) {
              winnerId = duel.player1Id;
              winnerName = duel.player1Name;
              onOpenNotifications(`🏆 KONIEC POJEDYNKU! @${duel.player1Nickname} wygrywa pojedynek z wynikiem ${p1ApprovedCount}/${durationDays}!`);
            } else if (p2ApprovedCount > p1ApprovedCount) {
              winnerId = duel.player2Id;
              winnerName = duel.player2Name;
              onOpenNotifications(`🏆 KONIEC POJEDYNKU! @${duel.player2Nickname} wygrywa pojedynek z wynikiem ${p2ApprovedCount}/${durationDays}!`);
            } else {
              // Tie with less than perfect score
              winnerId = "tie";
              winnerName = "Remis";
              onOpenNotifications(`🤝 Pojedynek zakończył się REMISEM z wynikiem ${p1ApprovedCount}/${durationDays}. Pula została podzielona!`);
            }
            feedback.playLevelUp();
          }
        }
      }

      // 2. In SUDDEN_DEATH, check if any player failed (rejected or missed)
      if (nextPhase === 'SUDDEN_DEATH') {
        const p1Failed = p1.some(l => l.dayNumber >= durationDays + 1 && (l.status === 'rejected' || l.status === 'missed'));
        const p2Failed = p2.some(l => l.dayNumber >= durationDays + 1 && (l.status === 'rejected' || l.status === 'missed'));

        if (p1Failed && !p2Failed) {
          isDuelFinished = true;
          nextPhase = 'COMPLETED';
          winnerId = duel.player2Id;
          winnerName = duel.player2Name;
          onOpenNotifications(`🏆 KONIEC DOGRYWKI! @${duel.player2Nickname} wygrywa pojedynek, ponieważ @${duel.player1Nickname} popełnił błąd!`);
          feedback.playLevelUp();
        } else if (p2Failed && !p1Failed) {
          isDuelFinished = true;
          nextPhase = 'COMPLETED';
          winnerId = duel.player1Id;
          winnerName = duel.player1Name;
          onOpenNotifications(`🏆 KONIEC DOGRYWKI! @${duel.player1Nickname} wygrywa pojedynek, ponieważ @${duel.player2Nickname} popełnił błąd!`);
          feedback.playLevelUp();
        } else if (p1Failed && p2Failed) {
          isDuelFinished = true;
          nextPhase = 'COMPLETED';
          winnerId = "tie";
          winnerName = "Remis";
          onOpenNotifications(`🏆 KONIEC DOGRYWKI! Oboje zawodnicy popełnili błąd! Remis.`);
        } else {
          // If both players have approved status for nextCurrentDay, we increment nextCurrentDay
          const d1 = p1.find(l => l.dayNumber === nextCurrentDay);
          const d2 = p2.find(l => l.dayNumber === nextCurrentDay);
          if (d1?.status === 'approved' && d2?.status === 'approved') {
            nextCurrentDay += 1;
            onOpenNotifications(`💀 Oboje przetrwaliście! Rozpoczyna się kolejny dzień dogrywki: Dzień ${nextCurrentDay}!`);
            feedback.playSuccess();
          }
        }
      }

      const finalP1 = initLogs(p1, nextCurrentDay);
      const finalP2 = initLogs(p2, nextCurrentDay);

      // Clean undefined properties from log objects before writing to Firestore
      const cleanLogs = (logs: DailyLog[]) => {
        return logs.map(l => {
          const item: any = {
            dayNumber: l.dayNumber,
            status: l.status
          };
          if (l.proofUrl !== undefined && l.proofUrl !== null) {
            item.proofUrl = l.proofUrl;
          }
          if (l.proofText !== undefined && l.proofText !== null) {
            item.proofText = l.proofText;
          }
          if (l.rejectReason !== undefined && l.rejectReason !== null) {
            item.rejectReason = l.rejectReason;
          }
          return item;
        });
      };

      const cleanedP1 = cleanLogs(finalP1);
      const cleanedP2 = cleanLogs(finalP2);

      const updateData: any = {
        player1DailyLogs: cleanedP1,
        player2DailyLogs: cleanedP2,
        phase: nextPhase,
        currentDay: nextCurrentDay,
        player1Progress: Math.round((cleanedP1.filter((l: any) => l.status === 'approved').length / Math.max(durationDays, nextCurrentDay)) * 100),
        player2Progress: Math.round((cleanedP2.filter((l: any) => l.status === 'approved').length / Math.max(durationDays, nextCurrentDay)) * 100),
        updatedAt: new Date().toISOString()
      };

      if (isDuelFinished) {
        updateData.status = 'completed';
        updateData.winnerId = winnerId;
        updateData.winnerName = winnerName;

        if (winnerId === "tie") {
          const splitXp = Math.floor((duel.xpPool || 100) / 2);
          await awardXpToUserLocal(duel.player1Id, splitXp);
          await awardXpToUserLocal(duel.player2Id, splitXp);
        } else {
          await awardXpToUserLocal(winnerId, duel.xpPool || 100);
        }
      }

      const duelRef = doc(db, "duels", duel.id);
      await updateDoc(duelRef, updateData);
    } catch (err) {
      console.error("Failed to save logs to Firestore:", err);
      onOpenNotifications("❌ Wystąpił błąd zapisu w chmurze.");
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

    const updatedMyLogs = myLogs.map(l => {
      if (l.dayNumber === selectedDay) {
        return {
          ...l,
          status: 'submitted_for_review' as DailyStatus,
          proofUrl: verificationType === 'PHOTO' ? proofUrl : undefined,
          proofText: verificationType === 'NOTE' ? proofText.trim() : undefined,
          rejectReason: undefined // clear past rejection on resubmit
        };
      }
      return l;
    });

    const updatedP1 = isPlayer1 ? updatedMyLogs : player1Logs;
    const updatedP2 = isPlayer1 ? player2Logs : updatedMyLogs;

    setProofText("");
    setProofUrl("");
    feedback.success();
    feedback.playSuccess();
    
    onOpenNotifications(`🚀 Wysłano dowód dla Dnia ${selectedDay}! Czekaj na zatwierdzenie przez przeciwnika.`);
    await saveLogsToFirestore(updatedP1, updatedP2);
  };

  // Verifier actions
  const handleApproveDay = async (dayNum: number) => {
    const updatedOpponentLogs = opponentLogs.map(l => {
      if (l.dayNumber === dayNum) {
        return { ...l, status: 'approved' as DailyStatus };
      }
      return l;
    });

    const updatedP1 = isPlayer1 ? player1Logs : updatedOpponentLogs;
    const updatedP2 = isPlayer1 ? updatedOpponentLogs : player2Logs;

    feedback.heavy();
    feedback.playLevelUp();

    onOpenNotifications(`✅ Zatwierdziłeś realizację Dnia ${dayNum} dla przeciwnika!`);
    await saveLogsToFirestore(updatedP1, updatedP2);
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

    const updatedOpponentLogs = opponentLogs.map(l => {
      if (l.dayNumber === rejectDayNum) {
        return { 
          ...l, 
          status: 'rejected' as DailyStatus,
          rejectReason: rejectReason.trim()
        };
      }
      return l;
    });

    const updatedP1 = isPlayer1 ? player1Logs : updatedOpponentLogs;
    const updatedP2 = isPlayer1 ? updatedOpponentLogs : player2Logs;

    feedback.warning();
    feedback.playWarning();

    onOpenNotifications(`❌ Odrzuciłeś realizację Dnia ${rejectDayNum}. Rywal otrzyma powód.`);
    setShowRejectModal(false);
    await saveLogsToFirestore(updatedP1, updatedP2);
  };

  // Simulated file picker for fast, beautiful image loading
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploading(true);
    const reader = new FileReader();
    reader.onload = () => {
      setProofUrl(reader.result as string);
      setIsUploading(false);
      feedback.light();
    };
    reader.onerror = () => {
      setIsUploading(false);
      onOpenNotifications("❌ Błąd wczytywania pliku.");
    };
    reader.readAsDataURL(file);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/95 backdrop-blur-md p-4 overflow-y-auto font-sans">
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
          <label className="text-[10px] font-bold text-slate-500 uppercase tracking-wider font-mono">
            Wybierz dzień wyzwania:
          </label>
          <div className="flex gap-2 overflow-x-auto pb-2 scrollbar-thin scrollbar-thumb-slate-800">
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
                      disabled={isUploading}
                      className="w-full py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 active:scale-[0.98] text-white font-black text-xs uppercase tracking-wider transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md shadow-indigo-950/40"
                    >
                      {isUploading ? (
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
                        onClick={async () => {
                          if (confirm("Czy na pewno chcesz zgłosić spóźnienie/przegranie terminu? Spowoduje to natychmiastową przegraną!")) {
                            const updatedMyLogs = myLogs.map(l => {
                              if (l.dayNumber === selectedDay) {
                                return { ...l, status: 'missed' as DailyStatus };
                              }
                              return l;
                            });
                            const updatedP1 = isPlayer1 ? updatedMyLogs : player1Logs;
                            const updatedP2 = isPlayer1 ? player2Logs : updatedMyLogs;
                            await saveLogsToFirestore(updatedP1, updatedP2);
                          }
                        }}
                        className="w-full py-2.5 rounded-xl bg-slate-950 hover:bg-slate-900 border border-red-500/30 text-rose-400 font-bold text-[11px] uppercase tracking-wider transition-all cursor-pointer mt-2"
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
                    Realizacja rywala (@{duel.player2Nickname})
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
                      <div className="relative rounded-xl border border-slate-800 overflow-hidden bg-slate-950 h-32 w-full">
                        <img 
                          src={currentOpponentDayLog.proofUrl} 
                          alt="Dowód rywala" 
                          className="w-full h-full object-cover cursor-zoom-in"
                          onClick={() => {
                            const w = window.open();
                            if (w) w.document.write(`<img src="${currentOpponentDayLog.proofUrl}" style="max-width:100%; height:auto;" />`);
                          }}
                        />
                      </div>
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
                          onClick={() => handleApproveDay(selectedDay)}
                          className="flex-1 bg-emerald-600 hover:bg-emerald-500 active:scale-[0.98] text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer transition-all flex items-center justify-center gap-1.5 shadow-md shadow-emerald-950/40"
                        >
                          <Check className="w-4 h-4" />
                          <span>Zatwierdź</span>
                        </button>

                        {/* Reject button */}
                        <button
                          type="button"
                          onClick={() => handleOpenRejectModal(selectedDay)}
                          className="flex-1 bg-rose-600 hover:bg-rose-500 active:scale-[0.98] text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer transition-all flex items-center justify-center gap-1.5 shadow-md shadow-rose-950/40"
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
                    {duelPhase === 'SUDDEN_DEATH' && currentOpponentDayLog.status === 'pending' && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (confirm(`Czy upłynął już termin 24h na dodanie dowodu przez rywala? Kliknięcie zakończy pojedynek Twoim zwycięstwem!`)) {
                            const updatedOpponentLogs = opponentLogs.map(l => {
                              if (l.dayNumber === selectedDay) {
                                return { ...l, status: 'missed' as DailyStatus };
                              }
                              return l;
                            });
                            const updatedP1 = isPlayer1 ? player1Logs : updatedOpponentLogs;
                            const updatedP2 = isPlayer1 ? updatedOpponentLogs : player1Logs;
                            await saveLogsToFirestore(updatedP1, updatedP2);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-red-950/40 hover:bg-red-950 border border-red-500/40 text-red-400 text-[10px] font-extrabold uppercase tracking-wide cursor-pointer transition-all"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>Rywal spóźnił się (Claim Victory)</span>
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
                onClick={handleRejectSubmit}
                className="flex-1 bg-rose-600 hover:bg-rose-500 text-white font-bold text-xs py-3 px-3 rounded-xl cursor-pointer shadow-md shadow-rose-950/40"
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

    </div>
  );
}

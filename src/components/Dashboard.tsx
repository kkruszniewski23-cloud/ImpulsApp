import React, { useState, memo } from "react";
import { motion } from "motion/react";
import confetti from "canvas-confetti";
import { Challenge, UserPreferences, UserStats, Habit, RewardXpReason, RewardXpProof } from "../types";
import { getQuoteOfTheDay } from "../utils/quotes";
import PomodoroTimer, { getRequiredMinutesForChallenge } from "./PomodoroTimer";
import HabitCard from "./HabitCard";
import HabitFormModal from "./HabitFormModal";
import StreakCounterWidget from "./StreakCounterWidget";
import DailyReviewModal from "./DailyReviewModal";
import Modal from "./Modal";
import { Flame, Zap, CheckCircle2, RefreshCw, Calendar, Quote, Sparkles, BookOpen, Clock, Heart, Users, Target, Lock, Check, Upload, Film, Image as ImageIcon, Trash2, X, Moon, Brain, Plus, Crown } from "lucide-react";
import { db, auth, OperationType, handleFirestoreError } from "../firebase";
import { collection, query, where, doc, setDoc, onSnapshot, limit } from "firebase/firestore";
import { getWarsawDayBoundsUtc, getWarsawDayKey } from "../utils/dateUtils";

interface ReflectionPanelProps {
  challenge: Challenge;
  existing?: any;
  onSubmit: (content: string, sharedWithPartner: boolean, sharedWithCoach: boolean) => Promise<boolean>;
  onOpenNotifications: (text: string) => void;
  allReflections: any[];
}

function ReflectionPanel({ challenge: _challenge, existing, onSubmit, onOpenNotifications, allReflections }: ReflectionPanelProps) {
  const [content, setContent] = useState("");
  const [sharePartner, setSharePartner] = useState(false);
  const [shareCoach, setShareCoach] = useState(true);
  const [showHistory, setShowHistory] = useState(false);
  // MEDIUM fix (security/perf audit round 15): this form had no guard against
  // a double submit (double tap, Enter-key repeat) -- App.tsx's
  // handleSubmitReflection generates a fresh refId per call, so two rapid
  // submits before this component re-renders with `existing` set (which
  // swaps the form away) used to write two separate reflection documents,
  // and -- if "share with partner" was checked -- could publish the
  // community post twice too.
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmitReflection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;
    if (!content.trim()) {
      alert("Proszę wpisać treść refleksji przed zapisem!");
      return;
    }
    setIsSubmitting(true);
    try {
      const success = await onSubmit(content.trim(), sharePartner, shareCoach);
      if (success) {
        onOpenNotifications("Zapisano refleksję w Twoim dzienniku! 📝🧠");
      }
    } finally {
      // On success this form is about to unmount (existing becomes truthy),
      // so this is a no-op then -- it only matters for the retry path after
      // a failed submit, where the form stays mounted.
      setIsSubmitting(false);
    }
  };

  return (
    <div id="reflection-journal-card" className="p-6 rounded-[28px] bg-slate-900 border border-slate-800/80 shadow-xl mt-4">
      <div className="flex items-center gap-2 mb-3">
        <div className="w-8 h-8 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-400">
          <BookOpen className="w-4 h-4" />
        </div>
        <div>
          <h4 className="text-sm font-bold text-white">Codzienna refleksja i wnioski</h4>
          <p className="text-[10px] text-slate-400">Dziennik aktywnego rozwoju osobistego (zapisywany prywatnie)</p>
        </div>
      </div>

      {existing ? (
        <div className="space-y-4">
          <p className="text-xs text-slate-300 italic bg-slate-950 p-4 rounded-xl border border-slate-900 leading-relaxed font-sans">
            "{existing.content}"
          </p>
          <div className="flex flex-wrap gap-2 text-[10px] text-slate-500 pb-1">
            <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-900 flex items-center gap-1">
              <Lock className="w-3 h-3 text-indigo-400" /> Prywatny zapis w profilu
            </span>
            {existing.sharedWithPartner && (
              <span className="px-2 py-0.5 rounded-md bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center gap-1">
                <Check className="w-3 h-3 text-indigo-400" /> Udostępniono znajomym
              </span>
            )}
            {existing.sharedWithCoach && (
              <span className="px-2 py-0.5 rounded-md bg-violet-500/10 border border-violet-500/20 text-violet-400 flex items-center gap-1">
                <Check className="w-3 h-3 text-violet-400" /> Udostępniono trenerowi
              </span>
            )}
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmitReflection} className="space-y-4">
          <div>
            <textarea
              id="textarea-reflection-content"
              rows={3}
              required
              placeholder="Czego się dzisiaj nauczyłeś? Jakie wyzwania pokonałeś? Zapisz to, dając cenną wskazówkę swojemu trenerowi..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-xs text-white placeholder-slate-650 focus:outline-none focus:border-indigo-500 resize-none font-sans"
            />
          </div>

          <div className="space-y-2">
            <div id="lbl-reflection-sharing" className="block text-[10px] font-bold text-slate-400 uppercase tracking-wider font-mono">
              Udostępnianie refleksji
            </div>

            <div role="group" aria-labelledby="lbl-reflection-sharing" className="grid grid-cols-2 gap-3">
              <button
                id="btn-share-partner"
                type="button"
                onClick={() => setSharePartner(!sharePartner)}
                className={`flex items-center gap-2 p-2.5 rounded-xl border text-left cursor-pointer transition-all ${
                  sharePartner 
                    ? "bg-indigo-500/10 border-indigo-500 text-white" 
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                <div className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${sharePartner ? "bg-indigo-500 border-indigo-500 text-white" : "border-slate-700"}`}>
                  {sharePartner && <Check className="w-3 h-3 text-white" strokeWidth={3} />}
                </div>
                <div className="text-[10px] leading-tight">
                  <span className="font-semibold block">Udostępnij znajomym</span>
                  <span className="text-[9px] text-slate-500">Znajomy w aplikacji</span>
                </div>
              </button>

              <button
                id="btn-share-coach"
                type="button"
                onClick={() => setShareCoach(!shareCoach)}
                className={`flex items-center gap-2 p-2.5 rounded-xl border text-left cursor-pointer transition-all ${
                  shareCoach 
                    ? "bg-violet-500/10 border-violet-500 text-white" 
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                <div className={`w-4 h-4 rounded-md border flex items-center justify-center shrink-0 ${shareCoach ? "bg-violet-500 border-violet-500 text-white" : "border-slate-700"}`}>
                  {shareCoach && <Check className="w-3 h-3 text-white" strokeWidth={3} />}
                </div>
                <div className="text-[10px] leading-tight">
                  <span className="font-semibold block">Trenerowi</span>
                  <span className="text-[9px] text-slate-500">Personalizacja nauki</span>
                </div>
              </button>
            </div>
          </div>

          <button
            id="btn-save-reflection"
            type="submit"
            disabled={isSubmitting}
            className="w-full py-3 rounded-full bg-white hover:bg-slate-50 text-slate-950 font-bold text-xs uppercase tracking-wider text-center cursor-pointer transition-all shadow-md disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isSubmitting ? "Zapisywanie..." : "Zapisz refleksję w dzienniku"}
          </button>
        </form>
      )}

      {/* Accordion list of all past reflections */}
      <div className="mt-3 pt-3 border-t border-slate-800/60">
        <button
          id="btn-toggle-reflection-history"
          type="button"
          onClick={() => setShowHistory(!showHistory)}
          className="w-full py-2 rounded-xl border border-slate-800 bg-slate-950/40 text-slate-400 hover:text-white font-bold text-[10px] tracking-wider uppercase flex items-center justify-center gap-1.5 transition-all cursor-pointer hover:bg-slate-950 font-sans"
        >
          <Clock className="w-3.5 h-3.5 text-indigo-400" />
          <span>{showHistory ? "Ukryj poprzednie wpisy" : "Zobacz poprzednie wpisy"}</span>
        </button>

        {showHistory && (
          <div className="mt-4 space-y-3 max-h-64 overflow-y-auto scrollbar-none animate-fade-in pr-1">
            <h5 className="text-[9px] font-bold text-slate-500 uppercase tracking-widest mb-1 font-mono">
              Moja historia refleksji ({allReflections.filter(r => r.id !== existing?.id).length}):
            </h5>
            {allReflections.filter(r => r.id !== existing?.id).length === 0 ? (
              <p className="text-[11px] italic text-center py-4 bg-slate-950 border border-slate-900 rounded-xl text-slate-400">
                Brak wcześniejszych wpisów.
              </p>
            ) : (
              allReflections
                .filter(r => r.id !== existing?.id)
                .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                .map((r) => (
                  <div key={r.id} className="p-3.5 rounded-xl bg-slate-950 border border-slate-900 flex flex-col gap-1.5">
                    <div className="flex justify-between items-start gap-2">
                      <span className="text-[10px] font-bold text-indigo-400 font-sans leading-tight line-clamp-1">
                        {r.challengeTitle}
                      </span>
                      <span className="text-[9px] font-mono shrink-0 text-slate-400">
                        {new Date(r.createdAt).toLocaleDateString("pl-PL", { day: "numeric", month: "short" })}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed italic font-sans text-left">
                      "{r.content}"
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-1 text-[8px] text-slate-400 font-medium">
                      <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-850 flex items-center gap-0.5 text-slate-400">
                        <Lock className="w-2.5 h-2.5 text-indigo-400" /> Prywatny
                      </span>
                      {r.sharedWithPartner && (
                        <span className="px-1.5 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 flex items-center gap-0.5">
                          <Check className="w-2.5 h-2.5" /> Znajomi
                        </span>
                      )}
                      {r.sharedWithCoach && (
                        <span className="px-1.5 py-0.5 rounded bg-violet-500/10 border border-violet-500/20 text-violet-400 flex items-center gap-0.5">
                          <Check className="w-2.5 h-2.5" /> Trener
                        </span>
                      )}
                    </div>
                  </div>
                ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface DashboardProps {
  user: UserPreferences;
  stats: UserStats;
  currentChallenge: Challenge | null;
  isLoading: boolean;
  // Returns whether the completion actually succeeded server-side (audit:
  // independent review, 4th audit round) -- the proof modal below needs
  // this to decide whether it's safe to close itself and discard the
  // upload, instead of assuming success just because the call resolved.
  onCompleteChallenge: (mediaUrl: string, mediaType: "image" | "video", visibility: "private" | "friends" | "public") => Promise<boolean>;
  onRefreshChallenge: (category?: string) => void;
  onOpenNotifications: (text: string) => void;
  goals: any[];
  habits?: Habit[];
  onCompleteHabit?: (id: string) => void;
  onLevelUpHabit?: (id: string) => void;
  onKeepCurrentHabit?: (id: string) => void;
  onAddHabit?: (title: string, targetValue: number, unit: string) => Promise<void>;
  onEditHabit?: (habitId: string, title: string, targetValue: number, unit: string) => Promise<void>;
  onDeleteHabit?: (habitId: string) => void;
  // Real, server-backed premium status for the habit-slot limit (1 free /
  // 10 premium) -- deliberately NOT the general premiumPlan flag, which
  // App.tsx also forces to "premium" client-side-only during the local
  // 3-day trial simulation (never written to Firestore). createHabit.ts
  // always re-derives the REAL premiumPlan server-side regardless of what
  // this shows, but showing "up to 10" during a trial while the server
  // still enforces 1 would be the exact same preview-vs-reality mismatch
  // already fixed once for the XP bonus preview (see hasServerPremiumBonus
  // below, independent audit round 9, task #171) -- App.tsx passes
  // `paymentPlan !== "none"` here, same as that prop, not premiumPlan.
  isPremiumForHabits?: boolean;
  reflections: any[];
  onSubmitReflection: (content: string, sharedWithPartner: boolean, sharedWithCoach: boolean) => Promise<boolean>;
  drawnChallengesThisDay?: Challenge[];
  onSelectDrawnChallenge?: (challenge: Challenge) => void;
  onToggleSaveQuote?: (text: string, author: string) => void;
  receivedRequests?: string[];
  allRegisteredUsers?: any[];
  onAcceptFriendRequest?: (nickname: string) => void;
  onRejectFriendRequest?: (nickname: string) => void;
  onViewUserProfile?: (nickname: string) => void;
  feedPosts?: any[];
  onAddXp: (reason: RewardXpReason, proof?: RewardXpProof) => void;
  onUpdateStats?: (updated: Partial<UserStats>) => void;
  onNavigateToTab?: (tab: "home" | "community" | "leaderboard" | "goals" | "profile" | "admin" | "duels", subtab?: "profile" | "analytics") => void;
  onFocusMinutesUpdated?: (newFocusMinutesSpent: number) => void;
  // MEDIUM fix (independent audit round 9, task #171): this used to be named
  // `isPro` and receive App.tsx's general isPro flag (premiumPlan === "premium"
  // || paymentPlan !== "none"). App.tsx's premiumPlan is ALSO forced to
  // "premium" client-side-only during the local 3-day free-trial simulation
  // (see the trial effect in App.tsx keyed off trialStartDate) -- a state
  // that's never written to Firestore (firestore.rules rejects a client
  // write to premiumPlan/paymentPlan outright; only the RevenueCat webhook,
  // Admin SDK, may). completeChallenge.ts's own premium bonus check reads
  // only the real Firestore premiumPlan, which stays "free" for the whole
  // trial. So every trial user saw the 1.1x bonus in this preview on every
  // single challenge, and never actually received it -- a systematic
  // preview-vs-reality mismatch, not a one-off edge case. Renamed and
  // narrowed to make it hard to accidentally wire the broad trial-inclusive
  // isPro back in here: this prop must reflect ONLY a real, server-known
  // premium status (App.tsx passes paymentPlan !== "none", which the
  // RevenueCat webhook always writes atomically together with
  // premiumPlan === "premium" -- see revenueCatWebhook.ts -- and which the
  // trial simulation never touches).
  // Audit round 16: the server now recognises the 3-day trial as well
  // (functions/src/premium.ts), so App.tsx passes the trial-inclusive isPro.
  hasServerPremiumBonus?: boolean;
  // Audit round 20 (Google Play AI-generated content policy): flag an
  // AI-generated challenge for moderation.
  onReportAiContent?: (challenge: Challenge) => Promise<boolean>;
}

// Preview of the XP a challenge completion will award, mirroring
// completeChallenge.ts's own baseXP formula (golden-day multiplier, then the
// premium 1.1x bonus) -- display-only, the real balance always comes from
// that server-side calculation, but several spots below previously omitted
// the premium bonus and (worse) applied the golden x3 multiplier even to
// non-golden challenges via `xpMultiplier || 3`'s fallback (independent
// audit round 8). `hasServerPremiumBonus` must be a real, server-matching
// premium flag, not the broader/trial-inclusive isPro -- see that prop's
// comment on DashboardProps (task #171).
const previewChallengeXp = (challenge: Challenge, hasServerPremiumBonus: boolean): number => {
  const goldenMultiplier = challenge.isGolden ? (challenge.xpMultiplier || 3) : 1;
  const base = (challenge.xp || 50) * goldenMultiplier;
  return hasServerPremiumBonus ? Math.ceil(base * 1.1) : base;
};

// audit (independent review, 4th audit round): mediaUrl ends up as a base64
// data URL embedded directly in the post document (completeChallenge.ts caps
// the resulting string at 900,000 chars -- comfortably under Firestore's
// 1MiB document limit with headroom for the rest of the post's fields), and
// only rejects an oversized one AFTER the whole file has already been read
// client-side and the completion request sent. Images go through actual
// compression (canvas resize) below, but video never did -- any real video
// clip is virtually guaranteed to exceed that cap once base64-encoded, so
// every video "proof" attempt failed late, with a generic server error,
// after the user had already waited through picking, submitting and
// uploading it. Checking the raw file size up front, before ever reading it
// into memory, gives an immediate, honest error instead.
const MAX_VIDEO_FILE_BYTES = 600_000; // ~0.6MB raw -- base64 inflates by ~4/3, staying under completeChallenge.ts's 900,000-char cap with headroom

// Helper to compress images client-side before upload to stay within Firestore limits (max 1MB per document)
const compressImageAndGetURL = (
  file: File,
  callback: (base64: string, isVideo: boolean) => void,
  onError: (message: string) => void
) => {
  if (file.type.startsWith("video/")) {
    if (file.size > MAX_VIDEO_FILE_BYTES) {
      onError(
        `❌ Wideo jest za duże (${(file.size / 1_000_000).toFixed(1)} MB). Maksymalny rozmiar to ok. ${(MAX_VIDEO_FILE_BYTES / 1_000_000).toFixed(1)} MB -- nagraj krótszy klip lub dodaj zdjęcie zamiast wideo.`
      );
      return;
    }
    const reader = new FileReader();
    reader.onloadend = () => {
      callback(reader.result as string, true);
    };
    reader.readAsDataURL(file);
    return;
  }

  const reader = new FileReader();
  reader.onloadend = () => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      let width = img.width;
      let height = img.height;

      // Max size bounding box for responsive view
      const MAX_DIM = 1200;
      if (width > MAX_DIM || height > MAX_DIM) {
        if (width > height) {
          height = Math.round((height * MAX_DIM) / width);
          width = MAX_DIM;
        } else {
          width = Math.round((width * MAX_DIM) / height);
          height = MAX_DIM;
        }
      }

      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, width, height); // background for transparency fallback
        ctx.drawImage(img, 0, 0, width, height);
        // Compress as JPEG with 0.70 quality to drastically decrease bytes weight (usually 50-120KB)
        const compressedBase64 = canvas.toDataURL("image/jpeg", 0.7);
        callback(compressedBase64, false);
      } else {
        callback(reader.result as string, false);
      }
    };
    img.onerror = () => {
      callback(reader.result as string, false);
    };
    img.src = reader.result as string;
  };
  reader.readAsDataURL(file);
};

const ALL_CATEGORIES = [
  "Produktywność",
  "Fitness",
  "Biznes",
  "Finanse",
  "Relacje",
  "Technologia",
  "Kreatywność",
  "Edukacja",
  "Przedsiębiorczość",
  "Sprzedaż",
  "Przywództwo",
  "Uważność"
];

const getPolishDifficulty = (diff: string) => {
  const d = (diff || "").toLowerCase();
  if (d === "beginner") return "Łatwy";
  if (d === "intermediate") return "Średni";
  if (d === "advanced") return "Zaawansowany";
  if (d === "expert") return "Ekspert";
  return diff;
};

function Dashboard({
  user, 
  stats, 
  currentChallenge, 
  isLoading, 
  onCompleteChallenge, 
  onRefreshChallenge, 
  onOpenNotifications,
  goals,
  habits = [],
  onCompleteHabit,
  onLevelUpHabit,
  onKeepCurrentHabit,
  onAddHabit,
  onEditHabit,
  onDeleteHabit,
  isPremiumForHabits = false,
  reflections,
  onSubmitReflection,
  drawnChallengesThisDay = [],
  onSelectDrawnChallenge,
  onToggleSaveQuote,
  receivedRequests = [],
  allRegisteredUsers = [],
  onAcceptFriendRequest,
  onRejectFriendRequest,
  onViewUserProfile,
  feedPosts: _feedPosts = [],
  onAddXp,
  onUpdateStats,
  onNavigateToTab,
  onFocusMinutesUpdated,
  hasServerPremiumBonus = false,
  onReportAiContent
}: DashboardProps) {
  const [selectedCat, setSelectedCat] = useState<string>("Dowolna");
  const [reportedAiChallengeIds, setReportedAiChallengeIds] = useState<string[]>([]);
  const [isReportingAi, setIsReportingAi] = useState(false);
  const [isReviewOpen, setIsReviewOpen] = useState(false);
  // Custom-habits feature: null closed, "add" for a fresh habit, or the
  // Habit being edited (pre-fills HabitFormModal).
  const [habitModalTarget, setHabitModalTarget] = useState<Habit | "add" | null>(null);

  const handleDailyReviewSubmit = async (energyLevel: number) => {
    // Add custom feedback
    let feedbackMsg = "Zapisano podsumowanie energii! ";
    if (energyLevel <= 3) {
      feedbackMsg += "Odpocznij i nabierz sił na jutro! 🛌 (+20 XP)";
    } else if (energyLevel <= 7) {
      feedbackMsg += "Świetny, stabilny dzień! Trzymaj tak dalej! 👍 (+20 XP)";
    } else {
      feedbackMsg += "Wspaniale! Twoja energia rozsadza system! ⚡ (+20 XP)";
    }
    onOpenNotifications(feedbackMsg);

    // Fire some nice celebratory confetti!
    try {
      confetti({
        particleCount: 120,
        spread: 80,
        origin: { y: 0.6 },
        colors: ["#6366f1", "#a78bfa", "#f43f5e", "#10b981", "#fbbf24"]
      });
    } catch (e) {
      console.warn("Confetti failed", e);
    }

    // Save this review event to Firestore if the user is logged in, THEN
    // award XP -- awardRewardXp (post-merge review finding #7) requires this
    // exact document to already exist as proof of a real submission before
    // it will credit anything, so the write must land first, not after.
    // {merge:true} (not a plain replace) so a same-day resubmission can
    // never clobber the xpAwarded flag the Cloud Function sets on this doc:
    // a plain setDoc would count that flag's removal as an unauthorized
    // field change and firestore.rules would reject the whole resubmission.
    if (auth.currentUser) {
      const userId = auth.currentUser.uid;
      const reviewDate = getWarsawDayKey();
      const reviewId = `review-${userId}-${reviewDate}`;
      try {
        await setDoc(doc(db, "dailyReviews", reviewId), {
          userId,
          energyLevel,
          submittedAt: new Date().toISOString(),
          date: reviewDate
        }, { merge: true });
        onAddXp("daily_review", { reviewDate });
      } catch (err) {
        console.error("Failed to save energy review to firestore:", err);
        handleFirestoreError(err, OperationType.WRITE, `dailyReviews/${reviewId}`);
      }
    }
  };
  
  const allowedCategories = React.useMemo(() => {
    if (!user?.interests || user.interests.length === 0) {
      return ALL_CATEGORIES;
    }
    return ALL_CATEGORIES.filter(cat =>
      user.interests.some(interest => interest.toLowerCase().trim() === cat.toLowerCase().trim())
    );
  }, [user?.interests]);

  const renderCategoriesList = React.useMemo(() => {
    if (allowedCategories.length <= 1) {
      return allowedCategories;
    }
    return ["Dowolna", ...allowedCategories];
  }, [allowedCategories]);

  React.useEffect(() => {
    if (renderCategoriesList.length > 0) {
      if (!renderCategoriesList.includes(selectedCat)) {
        if (renderCategoriesList.includes("Losowo")) {
          setSelectedCat("Losowo");
        } else {
          setSelectedCat(renderCategoriesList[0]);
        }
      }
    }
  }, [renderCategoriesList, selectedCat]);
  
  // Countdown to midnight state
  //
  // Security/perf audit round 14 (HIGH): this used to compute "midnight" via
  // the DEVICE's own local time zone (`new Date(); .setHours(24,0,0,0)`) --
  // the actual daily-challenge rollover (App.tsx's
  // checkDailyChallengeAndGenerateIfNeeded and the rest-day/streak logic)
  // has always been keyed to Europe/Warsaw (getWarsawDayKey), the
  // established convention everywhere else in this app precisely to avoid
  // this class of bug. A device set to any other time zone saw this
  // countdown hit 00:00:00 at the wrong real-world moment -- either
  // expiring while the challenge hadn't actually rolled over yet, or the
  // challenge silently resetting while the countdown still showed hours
  // left.
  const [timeLeftSeconds, setTimeLeftSeconds] = useState<number>(() => {
    const { endUtc } = getWarsawDayBoundsUtc();
    return Math.max(0, Math.floor((endUtc.getTime() - Date.now()) / 1000));
  });

  React.useEffect(() => {
    const interval = setInterval(() => {
      const { endUtc } = getWarsawDayBoundsUtc();
      const remaining = Math.max(0, Math.floor((endUtc.getTime() - Date.now()) / 1000));
      setTimeLeftSeconds(remaining);
    }, 1000);
    return () => clearInterval(interval);
  }, []);

  // Dynamic count of friends (or users) who completed the challenge today
  const [realCompletedCount, setRealCompletedCount] = useState<number | null>(null);
  const [isLoadingCompletions, setIsLoadingCompletions] = useState<boolean>(true);

  React.useEffect(() => {
    if (!auth.currentUser) {
      return;
    }

    // Security/perf audit round 14 (HIGH): same device-local-vs-Warsaw
    // mismatch as the countdown timer above -- see its own comment. A
    // device outside Europe/Warsaw over/under-counted posts made near the
    // Warsaw day boundary against `posts.createdAt` (a UTC ISO string).
    const { startUtc, endUtc } = getWarsawDayBoundsUtc();
    const startISO = startUtc.toISOString();
    const endISO = endUtc.toISOString();

    // Found while live-testing the I2 fix below: this query had no limit()
    // at all, and firestore.rules' posts list rule requires
    // request.query.limit <= 100 -- an unset limit compares as
    // "null <= 100", which Firestore's rules engine rejects outright as a
    // type mismatch, not merely as over-limit. It also had no where() on
    // visibility/authorId/audience, which the same rule also requires (it
    // can only allow a list query through when it can prove every possible
    // result satisfies the rule from the query's own filters -- seeing
    // matching field values on returned documents isn't enough). Both gaps
    // meant this call has always failed with permission-denied in
    // production, not just against these emulator rules, silently leaving
    // "X people completed today" stuck at 0. Filtering to public posts
    // satisfies the rule structurally; the friends-only case still
    // undercounts (a friends-only post from a friend won't match this
    // query), which would need per-friend-uid queries to fix properly.
    const q = query(
      collection(db, "posts"),
      where("createdAt", ">=", startISO),
      where("createdAt", "<=", endISO),
      where("visibility", "==", "public"),
      limit(100)
    );

    // audit I2: this used to re-run a full getDocs() of every post created
    // today -- media payloads included -- on a blind 15s setInterval, whether
    // or not anything had actually changed. A real-time listener only ever
    // transfers the initial snapshot plus actual deltas, so a quiet day (the
    // common case) costs nothing between changes instead of one full re-fetch
    // every 15 seconds. (fetchCompletions itself doesn't read feedPosts --
    // it queries "posts" directly by date range -- but feedPosts used to be
    // in this effect's dependency list anyway, and a fresh array reference on
    // nearly every parent render kept tearing this down and restarting it far
    // more often than every 15s, each restart firing its own immediate query.)
    const unsubscribe = onSnapshot(q, (querySnapshot) => {
      const uniqueAuthorIds = new Set<string>();
      const friendsList = (user?.friends || []).map(f => f.toLowerCase().trim());

      querySnapshot.forEach((docSnap) => {
        const data = docSnap.data();
        const authorId = data.authorId;
        const authorNickname = data.authorNickname || "";

        // Filter by friends list if it exists and is not empty, otherwise fallback to global unique users who completed today
        if (friendsList.length > 0) {
          const isFriend = friendsList.some(
            (friendNick) => friendNick === authorNickname.toLowerCase().trim()
          );
          if (isFriend && authorId) {
            uniqueAuthorIds.add(authorId);
          }
        } else {
          if (authorId) {
            uniqueAuthorIds.add(authorId);
          }
        }
      });

      setRealCompletedCount(uniqueAuthorIds.size);
      setIsLoadingCompletions(false);
    }, (err) => {
      console.error("Failed to query real completions count:", err);
      setRealCompletedCount(0);
      setIsLoadingCompletions(false);
    });

    return () => unsubscribe();
  }, [user?.friends]);
  
  // States for requiring photo/video task confirmation
  const [showProofModal, setShowProofModal] = useState(false);
  const [showCongrats, setShowCongrats] = useState(false);
  const [uploadedMediaUrl, setUploadedMediaUrl] = useState<string>("");
  const [uploadedMediaType, setUploadedMediaType] = useState<"image" | "video">("image");
  const [dragActive, setDragActive] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [completionVisibility, setCompletionVisibility] = useState<"private" | "friends" | "public">("friends");
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  // Track previous challenge completion to only trigger confetti & congrats modal when transitioning to completed
  const prevChallengeState = React.useRef<{ id: string | null; completed: boolean }>({
    id: currentChallenge?.id || null,
    completed: !!currentChallenge?.completed
  });

  const runConfettiShower = () => {
    const duration = 3 * 1000;
    const animationEnd = Date.now() + duration;
    const defaults = { startVelocity: 30, spread: 360, ticks: 60, zIndex: 10000 };

    function randomInRange(min: number, max: number) {
      return Math.random() * (max - min) + min;
    }

    const interval: any = setInterval(function() {
      const timeLeft = animationEnd - Date.now();

      if (timeLeft <= 0) {
        return clearInterval(interval);
      }

      const particleCount = 50 * (timeLeft / duration);
      confetti({ ...defaults, particleCount, origin: { x: randomInRange(0.1, 0.3), y: Math.random() - 0.2 } });
      confetti({ ...defaults, particleCount, origin: { x: randomInRange(0.7, 0.9), y: Math.random() - 0.2 } });
    }, 250);
  };

  React.useEffect(() => {
    if (currentChallenge) {
      const prev = prevChallengeState.current;
      // If the same challenge was just completed, trigger the celebratory effect
      if (prev.id === currentChallenge.id && !prev.completed && currentChallenge.completed) {
        runConfettiShower();
        setShowCongrats(true);
      }
      // Keep state in sync
      prevChallengeState.current = {
        id: currentChallenge.id,
        completed: currentChallenge.completed
      };
    } else {
      prevChallengeState.current = {
        id: null,
        completed: false
      };
    }
  }, [currentChallenge]);

  // Dynamic SVG components based on challenge category
  const renderCategoryIllustration = (category: string) => {
    const cat = category.toLowerCase();
    if (cat.includes("fit") || cat.includes("zdrowie") || cat.includes("kondycja")) {
      return (
        <svg viewBox="0 0 100 100" className="w-24 h-24 text-indigo-500 max-h-24">
          <defs>
            <radialGradient id="g1" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#6366f1" stopOpacity="0.3" />
              <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="50" cy="50" r="40" fill="url(#g1)" />
          {/* Dumbbell drawing */}
          <path d="M25 50 h50" stroke="#6366f1" strokeWidth="4" strokeLinecap="round" />
          <rect x="20" y="40" width="8" height="20" rx="3" fill="#6366f1" />
          <rect x="12" y="35" width="8" height="30" rx="4" fill="#6366f1" stroke="#090d16" strokeWidth="2" />
          <rect x="72" y="40" width="8" height="20" rx="3" fill="#6366f1" />
          <rect x="80" y="35" width="8" height="30" rx="4" fill="#6366f1" stroke="#090d16" strokeWidth="2" />
          <circle cx="50" cy="50" r="10" fill="none" stroke="#6366f1" strokeWidth="2" strokeDasharray="3 3" />
        </svg>
      );
    }
    if (cat.includes("prod") || cat.includes("nawyk") || cat.includes("czas")) {
      return (
        <svg viewBox="0 0 100 100" className="w-24 h-24 text-indigo-400 max-h-24">
          <defs>
            <radialGradient id="g2" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#6366f1" stopOpacity="0.3" />
              <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="50" cy="50" r="40" fill="url(#g2)" />
          {/* Hourglass/Clock drawing */}
          <circle cx="50" cy="50" r="22" fill="none" stroke="#6366f1" strokeWidth="3" />
          <path d="M50 28 v22 h14" stroke="#6366f1" strokeWidth="3" strokeLinecap="round" />
          <line x1="50" y1="12" x2="50" y2="18" stroke="#6366f1" strokeWidth="2.5" />
          <line x1="12" y1="50" x2="18" y2="50" stroke="#6366f1" strokeWidth="2.5" />
          <line x1="82" y1="50" x2="88" y2="50" stroke="#6366f1" strokeWidth="2.5" />
          <line x1="50" y1="82" x2="50" y2="88" stroke="#6366f1" strokeWidth="2.5" />
        </svg>
      );
    }
    if (cat.includes("biz") || cat.includes("sprzedaż") || cat.includes("finan") || cat.includes("karier")) {
      return (
        <svg viewBox="0 0 100 100" className="w-24 h-24 text-emerald-500 max-h-24">
          <defs>
            <radialGradient id="g3" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#10b981" stopOpacity="0.3" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="50" cy="50" r="40" fill="url(#g3)" />
          {/* Growth graph chart */}
          <path d="M22 75 L40 55 L58 63 L78 30" fill="none" stroke="#10b981" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="78" cy="30" r="5" fill="#10b981" />
          <circle cx="40" cy="55" r="3.5" fill="#10b981" />
          <circle cx="58" cy="63" r="3.5" fill="#10b981" />
          <line x1="15" y1="80" x2="85" y2="80" stroke="#4b5563" strokeWidth="2" strokeLinecap="round" />
          <path d="M78 30 h-10 v10" fill="none" stroke="#10b981" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    }
    if (cat.includes("uważn") || cat.includes("psych") || cat.includes("zen") || cat.includes("mind")) {
      return (
        <svg viewBox="0 0 100 100" className="w-24 h-24 text-violet-500 max-h-24">
          <defs>
            <radialGradient id="g4" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#8b5cf6" stopOpacity="0.3" />
              <stop offset="100%" stopColor="#8b5cf6" stopOpacity="0" />
            </radialGradient>
          </defs>
          <circle cx="50" cy="50" r="40" fill="url(#g4)" />
          {/* Zen Lotus petals */}
          <path d="M50 20 C42 40 42 55 50 78 C58 55 58 40 50 20 Z" fill="#8b5cf6" stroke="#090d16" strokeWidth="1" />
          <path d="M50 40 C30 50 25 65 50 78 C75 65 70 50 50 40 Z" fill="#a78bfa" opacity="0.8" stroke="#090d16" strokeWidth="1" />
          <path d="M50 50 C20 40 10 55 50 78 C90 55 80 40 50 50 Z" fill="#8b5cf6" opacity="0.5" stroke="#090d16" strokeWidth="1" />
          <circle cx="50" cy="74" r="4" fill="#a78bfa" />
        </svg>
      );
    }
    // Default abstract glowing code
    return (
      <svg viewBox="0 0 100 100" className="w-24 h-24 text-indigo-400 max-h-24">
        <defs>
          <radialGradient id="g5" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#6366f1" stopOpacity="0.3" />
            <stop offset="100%" stopColor="#6366f1" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx="50" cy="50" r="40" fill="url(#g5)" />
        {/* Diamond crown */}
        <polygon points="50,18 78,50 50,82 22,50" stroke="#6366f1" strokeWidth="3" fill="none" />
        <circle cx="50" cy="50" r="8" fill="#6366f1" />
        <circle cx="50" cy="18" r="4" fill="#6366f1" />
        <circle cx="50" cy="82" r="4" fill="#6366f1" stroke="#090d16" strokeWidth="1" />
        <circle cx="22" cy="50" r="4" fill="#6366f1" stroke="#090d16" strokeWidth="1" />
        <circle cx="78" cy="50" r="4" fill="#6366f1" stroke="#090d16" strokeWidth="1" />
      </svg>
    );
  };

  const getPolishDateString = () => {
    const dates = new Date();
    const days = ["Niedziela", "Poniedziałek", "Wtorek", "Środa", "Czwartek", "Piątek", "Sobota"];
    const months = ["stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca", "lipca", "sierpnia", "września", "października", "listopada", "grudnia"];
    return `${days[dates.getDay()]} • ${dates.getDate()} ${months[dates.getMonth()]}`;
  };

  return (
    <div className="flex flex-col flex-1 overflow-y-auto bg-slate-950 text-slate-100 p-6 scrollbar-none pb-24 h-full">
      {/* Greetings section */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <span className="text-slate-400 text-xs font-bold uppercase tracking-widest block mb-1">
            Poziom {stats.level} • {user.difficulty === "beginner" ? "Nowicjusz" : user.difficulty === "intermediate" ? "Odkrywca" : user.difficulty === "advanced" ? "Weteran" : "Mistrz"}
          </span>
          <h2 className="text-3xl font-bold tracking-tight text-white mb-1.5">Dzień dobry, {user.name}</h2>
          <span className="text-xs text-slate-400 font-semibold capitalize flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-indigo-400" /> {getPolishDateString()}
          </span>
        </div>
        
        {/* Top buttons container */}
        <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
          {/* Centrum Rozwoju button */}
          <button
            onClick={() => onNavigateToTab?.("profile", "analytics")}
            className="py-2.5 px-4 rounded-xl text-xs font-bold bg-emerald-950/40 border border-emerald-900/40 hover:bg-emerald-900/30 text-emerald-300 hover:text-emerald-100 transition-all active:scale-[0.98] flex items-center gap-2 shadow-sm cursor-pointer"
          >
            <Brain className="w-4 h-4 text-emerald-400" />
            <span>Centrum Rozwoju 🌟</span>
          </button>

          {/* Daily review trigger button */}
          <button
            onClick={() => setIsReviewOpen(true)}
            className="py-2.5 px-4 rounded-xl text-xs font-bold bg-slate-900 border border-slate-800 hover:bg-slate-850 text-slate-200 hover:text-white transition-all active:scale-[0.98] flex items-center gap-2 shadow-sm cursor-pointer"
          >
            <Moon className="w-4 h-4 text-indigo-400 fill-indigo-400/10" />
            <span>Zamknij dzień 🌙</span>
          </button>
        </div>
      </div>

      {/* Main Stats Widget cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        <StreakCounterWidget 
          stats={stats} 
          onUpdateStats={onUpdateStats || (() => {})} 
          onOpenNotifications={onOpenNotifications} 
        />

        {/* XP card */}
        <div className="flex flex-col justify-between p-5 rounded-[24px] bg-slate-900 border border-slate-800 shadow-md">
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-indigo-500/10 flex items-center justify-center text-indigo-400 shrink-0">
              <Zap className="w-6 h-6 fill-current animate-pulse text-indigo-400" />
            </div>
            <div>
              <div className="text-2xl font-black text-white leading-none mb-1">{stats.xp} XP</div>
              <div className="text-[10px] uppercase font-bold text-slate-500 tracking-wider">Punkty Doświadczenia</div>
            </div>
          </div>
          
          <div className="mt-4 space-y-2">
            <div className="flex justify-between text-[11px] text-slate-400 font-medium">
              <span>Poziom {stats.level}</span>
              <span>Następny poziom przy 200 XP</span>
            </div>
            <div className="w-full bg-slate-950 rounded-full h-1.5 overflow-hidden border border-slate-800/50">
              <div 
                className="bg-indigo-500 h-1.5 rounded-full transition-all duration-500" 
                style={{ width: `${Math.min(100, (stats.xp / 200) * 100)}%` }}
              />
            </div>
          </div>
        </div>

        {/* Centrum Rozwoju Quick Tile */}
        <button
          type="button"
          onClick={() => onNavigateToTab?.("profile", "analytics")}
          className="flex flex-col justify-between p-5 rounded-[24px] bg-gradient-to-br from-emerald-950/20 via-slate-900 to-slate-900 border border-emerald-900/20 hover:border-emerald-500/30 transition-all shadow-md group cursor-pointer hover:scale-[1.01] active:scale-[0.99] relative overflow-hidden w-full text-left"
        >
          <div className="absolute top-0 right-0 w-24 h-24 bg-emerald-500/5 rounded-full blur-2xl pointer-events-none group-hover:bg-emerald-500/10 transition-colors" />
          
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-400 shrink-0 border border-emerald-500/15 group-hover:bg-emerald-500/20 transition-all duration-300">
              <Brain className="w-6 h-6 text-emerald-400" />
            </div>
            <div>
              <div className="text-lg font-black text-white leading-none mb-1 group-hover:text-emerald-300 transition-colors">Centrum Rozwoju 🌟</div>
              <div className="text-[10px] uppercase font-bold text-slate-500 tracking-wider">Analityka i Inteligencja AI</div>
            </div>
          </div>

          <div className="mt-4 space-y-1">
            <p className="text-xs leading-relaxed text-slate-400">
              Sprawdź głębokie statystyki, swój indeks rozwoju oraz spersonalizowane rekomendacje AI.
            </p>
            <div className="flex items-center gap-1 text-[10px] text-emerald-400 font-bold uppercase tracking-wider pt-1">
              <span>Otwórz panel</span>
              <span className="group-hover:translate-x-1 transition-transform">→</span>
            </div>
          </div>
        </button>
      </div>

      {/* Visual Streak Progress Section */}
      <div className="p-5 mb-6 rounded-[24px] bg-slate-900 border border-slate-800 shadow-md space-y-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono flex items-center gap-2">
            <Flame className="w-4 h-4 text-orange-500 fill-orange-500/10 animate-pulse" />
            <span>Postęp serii dni: {stats.streak} {stats.streak === 1 ? 'dzień' : 'dni'}</span>
          </h4>
          <span className="text-[10px] bg-orange-500/10 border border-orange-500/20 text-orange-300 px-2 py-0.5 rounded-full font-mono uppercase tracking-wider font-bold">
            Bonus jutro: +{stats.streak + 1} XP!
          </span>
        </div>

        {/* Horizontal 7-day visual milestone flames */}
        <div className="flex justify-between items-center gap-1.5 bg-slate-950/40 p-3 rounded-2xl border border-slate-850/50">
          {Array.from({ length: 7 }).map((_, index) => {
            const dayNum = index + 1;
            const daysInCycle = stats.streak % 7 === 0 && stats.streak > 0 ? 7 : stats.streak % 7;
            const isLit = dayNum <= daysInCycle;

            return (
              <div key={index} className="flex flex-col items-center gap-1.5 flex-1">
                <div className={`w-8 h-8 rounded-xl flex items-center justify-center transition-all duration-300 border ${
                  isLit 
                    ? "bg-gradient-to-br from-amber-500/20 to-orange-500/20 border-orange-500/40 shadow-sm shadow-orange-500/10 scale-105" 
                    : "bg-slate-900/40 border-slate-800/40 text-slate-600"
                }`}>
                  <Flame className={`w-4 h-4 ${
                    isLit 
                      ? "text-orange-500 fill-orange-500/20 animate-bounce" 
                      : "text-slate-700"
                  }`} style={{ animationDelay: `${index * 100}ms`, animationDuration: '2.5s' }} />
                </div>
                <span className={`text-[8px] font-mono font-bold ${isLit ? "text-orange-400" : "text-slate-500"}`}>
                  Dzień {dayNum}
                </span>
              </div>
            );
          })}
        </div>

        {/* Progress bar to complete a 7-day week cycle */}
        <div className="space-y-1.5">
          <div className="flex justify-between text-[10px] font-mono text-slate-400">
            <span>Postęp obecnego cyklu 7-dniowego</span>
            <span className="font-bold text-slate-200">
              {stats.streak % 7 === 0 && stats.streak > 0 ? 7 : stats.streak % 7}/7 dni
            </span>
          </div>
          <div className="w-full h-2 bg-slate-950 rounded-full overflow-hidden border border-slate-850/40">
            <div
              className="h-full bg-gradient-to-r from-amber-500 to-orange-500 rounded-full transition-all duration-700 ease-out"
              style={{ width: `${Math.min(100, (((stats.streak % 7 === 0 && stats.streak > 0) ? 7 : stats.streak % 7) / 7) * 100)}%` }}
            />
          </div>
          <p className="text-[10px] text-slate-500 leading-relaxed text-left pt-0.5">
            Każdy kolejny dzień serii to większe nagrody XP za realizację wyzwań! Utrzymuj regularność, aby zyskać jak najwięcej.
          </p>
        </div>
      </div>

      {(() => {
        const quoteOfTheDay = getQuoteOfTheDay(user.email);
        const isQuoteSaved = user?.savedQuotes?.some(q => q.text === quoteOfTheDay.text) || false;
        return (
          <div className="p-6 rounded-[24px] bg-slate-900 border border-slate-800 shadow-md relative overflow-hidden flex flex-col gap-4 mb-6 shrink-0">
            <Quote className="absolute -top-1.5 -left-1 text-slate-800 w-12 h-12 rotate-180 opacity-40 shrink-0" />
            <p className="text-sm italic text-slate-100 leading-relaxed font-light z-10 relative font-sans shrink-0">
              "{quoteOfTheDay.text}"
            </p>
            <div className="flex justify-between items-center z-10 flex-wrap gap-3 shrink-0">
              <div className="flex flex-col">
                <span className="text-[10px] text-indigo-400 font-bold tracking-widest uppercase mb-0.5 font-mono">Dzisiejsza motywacja</span>
                <span className="text-xs font-mono text-slate-300">— {quoteOfTheDay.author}</span>
              </div>
              
              <button
                id="toggle-save-quote-btn"
                onClick={() => onToggleSaveQuote?.(quoteOfTheDay.text, quoteOfTheDay.author)}
                className={`px-3.5 py-1.5 rounded-full text-[10px] font-bold tracking-wider uppercase flex items-center gap-1.5 border transition-all cursor-pointer shrink-0 ${
                  isQuoteSaved
                    ? "bg-rose-500/10 border-slate-800 text-rose-400 hover:bg-rose-500/15"
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                <Heart className={`w-3.5 h-3.5 ${isQuoteSaved ? "fill-rose-400 text-rose-400" : "text-slate-400 group-hover:text-white"}`} />
                <span>{isQuoteSaved ? "Zapisane" : "Zapisz cytat"}</span>
              </button>
            </div>
          </div>
        );
      })()}

      {/* Nawyki (Habits) with Progressive Overload Section */}
      {(() => {
        // Custom-habits feature: limit is a UI preview only -- createHabit.ts
        // always re-derives the real premiumPlan server-side and is the
        // actual gate (which, since audit round 16, also honours the 3-day
        // trial -- so App.tsx passes the trial-inclusive isPro here).
        const habitLimit = isPremiumForHabits ? 10 : 1;
        const activeHabitsCount = habits.filter(h => h.active !== false).length;
        const canAddHabit = activeHabitsCount < habitLimit;
        return (
          <div className="mb-6 space-y-4">
            <div className="flex justify-between items-center gap-3">
              <div className="text-left">
                <h3 className="text-sm font-bold uppercase tracking-wider text-slate-400 font-mono flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  <span>Moje Nawyki (Progresywne Przeładowanie)</span>
                </h3>
                <p className="text-[10px] text-slate-500">Utrzymuj serię 14 dni, aby odblokować propozycję wyzwania o 10% trudniejszego!</p>
              </div>
              <div className="flex flex-col items-end gap-1.5 shrink-0">
                <span className="text-[10px] font-mono font-bold text-slate-500">{activeHabitsCount}/{habitLimit}</span>
                <button
                  id="add-habit-btn"
                  onClick={() => {
                    if (!canAddHabit) {
                      onOpenNotifications(`Osiągnąłeś limit ${habitLimit} ${habitLimit === 1 ? "nawyku" : "nawyków"}. ${isPremiumForHabits ? "" : "Przejdź na Premium, aby dodać więcej."}`);
                      return;
                    }
                    setHabitModalTarget("add");
                  }}
                  className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer ${
                    canAddHabit
                      ? "bg-white hover:bg-slate-100 text-slate-950"
                      : "bg-slate-800 text-slate-500"
                  }`}
                >
                  <Plus className="w-3 h-3 stroke-[3]" />
                  Dodaj nawyk
                </button>
              </div>
            </div>

            {habits.length === 0 ? (
              <div className="p-6 text-center rounded-2xl bg-slate-900 border border-slate-800 text-slate-500 text-xs">
                Brak aktywnych nawyków. Dodaj swój pierwszy nawyk powyżej, aby zacząć budować serię!
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {habits.map((habit) => (
                  <HabitCard
                    key={habit.id}
                    habit={habit}
                    onComplete={(id) => onCompleteHabit?.(id)}
                    onLevelUp={(id) => onLevelUpHabit?.(id)}
                    onKeepCurrent={(id) => onKeepCurrentHabit?.(id)}
                    onEdit={(h) => setHabitModalTarget(h)}
                    onDelete={(id) => onDeleteHabit?.(id)}
                  />
                ))}
              </div>
            )}

            {habitModalTarget && (
              <HabitFormModal
                habit={habitModalTarget === "add" ? undefined : habitModalTarget}
                onClose={() => setHabitModalTarget(null)}
                onSubmit={async (title, targetValue, unit) => {
                  if (habitModalTarget === "add") {
                    await onAddHabit?.(title, targetValue, unit);
                  } else {
                    await onEditHabit?.(habitModalTarget.id, title, targetValue, unit);
                  }
                }}
              />
            )}
          </div>
        );
      })()}

      {/* Received friend requests dashboard alert tile */}
      {receivedRequests && receivedRequests.length > 0 && (
        <div id="incoming-requests-dashboard-tile" className="p-5 mb-6 rounded-[24px] bg-gradient-to-br from-indigo-950/40 to-slate-900 border border-indigo-500/20 shadow-lg relative overflow-hidden animate-fadeIn shrink-0">
          <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/5 rounded-full blur-2xl pointer-events-none" />
          <h3 className="text-sm font-bold text-white mb-2 flex items-center gap-2">
            <Users className="w-4.5 h-4.5 text-indigo-400 animate-pulse" />
            Nowe zaproszenia do znajomych ({receivedRequests.length})
          </h3>
          <p className="text-xs text-slate-400 mb-4 font-sans text-left">
            Inni użytkownicy chcą dodać Cię do znajomych. Zaakceptuj lub odrzuć zaproszenie:
          </p>
          
          <div className="space-y-3">
            {receivedRequests.map((reqNickname, index) => {
              const reqNicknameLower = reqNickname.toLowerCase().trim();
              const reqNicknameNoSpaces = reqNicknameLower.replace(/\s+/g, "");
              const reqUser = (allRegisteredUsers || []).find(s => {
                const sNick = (s.nickname || "").toLowerCase().trim();
                const sName = (s.name || "").toLowerCase().trim();
                return sNick === reqNicknameLower || 
                       sNick.replace(/\s+/g, "") === reqNicknameNoSpaces ||
                       sName === reqNicknameLower || 
                       sName.replace(/\s+/g, "") === reqNicknameNoSpaces;
              }) || {
                name: reqNickname,
                nickname: reqNickname,
                level: 1,
                interests: ["Nawyki"]
              };
              return (
                <div key={`${reqNickname}-${index}`} className="flex items-center justify-between p-3 bg-slate-950 border border-slate-850 rounded-xl hover:border-indigo-500/20 transition-all flex-wrap sm:flex-nowrap gap-2.5">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-full bg-indigo-950/40 text-indigo-300 font-bold border border-indigo-500/20 flex items-center justify-center text-xs shrink-0">
                      {reqUser.name.charAt(0).toUpperCase()}
                    </div>
                    <div className="text-left">
                      <button type="button" onClick={() => onViewUserProfile?.(reqUser.nickname || reqUser.name)} className="text-xs font-bold text-white cursor-pointer hover:text-indigo-400 bg-transparent border-0 p-0 text-left">
                        {reqUser.name} <span className="text-slate-500 font-normal">@{reqUser.nickname}</span>
                      </button>
                      <p className="text-[10px] text-slate-400">Poziom {reqUser.level} • {reqUser.interests?.slice(0, 2).join(", ") || "Nawyki"}</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 ml-auto">
                    <button
                      id={`accept-friend-dash-${reqNickname}`}
                      type="button"
                      onClick={() => onAcceptFriendRequest?.(reqUser.nickname || "")}
                      className="px-3 py-1.5 bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg text-[10px] font-bold cursor-pointer transition-all flex items-center gap-1 shrink-0"
                    >
                      Zaakceptuj
                    </button>
                    <button
                      id={`reject-friend-dash-${reqNickname}`}
                      type="button"
                      onClick={() => onRejectFriendRequest?.(reqUser.nickname || "")}
                      className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white rounded-lg text-[10px] font-bold cursor-pointer transition-all shrink-0"
                    >
                      Odrzuć
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}



      {/* Daily challenge engine loading screen placeholder or card */}
      {isLoading ? (
        <div className="flex-1 flex flex-col items-center justify-center py-16 p-6 rounded-3xl bg-slate-900/50 border border-slate-800/80 animate-pulse text-center">
          <RefreshCw className="w-10 h-10 text-indigo-400 animate-spin mb-4" />
          <h4 className="text-base font-bold text-white mb-2 font-mono text-sm uppercase tracking-wider">Generowanie Twojego wyzwania...</h4>
          <p className="text-xs text-slate-400 max-w-xs leading-relaxed">
            Nasz system analizuje Twoje cele, zainteresowania oraz wczorajszy postęp, aby stworzyć idealne i głębokie wyzwanie na dzisiaj.
          </p>
        </div>
      ) : currentChallenge ? (
        <div className="flex flex-col gap-6">

          {/* Core Daily Challenge main card layout */}
          <div 
            id="daily-challenge-card" 
            className={`p-6 md:p-8 rounded-[32px] relative overflow-hidden flex flex-col justify-between transition-all duration-500 border ${
              currentChallenge.isGolden
                ? "bg-gradient-to-br from-yellow-950/45 via-slate-900 to-yellow-950/30 border-yellow-500/80 shadow-[0_0_20px_rgba(250,204,21,0.45)]"
                : "bg-gradient-to-br from-indigo-950/30 to-slate-900 border-white/5 shadow-2xl"
            }`}
          >
            
            {/* Ambient subtle light gradient back reflection */}
            <div className={`absolute top-0 right-0 w-32 h-32 rounded-full blur-3xl ${
              currentChallenge.isGolden ? "bg-yellow-500/20" : "bg-indigo-500/10"
            }`} />

            {/* Category tag */}
            <div className={`flex justify-between items-center pb-4 border-b mb-5 text-xs ${
              currentChallenge.isGolden ? "border-yellow-500/20" : "border-slate-800/50"
            }`}>
              <span className={`px-3 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest ${
                currentChallenge.isGolden
                  ? "bg-yellow-400/20 text-yellow-400 border border-yellow-400/30"
                  : "bg-white/10 text-indigo-300"
              }`}>
                Kategoria: {currentChallenge.category}
              </span>
              {currentChallenge.isGolden && (
                <div className="flex items-center gap-1 px-2.5 py-1 bg-yellow-400 text-slate-950 rounded-full text-[9px] font-black uppercase tracking-wider animate-pulse border border-yellow-300 shadow">
                  🔥 {previewChallengeXp(currentChallenge, hasServerPremiumBonus)} XP (Złoty Dzień x3!)
                </div>
              )}
              <div className="flex items-center gap-2 text-slate-400 font-medium">
                <span className={currentChallenge.isGolden ? "text-yellow-100/75" : "text-slate-400"}>
                  Ranga: {getPolishDifficulty(currentChallenge.difficulty)}
                </span>
                {(() => {
                  const category = currentChallenge.category || "";
                  const xp = currentChallenge.xpReward || previewChallengeXp(currentChallenge, hasServerPremiumBonus);
                  const attribute = currentChallenge.attributeCategory || (
                    category.toLowerCase().includes("fitness") || category.toLowerCase().includes("sport") || category.toLowerCase().includes("zdrowie") || category.toLowerCase().includes("ciało") ? "Ciało" :
                    category.toLowerCase().includes("finanse") || category.toLowerCase().includes("biznes") || category.toLowerCase().includes("sprzedaż") || category.toLowerCase().includes("praca") || category.toLowerCase().includes("przedsiębiorczość") || category.toLowerCase().includes("technologia") || category.toLowerCase().includes("produktywność") || category.toLowerCase().includes("przywództwo") ? "Praca" : "Umysł"
                  );
                  return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-500/10 text-indigo-300 border border-indigo-500/25">
                      +{xp} XP ({attribute})
                    </span>
                  );
                })()}
                {hasServerPremiumBonus && (
                  <span
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[9px] font-black uppercase tracking-wider bg-amber-400/15 text-amber-400 border border-amber-400/30"
                    title="Konto Premium: +10% do każdego zdobytego XP"
                  >
                    <Crown className="w-2.5 h-2.5 fill-amber-400" />
                    PRO +10% XP
                  </span>
                )}
              </div>
            </div>

            {/* Linked SMART Goal visual bridge */}
            {goals && goals.length > 0 && (
              (() => {
                const matchedGoal = goals.find(g => g.category.toLowerCase() === currentChallenge.category.toLowerCase());
                if (matchedGoal) {
                  return (
                    <div className={`p-3.5 border rounded-2xl text-xs flex items-center gap-2 mb-4 font-sans ${
                      currentChallenge.isGolden
                        ? "bg-yellow-500/10 border-yellow-500/20 text-yellow-300"
                        : "bg-indigo-500/10 border border-indigo-500/20 text-indigo-300"
                    }`}>
                      <Target className={`w-4.5 h-4.5 rotate-45 shrink-0 animate-pulse ${
                        currentChallenge.isGolden ? "text-yellow-400" : "text-indigo-400"
                      }`} />
                      <span>
                        To wyzwanie wspiera Twój cel SMART: <strong className="text-white">"{matchedGoal.title}"</strong>!
                      </span>
                    </div>
                  );
                }
                return null;
              })()
            )}

            {/* Content side by side with illustration */}
            <div className="flex gap-4 items-start mb-6">
              <div className="flex-1">
                <h3 className={`text-xl font-bold leading-tight mb-2.5 tracking-tight ${
                  currentChallenge.isGolden ? "text-yellow-400 drop-shadow-[0_2px_4px_rgba(0,0,0,0.5)]" : "text-white"
                }`}>
                  {currentChallenge.title}
                </h3>
                <p className={`text-xs leading-relaxed ${
                  currentChallenge.isGolden ? "text-yellow-100/90" : "text-slate-300"
                }`}>
                  {currentChallenge.description}
                </p>
              </div>

              {/* Dynamic decorative visual overlay */}
              <div className={`shrink-0 rounded-2xl p-1.5 border shadow flex items-center justify-center max-w-[100px] ${
                currentChallenge.isGolden 
                  ? "bg-slate-950/90 border-yellow-500/40" 
                  : "bg-slate-950/80 border-slate-800/60"
              }`}>
                {renderCategoryIllustration(currentChallenge.category)}
              </div>
            </div>

            {/* Live Mobilizing Countdown & Friends Activity Widget */}
            <div className="mb-5 p-4 rounded-2xl bg-slate-950/60 border border-white/5 relative overflow-hidden flex flex-col gap-3">
              {/* Top info row */}
              <div className="flex items-center justify-between text-xs text-slate-400 font-sans">
                <span className="flex items-center gap-1.5 text-amber-400 font-medium font-sans">
                  <Clock className="w-4 h-4 animate-pulse" />
                  {currentChallenge.completed ? "Kolejne wyzwanie dostępne za:" : "Czas na wykonanie dzisiejszego zadania:"}
                </span>
                <span className="text-[10px] bg-amber-500/10 border border-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full font-mono uppercase tracking-wider font-bold">
                  {currentChallenge.completed ? "Świetna robota!" : "Dziś mija bezpowrotnie!"}
                </span>
              </div>

              {/* Time display */}
              <div className="flex justify-center items-center gap-4 py-1">
                <div className="flex flex-col items-center">
                  <span className="text-2xl font-black font-mono tracking-tight text-white bg-slate-900/80 px-2.5 py-1 rounded-lg border border-slate-800 shadow-inner">
                    {Math.floor(timeLeftSeconds / 3600).toString().padStart(2, "0")}
                  </span>
                  <span className="text-[8px] uppercase tracking-widest text-slate-500 font-mono mt-1">godziny</span>
                </div>
                <span className="text-xl font-bold text-amber-400/80 animate-pulse">:</span>
                <div className="flex flex-col items-center">
                  <span className="text-2xl font-black font-mono tracking-tight text-white bg-slate-900/80 px-2.5 py-1 rounded-lg border border-slate-800 shadow-inner">
                    {Math.floor((timeLeftSeconds % 3600) / 60).toString().padStart(2, "0")}
                  </span>
                  <span className="text-[8px] uppercase tracking-widest text-slate-500 font-mono mt-1">minuty</span>
                </div>
                <span className="text-xl font-bold text-amber-400/80 animate-pulse">:</span>
                <div className="flex flex-col items-center">
                  <span className="text-2xl font-black font-mono tracking-tight text-amber-400 bg-slate-900/80 px-2.5 py-1 rounded-lg border border-amber-500/10 shadow-inner">
                    {(timeLeftSeconds % 60).toString().padStart(2, "0")}
                  </span>
                  <span className="text-[8px] uppercase tracking-widest text-amber-400/70 font-mono mt-1">sekundy</span>
                </div>
              </div>

              {/* Glowing passing time progress indicator */}
              <div className="w-full">
                <div className="w-full h-1 bg-slate-900 rounded-full overflow-hidden relative">
                  <div 
                    className="h-full bg-gradient-to-r from-amber-500 via-orange-500 to-rose-500 transition-all duration-1000 shadow-[0_0_8px_rgba(245,158,11,0.5)]" 
                    style={{ width: `${(timeLeftSeconds / 86400) * 100}%` }}
                  />
                </div>
              </div>

              {/* Friends completed message */}
              <div className="text-[11px] text-slate-300 leading-relaxed bg-indigo-500/5 border border-indigo-500/10 rounded-xl p-2.5 flex items-center gap-2 font-sans mt-0.5 text-left min-h-[46px]">
                <Users className="w-4 h-4 text-indigo-400 shrink-0 animate-bounce" />
                {isLoadingCompletions ? (
                  <div className="flex items-center gap-2 w-full animate-pulse">
                    <div className="h-3 bg-indigo-500/10 rounded w-2/3"></div>
                  </div>
                ) : realCompletedCount !== null && realCompletedCount > 0 ? (
                  <span>
                    Już <strong>{realCompletedCount}</strong> znajomych wykonało dzisiejsze wyzwanie. Teraz czas na Ciebie - podejmij wyzwanie! 🚀
                  </span>
                ) : (
                  <span>
                    Bądź pierwszą osobą, która wykona dzisiejsze wyzwanie! 🚀
                  </span>
                )}
              </div>
            </div>



            {/* Action buttons: Completed triggers */}
            <div className="space-y-3 pt-2">
              {currentChallenge.completed ? (
                <motion.div 
                  initial={{ scale: 0.95, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: "spring", damping: 15 }}
                  className={`w-full py-4 rounded-full font-bold text-center text-sm flex flex-col items-center justify-center relative overflow-hidden ${
                    currentChallenge.isGolden
                      ? "bg-amber-500/10 border border-amber-500/30 text-amber-600 shadow-sm shadow-amber-500/5"
                      : "bg-emerald-500/10 border border-emerald-500/20 text-emerald-600"
                  }`}
                >
                  {/* Floating RPG XP Particles representing incoming XP points */}
                  <div className="absolute inset-0 pointer-events-none flex justify-center items-center overflow-hidden">
                    {Array.from({ length: 8 }).map((_, i) => (
                      <motion.div
                        key={i}
                        initial={{ 
                          y: 35, 
                          x: (i - 3.5) * 25 + (Math.random() - 0.5) * 10, 
                          opacity: 0,
                          scale: 0.3 
                        }}
                        animate={{ 
                          y: -40, 
                          opacity: [0, 1, 1, 0],
                          scale: [0.5, 1.2, 1, 0.4] 
                        }}
                        transition={{ 
                          duration: 2.2, 
                          repeat: Infinity, 
                          delay: i * 0.25,
                          ease: "easeOut" 
                        }}
                        className={`absolute w-1.5 h-1.5 rounded-full ${
                          currentChallenge.isGolden 
                            ? "bg-amber-400 shadow-[0_0_8px_rgba(250,204,21,0.8)]" 
                            : "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]"
                        }`}
                      />
                    ))}
                  </div>

                  <div className="flex items-center gap-2 z-10">
                    <CheckCircle2 className={`w-5 h-5 ${
                      currentChallenge.isGolden ? "fill-amber-500 text-white" : "fill-emerald-500 text-white"
                    }`} /> 
                    <span>Wyzwanie ukończone! (+{previewChallengeXp(currentChallenge, hasServerPremiumBonus)} XP)</span>
                  </div>
                </motion.div>
              ) : (
                (() => {
                  const reqMinutes = getRequiredMinutesForChallenge(currentChallenge);
                  // Server-tracked (audit B13): only endFocusSession ever writes this,
                  // from real elapsed server time, so it can't be spoofed via localStorage.
                  const spentMinutes = currentChallenge.focusMinutesSpent || 0;
                  const isLocked = reqMinutes > 0 && spentMinutes < reqMinutes;
                  const hasRequiredFocus = currentChallenge.requiredFocusMinutes !== undefined && currentChallenge.requiredFocusMinutes !== null && currentChallenge.requiredFocusMinutes > 0;

                  return (
                    <div className="space-y-3">
                      {hasRequiredFocus ? (
                        <>
                          {reqMinutes > 0 && (
                            <div className={`p-4 rounded-2xl border text-xs leading-relaxed font-sans flex flex-col gap-2 text-left ${
                              isLocked 
                                ? "bg-amber-500/10 border-amber-500/20 text-amber-600" 
                                : "bg-emerald-500/10 border-emerald-500/20 text-emerald-600"
                            }`}>
                              <div className="flex items-center gap-2 font-bold font-sans">
                                {isLocked ? (
                                  <>
                                    <Lock className="w-4 h-4 text-amber-500 shrink-0" />
                                    <span className="text-amber-700 font-extrabold">Wyzwanie czasowe (Wymagana blokada)</span>
                                  </>
                                ) : (
                                  <>
                                    <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                                    <span className="text-emerald-700 font-extrabold">Czas skupienia zaliczony!</span>
                                  </>
                                )}
                              </div>
                              
                              <p className="text-[11px] text-slate-600 font-medium">
                                {isLocked 
                                  ? `Aby ukończyć to zadanie, musisz spędzić nad nim co najmniej ${reqMinutes} minut w trybie blokady. Użyj stopera w zakładce "Skupienie (Forest)".`
                                  : `Spędziłeś wymagany czas w trybie blokady. Możesz teraz oznaczyć wyzwanie jako ukończone!`
                                }
                              </p>
                              
                              {/* Progress Bar */}
                              <div className="space-y-1 mt-1">
                                <div className="flex justify-between text-[10px] text-slate-400 font-mono">
                                  <span>Skupienie: {Math.round(spentMinutes)} min</span>
                                  <span>Wymagane: {reqMinutes} min</span>
                                </div>
                                <div className="w-full h-1.5 bg-slate-950 rounded-full overflow-hidden">
                                  <div 
                                    className={`h-full transition-all duration-500 ${isLocked ? "bg-amber-500" : "bg-emerald-500"}`} 
                                    style={{ width: `${Math.min(100, (spentMinutes / reqMinutes) * 100)}%` }}
                                  />
                                </div>
                              </div>
                            </div>
                          )}

                          <button
                            id="complete-challenge-main"
                            disabled={isLocked}
                            onClick={() => {
                              if (isLocked) return;
                              setShowProofModal(true);
                            }}
                            className={`w-full py-4 rounded-full text-sm font-bold tracking-wider uppercase text-center shadow-xl transition-all flex items-center justify-center gap-2 leading-none cursor-pointer ${
                              isLocked
                                ? "bg-slate-800 text-slate-500 border border-slate-700 cursor-not-allowed opacity-50"
                                : currentChallenge.isGolden
                                  ? "bg-yellow-400 text-slate-950 hover:bg-yellow-300 border border-yellow-300/50"
                                  : "bg-white text-slate-950 hover:bg-indigo-50"
                            }`}
                          >
                            {isLocked ? <Lock className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
                            {isLocked 
                              ? `Zablokowane (Brakujące skupienie)` 
                              : `Oznacz jako ukończone ✅`
                            }
                          </button>
                        </>
                      ) : (
                        <button
                          id="complete-challenge-main"
                          onClick={() => {
                            setShowProofModal(true);
                          }}
                          className={`w-full py-4 rounded-full text-sm font-bold tracking-wider uppercase text-center shadow-xl transition-all flex items-center justify-center gap-2 leading-none cursor-pointer ${
                            currentChallenge.isGolden
                              ? "bg-yellow-400 text-slate-950 hover:bg-yellow-300 border border-yellow-300/50"
                              : "bg-white text-slate-950 hover:bg-indigo-50"
                          }`}
                        >
                          <CheckCircle2 className="w-4 h-4" />
                          Ukończ wyzwanie
                        </button>
                      )}
                    </div>
                  );
                })()
              )}

              {/* Regenerate optional trigger with warning */}
              {!currentChallenge.completed && drawnChallengesThisDay.length < 3 && (
                <div className="space-y-3 pt-2 border-t border-slate-800/40">
                  <div className="flex items-center justify-between gap-2 px-1">
                    <span className="text-[11px] font-medium text-slate-400">Kategoria kolejnego wyzwania:</span>
                    <select
                      value={selectedCat}
                      onChange={(e) => setSelectedCat(e.target.value)}
                      className="bg-slate-950 border border-slate-800 text-xs text-slate-200 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
                    >
                      {renderCategoriesList.map(cat => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                  </div>
                  <button
                    id="regenerate-challenge-main"
                    onClick={() => {
                      onRefreshChallenge(selectedCat);
                      onOpenNotifications(
                        selectedCat === "Dowolna" 
                          ? "Generowanie nowego spersonalizowanego wyzwania..." 
                          : selectedCat === "Losowo" 
                            ? "Generowanie nowego wyzwania z losowo dobranej kategorii..." 
                            : `Generowanie nowego wyzwania z kategorii: ${selectedCat}...`
                      );
                    }}
                    className="w-full py-3 rounded-full border border-slate-800 text-slate-400 hover:text-white hover:border-slate-700 text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer bg-transparent"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Wylosuj inne wyzwanie {drawnChallengesThisDay.length > 0 && `(Zostały próby: ${3 - drawnChallengesThisDay.length})`}
                  </button>
                </div>
              )}

              {onReportAiContent && (
                <div className="flex items-center justify-between gap-2 px-1 pt-1">
                  <span className="text-[10px] text-slate-500">Wyzwanie wygenerowane przez AI (Google Gemini)</span>
                  <button
                    id="report-ai-challenge-btn"
                    type="button"
                    disabled={isReportingAi || reportedAiChallengeIds.includes(currentChallenge.id)}
                    onClick={async () => {
                      if (isReportingAi) return;
                      setIsReportingAi(true);
                      try {
                        const ok = await onReportAiContent(currentChallenge);
                        if (ok) setReportedAiChallengeIds(prev => [...prev, currentChallenge.id]);
                      } finally {
                        setIsReportingAi(false);
                      }
                    }}
                    className="text-[10px] font-semibold text-slate-500 hover:text-red-400 underline underline-offset-2 cursor-pointer disabled:opacity-50 disabled:no-underline disabled:cursor-default"
                  >
                    {reportedAiChallengeIds.includes(currentChallenge.id) ? "Zgłoszono" : "Zgłoś treść"}
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Reflection Journal Section - only shows once completed */}
          {currentChallenge.completed && (
            (() => {
              const existingReflection = reflections.find(r => r.challengeId === currentChallenge.id);
              return (
                <ReflectionPanel 
                  challenge={currentChallenge} 
                  existing={existingReflection} 
                  onSubmit={onSubmitReflection} 
                  onOpenNotifications={onOpenNotifications}
                  allReflections={reflections}
                />
              );
            })()
          )}

          {/* History/Pool of 3 drawn challenges selection section */}
          {drawnChallengesThisDay && drawnChallengesThisDay.length >= 3 && !currentChallenge?.completed && !drawnChallengesThisDay.some(ch => ch.completed) && (
            <div id="pool-selection-block" className="p-6 rounded-[28px] bg-slate-900 border border-slate-800/80 shadow-xl space-y-4">
              <div className="flex items-start gap-3 pb-3 border-b border-slate-800/60">
                <div className="w-9 h-9 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-400 shrink-0">
                  <Sparkles className="w-4.5 h-4.5" />
                </div>
                <div>
                  <h4 className="text-xs uppercase font-extrabold text-slate-400 tracking-wider mb-0.5">Zadanie nadal nie pasuje?</h4>
                  <h5 className="text-sm font-bold text-white mb-1">Podejrzyj poprzednie propozycje</h5>
                  <p className="text-[10px] text-slate-400 leading-relaxed">
                    Wykorzystałeś limit 3 losowań na dzisiaj. Możesz w każdej chwili zmienić aktywne zadanie na jedno z wcześniej wylosowanych propozycji:
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2">
                {drawnChallengesThisDay.map((ch, idx) => {
                  const isActive = currentChallenge?.id === ch.id;
                  return (
                    <button
                      id={`select-drawn-challenge-${ch.id || idx}`}
                      key={ch.id || `${idx}-${ch.title}`}
                      onClick={() => {
                        onSelectDrawnChallenge?.(ch);
                        onOpenNotifications(`Zmieniono aktywne zadanie na: "${ch.title}"`);
                      }}
                      className={`w-full text-left p-3.5 rounded-xl border transition-all flex items-center justify-between gap-3 cursor-pointer ${
                        isActive
                          ? "bg-indigo-500/10 border-indigo-500/40 text-white"
                          : "bg-slate-950 border-slate-900 text-slate-400 hover:text-white hover:border-slate-800"
                      }`}
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2 mb-1">
                          <span className="text-[9px] font-mono font-bold uppercase bg-slate-900 px-1.5 py-0.5 rounded border border-slate-800/80 text-indigo-400">
                            Propozycja #{idx + 1}
                          </span>
                          <span className="text-[10px] text-slate-500 font-medium truncate">{ch.category}</span>
                        </div>
                        <h5 className="text-xs font-bold truncate text-slate-200">{ch.title}</h5>
                      </div>
                      
                      <div className="shrink-0 flex items-center justify-center">
                        {isActive ? (
                          <span className="text-[10px] font-bold text-indigo-400 bg-indigo-500/10 px-2.5 py-1 rounded-full border border-indigo-500/20 flex items-center gap-1">
                            <Check className="w-3 h-3" /> Aktywne
                          </span>
                        ) : (
                          <span className="text-[10px] uppercase font-bold text-slate-500 hover:text-slate-400 transition-all border border-slate-850 px-2.5 py-1 rounded-full">
                            Wybierz
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center py-12 text-center border border-dashed border-slate-800/85 rounded-[32px] bg-slate-900/20 px-6 font-sans my-auto">
          <div className="w-16 h-16 rounded-3xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 mb-5 animate-pulse shrink-0">
            <Sparkles className="w-7 h-7" />
          </div>
          <h4 className="text-xl font-bold mb-2.5 text-white tracking-tight font-sans">Odkryj swoje dzisiejsze wyzwanie</h4>
          <p className="text-xs text-slate-400 mb-7 max-w-sm leading-relaxed font-sans">
            Witaj w nowym dniu! Twoje codzienne, spersonalizowane zadanie aktywnego rozwoju czeka na wylosowanie. Masz dzisiaj do dyspozycji <strong>do 3 losowań</strong>, aby dopasować je idealnie do Twoich planów.
          </p>
          {/* Daily Category Selector */}
          <div className="mb-8 w-full max-w-lg bg-slate-900/40 p-5 rounded-3xl border border-slate-800/60">
            <div id="lbl-daily-category" className="block text-slate-400 text-xs font-bold uppercase tracking-wider mb-3.5 font-sans">
              🎯 Wybierz kategorię dzisiejszego wyzwania:
            </div>
            <div role="group" aria-labelledby="lbl-daily-category" className="flex flex-wrap gap-2 justify-center">
              {renderCategoriesList.map((cat) => {
                const isSelected = selectedCat === cat;
                return (
                  <button
                    key={cat}
                    onClick={() => setSelectedCat(cat)}
                    className={`px-3.5 py-2 rounded-full text-xs font-bold transition-all cursor-pointer border ${
                      isSelected
                        ? "bg-indigo-600 text-white border-indigo-500 shadow-lg shadow-indigo-600/15 scale-[1.03]"
                        : "bg-slate-950/80 text-slate-400 border-slate-850 hover:text-slate-200 hover:border-slate-800"
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            id="initial-generate-challenge"
            onClick={() => onRefreshChallenge(selectedCat)}
            className="px-8 py-3.5 bg-white text-slate-950 hover:bg-indigo-50 hover:scale-[1.02] active:scale-[0.98] rounded-full font-black text-xs uppercase tracking-wider cursor-pointer shadow-xl shadow-white/5 transition-all flex items-center gap-2 leading-none font-sans"
          >
            <Sparkles className="w-4 h-4 text-indigo-600 shrink-0" /> Rozpocznij losowanie
          </button>
        </div>
      )}

      {/* Photo / Video Proof Required Modal */}
      {showProofModal && currentChallenge && (
        <Modal
          onClose={() => !isPublishing && setShowProofModal(false)}
          ariaLabel="Wymagany dowód wykonania"
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in select-none"
        >
          <div className="w-full max-w-md rounded-[28px] bg-slate-900 border border-slate-800 p-6 shadow-2xl relative flex flex-col max-h-[90vh]">

            {/* Header bar */}
            <div className="flex justify-between items-start mb-4">
              <div>
                <h3 className="text-base font-extrabold text-white flex items-center gap-2">
                  <ImageIcon className="w-5 h-5 text-indigo-400" />
                  Wymagany dowód wykonania
                </h3>
                <p className="text-[11px] text-slate-400 mt-1">
                  Udostępnij zdjęcie lub wideo popierające realizację zadania, aby zakończyć je oficjalnie!
                </p>
              </div>
              <button
                onClick={() => !isPublishing && setShowProofModal(false)}
                disabled={isPublishing}
                aria-label="Zamknij"
                className={`p-1 rounded-lg bg-slate-950 text-slate-400 hover:text-white ${isPublishing ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-5 pr-1 scrollbar-none">
              {/* Active Task Summary Card */}
              <div className="bg-slate-950 p-3.5 rounded-xl border border-slate-850">
                <span className="text-[9px] bg-indigo-500/15 border border-indigo-500/25 text-indigo-300 font-mono font-bold uppercase py-0.5 px-2 rounded-md">
                  Wyzwanie dnia
                </span>
                <h4 className="text-sm font-bold text-white mt-1.5">{currentChallenge.title}</h4>
                <p className="text-xs text-slate-400 font-medium leading-relaxed truncate">{currentChallenge.description}</p>
              </div>

              {/* Drag and Drop Zone / Native file loader */}
              <div>
                <label htmlFor="challenge-media-upload" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 font-mono">
                  Dodaj własne media (zdjęcie lub wideo)
                </label>

                <input
                  id="challenge-media-upload"
                  type="file"
                  ref={fileInputRef}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      compressImageAndGetURL(
                        file,
                        (url, isVideo) => {
                          setUploadedMediaUrl(url);
                          setUploadedMediaType(isVideo ? "video" : "image");
                        },
                        (message) => onOpenNotifications(message)
                      );
                    }
                  }}
                  accept="image/*,video/*"
                  className="hidden"
                />

                {/* audit H5: kept as a div (not a <button>) so native browser
                    drag-and-drop targeting stays exactly as before; role +
                    tabIndex + onKeyDown give it the same keyboard affordance
                    a button would (Enter/Space opens the file picker), which
                    is the pattern this eslint rule itself accepts. */}
                <div
                  role="button"
                  tabIndex={0}
                  onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) {
                      compressImageAndGetURL(
                        file,
                        (url, isVideo) => {
                          setUploadedMediaUrl(url);
                          setUploadedMediaType(isVideo ? "video" : "image");
                        },
                        (message) => onOpenNotifications(message)
                      );
                    }
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  className={`cursor-pointer rounded-2xl flex flex-col items-center justify-center border-2 border-dashed p-6 text-center transition-all ${
                    dragActive
                      ? "border-indigo-500 bg-indigo-500/5"
                      : "border-slate-800 bg-slate-950 hover:border-slate-700 hover:bg-slate-950/80"
                  }`}
                >
                  {uploadedMediaUrl ? (
                    <div className="w-full relative">
                      <div className="mt-2 text-xs font-semibold text-indigo-400 flex items-center justify-center gap-1">
                        {uploadedMediaType === "video" ? <Film className="w-3.5 h-3.5" /> : <ImageIcon className="w-3.5 h-3.5" />}
                        <span>Wczytano załącznik</span>
                      </div>
                      {/* Visual Preview */}
                      <div className="mt-3.5 max-h-36 rounded-lg overflow-hidden border border-slate-800 flex items-center justify-center bg-slate-950">
                        {uploadedMediaType === "video" ? (
                          // audit H5: user-uploaded proof video, no transcript
                          // source available -- see the same note in Community.tsx.
                          // eslint-disable-next-line jsx-a11y/media-has-caption
                          <video src={uploadedMediaUrl} controls className="max-h-36 object-contain" />
                        ) : (
                          <img src={uploadedMediaUrl} alt="Preview proof" className="max-h-36 object-contain" referrerPolicy="no-referrer" />
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setUploadedMediaUrl("");
                        }}
                        className="mt-3 py-1.5 px-3 bg-red-500/10 hover:bg-red-500/20 text-red-400 font-bold text-[10px] uppercase rounded-lg border border-red-500/15 flex items-center gap-1.5 mx-auto cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" /> Usuń plik
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="w-10 h-10 rounded-full bg-slate-900 border border-slate-800 flex items-center justify-center mb-3">
                        <Upload className="w-5 h-5 text-indigo-400" />
                      </div>
                      <p className="text-xs font-bold text-slate-300">Wgraj plik ze swojego urządzenia</p>
                      <p className="text-[10px] text-slate-500 mt-1">Przeciągnij i upuść tutaj lub kliknij, aby przeglądać pliki</p>
                    </>
                  )}
                </div>
              </div>

              {/* Opcje Publikacji */}
              <div className="bg-slate-950 p-4 rounded-xl border border-slate-850 mt-2">
                <div id="lbl-completion-visibility" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-2 font-mono">
                  Ustawienia publikacji (Widoczność)
                </div>
                <div role="group" aria-labelledby="lbl-completion-visibility" className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setCompletionVisibility("private")}
                    className={`p-2 rounded-xl border text-[10px] font-bold flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                      completionVisibility === "private"
                        ? "border-amber-500 bg-amber-500/10 text-amber-300"
                        : "border-slate-800 bg-slate-900/40 text-slate-400 hover:text-slate-300"
                    }`}
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>Prywatne</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompletionVisibility("friends")}
                    className={`p-2 rounded-xl border text-[10px] font-bold flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                      completionVisibility === "friends"
                        ? "border-emerald-500 bg-emerald-500/10 text-emerald-300"
                        : "border-slate-800 bg-slate-900/40 text-slate-400 hover:text-slate-300"
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Znajomi</span>
                  </button>
                </div>
                <p className="text-[9px] text-slate-500 mt-2 font-sans text-center">
                  {completionVisibility === "private" && "Wpisy o ukończeniu wyzwania zobaczysz na tablicy tylko Ty."}
                  {completionVisibility === "friends" && "Twój wpis o ukończeniu będzie widoczny dla Ciebie oraz Twoich znajomych."}
                </p>
              </div>

            </div>

            {/* Footer controls */}
            <div className="mt-5 pt-4 border-t border-slate-800/60 flex gap-2 shrink-0">
              <button
                type="button"
                disabled={isPublishing}
                onClick={() => setShowProofModal(false)}
                className={`w-1/2 py-3 rounded-full text-slate-300 hover:text-white text-xs font-bold uppercase transition-all tracking-wider text-center ${
                  isPublishing ? "bg-slate-900 opacity-55 cursor-not-allowed" : "bg-slate-850 hover:bg-slate-800 cursor-pointer"
                }`}
              >
                Anuluj
              </button>
              <button
                type="button"
                disabled={!uploadedMediaUrl || isPublishing}
                onClick={async () => {
                  if (uploadedMediaUrl) {
                    try {
                      setIsPublishing(true);
                      const succeeded = await onCompleteChallenge(uploadedMediaUrl, uploadedMediaType, completionVisibility);
                      // audit (independent review, 4th audit round): used to
                      // close the modal and discard uploadedMediaUrl
                      // unconditionally here, as soon as the awaited call
                      // resolved -- but onCompleteChallenge caught and
                      // toast-reported its own failures internally and
                      // always resolved regardless, so a failed completion
                      // (already completed, stale challenge, network error)
                      // silently threw away the user's photo/video too, with
                      // only the toast to show for it. Only tear down the
                      // modal/upload on a real, server-confirmed success now
                      // -- on failure the upload stays intact so the user can
                      // just press the button again.
                      if (succeeded) {
                        setShowProofModal(false);
                        setUploadedMediaUrl("");
                      }
                    } catch (err) {
                      console.error("Błąd podczas kończenia wyzwania:", err);
                    } finally {
                      setIsPublishing(false);
                    }
                  }
                }}
                className={`w-1/2 py-3 rounded-full text-xs font-bold uppercase transition-all tracking-wider text-center flex items-center justify-center gap-1.5 ${
                  uploadedMediaUrl && !isPublishing
                    ? "bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer shadow shadow-indigo-600/30" 
                    : "bg-slate-800 text-slate-500 cursor-not-allowed"
                }`}
              >
                {isPublishing ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Zapisywanie...</span>
                  </>
                ) : (
                  <span>Ukończ wyzwanie! 🎉</span>
                )}
              </button>
            </div>

          </div>
        </Modal>
      )}

      {/* Congratulations celebratory overlay */}
      {showCongrats && (
        <Modal
          onClose={() => setShowCongrats(false)}
          ariaLabel="Gratulacje"
          className="fixed inset-0 z-[11000] flex items-center justify-center p-4 backdrop-blur-md bg-slate-950/80 select-none"
        >
          <div className="relative w-full max-w-sm bg-slate-900 border border-slate-800 rounded-[32px] p-6 shadow-2xl shadow-indigo-500/10 text-center space-y-5 overflow-hidden animate-none">
            
            {/* Ambient decorative gradient glowing background */}
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-48 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
            
            {/* Celebration icon circle */}
            <div className="mx-auto w-16 h-16 rounded-full bg-gradient-to-tr from-amber-400 to-indigo-500 flex items-center justify-center shadow-lg shadow-indigo-500/20 border-2 border-slate-900 mt-2">
              <Sparkles className="w-8 h-8 text-white fill-white/10" />
            </div>

            <div className="space-y-2 relative z-10">
              <h3 className="text-2xl font-black text-white tracking-tight bg-gradient-to-r from-amber-200 via-amber-400 to-indigo-400 bg-clip-text text-transparent">
                Gratulacje!
              </h3>
              <p className="text-sm font-semibold text-slate-100 px-4 leading-relaxed">
                To kolejny krok do budowania najlepszej wersji siebie!
              </p>
            </div>

            {currentChallenge && (
              <div className="p-4 bg-slate-950/60 rounded-2xl border border-slate-800/50 space-y-1 text-left relative z-10 font-sans animate-fade-in">
                <span className="text-[10px] text-indigo-400 font-bold uppercase tracking-widest block">
                  Ukończone wyzwanie • {currentChallenge.category}
                </span>
                <span className="text-xs font-bold text-slate-200 block line-clamp-1">
                  {currentChallenge.title}
                </span>
                <p className="text-[11px] text-slate-400 line-clamp-2 mt-1 leading-normal leading-relaxed">
                  {currentChallenge.description}
                </p>
                <div className="pt-2 mt-2 border-t border-slate-800/60 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">Nagroda podstawowa:</span>
                    <span className={`font-bold font-mono ${currentChallenge.isGolden ? "text-yellow-400" : "text-indigo-300"}`}>
                      +{previewChallengeXp(currentChallenge, hasServerPremiumBonus)} XP {currentChallenge.isGolden && " (x3! 🌟)"}
                    </span>
                  </div>
                  {stats.streak > 0 && (
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400 flex items-center gap-1">
                        <Flame className="w-3.5 h-3.5 text-orange-500 fill-orange-500/10 animate-pulse" />
                        <span>Bonus za serię ({stats.streak} {stats.streak === 1 ? 'dzień' : 'dni'}):</span>
                      </span>
                      <span className="font-bold text-orange-400 font-mono">+{stats.streak} XP</span>
                    </div>
                  )}
                  <div className="pt-1.5 border-t border-slate-800/40 flex items-center justify-between text-xs font-bold">
                    <span className="text-slate-200">ŁĄCZNA NAGRODA:</span>
                    <span className={`font-extrabold font-mono text-sm ${currentChallenge.isGolden ? "text-yellow-400" : "text-indigo-400"}`}>
                      +{previewChallengeXp(currentChallenge, hasServerPremiumBonus) + stats.streak} XP
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Visual Streak Progress Display Section */}
            <div className="p-4 bg-slate-950/60 rounded-2xl border border-slate-800/50 space-y-3 text-left relative z-10 font-sans animate-fade-in">
              <div className="flex items-center justify-between">
                <span className="text-[10px] text-orange-400 font-bold uppercase tracking-widest flex items-center gap-1">
                  <Flame className="w-3.5 h-3.5 fill-orange-500/10 animate-pulse text-orange-500" />
                  Seria: {stats.streak} {stats.streak === 1 ? 'dzień' : 'dni'} 🔥
                </span>
                <span className="text-[9px] text-slate-500 font-bold uppercase">
                  Bonus jutro: +{stats.streak + 1} XP!
                </span>
              </div>
              
              {/* Horizontal 7-day visual milestone flames */}
              <div className="flex justify-between items-center gap-1 bg-slate-900/60 p-2 rounded-xl border border-slate-800/40">
                {Array.from({ length: 7 }).map((_, index) => {
                  const dayNum = index + 1;
                  const daysInCycle = stats.streak % 7 === 0 && stats.streak > 0 ? 7 : stats.streak % 7;
                  const isLit = dayNum <= daysInCycle;

                  return (
                    <div key={index} className="flex flex-col items-center gap-1 flex-1">
                      <div className={`w-7 h-7 rounded-lg flex items-center justify-center transition-all duration-300 border ${
                        isLit 
                          ? "bg-gradient-to-br from-amber-500/20 to-orange-500/20 border-orange-500/40 shadow-sm shadow-orange-500/10 scale-105" 
                          : "bg-slate-950/40 border-slate-800/40 text-slate-600"
                      }`}>
                        <Flame className={`w-3.5 h-3.5 ${
                          isLit 
                            ? "text-orange-500 fill-orange-500/20 animate-bounce" 
                            : "text-slate-700"
                        }`} style={{ animationDelay: `${index * 100}ms`, animationDuration: '2.5s' }} />
                      </div>
                      <span className={`text-[7px] font-mono font-bold ${isLit ? "text-orange-400" : "text-slate-600"}`}>
                        Dzień {dayNum}
                      </span>
                    </div>
                  );
                })}
              </div>

              {/* Progress bar to complete a 7-day week cycle */}
              <div className="space-y-1">
                <div className="flex justify-between text-[9px] font-mono text-slate-400">
                  <span>Postęp obecnego cyklu</span>
                  <span className="font-bold text-slate-200">
                    {stats.streak % 7 === 0 && stats.streak > 0 ? 7 : stats.streak % 7}/7 dni
                  </span>
                </div>
                <div className="w-full h-1.5 bg-slate-900 rounded-full overflow-hidden border border-slate-800/40">
                  <div
                    className="h-full bg-gradient-to-r from-amber-500 to-orange-500 rounded-full transition-all duration-700 ease-out"
                    style={{ width: `${Math.min(100, (((stats.streak % 7 === 0 && stats.streak > 0) ? 7 : stats.streak % 7) / 7) * 100)}%` }}
                  />
                </div>
              </div>
            </div>

            <div className="relative z-10">
              <button
                type="button"
                onClick={() => {
                  setShowCongrats(false);
                  // Fire a little mini-confetti burst on exit click for extra feedback delight
                  confetti({
                    particleCount: 20,
                    spread: 40,
                    origin: { y: 0.6 }
                  });
                }}
                className="w-full py-3.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs uppercase tracking-wider rounded-full shadow-lg shadow-indigo-600/20 hover:shadow-indigo-600/30 transition-all cursor-pointer text-center flex items-center justify-center gap-1.5"
              >
                <span>Super, lecimy dalej!</span>
                <Zap className="w-3.5 h-3.5 fill-current" />
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Pomodoro Focus Timer Panel */}
      <div className="mt-8 mb-4">
        <PomodoroTimer
          currentChallenge={currentChallenge}
          goals={goals}
          onAddXp={onAddXp}
          onOpenNotifications={onOpenNotifications}
          onFocusMinutesUpdated={onFocusMinutesUpdated}
        />
      </div>

      {/* Footer watermark */}
      <div className="w-full text-center py-8 text-[11px] text-slate-500 font-mono tracking-wide mt-4 border-t border-slate-900/50 flex items-center justify-center gap-1.5 select-none animate-fadeIn">
        <span>Made with</span>
        <Heart className="w-3.5 h-3.5 text-rose-500 animate-pulse fill-rose-500" />
        <span>in Poland</span>
      </div>

      {/* Daily Review Modal */}
      <DailyReviewModal
        isOpen={isReviewOpen}
        onClose={() => setIsReviewOpen(false)}
        onSubmit={handleDailyReviewSubmit}
      />
    </div>
  );
}

export default memo(Dashboard);

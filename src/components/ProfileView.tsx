import React, { useState, useEffect, memo } from "react";
import { UserPreferences, UserStats, Badge, Challenge, Habit } from "../types";
import { auth, storage, db } from "../firebase";
import { doc, updateDoc, setDoc, collection, query, where, limit, getDocs, getDoc } from "firebase/firestore";
import { ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { Shield, Award, Calendar, Zap, Sparkles, CheckCircle2, HelpCircle, Star, Gem, LogOut, Check, Moon, FileText, ChevronDown, ChevronUp, Info, Heart, Trash2, Bell, Camera, Flame, Lock, MessageSquare, Users, Clock, Brain, UserX } from "lucide-react";
import { CachedImage } from "./CachedImage";
import AnalyticsDashboard, { AnalyticsData } from "./AnalyticsDashboard";
import { Purchases } from "@revenuecat/purchases-capacitor";
import { RevenueCatUI } from "@revenuecat/purchases-capacitor-ui";
import { isNativeApp, getApiUrl } from "../utils/api";
import { getWarsawDayKey, getWarsawDayOfWeek, toWarsawDateKey, warsawDayKeyToLocalDate } from "../utils/dateUtils";
import Modal from "./Modal";

interface ProfileViewProps {
  user: UserPreferences;
  stats: UserStats;
  history?: Challenge[];
  habits?: Habit[];
  premiumPlan: "free" | "premium";
  onUpgradeToPremium: () => void;
  onLogout: () => void;
  onOpenNotifications: (text: string) => void;
  paymentPlan?: "none" | "monthly" | "lifetime";
  onCancelSubscription: (reason: string) => void;
  activeTheme?: "light" | "dark";
  onToggleTheme?: () => void;
  trialDaysLeft?: number;
  trialStartDate?: string | null;
  onUpdateDifficulty?: (difficulty: "beginner" | "intermediate" | "advanced" | "expert") => void;
  onUpdateAvatar?: (avatarUrl: string) => void;
  onToggleSaveQuote?: (text: string, author: string) => void;
  subscriptionCancelled?: boolean;
  subscriptionEndDate?: string | null;
  onResubscribe?: () => void;
  onDeleteAccount?: (reason: string, details: string, password?: string) => Promise<void>;
  onExportData?: () => Promise<void>;
  notificationsEnabled?: boolean;
  onToggleNotifications?: (enabled: boolean) => void;
  // Audit round 20: consent to AI processing (Google Gemini) + a restore
  // purchases entry point outside the paywall (App Store 3.1.1).
  aiConsent?: boolean;
  onSetAiConsent?: (granted: boolean) => Promise<boolean>;
  onRequestAiConsent?: () => void;
  onRestorePurchases?: () => Promise<void>;
  notificationTime?: string;
  onUpdateNotificationTime?: (time: string) => void;
  onStartTutorial?: () => void;
  initialSubTab?: "profile" | "analytics";
  // App Store release readiness review: real uids this user has blocked,
  // plus the action to undo one. Display names aren't included -- they're
  // resolved lazily (getDoc per id, only once this section is expanded)
  // since App.tsx's registeredUsers sample is capped/arbitrary and can't
  // be relied on to contain every blocked account.
  blockedUserIds?: string[];
  onUnblockUser?: (userId: string, nickname: string) => void;
}

function ProfileView({
  user, 
  stats, 
  history = [],
  habits = [],
  premiumPlan, 
  onUpgradeToPremium, 
  onLogout, 
  onOpenNotifications, 
  paymentPlan = "monthly",
  onCancelSubscription,
  // Received from App.tsx but not wired to any UI in this component yet --
  // dark/light theme toggling, the trial countdown, and post-cancellation
  // resubscribe all have working handlers upstream with nowhere to surface
  // them here. Kept as accepted (renamed, unused) props rather than
  // dropped from the interface, since App.tsx already passes them and the
  // eventual UI slot for each is a design decision, not a lint fix.
  activeTheme: _activeTheme = "dark",
  onToggleTheme: _onToggleTheme,
  trialDaysLeft: _trialDaysLeft = 3,
  trialStartDate: _trialStartDate,
  onUpdateDifficulty,
  onUpdateAvatar,
  onToggleSaveQuote,
  subscriptionCancelled = false,
  subscriptionEndDate = null,
  onResubscribe: _onResubscribe,
  onDeleteAccount,
  onExportData,
  notificationsEnabled = false,
  onToggleNotifications,
  aiConsent = false,
  onSetAiConsent,
  onRequestAiConsent,
  onRestorePurchases,
  notificationTime = "16:00",
  onUpdateNotificationTime,
  onStartTutorial,
  initialSubTab,
  blockedUserIds = [],
  onUnblockUser
}: ProfileViewProps) {
  const [aiConsentSaving, setAiConsentSaving] = useState(false);
  const [restoringPurchases, setRestoringPurchases] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const [selectedTier, setSelectedTier] = useState<string>("Bronze");
  const [selectedBadge, setSelectedBadge] = useState<Badge | null>(null);
  const [openFaqIndex, setOpenFaqIndex] = useState<number | null>(null);
  const [showPrivacyModal, setShowPrivacyModal] = useState<boolean>(false);
  const [showAllSavedQuotes, setShowAllSavedQuotes] = useState<boolean>(false);
  const [showCancelModal, setShowCancelModal] = useState<boolean>(false);
  const [cancelReason, setCancelReason] = useState<string>("");
  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [profileSubTab, setProfileSubTab] = useState<"profile" | "analytics">(initialSubTab || "profile");
  const [showBlockedUsers, setShowBlockedUsers] = useState<boolean>(false);
  const [blockedUsersDetails, setBlockedUsersDetails] = useState<{ id: string; name: string; nickname: string }[]>([]);

  // Lazily resolves display names for the blocked-users list (App Store
  // release readiness review) -- only once the section is actually
  // expanded, since it's a getDoc per blocked id and this list is rarely
  // opened. blocked_users' `get` rule allows the blocker to read the
  // corresponding /users/{blockedId} public doc same as any signed-in
  // user already could.
  useEffect(() => {
    if (!showBlockedUsers || blockedUserIds.length === 0) return;
    let cancelled = false;
    Promise.all(blockedUserIds.map(async (id) => {
      try {
        const snap = await getDoc(doc(db, "users", id));
        const d = snap.data();
        return { id, name: d?.name || id, nickname: d?.nickname || "" };
      } catch {
        return { id, name: id, nickname: "" };
      }
    })).then(results => {
      if (!cancelled) setBlockedUsersDetails(results);
    });
    return () => { cancelled = true; };
  }, [showBlockedUsers, blockedUserIds]);

  useEffect(() => {
    if (initialSubTab) {
      setProfileSubTab(initialSubTab);
    }
  }, [initialSubTab]);

  // Subscription state variables
  // audit H6: was its own useState synced from the premiumPlan prop via a
  // separate effect -- correct in this file (the effect's dependency array
  // was right), but still an extra render tick of lag on every premiumPlan
  // change, and the same shape of "derived value tracked as independent
  // state" that caused a real bug in App.tsx. Computed directly instead.
  const isPro = premiumPlan === "premium";
  // Found while clearing lint debt: planName/renewalDate used to be their
  // own useState with hardcoded seed values ("Impuls PRO - 1 Miesiąc" /
  // "2026-08-22") that nothing ever updated -- every subscriber saw that
  // exact fake plan name and renewal date regardless of what they'd
  // actually bought. Derived from the real paymentPlan/subscriptionEndDate
  // props instead (subscriptionEndDate added to this component's props;
  // App.tsx already tracks it, it just wasn't threaded through here).
  const planName = paymentPlan === "lifetime" ? "Impuls PRO - Dożywotni" : "Impuls PRO - Miesięczny";
  const renewalDateDisplay = subscriptionEndDate
    ? new Date(subscriptionEndDate).toLocaleDateString("pl-PL")
    : null;
  const [isCanceledAtPeriodEnd, setIsCanceledAtPeriodEnd] = useState<boolean>(subscriptionCancelled || false);

  // Analytics states
  const [analyticsData, setAnalyticsData] = useState<AnalyticsData | null>(null);
  const [isAnalyticsLoading, setIsAnalyticsLoading] = useState<boolean>(true);

  useEffect(() => {
    let active = true;
    async function loadAnalytics() {
      if (profileSubTab !== "analytics") return;
      setIsAnalyticsLoading(true);
      
      const uid = auth.currentUser?.uid;
      const completedTasks: any[] = [];
      const reflections: any[] = [];
      let duels: any[] = [];

      if (uid) {
        try {
          // Fetch completed daily tasks
          const tasksRef = collection(db, "daily_tasks");
          const qTasks = query(tasksRef, where("user_id", "==", uid), where("is_completed", "==", true), limit(500));
          const snapTasks = await getDocs(qTasks);
          snapTasks.forEach(docSnap => {
            completedTasks.push(docSnap.data());
          });

          // Fetch reflections
          const reflectionsRef = collection(db, "reflections");
          const qReflections = query(reflectionsRef, where("userId", "==", uid), limit(500));
          const snapReflections = await getDocs(qReflections);
          snapReflections.forEach(docSnap => {
            reflections.push(docSnap.data());
          });

          // Fetch completed duels (where player1Id or player2Id equals user, and status is completed)
          // limit(100) matches firestore.rules' /duels list cap.
          const duelsRef = collection(db, "duels");
          const qDuels1 = query(duelsRef, where("player1Id", "==", uid), where("status", "==", "completed"), limit(100));
          const qDuels2 = query(duelsRef, where("player2Id", "==", uid), where("status", "==", "completed"), limit(100));
          
          const [snapDuels1, snapDuels2] = await Promise.all([
            getDocs(qDuels1),
            getDocs(qDuels2)
          ]);
          
          const duelsMap = new Map();
          snapDuels1.forEach(d => duelsMap.set(d.id, d.data()));
          snapDuels2.forEach(d => duelsMap.set(d.id, d.data()));
          duels = Array.from(duelsMap.values());
        } catch (err) {
          console.warn("Error fetching real analytics data:", err);
        }
      }

      if (!active) return;

      // 1. Generate Heatmap (90 Days)
      const generatedHeatmap: any[] = [];
      const polishMonths = [
        "stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca",
        "lipca", "sierpnia", "września", "października", "listopada", "grudnia"
      ];
      const today = new Date();
      const activityMap = new Map<string, { count: number; reflections: number; tasks: number }>();

      // Initialize activity map for last 90 Europe/Warsaw calendar days --
      // not the device's own "today"/"N days ago" (independent review,
      // 2026-09-07: the same bug class already fixed in ActivityHeatmap.tsx
      // for daily_tasks, but present here in a second, independent
      // implementation of the same heatmap idea for all three sources).
      const todayWarsawKey = getWarsawDayKey(today);
      const todayWarsawMidnightUtc = new Date(`${todayWarsawKey}T00:00:00Z`);
      const warsawDatesRange: Date[] = [];
      for (let i = 89; i >= 0; i--) {
        const dayKey = new Date(todayWarsawMidnightUtc.getTime() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const d = warsawDayKeyToLocalDate(dayKey);
        warsawDatesRange.push(d);
        activityMap.set(d.toDateString(), { count: 0, reflections: 0, tasks: 0 });
      }

      // Populate completed daily tasks
      completedTasks.forEach(task => {
        if (task.date) {
          const key = toWarsawDateKey(task.date);
          if (activityMap.has(key)) {
            const current = activityMap.get(key)!;
            activityMap.set(key, {
              ...current,
              tasks: current.tasks + 1,
              count: current.count + 1
            });
          }
        }
      });

      // Populate reflections
      reflections.forEach(refl => {
        if (refl.createdAt) {
          const key = toWarsawDateKey(refl.createdAt);
          if (activityMap.has(key)) {
            const current = activityMap.get(key)!;
            activityMap.set(key, {
              ...current,
              reflections: current.reflections + 1,
              count: current.count + 1
            });
          }
        }
      });

      // Populate challenge history if any dates match
      if (history && history.length > 0) {
        history.forEach(item => {
          if (item.completedAt) {
            const key = toWarsawDateKey(item.completedAt);
            if (activityMap.has(key)) {
              const current = activityMap.get(key)!;
              activityMap.set(key, {
                ...current,
                tasks: current.tasks + 1,
                count: current.count + 1
              });
            }
          }
        });
      }

      // Map back to structured array
      warsawDatesRange.forEach(d => {
        const key = d.toDateString();
        const info = activityMap.get(key) || { count: 0, reflections: 0, tasks: 0 };
        generatedHeatmap.push({
          date: d,
          dateStr: key,
          dayNum: d.getDate(),
          monthName: polishMonths[d.getMonth()],
          count: info.count,
          reflections: info.reflections,
          tasks: info.tasks
        });
      });

      // 2. Focus Stats
      // Estimate focus minutes based on completions
      // Count activities in current week (Mon-Sun)
      const dailyFocusMinutes = [0, 0, 0, 0, 0, 0, 0]; // Mon to Sun
      const weekAgo = new Date();
      weekAgo.setDate(today.getDate() - 7);

      // We'll map last 7 days of daily tasks, reflections, and challenges to weekdays
      const currentWeekCompletions = {
        tasks: completedTasks.filter(t => t.date && new Date(t.date) >= weekAgo),
        reflections: reflections.filter(r => r.createdAt && new Date(r.createdAt) >= weekAgo),
        history: (history || []).filter(h => h.completedAt && new Date(h.completedAt) >= weekAgo)
      };

      let totalMinutes = 0;
      const processItem = (dateObj: Date, mins: number) => {
        // Warsaw calendar day, not the device's -- same bug class already
        // fixed for the 90-day heatmap above (independent audit round 8).
        let dayIndex = getWarsawDayOfWeek(dateObj) - 1; // 0: Sun, 1: Mon, etc -> 0: Mon, 6: Sun
        if (dayIndex < 0) dayIndex = 6; // Sunday
        if (dayIndex >= 0 && dayIndex < 7) {
          dailyFocusMinutes[dayIndex] += mins;
          totalMinutes += mins;
        }
      };

      currentWeekCompletions.tasks.forEach(t => processItem(new Date(t.date), 25));
      currentWeekCompletions.reflections.forEach(r => processItem(new Date(r.createdAt), 15));
      currentWeekCompletions.history.forEach(h => processItem(new Date(h.completedAt!), 30));

      const totalHours = Math.floor(totalMinutes / 60);
      const remainingMinutes = totalMinutes % 60;

      // Peak efficiency day based on highest focus minutes
      const daysOfWeekPolish = ["Poniedziałki", "Wtorki", "Środy", "Czwartki", "Piątki", "Soboty", "Niedziele"];
      let peakDayIndex = 0;
      let maxMins = 0;
      dailyFocusMinutes.forEach((mins, idx) => {
        if (mins > maxMins) {
          maxMins = mins;
          peakDayIndex = idx;
        }
      });
      const peakDayText = maxMins > 0 ? daysOfWeekPolish[peakDayIndex] : "Wtorki i Czwartki";
      const peakHoursText = maxMins > 0 ? "09:00 - 11:30" : "10:00 - 12:00";

      // 3. Category Breakdown
      const categoryCounts: { [key: string]: number } = {
        "Produktywność": 0,
        "Zdrowie & Nawyki": 0,
        "Uważność": 0,
        "Edukacja": 0
      };
      let totalCompletedCount = 0;

      // Map from history
      if (history && history.length > 0) {
        history.forEach(item => {
          if (item.completed) {
            const cat = item.category || "Produktywność";
            if (categoryCounts[cat] !== undefined) {
              categoryCounts[cat]++;
            } else {
              categoryCounts["Produktywność"]++;
            }
            totalCompletedCount++;
          }
        });
      }

      // Add completed daily tasks to "Zdrowie & Nawyki"
      completedTasks.forEach(() => {
        categoryCounts["Zdrowie & Nawyki"]++;
        totalCompletedCount++;
      });
      
      // Add reflections to "Uważność"
      reflections.forEach(() => {
        categoryCounts["Uważność"]++;
        totalCompletedCount++;
      });

      const categories: any[] = [
        {
          name: "Produktywność",
          percentage: totalCompletedCount > 0 ? Math.round((categoryCounts["Produktywność"] / totalCompletedCount) * 100) : 0,
          completedCount: categoryCounts["Produktywność"],
          colorClass: "bg-emerald-600",
          textClass: "text-emerald-900",
          bgClass: "bg-emerald-50",
          borderClass: "border-emerald-900/10",
          insight: categoryCounts["Produktywność"] > 0 
            ? "Twoje skupienie w pracy i organizacji zadań stoi na bardzo wysokim poziomie." 
            : "Obszar do rozwoju. Rozpocznij pierwsze zadanie związane z organizacją pracy."
        },
        {
          name: "Zdrowie & Nawyki",
          percentage: totalCompletedCount > 0 ? Math.round((categoryCounts["Zdrowie & Nawyki"] / totalCompletedCount) * 100) : 0,
          completedCount: categoryCounts["Zdrowie & Nawyki"],
          colorClass: "bg-amber-500",
          textClass: "text-amber-900",
          bgClass: "bg-amber-50/60",
          borderClass: "border-amber-900/10",
          insight: categoryCounts["Zdrowie & Nawyki"] > 0
            ? "Budujesz trwałe, zdrowe rutyny. Stabilny sen i aktywność dają Ci siłę do działania."
            : "Wprowadź proste, codzienne nawyki ruchowe, aby zwiększyć poziom witalności."
        },
        {
          name: "Uważność",
          percentage: totalCompletedCount > 0 ? Math.round((categoryCounts["Uważność"] / totalCompletedCount) * 100) : 0,
          completedCount: categoryCounts["Uważność"],
          colorClass: "bg-sky-500",
          textClass: "text-sky-900",
          bgClass: "bg-sky-50/60",
          borderClass: "border-sky-900/10",
          insight: categoryCounts["Uważność"] > 0
            ? "Fantastyczna praca nad obniżaniem stresu i skupieniem na 'tu i teraz'."
            : "Znajdź 5 minut na medytację lub spokojną sesję oddechową w ciągu dnia."
        },
        {
          name: "Edukacja",
          percentage: totalCompletedCount > 0 ? Math.round((categoryCounts["Edukacja"] / totalCompletedCount) * 100) : 0,
          completedCount: categoryCounts["Edukacja"],
          colorClass: "bg-purple-500",
          textClass: "text-purple-900",
          bgClass: "bg-purple-50/60",
          borderClass: "border-purple-900/10",
          insight: categoryCounts["Edukacja"] > 0
            ? "Stale poszerzasz swoje horyzonty merytoryczne i dbasz o rozwój umysłu."
            : "Poświęć kwadrans każdego wieczora na przeczytanie kilku stron dobrej literatury."
        }
      ];

      // 4. Duel Stats
      let totalWon = 0;
      let totalLost = 0;
      let xpWon = 0;
      let xpBet = 0;
      const physicalPrizesMap = new Map<string, number>();

      duels.forEach(duel => {
        if (duel.winnerId) {
          if (duel.winnerId === uid) {
            totalWon++;
            xpWon += duel.xpPool || 0;
            if (duel.physicalStakes && Array.isArray(duel.physicalStakes)) {
              duel.physicalStakes.forEach((stake: string) => {
                if (stake) {
                  physicalPrizesMap.set(stake, (physicalPrizesMap.get(stake) || 0) + 1);
                }
              });
            }
          } else {
            totalLost++;
          }
        }
        if (duel.player1Id === uid) {
          xpBet += duel.player1XpBet || 0;
        } else if (duel.player2Id === uid) {
          xpBet += duel.player2XpBet || 0;
        }
      });

      const winRate = (totalWon + totalLost) > 0 ? Math.round((totalWon / (totalWon + totalLost)) * 100) : 0;

      const defaultPhysicalPrizes = [
        { icon: "☕", name: "Kawa specialty", count: 0, color: "bg-amber-100 text-amber-800" },
        { icon: "🍕", name: "Pyszna pizza", count: 0, color: "bg-rose-100 text-rose-800" },
        { icon: "🍰", name: "Słodkie ciasto", count: 0, color: "bg-emerald-100 text-emerald-800" },
        { icon: "🏆", name: "Zestaw pompek", count: 0, color: "bg-indigo-100 text-indigo-800" }
      ];

      physicalPrizesMap.forEach((count, name) => {
        const found = defaultPhysicalPrizes.find(p => p.name.toLowerCase() === name.toLowerCase());
        if (found) {
          found.count += count;
        } else {
          defaultPhysicalPrizes.push({
            icon: "🎁",
            name,
            count,
            color: "bg-stone-100 text-stone-850"
          });
        }
      });

      const physicalPrizes = defaultPhysicalPrizes;

      // 5. Impuls Score Calculation (weighted, dynamic)
      const tasksScore = Math.min(100, completedTasks.length * 10);
      const streakScore = Math.min(100, (stats?.streak || 0) * 15);
      const reflectionsScore = Math.min(100, reflections.length * 12);
      const duelsScore = (totalWon + totalLost) > 0 ? winRate : 50;

      let impulsScore = 0;
      if (completedTasks.length > 0 || reflections.length > 0 || (stats?.streak && stats?.streak > 0)) {
        impulsScore = Math.round((tasksScore * 0.35) + (streakScore * 0.35) + (reflectionsScore * 0.15) + (duelsScore * 0.15));
        impulsScore = Math.max(10, Math.min(100, impulsScore));
      }

      let levelStatus = "Poziom: Początkujący";
      if (impulsScore >= 90) levelStatus = "Poziom: Arcymistrz";
      else if (impulsScore >= 80) levelStatus = "Poziom: Niepowstrzymany";
      else if (impulsScore >= 60) levelStatus = "Poziom: Konsekwentny";
      else if (impulsScore >= 30) levelStatus = "Poziom: Zaangażowany";

      // 6. Weekly Trend comparison
      const previousWeekAgo = new Date();
      previousWeekAgo.setDate(today.getDate() - 14);
      const lastWeekTasks = completedTasks.filter(t => new Date(t.date) >= weekAgo).length;
      const prevWeekTasks = completedTasks.filter(t => {
        const d = new Date(t.date);
        return d >= previousWeekAgo && d < weekAgo;
      }).length;

      let weeklyTrend = "Rozpoczynasz naukę";
      if (lastWeekTasks > prevWeekTasks) {
        const diff = lastWeekTasks - prevWeekTasks;
        const pct = prevWeekTasks > 0 ? Math.round((diff / prevWeekTasks) * 100) : diff * 100;
        weeklyTrend = `+${pct}% vs ostatni tydzień`;
      } else if (lastWeekTasks < prevWeekTasks) {
        const diff = prevWeekTasks - lastWeekTasks;
        const pct = prevWeekTasks > 0 ? Math.round((diff / prevWeekTasks) * 100) : diff * 100;
        weeklyTrend = `-${pct}% vs ostatni tydzień`;
      } else {
        weeklyTrend = "Stabilna forma vs ostatni tydzień";
      }

      // 7. AI Insight Generation
      let aiInsight = user?.aiInsight || "Witamy w Centrum Rozwoju Impuls! Ukończ swoje pierwsze wyzwania i refleksje codzienne, aby nasz algorytm AI mógł przeanalizować Twoje postępy behawioralne i dostarczyć precyzyjnych wskazówek.";
      if (!user?.aiInsight && (completedTasks.length > 0 || reflections.length > 0)) {
        const highestCategory = categories.reduce((max, cat) => cat.percentage > max.percentage ? cat : max, categories[0]);
        if (stats?.streak && stats?.streak > 5) {
          aiInsight = `Twój Impuls osiągnął w tym tygodniu imponującą formę! Dyscyplina na poziomie ${impulsScore}/100 to zasługa Twojej wspaniałej serii ${stats?.streak} dni. Najsilniejszą stroną Twojego profilu jest obszar: ${highestCategory.name}. Rekomendacja AI: Aby wzmocnić balans rozwoju, zaplanuj krótką sesję oddechową w najbliższy weekend – pomoże to wyrównać poziom uważności.`;
        } else {
          aiInsight = `Robisz świetne pierwsze postępy! Twój aktualny Indeks Rozwoju wynosi ${impulsScore}/100. Dominującą kategorią w Twojej aktywności jest ${highestCategory.name}. Rekomendacja AI: Utrzymuj regularność codziennych zadań rano, ponieważ statystyki pokazują, że wykonywanie ich przed południem zwiększa szansę na ukończenie o 43%.`;
        }
      }

      setAnalyticsData({
        impulsScore,
        levelStatus,
        weeklyTrend,
        scoreBreakdown: {
          dailyChallenges: Math.min(100, Math.max(0, tasksScore)),
          focusTimer: Math.min(100, Math.max(0, reflectionsScore)),
          smartGoals: Math.min(100, (user?.goals?.length || 0) * 20),
          duels: (totalWon + totalLost) > 0 ? winRate : 0
        },
        streak: {
          current: stats?.streak || 0,
          best: Math.max(stats?.streak || 0, user?.current_streak || 0)
        },
        heatmap: generatedHeatmap,
        focus: {
          dailyFocusMinutes,
          totalHours,
          totalMinutes: remainingMinutes,
          efficiencyPeak: {
            days: peakDayText,
            hours: peakHoursText
          }
        },
        categories,
        duels: {
          winRate,
          totalWon,
          totalLost,
          xpWon,
          xpBet,
          physicalPrizes
        },
        aiInsight
      });

      setIsAnalyticsLoading(false);
    }

    loadAnalytics();
    return () => {
      active = false;
    };
    // audit (independent review, 6th audit round): depended on the whole
    // `stats`/`user` objects -- App.tsx calls setStats/setUser from dozens
    // of call sites (habit completion, XP awards, friend actions, streak
    // updates...), each giving them a new object reference, which re-ran
    // this entire ~500-line pipeline (up to 500 daily_tasks + 500
    // reflections + 200 duels fetched from Firestore) every time, even
    // while the user was sitting on a completely unrelated tab. Only
    // stats.streak, user.aiInsight, user.goals.length, and
    // user.current_streak are actually read in the body above; narrowed to
    // just those (plus `history`, which is genuinely used for the heatmap/
    // category breakdown itself).
     
  }, [profileSubTab, stats?.streak, history, user?.aiInsight, user?.goals?.length, user?.current_streak]);

  const handleRefreshAI = async (): Promise<string> => {
    const uid = auth.currentUser?.uid;
    if (!uid) {
      throw new Error("Użytkownik nie jest zalogowany.");
    }
    if (!aiConsent) {
      onRequestAiConsent?.();
      throw new Error("Analiza AI wymaga zgody na przetwarzanie danych przez Google Gemini.");
    }

    const payload = {
      name: user?.name || user?.nickname || "Użytkownik",
      difficulty: user?.difficulty || "intermediate",
      streak: stats?.streak || 0,
      completedCount: stats?.completedCount || 0,
      interests: user?.interests || [],
      goals: user?.goals || [],
      habits: habits || [],
      categoryBreakdown: analyticsData?.categories || []
    };

    try {
      const idToken = await auth.currentUser!.getIdToken();
      // audit (independent review, 2026-09-07): was a hardcoded relative
      // path, the only fetch call in the app that didn't go through
      // getApiUrl() -- on native (Capacitor) builds a relative path
      // resolves against capacitor://localhost, not the real API server,
      // so this always failed with a network error there.
      //
      // Security/perf audit (2026-09-18): no timeout -- server.ts's own
      // Gemini call now bounds itself to 20s, but always resolves either
      // way (real insight or the procedural fallback), so 25s here is only
      // a backstop against the request never reaching a healthy instance.
      const abortController = new AbortController();
      const abortTimer = setTimeout(() => abortController.abort(), 25_000);
      let response: Response;
      try {
        response = await fetch(getApiUrl("/api/analytics/ai-insight"), {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
          body: JSON.stringify(payload),
          signal: abortController.signal,
        });
      } finally {
        clearTimeout(abortTimer);
      }

      if (response.status === 403) {
        onRequestAiConsent?.();
        throw new Error("Analiza AI wymaga zgody na przetwarzanie danych przez Google Gemini.");
      }
      if (!response.ok) {
        throw new Error("Wystąpił błąd podczas odświeżania analizy.");
      }

      const resData = await response.json();
      const freshInsight = resData.aiInsight;

      if (freshInsight) {
        // aiInsight is PII (audit C1: a psychological-profile description) --
        // it lives in private/pii, not the public users doc, which any
        // signed-in user can read.
        await setDoc(doc(db, "users", uid, "private", "pii"), {
          aiInsight: freshInsight,
          updatedAt: new Date().toISOString()
        }, { merge: true });

        // Update local analytics data state
        if (analyticsData) {
          setAnalyticsData({
            ...analyticsData,
            aiInsight: freshInsight
          });
        }
        return freshInsight;
      }
      throw new Error("Nie udało się pobrać analizy AI.");
    } catch (err: any) {
      console.error("Refresh AI insight error:", err);
      throw err;
    }
  };

  // Sync state variables with props
  React.useEffect(() => {
    setIsCanceledAtPeriodEnd(subscriptionCancelled || false);
  }, [subscriptionCancelled]);

  const handleManagePayments = async () => {
    const isFreemium = !isPro;
    const isExpiring = isCanceledAtPeriodEnd;

    try {
      if (isFreemium || isExpiring) {
        if (isNativeApp()) {
          console.log("[RevenueCat] Wyświetlanie paywalla...");
          await RevenueCatUI.presentPaywall({
            displayCloseButton: true
          });
        } else {
          console.log("[RevenueCat] Web simulation: presentPaywall");
          onUpgradeToPremium();
        }
      } else {
        if (isNativeApp()) {
          console.log("[RevenueCat] Otwieranie natywnego zarządzania subskrypcjami...");
          await (Purchases as any).showManageSubscriptions();
        } else {
          console.log("[RevenueCat] Web simulation: showManageSubscriptions");
          onOpenNotifications("Na komputerze/Web subskrypcjami zarządza się w portalu rozliczeniowym. W aplikacji mobilnej zostaniesz przekierowany do Google Play lub App Store.");
        }
      }
    } catch (error) {
      console.error("[RevenueCat] Błąd podczas zarządzania płatnościami:", error);
      onOpenNotifications("Nie udało się otworzyć zarządzania płatnościami.");
    }
  };

  // audit runda 10 (LOW): this used to have a second branch, reached only
  // when the caller omitted onCancelSubscription, that wrote
  // `subscriptionCancelled` directly to users/{uid} -- a field never on
  // isValidUser's hasOnly() allowlist, so that write would have thrown
  // permission-denied on the one occasion it ever ran. Confirmed dead:
  // ProfileView has exactly one render site (App.tsx), which always passes
  // onCancelSubscription (App.tsx's handleCancelSubscription -- the real
  // cancellation flow, via /api/subscription/cancel + RevenueCat). The prop
  // is now required, so a future caller that forgets it is a compile error
  // instead of a silent runtime trap.
  const handleCancelSub = async () => {
    setIsCanceledAtPeriodEnd(true);
    onCancelSubscription("Anulowanie subskrypcji w panelu użytkownika.");
    onOpenNotifications("Subskrypcja nie zostanie odnowiona.");
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith("image/")) {
      onOpenNotifications("Wybrany plik nie jest prawidłowym obrazem!");
      return;
    }

    setIsUploading(true);

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      // Found while live-testing: a corrupt or otherwise-undecodable image
      // (bad file, truncated upload, mislabeled non-image) never fires
      // img.onload, and with no onerror handler here isUploading stayed
      // true forever -- the spinner never went away and the only way out
      // was a page reload.
      img.onerror = () => {
        setIsUploading(false);
        onOpenNotifications("Nie udało się odczytać wybranego obrazu. Spróbuj innego pliku.");
      };
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const size = Math.min(img.width, img.height);
        canvas.width = 400;
        canvas.height = 400;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          // Crop square from center
          const sx = (img.width - size) / 2;
          const sy = (img.height - size) / 2;
          ctx.drawImage(img, sx, sy, size, size, 0, 0, 400, 400);

          canvas.toBlob(async (blob) => {
            if (!blob) {
              setIsUploading(false);
              return;
            }

            if (!auth.currentUser) {
              setIsUploading(false);
              onOpenNotifications("Musisz być zalogowany, aby zmienić zdjęcie!");
              return;
            }

            try {
              // Path must be avatars/{userId}/{file} -- storage.rules (audit
              // C4) scopes write access to the owner by the first path
              // segment after "avatars/".
              const storageRef = ref(storage, `avatars/${auth.currentUser.uid}/${Date.now()}.jpg`);
              await uploadBytes(storageRef, blob);
              const downloadURL = await getDownloadURL(storageRef);

              if (onUpdateAvatar) {
                onUpdateAvatar(downloadURL);
              }
            } catch (err) {
              console.error("Error uploading avatar to Firebase Storage:", err);
              onOpenNotifications("Błąd podczas wgrywania zdjęcia do chmury.");
            } finally {
              setIsUploading(false);
            }
          }, "image/jpeg", 0.7);
        } else {
          setIsUploading(false);
        }
      };
      img.src = event.target?.result as string;
    };
    reader.onerror = () => {
      setIsUploading(false);
    };
    reader.readAsDataURL(file);
  };

  // Deletion state
  const [showDeleteModal, setShowDeleteModal] = useState<boolean>(false);
  const [deleteStep, setDeleteStep] = useState<1 | 2>(1);
  const [deleteReason, setDeleteReason] = useState<string>("");
  const [deleteDetails, setDeleteDetails] = useState<string>("");
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [deletePassword, setDeletePassword] = useState<string>("");

  const getTierColor = (tier: string) => {
    switch (tier) {
      case "Bronze": return "from-amber-700 to-amber-900 border-amber-600 text-amber-100";
      case "Silver": return "from-slate-400 to-slate-600 border-slate-300 text-slate-100";
      case "Gold": return "from-yellow-500 to-amber-600 border-yellow-400 text-yellow-100";
      case "Platinum": return "from-sky-500 to-indigo-600 border-sky-400 text-sky-100";
      case "Diamond": return "from-purple-500 to-pink-600 border-purple-400 text-pink-100";
      default: return "from-gray-700 to-gray-900 border-gray-600 text-gray-100";
    }
  };

  const getTierIcon = (tier: string) => {
    switch (tier) {
      case "Bronze": return <Award className="w-5 h-5 text-amber-500" />;
      case "Silver": return <Shield className="w-5 h-5 text-slate-400" />;
      case "Gold": return <Star className="w-5 h-5 text-yellow-400" />;
      case "Platinum": return <Sparkles className="w-5 h-5 text-sky-400" />;
      case "Diamond": return <Gem className="w-5 h-5 text-purple-400" />;
      default: return <Award className="w-5 h-5" />;
    }
  };

  const getBadgeIcon = (iconName: string, className: string = "w-5 h-5") => {
    switch (iconName) {
      case "Award": return <Award className={className} />;
      case "Zap": return <Zap className={className} />;
      case "Shield": return <Shield className={className} />;
      case "Heart": return <Heart className={className} />;
      case "Moon": return <Moon className={className} />;
      case "Calendar": return <Calendar className={className} />;
      case "MessageSquare": return <MessageSquare className={className} />;
      case "Star": return <Star className={className} />;
      case "CheckCircle2": return <CheckCircle2 className={className} />;
      case "Sparkles": return <Sparkles className={className} />;
      case "Flame": return <Flame className={className} />;
      case "Users": return <Users className={className} />;
      case "Gem": return <Gem className={className} />;
      case "Clock": return <Clock className={className} />;
      case "Camera": return <Camera className={className} />;
      default: return <Award className={className} />;
    }
  };

  // Grouping/Tiers
  const tiers = ["Bronze", "Silver", "Gold", "Platinum", "Diamond"];

  const filteredBadges = stats.badges.filter(b => b.tier === selectedTier);

  // Growth Analytics calculations
  const XP_PER_LEVEL = 200;
  const xpProgressPercent = Math.min(100, (stats.xp / XP_PER_LEVEL) * 100);

  return (
    <div className={`flex flex-col flex-1 overflow-y-auto scrollbar-none h-full transition-colors duration-300 ${
      profileSubTab === "analytics" ? "bg-[#FDFBF7] text-stone-800" : "bg-slate-950 text-slate-100"
    }`}>
      {/* Sleek Top Bar Switcher (Responsive, adapting to active view) */}
      <div className={`px-4 sm:px-6 py-3 flex items-center justify-center border-b transition-colors duration-300 shrink-0 ${
        profileSubTab === "analytics" 
          ? "bg-[#FAF7F0] border-emerald-900/10" 
          : "bg-slate-900/80 border-slate-800/80"
      }`}>
        {/* Switcher Pills with matching design style */}
        <div className="grid grid-cols-2 gap-1 bg-stone-200/60 dark:bg-slate-950/90 p-1 rounded-2xl w-full max-w-md shrink-0">
          <button
            type="button"
            onClick={() => setProfileSubTab("analytics")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center justify-center gap-1.5 cursor-pointer text-center ${
              profileSubTab === "analytics"
                ? "bg-emerald-800 text-white shadow-md shadow-emerald-800/20"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Brain className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Centrum Rozwoju</span>
          </button>
          
          <button
            type="button"
            onClick={() => setProfileSubTab("profile")}
            className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-all flex items-center justify-center gap-1.5 cursor-pointer text-center ${
              profileSubTab === "profile"
                ? "bg-slate-800 text-white shadow-md"
                : "text-stone-600 hover:text-stone-900 dark:text-slate-400 dark:hover:text-slate-200"
            }`}
          >
            <Users className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">Mój Profil</span>
          </button>
        </div>
      </div>

      {profileSubTab === "analytics" ? (
        <AnalyticsDashboard 
          data={analyticsData} 
          isLoading={isAnalyticsLoading}
          onOpenNotifications={onOpenNotifications} 
          stats={stats}
          history={history}
          habits={habits}
          onRefreshAI={handleRefreshAI}
          isPremium={premiumPlan === "premium"}
          onUpgradeToPremium={onUpgradeToPremium}
        />
      ) : (
        <div className="p-6 pb-24 space-y-6">
          {/* Avatar & Main Level Info (Cream #FAF6F0 & Starbucks Green #00704A Accent Theme) */}
          <div 
            id="profile-user-card" 
            className="flex flex-col md:flex-row items-center gap-6 p-6 rounded-[28px] bg-[#FAF6F0] border-2 border-[#00704A]/30 mb-6 shadow-xl transition-all text-slate-800"
          >
        <div className="relative shrink-0">
          {/* Circular Avatar Container */}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Zmień zdjęcie profilowe"
            className="relative w-24 h-24 rounded-full overflow-hidden bg-white flex items-center justify-center shadow-md border-4 border-[#00704A] hover:scale-105 transition-transform duration-300 cursor-pointer group"
          >
            {isUploading ? (
              // Loading state: custom spinner
              <div className="absolute inset-0 bg-[#FAF6F0]/90 flex flex-col items-center justify-center">
                <div className="w-8 h-8 border-4 border-[#00704A]/20 border-t-[#00704A] rounded-full animate-spin" />
                <span className="text-[9px] text-[#00704A] font-bold uppercase tracking-wider mt-1.5 animate-pulse">Wgrywanie...</span>
              </div>
            ) : user.avatarUrl ? (
              <CachedImage 
                src={user.avatarUrl} 
                alt={user.name} 
                className="w-full h-full object-cover" 
              />
            ) : (
              <span className="text-3xl font-black text-[#00704A]">{user.name.charAt(0).toUpperCase()}</span>
            )}
            
            {/* Subtle Edit/Upload overlay on hover */}
            <div className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-200">
              <Camera className="w-6 h-6 text-white" />
            </div>
          </button>

          {/* Overlapping Edit Badge / Icon */}
          <button 
            onClick={() => fileInputRef.current?.click()}
            className="absolute -bottom-1 -right-1 p-2 bg-[#00704A] text-white rounded-full border-2 border-[#FAF6F0] hover:bg-[#004d30] shadow transition-colors cursor-pointer"
            title="Wgraj nowe zdjęcie profilowe"
          >
            <Camera className="w-3.5 h-3.5" />
          </button>
          
          <input 
            type="file" 
            ref={fileInputRef} 
            onChange={handleFileChange} 
            accept="image/*" 
            className="hidden" 
          />
        </div>
        
        <div className="flex-1 w-full text-center md:text-left">
          <div className="flex flex-col md:flex-row md:items-center gap-2 mb-1 justify-center md:justify-start">
            <h3 className="text-xl font-extrabold text-[#004d30] leading-tight">{user.name}</h3>
            {/* Found while live-testing: this badge used to render for every
                user regardless of plan, directly above a subscription card
                that correctly says "Masz darmowe konto" for the same free
                user -- self-contradictory and misleading. Gated on isPro to
                match the card below. */}
            {isPro && (
              <span className="inline-block mx-auto md:mx-0 text-[10px] bg-[#00704A] text-white px-3 py-1 rounded-full uppercase tracking-wider font-extrabold font-mono shadow shadow-[#00704A]/20">
                ⚡ IMPULS PREMIUM
              </span>
            )}
          </div>
          
          {user.nickname && (
            <p id="profile-nickname" className="text-sm font-bold text-[#00704A] font-mono mt-0.5 mb-1">
              @{user.nickname}
            </p>
          )}
          
          <p className="text-xs text-slate-600 font-medium mb-3">{user.email}</p>

          <div className="flex flex-wrap items-center gap-2.5 justify-center md:justify-start">
            <div className="flex items-center gap-1.5 bg-[#00704A]/10 border border-[#00704A]/20 px-3 py-1 rounded-xl">
              <Zap className="w-3.5 h-3.5 text-[#00704A] fill-[#00704A]" />
              <span className="text-xs font-bold text-[#00704A] uppercase tracking-wide">
                Poziom {stats.level}
              </span>
            </div>
            
            {user.avatarUrl && (
              <button 
                onClick={() => {
                  if (onUpdateAvatar) onUpdateAvatar("");
                  onOpenNotifications("Pomyślnie usunięto zdjęcie profilowe! 📸");
                }}
                className="text-[10px] text-red-700 hover:text-red-800 font-bold uppercase tracking-wider bg-red-500/10 hover:bg-red-500/20 px-2.5 py-1 rounded-lg transition-colors cursor-pointer border border-red-500/10"
              >
                Usuń zdjęcie
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Zarządzanie subskrypcją */}
      <div 
        id="subscription-management-card" 
        className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 mb-6 shadow-xl"
      >
        <div className="flex items-center gap-2 mb-4">
          <Gem className="w-5 h-5 text-indigo-400" />
          <h3 className="text-sm font-bold uppercase tracking-wider text-slate-100">Zarządzanie subskrypcją</h3>
        </div>

        {!isPro ? (
          <div className="space-y-4">
            <p className="text-xs text-slate-300 leading-relaxed">
              Masz darmowe konto. Odblokuj pełen potencjał w Klubie Impuls PRO.
            </p>
            <button
              id="upgrade-sub-btn"
              onClick={onUpgradeToPremium}
              className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs tracking-wider uppercase cursor-pointer transition-colors text-center"
            >
              Odblokuj Impuls PRO 💎
            </button>
            {/* Audit round 20 (App Store 3.1.1): restoring earlier purchases
                must be possible outside the paywall too. */}
            {onRestorePurchases && (
              <button
                id="restore-purchases-btn"
                type="button"
                disabled={restoringPurchases}
                onClick={async () => {
                  if (restoringPurchases) return;
                  setRestoringPurchases(true);
                  try {
                    await onRestorePurchases();
                  } finally {
                    setRestoringPurchases(false);
                  }
                }}
                className="w-full mt-2 py-2 rounded-xl border border-slate-700 text-slate-300 hover:text-white font-semibold text-[11px] cursor-pointer transition-colors text-center disabled:opacity-60"
              >
                {restoringPurchases ? "Przywracanie..." : "Przywróć zakupy"}
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex justify-between items-center bg-slate-950 p-3.5 rounded-xl border border-slate-850">
              <div className="text-left">
                <p className="text-[10px] text-slate-400 uppercase font-mono tracking-wider">Mój Plan</p>
                <p className="text-xs font-bold text-white mt-0.5">{planName}</p>
              </div>
              <div className="text-right">
                <p className="text-[10px] text-slate-400 uppercase font-mono tracking-wider">Status</p>
                <div className="flex items-center gap-1.5 mt-0.5 justify-end">
                  <span className={`inline-block w-2.5 h-2.5 rounded-full ${isCanceledAtPeriodEnd ? "bg-amber-500" : "bg-emerald-500"}`} />
                  <p className="text-xs font-bold text-white">
                    {paymentPlan === "lifetime"
                      ? "Aktywna (Dożywotnia)"
                      : isCanceledAtPeriodEnd
                        ? (renewalDateDisplay ? `Wygasa (${renewalDateDisplay})` : "Wygasa wkrótce")
                        : (renewalDateDisplay ? `Aktywna (Odnawia się ${renewalDateDisplay})` : "Aktywna")}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2.5">
              <button
                id="manage-billing-btn"
                onClick={handleManagePayments}
                className="flex-1 py-2.5 rounded-xl bg-white hover:bg-slate-100 text-slate-950 font-bold text-xs tracking-wider uppercase cursor-pointer transition-colors text-center"
              >
                Zarządzaj płatnościami
              </button>
              
              {!isCanceledAtPeriodEnd && (
                <button
                  id="cancel-sub-btn"
                  onClick={handleCancelSub}
                  className="py-2.5 px-4 rounded-xl border border-red-500/30 hover:border-red-500 hover:bg-red-500/10 text-red-400 hover:text-red-300 font-bold text-xs tracking-wider uppercase cursor-pointer transition-colors text-center"
                >
                  Anuluj subskrypcję
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* XP Level Progress Bar */}
      <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 mb-6">
        <div className="flex justify-between text-sm font-medium mb-2">
          <span className="text-slate-400">Punkty Doświadczenia (XP)</span>
          <span className="text-indigo-400 font-semibold">{stats.xp} / {XP_PER_LEVEL} XP</span>
        </div>
        <div className="h-2.5 bg-slate-950 rounded-full overflow-hidden mb-2">
          <div 
            className="h-full bg-gradient-to-r from-indigo-500 to-indigo-600 transition-all duration-500"
            style={{ width: `${xpProgressPercent}%` }}
          />
        </div>
        <p className="text-xs text-slate-400 text-center">
          Brakuje Ci <span className="text-white font-medium">{XP_PER_LEVEL - stats.xp} XP</span> do poziomu {stats.level + 1}!
        </p>
      </div>

      {/* Bento Grid Stats */}
      <div className="grid grid-cols-2 gap-4 mb-6">
        <div className="p-4 rounded-[24px] bg-slate-900 border border-slate-800 flex flex-col justify-between">
          <div className="flex items-center gap-2 text-slate-400 text-xs font-medium mb-3">
            <Calendar className="w-4 h-4 text-indigo-400" />
            <span>Aktualna Seria</span>
          </div>
          <div>
            <div className="text-2xl font-extrabold text-white mb-0.5 flex items-baseline gap-1">
              {stats.streak} <span className="text-xs font-bold text-indigo-400">{stats.streak === 1 ? "dzień" : "dni"}</span>
            </div>
            <p className="text-[10px] text-slate-500">Utrzymuj serię codziennie!</p>
          </div>
        </div>

        <div className="p-4 rounded-[24px] bg-slate-900 border border-slate-800 flex flex-col justify-between">
          <div className="flex items-center gap-2 text-slate-400 text-xs font-medium mb-3">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <span>Ukończone Wyzwania</span>
          </div>
          <div>
            <div className="text-2xl font-extrabold text-white mb-0.5">
              {stats.completedCount}
            </div>
            <p className="text-[10px] text-slate-500">Suma Twoich zwycięstw</p>
          </div>
        </div>
      </div>

      {/* Visual Streak Progress Section */}
      <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 mb-6 shadow-xl space-y-4">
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
                      ? "text-orange-500 fill-orange-500/20" 
                      : "text-slate-700"
                  }`} />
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



      {/* Zapisane cytaty (Saved Quotes) Panel */}
      <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 space-y-4 mb-6 shadow-xl">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono flex items-center gap-2">
            <Heart className="w-4 h-4 text-rose-500 fill-rose-500" /> Zapisane cytaty
          </h4>
          {user.savedQuotes && user.savedQuotes.length > 0 && (
            <span className="text-[10px] font-semibold font-mono bg-rose-500/10 text-rose-300 border border-rose-500/20 px-2.5 py-0.5 rounded-full">
              {user.savedQuotes.length}
            </span>
          )}
        </div>

        {(!user.savedQuotes || user.savedQuotes.length === 0) ? (
          <div className="p-4 rounded-xl bg-slate-950 border border-slate-850/60 text-center text-xs text-slate-500 font-sans">
            Brak zapisanych cytatów. Kliknij ikonę serduszka pod cytatem dnia na pulpicie, aby go tutaj dodać! ❤️
          </div>
        ) : (
          <div className="space-y-3">
            <div className={showAllSavedQuotes ? "max-h-80 overflow-y-auto space-y-3 pr-1.5 custom-scrollbar" : "space-y-3"}>
              {(showAllSavedQuotes ? [...user.savedQuotes].reverse() : [user.savedQuotes[user.savedQuotes.length - 1]]).map((q, idx) => (
                <div 
                  key={idx} 
                  className="p-4 rounded-xl bg-slate-950/80 border border-slate-850 flex justify-between items-start gap-4 group relative overflow-hidden"
                >
                  <div className="flex-1">
                    <p className="text-xs italic text-slate-200 leading-relaxed font-light mb-1.5">
                      "{q.text}"
                    </p>
                    <p className="text-[10px] font-mono text-slate-400">— {q.author}</p>
                  </div>
                  
                  <button
                    onClick={() => onToggleSaveQuote?.(q.text, q.author)}
                    className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-red-500/30 text-slate-500 hover:text-red-400 cursor-pointer transition-colors shrink-0"
                    title="Usuń cytat"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {user.savedQuotes.length > 1 && (
              <button
                onClick={() => setShowAllSavedQuotes(!showAllSavedQuotes)}
                className="mt-2 w-full py-2.5 hover:bg-slate-800 text-indigo-400 hover:text-indigo-300 text-xs font-bold rounded-lg border border-slate-800 hover:border-slate-700 transition-all cursor-pointer text-center flex items-center justify-center gap-2"
              >
                <span>{showAllSavedQuotes ? "Zwiń cytaty" : `Pokaż wszystkie cytaty (${user.savedQuotes.length})`}</span>
                {showAllSavedQuotes ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>
            )}
          </div>
        )}
      </div>

      {/* User Interests & Selected Goals */}
      <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 mb-6">
        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 font-mono">Twoje Zainteresowania</h4>
        <div className="flex flex-wrap gap-2 mb-4">
          {user.interests.map(interest => (
            <span key={interest} className="text-xs bg-indigo-500/10 border border-indigo-500/20 text-indigo-300 px-3 py-1 rounded-full font-semibold">
              {interest}
            </span>
          ))}
        </div>

        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3 font-mono">Wyznaczone Cele</h4>
        <ul className="space-y-2">
          {user.goals.map(goal => (
            <li key={goal} className="flex items-start gap-2.5 text-xs text-slate-300">
              <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
              <span>{goal}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Gamification badging section */}
      <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 mb-6">
        <div className="flex justify-between items-center mb-4">
          <div className="flex items-center gap-2">
            <Award className="w-5 h-5 text-indigo-400" />
            <h3 className="text-sm font-bold uppercase tracking-wider text-slate-100">Moje Odznaki ({stats.badges.filter(b => b.unlockedAt).length})</h3>
          </div>
        </div>

        {/* Badge filter categories */}
        <div className="flex gap-1.5 overflow-x-auto scrollbar-none mb-5 -mx-2 px-2">
          {tiers.map(tier => {
            const isActive = selectedTier === tier;
            const isDiamond = tier === "Diamond";
            let activeStyle = "bg-indigo-600 border-indigo-600 text-white shadow shadow-indigo-500/20";
            if (isDiamond) {
              activeStyle = "bg-gradient-to-r from-cyan-400 to-blue-600 border-cyan-500 text-white shadow shadow-cyan-500/30 font-black";
            }
            return (
              <button
                key={tier}
                id={`tier-filter-${tier}`}
                onClick={() => setSelectedTier(tier)}
                className={`text-[10px] font-bold px-3 py-1.5 rounded-full border uppercase shrink-0 transition-all cursor-pointer ${
                  isActive 
                    ? activeStyle 
                    : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
                }`}
              >
                {tier}
              </button>
            );
          })}
        </div>

        {/* Badges Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {filteredBadges.map((badge) => {
            const isUnlocked = !!badge.unlockedAt;
            return (
              <button
                key={badge.id}
                id={`badge-cell-${badge.id}`}
                onClick={() => setSelectedBadge(badge)}
                className={`relative flex flex-col items-center justify-center p-3.5 rounded-2xl border transition-all cursor-pointer ${
                  isUnlocked 
                    ? "bg-slate-950 border-slate-850 hover:border-indigo-500 shadow-md hover:scale-102" 
                    : "bg-slate-950/30 border-slate-900/20 opacity-50 hover:opacity-70"
                }`}
              >
                <div className={`w-12 h-12 rounded-full bg-gradient-to-b ${getTierColor(badge.tier)} flex items-center justify-center mb-2 shadow-md border-2 relative`}>
                  {getBadgeIcon(badge.icon, "w-5 h-5")}
                  {!isUnlocked && (
                    <div className="absolute inset-0 bg-black/60 rounded-full flex items-center justify-center">
                      <Lock className="w-4 h-4 text-slate-300" />
                    </div>
                  )}
                </div>
                <span className="text-[10px] font-bold text-center text-slate-200 truncate w-full">
                  {badge.title}
                </span>
                <span className={`text-[8px] font-mono mt-1 px-1.5 py-0.5 rounded ${isUnlocked ? "bg-indigo-950/80 text-indigo-300 font-bold" : "bg-slate-900 text-slate-500"}`}>
                  +{badge.xpBonus || 100} XP
                </span>

                {/* Unlocked mark overlay */}
                {isUnlocked && (
                  <div className="absolute top-1.5 right-1.5 bg-emerald-600 text-white p-0.5 rounded-full shadow-sm">
                    <Check className="w-2.5 h-2.5" />
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* Empty or Lock Motivational message when no badges in this tier are unlocked */}
        {filteredBadges.every(b => !b.unlockedAt) && (
          <div className="mt-4 p-3 bg-slate-950/30 border border-slate-850/40 rounded-xl text-center">
            <p className="text-[10px] text-slate-400">
              🔒 Zdobądź więcej XP, aby odblokować te odznaki!
            </p>
          </div>
        )}
      </div>

      {/* Application Settings, FAQ and Privacy Policy container */}
      <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 space-y-4 mt-6">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 font-mono">Ustawienia & Pomoc</h3>

        {/* Challenge Difficulty Level Settings */}
        <div className="py-2 border-b border-slate-850/60 pb-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Zap className="w-4 h-4 text-indigo-400 fill-indigo-400/20" />
              <span className="text-xs font-semibold text-slate-200">Poziom trudności wyzwań</span>
            </div>
            <span className="text-[10px] font-mono font-bold bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 px-2 py-0.5 rounded-md">
              {user.difficulty === "beginner" ? "Łatwy (50 XP)" : 
               user.difficulty === "intermediate" ? "Średni (75 XP)" : 
               user.difficulty === "advanced" ? "Zaawansowany (100 XP)" : "Ekspert (150 XP)"}
            </span>
          </div>
          
          <div className="grid grid-cols-4 gap-1 bg-slate-950 p-1 rounded-xl border border-slate-850">
            {(["beginner", "intermediate", "advanced", "expert"] as const).map((diff) => {
              const isActive = user.difficulty === diff;
              const labels = {
                beginner: "Łatwy",
                intermediate: "Średni",
                advanced: "Zaawansowany",
                expert: "Ekspert"
              };
              return (
                <button
                  key={diff}
                  id={`set-diff-${diff}`}
                  type="button"
                  onClick={() => onUpdateDifficulty?.(diff)}
                  className={`py-1.5 rounded-lg text-[10px] font-bold tracking-tight text-center cursor-pointer transition-all ${
                    isActive
                      ? "bg-indigo-600 text-white shadow shadow-indigo-600/30 font-black"
                      : "text-slate-400 hover:text-slate-200 hover:bg-slate-900/40"
                  }`}
                >
                  {labels[diff]}
                </button>
              );
            })}
          </div>
          <p className="text-[9px] text-slate-400 leading-normal">
            * Zmiana trybu natychmiastowo aktualizuje poziom generowanych wyzwań i przydziela odpowiednio powiększony bonus XP.
          </p>
        </div>

        {/* Audit round 20: AI consent (App Store 5.1.2(i)) -- revocable at any time */}
        <div className="border-b border-slate-850/60 pb-3">
          <div className="flex items-center justify-between py-2 gap-3">
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-slate-200">Funkcje AI (Google Gemini)</span>
              <span className="text-[9px] text-slate-400">
                Zgoda na przesyłanie danych do generowania wyzwań i analiz
              </span>
            </div>
            <button
              id="ai-consent-toggle-btn"
              type="button"
              disabled={aiConsentSaving}
              onClick={async () => {
                if (!onSetAiConsent || aiConsentSaving) return;
                setAiConsentSaving(true);
                try {
                  await onSetAiConsent(!aiConsent);
                } finally {
                  setAiConsentSaving(false);
                }
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold font-sans transition-all cursor-pointer border shrink-0 disabled:opacity-60 ${
                aiConsent
                  ? "bg-indigo-600/10 border-indigo-500/30 text-indigo-400"
                  : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
              }`}
            >
              {aiConsent ? "✨ Włączone" : "Wyłączone"}
            </button>
          </div>
        </div>

        {/* Powiadomienia Push - WYMAGANIE 1 */}
        <div className="border-b border-slate-850/60 pb-3">
          <div className="flex items-center justify-between py-2">
            <div className="flex items-center gap-2">
              <Bell className="w-4.5 h-4.5 text-indigo-400" />
              <div className="flex flex-col">
                <span className="text-xs font-semibold text-slate-200">Powiadomienia push</span>
                <span className="text-[9px] text-slate-400">
                  Przypomnienie o serii ({notificationTime || "16:00"})
                </span>
              </div>
            </div>
            <button
              id="notifications-toggle-btn"
              type="button"
              onClick={() => onToggleNotifications?.(!notificationsEnabled)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold font-sans transition-all flex items-center gap-1.5 cursor-pointer border ${
                notificationsEnabled
                  ? "bg-indigo-600/10 border-indigo-500/30 text-indigo-400"
                  : "bg-slate-950 border-slate-800 text-slate-400 hover:text-white"
              }`}
            >
              {notificationsEnabled ? "🔔 Włączone" : "🔕 Wyłączone"}
            </button>
          </div>

          {/* Wybór godziny powiadomień */}
          {notificationsEnabled && (
            <div className="mt-2.5 flex items-center justify-between p-3 rounded-xl bg-slate-950/40 border border-slate-850/50 animate-fadeIn">
              <span className="text-[11px] font-medium text-slate-400">Godzina przypomnienia:</span>
              <input
                id="notification-time-picker"
                type="time"
                value={notificationTime || "16:00"}
                onChange={(e) => onUpdateNotificationTime?.(e.target.value)}
                className="bg-slate-950 border border-slate-800 text-slate-200 px-2.5 py-1 rounded-lg text-xs font-bold font-sans cursor-pointer focus:outline-none focus:border-indigo-500 transition-colors"
              />
            </div>
          )}
        </div>

        {/* Zablokowani użytkownicy (App Store release readiness review):
            once someone is blocked, they disappear from the feed/profile
            search, so this is the only way left to see who and undo it. */}
        <div className="border-b border-slate-850/60 pb-3">
          <button
            id="blocked-users-toggle-btn"
            type="button"
            onClick={() => setShowBlockedUsers(v => !v)}
            className="w-full flex items-center justify-between py-2 cursor-pointer"
          >
            <div className="flex items-center gap-2">
              <UserX className="w-4.5 h-4.5 text-indigo-400" />
              <span className="text-xs font-semibold text-slate-200">Zablokowani użytkownicy</span>
            </div>
            <span className="text-xs text-slate-400 font-mono flex items-center gap-1.5">
              {blockedUserIds.length}
              {showBlockedUsers ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </span>
          </button>
          {showBlockedUsers && (
            <div className="mt-2 space-y-2 animate-fadeIn">
              {blockedUserIds.length === 0 ? (
                <p className="text-[11px] text-slate-500 italic px-1">Nie zablokowałeś nikogo.</p>
              ) : (
                blockedUsersDetails.map(u => (
                  <div key={u.id} className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/40 border border-slate-850/50">
                    <span className="text-xs text-slate-300 font-medium truncate">
                      {u.nickname ? `@${u.nickname}` : u.name}
                    </span>
                    <button
                      type="button"
                      onClick={() => onUnblockUser?.(u.id, u.nickname || u.name)}
                      className="text-[10px] font-bold text-indigo-400 hover:text-indigo-300 cursor-pointer shrink-0 ml-2"
                    >
                      Odblokuj
                    </button>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* Privacy Policy setting */}
        <div className="flex items-center justify-between py-2 border-b border-slate-850/60 pb-3">
          <div className="flex items-center gap-2">
            <FileText className="w-4.5 h-4.5 text-indigo-400" />
            <span className="text-xs font-semibold text-slate-200">Polityka prywatności</span>
          </div>
          <a
            id="show-privacy-policy-btn"
            href="https://impulsapp.pl/polityka-prywatnosci.html"
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs text-indigo-400 font-semibold hover:underline cursor-pointer"
          >
            Pokaż dokument
          </a>
        </div>

        {/* Interactive App Guide (Guided Tour Trigger) */}
        {onStartTutorial && (
          <div className="flex items-center justify-between py-3 border-b border-slate-850/60 pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4.5 h-4.5 text-emerald-400" />
              <span className="text-xs font-semibold text-slate-200">Interaktywny samouczek</span>
            </div>
            <button
              id="relaunch-tutorial-btn"
              type="button"
              onClick={onStartTutorial}
              className="px-3 py-1 bg-emerald-500/10 border border-emerald-500/30 hover:bg-emerald-500 hover:text-slate-950 text-emerald-400 text-[10px] font-bold rounded-lg cursor-pointer transition-all uppercase"
            >
              Uruchom 🚀
            </button>
          </div>
        )}

        {/* FAQ Accordion list */}
        <div className="pt-2 text-xs">
          <h4 className="font-bold text-slate-300 flex items-center gap-1.5 mb-3 font-mono text-[10px] uppercase tracking-wider">
            <HelpCircle className="w-4 h-4 text-indigo-400" /> Pomoc i FAQ
          </h4>
          <div className="space-y-2.5">
            {[
              {
                q: "Co to jest aplikacja Impuls?",
                a: "Impuls to spersonalizowane narzędzie do kreowania i automatyzacji codziennych nawyków rozwoju. Nasz unikalny system ułatwia generowanie dedykowanych wyzwań, które dopasowują się do Twoich celów SMART."
              },
              {
                // audit (independent review, 6th audit round): this used to
                // claim "100% free, no hidden fees, all advanced features
                // available to everyone" -- rendered in the same screen as
                // the "Zarządzanie subskrypcją"/"Odblokuj Impuls PRO" card
                // a few hundred lines above, and directly contradicted by
                // real premium gates elsewhere in the app (GoalsView's
                // 1-active-goal free-tier cap, enforced both here and
                // server-side via createSmartGoal; the AI-insight refresh
                // premium check in server.ts; AnalyticsDashboard's paywall).
                q: "Czy korzystanie z aplikacji jest darmowe?",
                a: "Tak! Podstawowe funkcje Impulsu -- codzienne wyzwania, śledzenie serii, cele SMART i forum społecznościowe -- są w pełni darmowe, bez ukrytych opłat. Impuls PRO to opcjonalna subskrypcja, która dodatkowo odblokowuje m.in. nieograniczoną liczbę aktywnych celów SMART, pełną analitykę rozwoju oraz spersonalizowane wskazówki AI."
              },
              {
                q: "Jak mogę zdobywać punkty doświadczenia (XP)?",
                a: "Punkty XP zdobywasz za ukończone wyzwania dnia (z bonusem za serię), wykonane nawyki, sesje Pomodoro, podsumowanie dnia i odblokowane odznaki, a także za reakcje innych osób pod Twoimi wpisami."
              },
              {
                q: "Czy moje dane są bezpieczne?",
                a: "Zgromadzone dane użytkowników oraz prywatne przemyślenia w refleksjach są zaszyfrowane i zabezpieczone nowoczesną technologią w certyfikowanej bazie Firestore."
              }
            ].map((item, idx) => (
              <div key={idx} className="bg-slate-950 border border-slate-850/70 rounded-xl overflow-hidden font-sans">
                <button
                  type="button"
                  onClick={() => setOpenFaqIndex(openFaqIndex === idx ? null : idx)}
                  className="w-full flex justify-between items-center p-3 text-left hover:text-white transition-colors cursor-pointer"
                >
                  <span className="font-bold text-slate-200 text-xs pr-2">{item.q}</span>
                  {openFaqIndex === idx ? <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />}
                </button>
                {openFaqIndex === idx && (
                  <div className="px-3 pb-3 pt-1 text-slate-400 text-xs leading-relaxed border-t border-slate-900/60 animate-in fade-in duration-200">
                    {item.a}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Privacy Policy Modal overlay */}
      {showPrivacyModal && (
        <Modal
          id="privacy-policy-modal"
          onClose={() => setShowPrivacyModal(false)}
          ariaLabel="Polityka Prywatności aplikacji Impuls"
          className="fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/85 backdrop-blur-xs transition-opacity animate-in fade-in duration-250 select-none"
        >
          <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-6 flex flex-col shadow-2xl relative h-[500px] overflow-hidden">

            <button
              onClick={() => setShowPrivacyModal(false)}
              aria-label="Zamknij"
              className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
            >
              ✓
            </button>

            <div className="flex items-center gap-2 mb-4 border-b border-slate-800 pb-2.5">
              <FileText className="w-5 h-5 text-indigo-400" />
              <h3 className="text-base font-bold text-white">Polityka Prywatności aplikacji Impuls</h3>
            </div>

            <div className="flex-1 overflow-y-auto pr-1 text-xs text-slate-300 space-y-3.5 text-justify scrollbar-none font-sans">
              <p className="font-bold text-white">1. Wstęp</p>
              <p>Aplikacja Impuls dba o Twoją prywatność. Niniejszy regulamin określa zasady przetwarzania, gromadzenia i zabezpieczania danych osobowych oraz przemyśleń użytkowników wspierających swój rozwój.</p>
              
              <p className="font-bold text-white">2. Jakie dane gromadzimy?</p>
              <p>Zbieramy dane takie jak: nazwa użytkownika, adres e-mail, wybrane cele SMART, preferencje trudności wyzwań, serie logowań (streak), zgromadzone punkty XP, zdobyte odznaki oraz treści refleksji nad codziennymi wyzwaniami.</p>

              <p className="font-bold text-white">3. Cele przetwarzania danych</p>
              <p>Twoje dane są przetwarzane wyłącznie w celu personalizacji wyzwań generowanych przez nasz system, budowania statystyk postępów, obsługi interaktywnych rankingów liderów oraz bezpiecznego budowania relacji ze znajomymi.</p>

              <p className="font-bold text-white">4. Bezpieczeństwo danych</p>
              <p>Wszystkie dane osobowe i zapisy celów są chronione nowoczesną, zaszyfrowaną bazą danych Google Firestore. Dostęp do poufnych refleksji ma tylko ich bezpośredni autor.</p>

              <p className="font-bold text-white">5. Prawa użytkownika</p>
              <p>Masz pełne prawo do wglądu w swoje zgromadzone informacje, modyfikowania ich, żądania ich usunięcia (zapomnienia) lub eksportu. Skontaktuj się z administratorem w trybie natychmiastowym, aby zrealizować dowolne z praw.</p>

              <p className="font-bold text-white">6. Zmiany polityki</p>
              <p>Zastrzegamy sobie prawo modyfikacji treści polityki. Aktualne wersje będą zawsze widoczne bezpośrednio w aplikacji Impuls.</p>
            </div>

            <div className="pt-4 border-t border-slate-800 mt-4">
              <button
                type="button"
                onClick={() => setShowPrivacyModal(false)}
                className="w-full py-3 rounded-full bg-white hover:bg-slate-100 text-slate-950 font-bold text-center text-xs tracking-wider uppercase cursor-pointer"
              >
                Rozumiem i Akceptuję
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Badge details dialog modal overlay */}
      {selectedBadge && (
        <Modal
          id="badge-modal"
          onClose={() => setSelectedBadge(null)}
          ariaLabel="Szczegóły odznaki"
          className="fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/80 backdrop-blur-xs transition-opacity"
        >
          <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-6 flex flex-col items-center text-center shadow-2xl relative">
            
            <div className={`w-20 h-20 rounded-full bg-gradient-to-b ${getTierColor(selectedBadge.tier)} flex items-center justify-center text-4xl mb-4 border-4 shadow-xl`}>
              {getTierIcon(selectedBadge.tier)}
            </div>

            <span className={`text-[10px] font-bold uppercase tracking-wider px-3 py-1 rounded-full mb-3 bg-slate-950 text-slate-300 border border-slate-850`}>
              Ranga {selectedBadge.tier}
            </span>

            <h3 className="text-xl font-bold mb-1.5 text-white">{selectedBadge.title}</h3>
            <div className="text-xs font-mono font-bold text-indigo-400 mb-4 bg-indigo-500/10 px-3.5 py-1 rounded-full border border-indigo-500/20">
              Nagroda: +{selectedBadge.xpBonus || 100} XP
            </div>
            <p className="text-sm text-slate-400 leading-relaxed mb-6">
              {selectedBadge.description}
            </p>

            <div className="w-full bg-slate-950 rounded-xl p-3 mb-6 border border-slate-850 text-xs text-center">
              {selectedBadge.unlockedAt ? (
                <div className="text-green-400 font-semibold">
                  Odblokowano: {new Date(selectedBadge.unlockedAt).toLocaleDateString()}
                </div>
              ) : (
                <div className="text-indigo-400 font-semibold">Odznaka zablokowana. Wykonuj wyzwania aby ją zdobyć!</div>
              )}
            </div>

            <button
              id="close-badge-modal"
              onClick={() => setSelectedBadge(null)}
              className="w-full py-3.5 rounded-full bg-slate-800 hover:bg-slate-750 font-bold text-center text-xs tracking-wider uppercase cursor-pointer text-white"
            >
              Zamknij
            </button>
          </div>
        </Modal>
      )}

      {/* Cancellation confirmation modal overlay */}
      {showCancelModal && (
        <Modal
          id="cancel-subscription-modal"
          onClose={() => setShowCancelModal(false)}
          ariaLabel="Potwierdzenie anulowania subskrypcji"
          className="fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/85 backdrop-blur-xs transition-opacity animate-in fade-in duration-250 select-none"
        >
          <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-6 flex flex-col shadow-2xl relative">
            <h3 className="text-base font-bold text-white mb-2 text-center text-rose-500">
              Odpuszczasz walkę o marzenia?
            </h3>
            <p className="text-xs text-slate-300 mb-4 text-center leading-relaxed">
              Impuls stara się każdego dnia być coraz lepszy właśnie dla Ciebie! Podziel się powodem anulowania subskrypcji, abyśmy mogli być lepsi!
            </p>
            
            <textarea
              id="cancel-reason-input"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Napisz tutaj swój powód anulowania..."
              rows={4}
              className="w-full p-3 mb-4 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500 font-sans resize-none"
            />
            
            <div className="space-y-2">
              <button
                id="confirm-cancel-sub-btn"
                onClick={() => {
                  onCancelSubscription(cancelReason);
                  setShowCancelModal(false);
                }}
                disabled={!cancelReason.trim()}
                className="w-full py-2.5 rounded-full bg-red-600 hover:bg-red-500 disabled:opacity-50 disabled:hover:bg-red-600 text-white font-bold text-xs tracking-wider uppercase cursor-pointer"
              >
                Prześlij powód i anuluj
              </button>
              
              <button
                id="abort-cancel-sub-btn"
                onClick={() => setShowCancelModal(false)}
                className="w-full py-2.5 rounded-full bg-slate-800 hover:bg-slate-750 text-white font-bold text-xs tracking-wider uppercase cursor-pointer"
              >
                Zatrzymaj subskrypcję VIP 💎
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Sekcja Sesji (Wylogowanie) */}
      <div className="p-5 rounded-[24px] bg-slate-900 border border-slate-800 space-y-3 mt-6 shadow-md">
        <div className="flex items-center gap-2">
          <LogOut className="w-5 h-5 text-red-400" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-100 font-mono">
            Sesja Użytkownika
          </h3>
        </div>
        <p className="text-xs text-slate-400 leading-relaxed">
          Zalogowano jako <strong className="text-slate-200">{user.email || user.name}</strong>. Wylogowanie bezpiecznie zakończy obecną sesję na tym urządzeniu.
        </p>
        <button
          id="profile-main-logout-btn"
          onClick={onLogout}
          className="w-full py-3 rounded-xl bg-red-600/20 hover:bg-red-600/30 border border-red-500/40 text-red-400 hover:text-red-300 font-bold text-xs tracking-wider uppercase cursor-pointer transition-all flex items-center justify-center gap-2"
        >
          <LogOut className="w-4 h-4" />
          <span>Wyloguj się z aplikacji</span>
        </button>
      </div>

      {/* Eksport danych (audit E1 / RODO art. 20 -- prawo do przenoszenia danych) */}
      <div className="p-5 rounded-[24px] bg-slate-900/40 border border-slate-800 space-y-3 mt-6">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-100 font-mono flex items-center gap-1.5">
          <FileText className="w-4 h-4" /> Twoje Dane
        </h3>
        <p className="text-xs text-slate-400 leading-normal">
          Zgodnie z art. 20 RODO masz prawo pobrać kopię swoich danych profilowych w formacie odczytywalnym maszynowo (JSON).
        </p>
        <button
          id="export-data-btn"
          disabled={isExporting}
          onClick={async () => {
            if (!onExportData) return;
            setIsExporting(true);
            try {
              await onExportData();
            } finally {
              setIsExporting(false);
            }
          }}
          className="w-full py-2.5 rounded-xl border border-slate-700 hover:border-slate-500 hover:bg-slate-800/50 text-slate-300 hover:text-white text-xs font-bold text-center cursor-pointer transition-all uppercase disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isExporting ? "Przygotowywanie eksportu..." : "Eksportuj moje dane"}
        </button>
      </div>

      {/* Sekcja Niebezpieczna (Danger Zone) */}
      <div className="p-5 rounded-[24px] bg-red-950/10 border border-red-900/20 space-y-3 mt-6">
        <h3 className="text-xs font-bold uppercase tracking-wider text-red-400 font-mono flex items-center gap-1.5">
          <Trash2 className="w-4 h-4" /> Strefa Niebezpieczeństwa
        </h3>
        <p className="text-xs text-slate-400 leading-normal">
          Usunięcie konta jest czynnością nieodwracalną. Wszystkie Twoje postępy, cele, refleksje oraz odznaki zostaną bezpowrotnie usunięte z bazy danych.
        </p>
        <button
          id="trigger-delete-account-btn"
          onClick={() => {
            setDeleteReason("");
            setDeleteDetails("");
            setDeleteStep(1);
            setShowDeleteModal(true);
          }}
          className="w-full py-2.5 rounded-xl border border-red-500/30 hover:border-red-500 hover:bg-red-500/10 text-red-500 hover:text-red-400 text-xs font-bold text-center cursor-pointer transition-all uppercase"
        >
          Usuń konto
        </button>
      </div>

      {/* Delete Account Modal */}
      {showDeleteModal && (
        <Modal
          id="delete-account-modal"
          // Same guard as the disabled X button below: don't let Escape
          // dismiss this mid-deletion, while the account-deletion request
          // is actually in flight.
          onClose={() => { if (!isDeleting) setShowDeleteModal(false); }}
          ariaLabel="Usuwanie konta"
          className="fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/85 backdrop-blur-xs transition-opacity animate-in fade-in duration-250"
        >
          <div className="w-full max-w-md rounded-[24px] bg-slate-900 border border-slate-800 p-6 flex flex-col shadow-2xl relative max-h-[90vh] overflow-y-auto scrollbar-none font-sans">

            <button
              onClick={() => setShowDeleteModal(false)}
              disabled={isDeleting}
              aria-label="Zamknij"
              className="absolute top-4 right-4 w-8 h-8 rounded-full bg-slate-950 hover:bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer transition-colors"
            >
              ✕
            </button>

            {deleteStep === 1 ? (
              <div className="space-y-4">
                <div className="text-center">
                  <div className="w-12 h-12 bg-red-500/10 text-red-500 rounded-full flex items-center justify-center mx-auto mb-3">
                    <Trash2 className="w-6 h-6" />
                  </div>
                  <h3 className="text-base font-bold text-white mb-2">Czy chcesz usunąć swoje konto?</h3>
                  <p className="text-xs text-slate-400 leading-normal">
                    Przykro nam, że myślisz o odejściu. Podaj nam powód swojej decyzji, abyśmy mogli dopracować aplikację Impuls.
                  </p>
                </div>

                <div className="space-y-3">
                  <div>
                    <label htmlFor="delete-reason-select" className="block text-xs font-semibold text-slate-400 mb-1.5">Wybierz powód z listy:</label>
                    <div className="relative">
                      <select
                        id="delete-reason-select"
                        value={deleteReason}
                        onChange={(e) => setDeleteReason(e.target.value)}
                        className="w-full p-3 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-200 focus:outline-none focus:border-indigo-500 cursor-pointer appearance-none"
                      >
                        <option value="">-- Wybierz powód --</option>
                        <option value="Brak czasu na codzienne wyzwania">Brak czasu na codzienne wyzwania</option>
                        <option value="Aplikacja jest zbyt skomplikowana">Aplikacja jest zbyt skomplikowana</option>
                        <option value="Wyzwania są zbyt trudne / zbyt łatwe">Wyzwania są zbyt trudne / zbyt łatwe</option>
                        <option value="Osiągnąłem już swoje cele rozwojowe">Osiągnąłem już swoje cele rozwojowe</option>
                        <option value="Błędy w działaniu aplikacji">Błędy w działaniu aplikacji</option>
                        <option value="Inny powód">Inny powód</option>
                      </select>
                      <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-4 text-slate-400">
                        <ChevronDown className="w-4 h-4" />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="delete-details-textarea" className="block text-xs font-semibold text-slate-400 mb-1.5">Dodatkowe uwagi (opcjonalnie):</label>
                    <textarea
                      id="delete-details-textarea"
                      value={deleteDetails}
                      onChange={(e) => setDeleteDetails(e.target.value)}
                      placeholder="Co moglibyśmy poprawić?"
                      rows={3}
                      className="w-full p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-indigo-500 resize-none font-sans"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-3">
                  <button
                    onClick={() => setShowDeleteModal(false)}
                    className="py-2.5 rounded-xl border border-slate-800 hover:bg-slate-800 text-slate-300 font-bold text-xs tracking-wider uppercase cursor-pointer text-center"
                  >
                    Anuluj
                  </button>
                  <button
                    id="next-delete-step-btn"
                    onClick={() => setDeleteStep(2)}
                    disabled={!deleteReason}
                    className="py-2.5 rounded-xl bg-indigo-600 text-white font-bold text-xs tracking-wider uppercase cursor-pointer text-center hover:bg-indigo-500 disabled:opacity-40 disabled:hover:bg-indigo-600"
                  >
                    Dalej ➔
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="text-center">
                  <div className="w-12 h-12 bg-amber-500/10 text-amber-500 rounded-full flex items-center justify-center mx-auto mb-3 animate-bounce">
                    <Info className="w-6 h-6" />
                  </div>
                  <h3 className="text-md font-bold text-white mb-2">Czy jesteś pewien na 100%?</h3>
                  <p className="text-xs text-slate-400 mb-4 leading-normal">
                    Zastanów się jeszcze przez chwilę. Oto co tracisz bezpowrotnie w przypadku usunięcia konta:
                  </p>
                </div>

                <div className="bg-slate-950/80 border border-slate-850 rounded-xl p-4 space-y-3.5 text-xs">
                  <div className="flex gap-2.5 items-start">
                    <Trash2 className="w-4.5 h-4.5 text-red-500 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-slate-200">Bezpowrotna utrata osiągnięć</p>
                      <p className="text-slate-400 text-[11px] leading-relaxed">
                        Twój <strong>Poziom {stats.level}</strong>, zgromadzone <strong>{stats.xp} XP</strong> oraz <strong>{stats.badges.filter(b => b.unlockedAt).length} odznak</strong> zostaną trwale wymazane.
                      </p>
                    </div>
                  </div>

                  <div className="flex gap-2.5 items-start">
                    <Zap className="w-4.5 h-4.5 text-indigo-400 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-bold text-slate-200">Reset codziennej serii (Streak)</p>
                      <p className="text-slate-400 text-[11px] leading-relaxed">
                        Twoja seria <strong>{stats.streak} {stats.streak === 1 ? 'dnia' : 'dni/dni'}</strong> konsekwentnej pracy nad sobą natychmiast wygasa.
                      </p>
                    </div>
                  </div>

                  <hr className="border-slate-850" />

                  <p className="font-bold text-white text-[11px] uppercase tracking-wider font-mono">Zalety korzystania z aplikacji Impuls:</p>
                  
                  <div className="space-y-2 text-[11px] text-slate-300 leading-relaxed">
                    <div className="flex gap-2 items-center">
                      <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span><strong>Spersonalizowane wyzwania</strong> każdego dnia dopasowane pod trudność.</span>
                    </div>
                    <div className="flex gap-2 items-center">
                      <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Zintegrowana metoda wyznaczania i monitorowania <strong>celów SMART</strong>.</span>
                    </div>
                    <div className="flex gap-2 items-center">
                      <Check className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span>Elitarne, wspierające się micro-społeczności i <strong>wyzwania ze znajomymi</strong>.</span>
                    </div>
                  </div>
                </div>

                {/* Krok 1: Wymuszenie Re-autentykacji logowania */}
                <div className="bg-red-500/5 border border-red-500/10 rounded-2xl p-4 space-y-2.5">
                  <span className="text-xs font-bold text-red-400 flex items-center gap-1.5 font-sans">
                    <Shield className="w-3.5 h-3.5 text-red-500" /> Potwierdzenie Bezpieczeństwa (RODO)
                  </span>
                  <p className="text-[10px] text-slate-400 leading-normal">
                    Aby uniemożliwić nieautoryzowane usuwanie kont oraz odświeżyć token sesji (wymogi Firebase SDK), podaj swoje aktualne hasło.
                  </p>
                  <p className="text-[10px] text-slate-500 font-mono italic">
                    * Google / Apple Login: Pozostaw hasło puste, po kliknięciu przycisku poniżej zostaniesz poproszony o ponowne zalogowanie przez Google lub Apple.
                  </p>
                  <input
                    id="delete-account-password-input"
                    type="password"
                    placeholder="Wpisz swoje hasło do konta"
                    value={deletePassword}
                    onChange={(e) => setDeletePassword(e.target.value)}
                    className="w-full p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-xs text-white focus:outline-none focus:border-red-500 placeholder-slate-600 transition-colors"
                  />
                </div>

                <div className="space-y-2 pt-2">
                  <button
                    id="abort-delete-account-btn"
                    onClick={() => {
                      setShowDeleteModal(false);
                      setDeletePassword("");
                    }}
                    className="w-full py-3 rounded-xl bg-gradient-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 text-white font-extrabold text-xs tracking-wider uppercase cursor-pointer flex items-center justify-center gap-1.5 shadow-lg shadow-indigo-600/20"
                  >
                    <Heart className="w-3.5 h-3.5 fill-white" /> Zatrzymaj konto i rozwijaj się!
                  </button>
                  
                  <button
                    id="confirm-delete-account-btn"
                    disabled={isDeleting}
                    onClick={async () => {
                      if (onDeleteAccount) {
                        try {
                          setIsDeleting(true);
                          await onDeleteAccount(deleteReason, deleteDetails, deletePassword);
                          setShowDeleteModal(false);
                          setDeletePassword("");
                        } catch (err) {
                          console.error("Account deletion failed:", err);
                        } finally {
                          setIsDeleting(false);
                        }
                      }
                    }}
                    className="w-full py-2.5 rounded-xl border border-red-500/30 hover:border-red-500 hover:text-red-500 hover:bg-red-950/20 text-slate-500 text-[11px] font-bold tracking-wider uppercase cursor-pointer transition-colors text-center disabled:opacity-40"
                  >
                    {isDeleting ? "Trwa usuwanie danych..." : "Usuń konto na zawsze"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </Modal>
      )}
      </div>
      )}

      {/* Footer watermark */}
      <div className="w-full text-center py-8 text-[11px] text-slate-500 font-mono tracking-wide mt-4 border-t border-slate-900/50 flex flex-col items-center justify-center gap-1 select-none animate-fadeIn">
        <span>Made with ❤️ in Poland</span>
      </div>
    </div>
  );
}

export default memo(ProfileView);

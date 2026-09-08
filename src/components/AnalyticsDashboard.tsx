import React, { useState } from "react";
import { 
  Trophy, 
  Flame, 
  Clock, 
  Target, 
  Zap, 
  Sparkles, 
  Brain, 
  TrendingUp, 
  Coffee, 
  UtensilsCrossed, 
  Egg, 
  CheckCircle2, 
  Award,
  Compass,
  Lock
} from "lucide-react";
import {} from "motion/react";
import ActivityHeatmap from "./ActivityHeatmap";
import DailyBalanceWidget, { Task as BalanceTask, TaskCategory as BalanceTaskCategory } from "./DailyBalanceWidget";
import { Challenge, UserStats, Habit } from "../types";
import { getWarsawDayKey } from "../utils/dateUtils";

// TypeScript Interfaces for Analytics Data
export interface HeatmapDay {
  date: Date;
  dateStr: string;
  dayNum: number;
  monthName: string;
  count: number;
  reflections: number;
  tasks: number;
}

export interface FocusStats {
  dailyFocusMinutes: number[]; // Pon-Nie (7 elements)
  totalHours: number;
  totalMinutes: number;
  efficiencyPeak: {
    days: string;
    hours: string;
  };
}

export interface CategoryBreakdown {
  name: string;
  percentage: number;
  completedCount: number;
  colorClass: string;
  textClass: string;
  bgClass: string;
  borderClass: string;
  insight: string;
}

export interface DuelStats {
  winRate: number;
  totalWon: number;
  totalLost: number;
  xpWon: number;
  xpBet: number;
  physicalPrizes: Array<{
    icon: string;
    name: string;
    count: number;
    color: string;
  }>;
}

export interface AnalyticsData {
  impulsScore: number;
  levelStatus: string;
  weeklyTrend: string;
  scoreBreakdown: {
    dailyChallenges: number;
    focusTimer: number;
    smartGoals: number;
    duels: number;
  };
  streak: {
    current: number;
    best: number;
  };
  heatmap: HeatmapDay[];
  focus: FocusStats;
  categories: CategoryBreakdown[];
  duels: DuelStats;
  aiInsight: string;
}

/**
 * audit (independent review, 4th audit round): the whole `command-center-root`
 * tree below used to always mount with the caller's REAL `data` (and the
 * real `stats`/`history`/`habits` props threaded into ActivityHeatmap/
 * DailyBalanceWidget), with only a CSS `filter: blur` toggled on top for a
 * non-premium viewer -- the actual computed analytics were already sitting
 * in the DOM, trivially recoverable via devtools without ever paying.
 * Generic, fixed placeholder numbers (never derived from any real prop) are
 * what a non-premium viewer's DOM now actually contains; the same blur
 * treatment is still applied on top purely for the "there's something rich
 * here" preview aesthetic, which is fine now that there's nothing real
 * underneath it.
 */
const PREVIEW_ANALYTICS_DATA: AnalyticsData = {
  impulsScore: 62,
  levelStatus: "Rozwijający się",
  weeklyTrend: "Stabilny postęp",
  scoreBreakdown: { dailyChallenges: 55, focusTimer: 40, smartGoals: 35, duels: 20 },
  streak: { current: 4, best: 12 },
  heatmap: [],
  focus: {
    dailyFocusMinutes: [20, 35, 15, 40, 25, 10, 30],
    totalHours: 2,
    totalMinutes: 55,
    efficiencyPeak: { days: "Wt, Czw", hours: "9:00-11:00" },
  },
  categories: [],
  duels: { winRate: 50, totalWon: 3, totalLost: 3, xpWon: 300, xpBet: 300, physicalPrizes: [] },
  aiInsight: "Odblokuj Premium, aby zobaczyć spersonalizowaną analizę behawioralną AI opartą na Twoich prawdziwych postępach.",
};

interface AnalyticsDashboardProps {
  data: AnalyticsData | null;
  isLoading?: boolean;
  onOpenNotifications?: (text: string) => void;
  stats?: UserStats;
  history?: Challenge[];
  habits?: Habit[];
  onRefreshAI?: () => Promise<string>;
  isPremium?: boolean;
  onUpgradeToPremium?: () => void;
}

export default function AnalyticsDashboard({ 
  data, 
  isLoading = false, 
  onOpenNotifications,
  stats,
  history = [],
  habits = [],
  onRefreshAI,
  // audit H10: was `= true` -- fail-open. Every real call site passes this
  // explicitly, so this only ever mattered as a landmine for a future caller
  // that forgets to; fail-closed is the safe default for a paid feature gate.
  isPremium = false,
  onUpgradeToPremium
}: AnalyticsDashboardProps) {
  const [selectedHeatmapDay, setSelectedHeatmapDay] = useState<HeatmapDay | null>(null);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  // Helper to categorize habits for the Daily Balance Widget
  const classifyHabitToCategory = (title: string): BalanceTaskCategory => {
    const t = title.toLowerCase();
    if (
      t.includes("medytacja") || 
      t.includes("książ") || 
      t.includes("czyta") || 
      t.includes("nauka") || 
      t.includes("umysł") || 
      t.includes("sen") || 
      t.includes("refleksj") || 
      t.includes("język") || 
      t.includes("angiel") || 
      t.includes("oddech")
    ) {
      return "MIND";
    }
    if (
      t.includes("woda") || 
      t.includes("pici") || 
      t.includes("treni") || 
      t.includes("bieg") || 
      t.includes("siłow") || 
      t.includes("spac") || 
      t.includes("ciał") || 
      t.includes("rozciąg") || 
      t.includes("basen") || 
      t.includes("fitness") || 
      t.includes("jedzen") || 
      t.includes("warzyw")
    ) {
      return "BODY";
    }
    return "WORK";
  };

  const balanceTasks: BalanceTask[] = (habits || []).map((h) => {
    // Warsaw calendar day (audit G4), matching HabitCard.tsx's own check.
    const isCompletedToday = (() => {
      if (!h.lastCompletedAt) return false;
      const lastDate = getWarsawDayKey(new Date(h.lastCompletedAt));
      const today = getWarsawDayKey();
      return lastDate === today;
    })();

    return {
      id: h.id,
      title: h.title,
      category: classifyHabitToCategory(h.title),
      isCompleted: isCompletedToday
    };
  });

  // Helper to render duel prize icons dynamically
  const renderPrizeIcon = (icon: string) => {
    switch (icon) {
      case "☕": return <Coffee className="w-4 h-4" />;
      case "🍕": return <UtensilsCrossed className="w-4 h-4" />;
      case "🍰": return <Egg className="w-4 h-4" />;
      case "🏆": return <Award className="w-4 h-4" />;
      default: return <Sparkles className="w-4 h-4" />;
    }
  };

  // Safe handler to select heatmap day on first data load
  React.useEffect(() => {
    if (data && data.heatmap && data.heatmap.length > 0 && !selectedHeatmapDay) {
      setSelectedHeatmapDay(data.heatmap[data.heatmap.length - 1]);
    }
  }, [data, selectedHeatmapDay]);

  // Loading skeleton state (Premium pulse effect)
  if (isLoading) {
    return (
      <div className="w-full bg-[#FDFBF7] p-4 sm:p-6 space-y-6 animate-pulse select-none pb-32 overflow-x-hidden">
        {/* Header Skeleton */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-stone-200/60 pb-5">
          <div className="space-y-2">
            <div className="h-5 w-40 bg-stone-200 rounded-full" />
            <div className="h-8 w-64 bg-stone-300 rounded-lg" />
            <div className="h-4 w-80 bg-stone-200 rounded-full" />
          </div>
          <div className="flex gap-3">
            <div className="h-14 w-28 bg-stone-200 rounded-2xl" />
            <div className="h-14 w-28 bg-stone-200 rounded-2xl" />
          </div>
        </div>

        {/* Impuls Score Skeleton */}
        <div className="bg-white border border-stone-200/60 rounded-[32px] p-6 shadow-sm grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
          <div className="md:col-span-5 flex flex-col items-center justify-center p-4 border-r border-stone-100">
            <div className="w-28 h-28 bg-stone-200 rounded-full flex items-center justify-center">
              <div className="w-20 h-20 bg-white rounded-full" />
            </div>
            <div className="h-6 w-32 bg-stone-200 rounded-full mt-4" />
            <div className="h-4 w-24 bg-stone-200 rounded-full mt-2" />
          </div>
          <div className="md:col-span-7 space-y-4">
            <div className="h-4 w-48 bg-stone-200 rounded-full" />
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-16 bg-stone-200 rounded-2xl" />
              ))}
            </div>
          </div>
        </div>

        {/* Heatmap Skeleton */}
        <div className="bg-white border border-stone-200/60 rounded-[32px] p-6 shadow-sm space-y-4">
          <div className="h-6 w-40 bg-stone-200 rounded-full" />
          <div className="grid grid-cols-10 gap-2">
            {Array.from({ length: 40 }).map((_, idx) => (
              <div key={idx} className="h-6 bg-stone-200 rounded-md" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Check if user is completely new or has no data
  const isNewUser = !data || data.impulsScore === 0;

  // Render New User Empty State
  if (isNewUser) {
    return (
      <div className="w-full bg-[#FDFBF7] p-4 sm:p-6 space-y-6 pb-32 overflow-x-hidden min-h-[90vh] flex flex-col justify-center">
        {/* Encouraging Hero Welcome */}
        <div className="max-w-md mx-auto text-center space-y-6">
          <div className="relative w-24 h-24 mx-auto bg-emerald-50 rounded-full flex items-center justify-center border-2 border-emerald-900/10 shadow-sm animate-bounce">
            <Compass className="w-12 h-12 text-emerald-800" />
            <Sparkles className="absolute -top-1 -right-1 w-6 h-6 text-amber-500 animate-pulse" />
          </div>

          <div className="space-y-2">
            <h1 className="text-2xl sm:text-3xl font-black text-emerald-950 tracking-tight">
              Twoje Centrum Rozwoju
            </h1>
            <p className="text-sm text-stone-500 leading-relaxed">
              Witaj w panelu analitycznym aplikacji <strong className="text-emerald-900 font-bold">Impuls</strong>. Wygląda na to, że to Twój pierwszy dzień — to doskonały moment na rozpoczęcie!
            </p>
          </div>

          {/* Quick Start Action Card */}
          <div className="bg-white border border-stone-200/60 rounded-3xl p-5 text-left shadow-sm space-y-4">
            <h3 className="text-xs font-bold text-emerald-800 uppercase tracking-widest font-mono">
              Oto jak aktywować analizę AI:
            </h3>

            <div className="space-y-3">
              <div className="flex gap-3">
                <div className="w-6 h-6 rounded-lg bg-emerald-50 text-emerald-800 flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                  1
                </div>
                <div>
                  <p className="text-xs font-bold text-stone-800">Zrealizuj Dzisiejsze Wyzwanie</p>
                  <p className="text-[11px] text-stone-500">Przejdź do głównej listy wyzwań i zaznacz ukończenie pierwszego nawyku.</p>
                </div>
              </div>

              <div className="flex gap-3 border-t border-stone-100 pt-3">
                <div className="w-6 h-6 rounded-lg bg-emerald-50 text-emerald-800 flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                  2
                </div>
                <div>
                  <p className="text-xs font-bold text-stone-800">Uruchom Timer Skupienia</p>
                  <p className="text-[11px] text-stone-500">Użyj wbudowanego zegara Pomodoro na 25 minut głębokiej sesji merytorycznej.</p>
                </div>
              </div>

              <div className="flex gap-3 border-t border-stone-100 pt-3">
                <div className="w-6 h-6 rounded-lg bg-emerald-50 text-emerald-800 flex items-center justify-center font-bold text-xs shrink-0 mt-0.5">
                  3
                </div>
                <div>
                  <p className="text-xs font-bold text-stone-800">Zapisz Refleksję Codzienną</p>
                  <p className="text-[11px] text-stone-500">Napisz kilka słów o swoich postępach w sekcji podsumowania dnia.</p>
                </div>
              </div>
            </div>
          </div>

          <p className="text-[10px] text-stone-400">
            * Po wykonaniu któregokolwiek kroku, silnik analityczny automatycznie ułoży Twój Indeks Impulsu, bilans tygodniowy oraz precyzyjne rekomendacje behawioralne AI.
          </p>
        </div>
      </div>
    );
  }

  // Non-premium viewers get fabricated placeholder numbers, never the real
  // computed `data` -- see PREVIEW_ANALYTICS_DATA's comment above.
  const displayData: AnalyticsData = isPremium ? data : PREVIEW_ANALYTICS_DATA;

  // Radial Progress Ring Constants for mobile-first scaling (w-28 h-28 representation)
  const rCircle = 35;
  const strokeWidth = 7;
  const circumference = rCircle * 2 * Math.PI;
  const strokeDashoffset = circumference - (displayData.impulsScore / 100) * circumference;

  return (
    <div className="relative w-full overflow-hidden">
      <div id="command-center-root" className={`w-full bg-[#FDFBF7] p-4 sm:p-6 pb-32 space-y-6 text-stone-800 font-sans overflow-x-hidden ${!isPremium ? "blur-md pointer-events-none select-none" : ""}`}>
      
      {/* HEADER SECTION */}
      <div id="analytics-header" className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-stone-200/80 pb-5 pr-12 sm:pr-0">
        <div className="space-y-1">
          <span className="inline-block max-w-full text-[10px] font-bold text-emerald-800 tracking-widest uppercase font-mono bg-emerald-50 px-3 py-1 rounded-full border border-emerald-950/5">
            🌟 Centrum Rozwoju
          </span>
          <h1 className="text-xl sm:text-2xl md:text-3xl font-black text-emerald-950 tracking-tight leading-tight">
            Analityka Twojego Impulsu
          </h1>
          <p className="text-xs text-stone-500 leading-normal">
            Głębokie statystyki, bilans wyzwań oraz inteligencja systemowa Impuls.
          </p>
        </div>

        {/* Dynamic Streak Badges */}
        <div className="flex gap-2.5 self-start sm:self-auto w-full sm:w-auto">
          <div className="flex-1 sm:flex-initial bg-white border border-stone-200/60 rounded-2xl px-3.5 py-2 shadow-xs flex items-center justify-center sm:justify-start gap-2.5">
            <Flame className="w-4 h-4 text-orange-500 fill-orange-50 shrink-0" />
            <div className="text-left">
              <p className="text-[9px] font-bold text-stone-400 uppercase tracking-wider font-mono">Seria</p>
              <p className="text-xs sm:text-sm font-black text-emerald-950 font-mono">{(displayData.streak?.current || 0)} dni</p>
            </div>
          </div>
          <div className="flex-1 sm:flex-initial bg-white border border-stone-200/60 rounded-2xl px-3.5 py-2 shadow-xs flex items-center justify-center sm:justify-start gap-2.5">
            <Trophy className="w-4 h-4 text-amber-500 fill-amber-50 shrink-0" />
            <div className="text-left">
              <p className="text-[9px] font-bold text-stone-400 uppercase tracking-wider font-mono">Rekord</p>
              <p className="text-xs sm:text-sm font-black text-emerald-950 font-mono">{(displayData.streak?.best || 0)} dni</p>
            </div>
          </div>
        </div>
      </div>

      {/* SECTION A: IMPULS SCORE CARD */}
      <div id="impuls-score-card" className="bg-white border border-stone-200/60 rounded-3xl p-4 sm:p-6 shadow-sm grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
        
        {/* Left column: Score radial ring (Optimized size for small viewports) */}
        <div className="md:col-span-5 flex flex-col sm:flex-row md:flex-col items-center justify-center gap-4 text-center sm:text-left md:text-center p-2 sm:border-r border-stone-100 md:border-r">
          <div className="relative w-28 h-28 flex items-center justify-center shrink-0">
            <svg className="w-full h-full transform -rotate-90">
              <circle
                stroke="#F1EFE9"
                fill="transparent"
                strokeWidth={strokeWidth}
                r={rCircle}
                cx={56}
                cy={56}
              />
              <circle
                stroke="#047857" // emerald-700
                fill="transparent"
                strokeWidth={strokeWidth}
                strokeDasharray={`${circumference} ${circumference}`}
                style={{ strokeDashoffset }}
                strokeLinecap="round"
                r={rCircle}
                cx={56}
                cy={56}
                className="transition-all duration-1000 ease-out"
              />
            </svg>
            <div className="absolute flex flex-col items-center justify-center">
              <span className="text-2xl font-black text-emerald-950 font-mono">{displayData.impulsScore}</span>
              <span className="text-[9px] font-extrabold text-stone-400 tracking-wider uppercase font-mono">Indeks</span>
            </div>
          </div>

          <div className="space-y-1">
            <h3 className="text-base font-extrabold text-emerald-950">{displayData.levelStatus}</h3>
            <p className="text-xs font-bold text-emerald-700 flex items-center gap-1 justify-center sm:justify-start md:justify-center">
              <TrendingUp className="w-3.5 h-3.5 shrink-0" />
              <span>{displayData.weeklyTrend}</span>
            </p>
          </div>
        </div>

        {/* Right column: Components breakdown progress indicators */}
        <div className="md:col-span-7 space-y-3">
          <div>
            <h4 className="text-[10px] font-bold text-stone-400 uppercase tracking-widest font-mono mb-2.5">
              Składniki Twojego Indeksu Rozwoju:
            </h4>
            <div className="grid grid-cols-1 min-[480px]:grid-cols-2 gap-2.5">
              {[
                { label: "Wyzwania Dnia", val: displayData.scoreBreakdown?.dailyChallenges || 0, desc: "Systematyczność realizacji", icon: <CheckCircle2 className="w-4 h-4 text-emerald-700" /> },
                { label: "Refleksje Codzienne", val: displayData.scoreBreakdown?.focusTimer || 0, desc: "Uważność i synteza", icon: <Brain className="w-4 h-4 text-emerald-700" /> },
                { label: "Cele SMART", val: displayData.scoreBreakdown?.smartGoals || 0, desc: "Długoterminowe kamienie", icon: <Target className="w-4 h-4 text-emerald-700" /> },
                { label: "Pojedynki 1v1", val: displayData.scoreBreakdown?.duels || 0, desc: "Rywalizacja bezpośrednia", icon: <Zap className="w-4 h-4 text-emerald-700" /> },
              ].map((item, idx) => (
                <div key={idx} className="bg-[#FAF8F3] border border-stone-200/50 p-3 rounded-2xl flex items-start gap-2.5">
                  <div className="w-7 h-7 rounded-lg bg-emerald-50 flex items-center justify-center shrink-0 mt-0.5">
                    {item.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex justify-between items-baseline gap-1 mb-1">
                      <p className="text-xs font-bold text-emerald-950 leading-tight">{item.label}</p>
                      <span className="text-xs font-extrabold text-emerald-800 font-mono shrink-0">{item.val}%</span>
                    </div>
                    <div className="w-full h-1.5 bg-stone-200/80 rounded-full overflow-hidden">
                      <div 
                        className="h-full bg-emerald-700 rounded-full" 
                        style={{ width: `${item.val}%` }}
                      />
                    </div>
                    <p className="text-[10px] text-stone-500 mt-1 leading-tight">{item.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* SECTION B: KALENDARZ KONSEKWENCJI (REAL HEATMAP) */}
      <ActivityHeatmap history={isPremium ? history : []} stats={isPremium ? stats : undefined} locked={!isPremium} />

      {/* TWO-COLUMN LOWER DASHBOARD GRID */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        
        {/* SECTION C: FOCUS ANALYTICS */}
        <div id="deep-work-analytics" className="bg-white border border-stone-200/60 rounded-3xl p-5 sm:p-6 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-stone-100 pb-3">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-800 shrink-0">
                <Clock className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-black text-emerald-950 uppercase tracking-wider font-mono">Analiza Skupienia</h3>
                <p className="text-[11px] text-stone-500">Szacowany czas pracy w głębokim skupieniu w tym tygodniu</p>
              </div>
            </div>
            <div className="text-right shrink-0">
              <p className="text-[9px] font-bold text-stone-400 uppercase tracking-wider font-mono">Suma w tygodniu</p>
              <p className="text-xs sm:text-sm font-black text-emerald-950 font-mono">{(displayData.focus?.totalHours || 0)}h {(displayData.focus?.totalMinutes || 0)}m</p>
            </div>
          </div>

          {/* Bar Chart representing focus minutes (Pon-Nie) */}
          <div className="space-y-4">
            <div className="h-40 flex items-end justify-between px-2 pt-4 relative">
              <div className="absolute inset-x-0 top-4 border-t border-stone-100/60 pointer-events-none" />
              <div className="absolute inset-x-0 top-1/2 border-t border-stone-100/60 pointer-events-none" />
              <div className="absolute inset-x-0 bottom-0 border-b border-stone-200 pointer-events-none" />

              {(displayData.focus?.dailyFocusMinutes || [0, 0, 0, 0, 0, 0, 0]).map((mins, idx) => {
                const daysAbbr = ["Pon", "Wt", "Śr", "Czw", "Pt", "Sob", "Nie"];
                const maxVal = Math.max(...(displayData.focus?.dailyFocusMinutes || [1]));
                const heightPercent = maxVal > 0 ? (mins / maxVal) * 85 : 5;

                return (
                  <div key={idx} className="flex flex-col items-center flex-1 group z-10">
                    <span className="text-[9px] font-extrabold text-emerald-800 opacity-0 group-hover:opacity-100 transition-opacity duration-200 mb-1 font-mono">
                      {mins}m
                    </span>
                    <div 
                      className="w-5 sm:w-7 bg-gradient-to-t from-emerald-800 to-emerald-600 rounded-t-lg transition-all duration-300 shadow-sm"
                      style={{ height: `${Math.max(5, heightPercent)}%` }}
                    />
                    <span className="text-[10px] text-stone-400 font-mono mt-1.5">{daysAbbr[idx]}</span>
                  </div>
                );
              })}
            </div>

            {/* Peak Efficiency Insight Box */}
            <div className="bg-[#FAF8F3] border border-stone-200/40 rounded-2xl p-4 flex items-start gap-3">
              <div className="w-8 h-8 rounded-xl bg-amber-50 flex items-center justify-center text-amber-600 shrink-0 mt-0.5">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="space-y-1">
                <p className="text-[10px] font-bold text-stone-400 uppercase tracking-wider font-mono">Szczyt Efektywności</p>
                <p className="text-xs font-black text-emerald-950">
                  {displayData.focus?.efficiencyPeak?.days}, {displayData.focus?.efficiencyPeak?.hours}
                </p>
                <p className="text-[11px] text-stone-500 leading-normal">
                  To Twoje optymalne okno odporności na dystrakcje. Blokuj te godziny na najtrudniejsze zadania koncepcyjne.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* SECTION D: DEVELOPMENT BALANCE / PILLARS */}
        <DailyBalanceWidget tasks={isPremium ? balanceTasks : []} stats={isPremium ? stats : undefined} />
      </div>

      {/* SECTION E: 1v1 DUEL STATISTICS */}
      <div id="duels-analytics-section" className="bg-white border border-stone-200/60 rounded-3xl p-5 sm:p-6 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-stone-100 pb-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-emerald-50 flex items-center justify-center text-emerald-800 shrink-0">
              <Zap className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-black text-emerald-950 uppercase tracking-wider font-mono">Pojedynki 1v1</h3>
              <p className="text-[11px] text-stone-500">Analiza zakładów i bilans bezpośredniej rywalizacji</p>
            </div>
          </div>
          <div className="bg-emerald-50 text-emerald-800 font-mono text-xs font-extrabold px-3 py-1 rounded-full border border-emerald-950/5 self-start sm:self-auto shrink-0">
            ⚔️ Win Rate: {(displayData.duels?.winRate || 0)}%
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
          {/* Win / Loss Breakdown */}
          <div className="md:col-span-5 bg-[#FAF8F3] border border-stone-200/40 p-4 rounded-2xl space-y-3.5 flex flex-col justify-center">
            <h4 className="text-[10px] font-bold text-stone-400 uppercase tracking-wider font-mono text-center">Bilans Rozgrywek</h4>
            <div className="flex justify-around items-center">
              <div className="text-center">
                <span className="text-2xl font-black text-emerald-700 font-mono">{(displayData.duels?.totalWon || 0)}</span>
                <p className="text-[9px] text-stone-400 font-semibold uppercase mt-0.5">Wygrane</p>
              </div>
              <div className="h-8 w-px bg-stone-200" />
              <div className="text-center">
                <span className="text-2xl font-black text-stone-400 font-mono">{(displayData.duels?.totalLost || 0)}</span>
                <p className="text-[9px] text-stone-400 font-semibold uppercase mt-0.5">Przegrane</p>
              </div>
            </div>
            
            {/* XP Stakes Ledger */}
            <div className="border-t border-stone-200/60 pt-3 space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-stone-500 text-[11px]">Zdobyte XP z wygranych:</span>
                <span className="font-bold text-emerald-800 font-mono">+{displayData.duels?.xpWon || 0} XP</span>
              </div>
              <div className="flex justify-between">
                <span className="text-stone-500 text-[11px]">Postawione XP w pulach:</span>
                <span className="font-bold text-stone-500 font-mono">-{displayData.duels?.xpBet || 0} XP</span>
              </div>
              <div className="flex justify-between border-t border-dashed border-stone-200 pt-1.5">
                <span className="font-semibold text-stone-600 text-[11px]">Zysk netto:</span>
                <span className="font-black text-emerald-700 font-mono">+{Math.max(0, (displayData.duels?.xpWon || 0) - (displayData.duels?.xpBet || 0))} XP</span>
              </div>
            </div>
          </div>

          {/* Physical stakes lists */}
          <div className="md:col-span-7 bg-[#FAF8F3] border border-stone-200/40 p-4 rounded-2xl space-y-3">
            <h4 className="text-[10px] font-bold text-stone-400 uppercase tracking-wider font-mono">Odebrane Stawki Honorowe</h4>
            
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(displayData.duels?.physicalPrizes || []).map((prize, idx) => (
                <div key={idx} className="bg-white border border-stone-200/20 rounded-xl p-2.5 flex flex-col items-center justify-center text-center shadow-sm space-y-1">
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center ${prize.color || "bg-stone-100"}`}>
                    {renderPrizeIcon(prize.icon)}
                  </div>
                  <span className="text-[10px] font-black text-emerald-950 leading-tight truncate w-full">{prize.name}</span>
                  <span className="text-[9px] font-extrabold text-emerald-700 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-full font-mono">
                    x{prize.count || 0}
                  </span>
                </div>
              ))}
            </div>

            <p className="text-[9px] text-stone-400 leading-relaxed pt-1.5 border-t border-dashed border-stone-200">
              * Stawki fizyczne i wyzwania ruchowe są deklarowane honorowo i zatwierdzane wspólnie przez obu uczestników po pojedynku.
            </p>
          </div>
        </div>
      </div>

      {/* SECTION F: WEEKLY AI REPORT & INSIGHTS */}
      <div id="ai-insights-report" className="relative overflow-hidden bg-slate-950 border border-slate-800 rounded-[28px] sm:rounded-[32px] p-5 sm:p-6 shadow-xl space-y-4">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top_right,rgba(16,185,129,0.08),transparent_50%)] pointer-events-none" />
        
        <div className="flex items-center gap-3 relative z-10">
          <div className="w-10 h-10 rounded-2xl bg-emerald-500/10 flex items-center justify-center text-emerald-400 shrink-0">
            <Brain className="w-5.5 h-5.5 text-emerald-400" />
          </div>
          <div>
            <span className="text-[9px] font-bold text-emerald-400 uppercase tracking-widest font-mono">Raport Behawioralny AI</span>
            <h3 className="text-base font-black leading-tight text-white">Rekomendacje & Wskazówki</h3>
          </div>
        </div>

        <p className="text-sm text-slate-200 leading-relaxed relative z-10 font-sans">
          "{displayData.aiInsight}"
        </p>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3.5 border-t border-slate-800 relative z-10">
          <div className="flex items-center gap-1.5 text-[10px] text-slate-400 font-medium">
            <Sparkles className="w-3.5 h-3.5 text-emerald-400 animate-pulse" />
            <span>Postępy i wzorce behawioralne zaktualizowane</span>
          </div>
          <button 
            type="button"
            disabled={isRefreshing || !onRefreshAI}
            onClick={async () => {
              if (!onRefreshAI) return;
              setIsRefreshing(true);
              try {
                if (onOpenNotifications) {
                  onOpenNotifications("🤖 Uruchamiam zaawansowaną analizę Twoich postępów...");
                }
                await onRefreshAI();
                if (onOpenNotifications) {
                  onOpenNotifications("✨ Analiza AI została odświeżona pomyślnie!");
                }
              } catch (err: any) {
                console.error("Refresh AI insight error inside dashboard:", err);
                if (onOpenNotifications) {
                  onOpenNotifications(`⚠️ Błąd: ${err.message || "Nie udało się odświeżyć analizy."}`);
                }
              } finally {
                setIsRefreshing(false);
              }
            }}
            className="text-[10px] font-bold uppercase bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 text-white disabled:text-slate-500 px-4 py-2.5 rounded-xl cursor-pointer disabled:cursor-not-allowed transition-all active:scale-95 shadow-lg shadow-emerald-950/20 flex items-center gap-2"
          >
            {isRefreshing ? (
              <>
                <svg className="animate-spin -ml-1 mr-1 h-3 w-3 text-white" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                Trwa analiza...
              </>
            ) : (
              "Odśwież analizę AI"
            )}
          </button>
        </div>
      </div>

      </div>

      {!isPremium && (
        <div className="absolute inset-0 z-10 flex flex-col items-center justify-center bg-stone-100/40 backdrop-blur-[1px] p-6 text-center">
          <div className="bg-white/95 border border-stone-200 shadow-2xl rounded-3xl p-8 max-w-sm flex flex-col items-center gap-4 animate-in fade-in zoom-in-95 duration-300">
            <div className="p-4 bg-amber-50 rounded-full text-amber-600 border border-amber-100">
              <Lock className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-extrabold text-stone-950">Odblokuj pełne statystyki</h3>
            <p className="text-xs text-stone-600 leading-relaxed font-normal">
              Zyskaj pełny dostęp do Centrum Rozwoju, szczegółowej analizy Twojego Impulsu, bilansu wyzwań oraz inteligencji systemowej Impuls Premium.
            </p>
            <button 
              onClick={onUpgradeToPremium}
              className="w-full py-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl font-bold text-sm shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2 cursor-pointer pointer-events-auto"
            >
              Odblokuj Premium
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

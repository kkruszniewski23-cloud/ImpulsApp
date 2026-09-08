import React, { useState, useEffect } from "react";
import { collection, query, where, getDocs, limit } from "firebase/firestore";
import { auth, db } from "../firebase";
import { Challenge, UserStats } from "../types";
import { getWarsawDayKey, warsawDayKeyToLocalDate, toWarsawDateKey } from "../utils/dateUtils";
import { Calendar, Sparkles, Check, Info } from "lucide-react";
import {} from "motion/react";

interface ActivityHeatmapProps {
  history?: Challenge[];
  stats?: UserStats;
  // audit (independent review, 5th audit round): AnalyticsDashboard gates
  // this component for non-premium viewers by passing empty history/stats
  // props -- but this component has always independently fetched the
  // caller's own real reflections/daily_tasks straight from Firestore via
  // auth.currentUser, entirely regardless of those props. That fetch (and
  // the real activity it renders into the grid, tooltips, and aria-labels)
  // bypassed the premium gate completely -- a non-premium viewer's real
  // heatmap was only ever hidden by AnalyticsDashboard's CSS blur on top,
  // recoverable via devtools like every other leak this round fixed. This
  // flag makes the component itself skip that fetch, not just rely on a
  // parent emptying two unrelated props.
  locked?: boolean;
}

interface CompletedDayInfo {
  date: Date;
  dateStr: string; // toDateString()
  formattedDate: string; // e.g., "22 lipca"
  isCompleted: boolean;
  isGolden: boolean;
  xpEarned: number;
  challengeTitle?: string;
  category?: string;
}

export default function ActivityHeatmap({ history = [], stats: _stats, locked = false }: ActivityHeatmapProps) {
  const [daysCount, setDaysCount] = useState<30 | 60>(60);
  const [activityData, setActivityData] = useState<Map<string, CompletedDayInfo>>(new Map());
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [activeTooltip, setActiveTooltip] = useState<string | null>(() => toWarsawDateKey(new Date()));

  // Generate calendar dates up to today, on the Europe/Warsaw calendar --
  // not the device's own "today"/"N days ago", which used to disagree with
  // every other day-based feature in the app (streaks, badges) right around
  // Warsaw midnight on a device set to a different timezone.
  const generateDates = (count: number): Date[] => {
    const dates: Date[] = [];
    const todayWarsawKey = getWarsawDayKey(new Date());
    const todayWarsawMidnightUtc = new Date(`${todayWarsawKey}T00:00:00Z`);
    for (let i = count - 1; i >= 0; i--) {
      const dayKey = new Date(todayWarsawMidnightUtc.getTime() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      dates.push(warsawDayKeyToLocalDate(dayKey));
    }
    return dates;
  };

  useEffect(() => {
    async function fetchHistoricalData() {
      setIsLoading(true);
      const dataMap = new Map<string, CompletedDayInfo>();

      // Initialize all dates in the range as uncompleted
      const datesRange = generateDates(daysCount);
      const polishMonths = [
        "stycznia", "lutego", "marca", "kwietnia", "maja", "czerwca",
        "lipca", "sierpnia", "września", "października", "listopada", "grudnia"
      ];

      datesRange.forEach(date => {
        const key = date.toDateString();
        const dayNum = date.getDate();
        const monthStr = polishMonths[date.getMonth()];
        dataMap.set(key, {
          date,
          dateStr: key,
          formattedDate: `${dayNum} ${monthStr}`,
          isCompleted: false,
          isGolden: false,
          xpEarned: 0
        });
      });

      // 1. Merge local history first (immediate fallback) -- skipped
      // entirely when locked, regardless of what the caller passed in
      // `history` (defense in depth, see the `locked` prop's comment above).
      if (!locked && history && history.length > 0) {
        history.forEach(ch => {
          if (ch.completed && ch.completedAt) {
            try {
              const key = toWarsawDateKey(ch.completedAt);
              if (dataMap.has(key)) {
                const existing = dataMap.get(key)!;
                const isGolden = !!ch.isGolden || ch.xpMultiplier === 3 || ch.xp >= 150;
                const xpMultiplier = ch.xpMultiplier || 1;
                const xp = (ch.xp || 50) * xpMultiplier;

                // Keep the one with higher XP if multiple completions exist on the same day
                if (!existing.isCompleted || xp > existing.xpEarned) {
                  dataMap.set(key, {
                    ...existing,
                    isCompleted: true,
                    isGolden,
                    xpEarned: xp,
                    challengeTitle: ch.title,
                    category: ch.category
                  });
                }
              }
            } catch (e) {
              console.error("Error parsing local challenge history date:", e);
            }
          }
        });
      }

      // 2. Fetch from Firestore if user is authenticated -- the actual gate
      // for the AnalyticsDashboard premium paywall (see the `locked` prop's
      // comment above): never even requested when locked, not just hidden
      // after the fact.
      if (!locked && auth.currentUser) {
        const uid = auth.currentUser.uid;

        try {
          // A. Fetch completed reflections
          const reflectionsRef = collection(db, "reflections");
          const qReflections = query(reflectionsRef, where("userId", "==", uid), limit(500));
          const snapReflections = await getDocs(qReflections);

          snapReflections.forEach(doc => {
            const data = doc.data();
            if (data.createdAt) {
              try {
                const key = toWarsawDateKey(data.createdAt);
                if (dataMap.has(key)) {
                  const existing = dataMap.get(key)!;
                  if (!existing.isCompleted) {
                    dataMap.set(key, {
                      ...existing,
                      isCompleted: true,
                      challengeTitle: data.challengeTitle || "Refleksja codzienna",
                      xpEarned: existing.xpEarned || 50 // default fallback
                    });
                  }
                }
              } catch (e) {
                console.error("Error parsing reflection date:", e);
              }
            }
          });

          // B. Fetch daily tasks completions
          const tasksRef = collection(db, "daily_tasks");
          const qTasks = query(tasksRef, where("user_id", "==", uid), where("is_completed", "==", true), limit(500));
          const snapTasks = await getDocs(qTasks);

          snapTasks.forEach(doc => {
            const data = doc.data();
            if (data.date) {
              try {
                // Task dates are saved as plain "YYYY-MM-DD". new Date() on a
                // date-only string parses it as UTC midnight per spec, which
                // toDateString() below then renders back in the local zone --
                // for any zone behind UTC that's the previous day, coloring
                // the wrong heatmap square (audit G10). Splitting into
                // numeric y/m/d and using the local-time Date constructor
                // avoids that UTC round-trip entirely.
                const [y, m, d] = data.date.split("-").map(Number);
                const compDate = new Date(y, m - 1, d);
                const key = compDate.toDateString();
                if (dataMap.has(key)) {
                  const existing = dataMap.get(key)!;
                  dataMap.set(key, {
                    ...existing,
                    isCompleted: true,
                    challengeTitle: data.task_description || existing.challengeTitle || "Zadanie codzienne",
                    xpEarned: existing.xpEarned || 50
                  });
                }
              } catch (e) {
                console.error("Error parsing daily task date:", e);
              }
            }
          });

        } catch (error) {
          console.warn("Firestore historical fetch failed or was blocked by empty state (expected for guest sessions):", error);
        }
      }

      setActivityData(dataMap);
      setIsLoading(false);
    }

    fetchHistoricalData();
  }, [daysCount, history, locked]);

  // Calculations for stats
  const totalDays = daysCount;
  const daysArray = generateDates(daysCount);
  
  let completedDaysCount = 0;
  let goldenDaysCount = 0;
  let totalXPEarned = 0;

  daysArray.forEach(d => {
    const info = activityData.get(d.toDateString());
    if (info?.isCompleted) {
      completedDaysCount++;
      totalXPEarned += info.xpEarned;
      if (info.isGolden) {
        goldenDaysCount++;
      }
    }
  });

  const consistencyRate = Math.round((completedDaysCount / totalDays) * 100) || 0;

  // Helper to align dates with actual European weekdays (0 = Monday, ..., 6 = Sunday)
  const getEuropeanWeekday = (date: Date): number => {
    const day = date.getDay();
    return day === 0 ? 6 : day - 1;
  };

  // Build grid cells with leading spacers so weekdays align perfectly
  const firstDate = daysArray[0];
  const paddingCount = firstDate ? getEuropeanWeekday(firstDate) : 0;
  const gridCells: { isEmpty: boolean; date?: Date }[] = [];

  for (let i = 0; i < paddingCount; i++) {
    gridCells.push({ isEmpty: true });
  }
  daysArray.forEach(date => {
    gridCells.push({ isEmpty: false, date });
  });

  // Helper to determine the month headers positioned above columns
  const getMonthHeaders = () => {
    const headers: { label: string; colIndex: number }[] = [];
    let lastMonth = -1;
    gridCells.forEach((cell, index) => {
      if (!cell.isEmpty && cell.date) {
        const month = cell.date.getMonth();
        if (month !== lastMonth) {
          const polishShortMonths = [
            "Sty", "Lut", "Mar", "Kwi", "Maj", "Cze", "Lip", "Sie", "Wrz", "Paź", "Lis", "Gru"
          ];
          const colIndex = Math.floor(index / 7);
          headers.push({ label: polishShortMonths[month], colIndex });
          lastMonth = month;
        }
      }
    });
    return headers;
  };

  return (
    <div className="p-4 sm:p-6 rounded-[28px] bg-slate-900 border border-slate-800 shadow-xl mb-6 text-slate-100 overflow-hidden shrink-0">
      {/* Header and Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 text-indigo-400">
            <Calendar className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-base font-extrabold text-white tracking-tight flex items-center gap-2">
              Kalendarz Konsekwencji
            </h4>
            <p className="text-xs text-slate-400 mt-0.5">Analiza Twojej długoterminowej dyscypliny</p>
          </div>
        </div>

        {/* Day Selectors */}
        <div className="flex bg-slate-950 p-1 rounded-xl border border-slate-800 self-start sm:self-center">
          <button
            type="button"
            onClick={() => setDaysCount(30)}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              daysCount === 30
                ? "bg-indigo-600 text-white shadow-sm font-black"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Ostatnie 30 dni
          </button>
          <button
            type="button"
            onClick={() => setDaysCount(60)}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              daysCount === 60
                ? "bg-indigo-600 text-white shadow-sm font-black"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Ostatnie 60 dni
          </button>
        </div>
      </div>

      {/* Stats Breakdown Row (Bento Grid Style) */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3.5 mb-6">
        <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-850 flex flex-col justify-between">
          <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Ukończone Dni</span>
          <div className="flex items-baseline gap-1 mt-2">
            <span className="text-xl font-black text-white">{completedDaysCount}</span>
            <span className="text-[10px] text-slate-500">/ {daysCount} dni</span>
          </div>
        </div>

        <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-850 flex flex-col justify-between">
          <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Wskaźnik Spójności</span>
          <div className="flex items-baseline gap-1 mt-2">
            <span className="text-xl font-black text-emerald-400">{consistencyRate}%</span>
            <span className="text-[10px] text-slate-500">celów</span>
          </div>
        </div>

        <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-850 flex flex-col justify-between">
          <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Złote Wyzwania 🌟</span>
          <div className="flex items-baseline gap-1 mt-2">
            <span className="text-xl font-black text-amber-400">{goldenDaysCount}</span>
            <span className="text-[10px] text-slate-500">dni x3 XP</span>
          </div>
        </div>

        <div className="bg-slate-950/40 p-4 rounded-2xl border border-slate-850 flex flex-col justify-between">
          <span className="text-[10px] uppercase font-bold tracking-wider text-slate-400 font-mono">Zdobyte Doświadczenie</span>
          <div className="flex items-baseline gap-1 mt-2">
            <span className="text-xl font-black text-indigo-400">+{totalXPEarned}</span>
            <span className="text-[10px] text-slate-500">XP</span>
          </div>
        </div>
      </div>

      {/* Heatmap Grid Wrapper */}
      {isLoading ? (
        <div className="flex flex-col items-center justify-center py-10">
          <div className="w-8 h-8 border-4 border-indigo-500/20 border-t-indigo-500 rounded-full animate-spin" />
          <span className="text-xs text-slate-400 font-semibold tracking-wide uppercase mt-3">Wczytywanie statystyk...</span>
        </div>
      ) : (
        <div className="relative bg-slate-950/85 p-4 rounded-2xl border border-slate-850/60 overflow-hidden">
          
          {/* Scrollable Container Wrapper with touch pan styling */}
          <div className="overflow-x-auto pb-3 scrollbar-none touch-pan-x">
            <div className="min-w-max pr-2">
              
              {/* Legend Month Headers */}
              <div className="flex text-[9px] font-mono text-slate-500 font-bold h-4 mb-2 ml-[34px] relative select-none">
                {getMonthHeaders().map((header, idx) => {
                  return (
                    <span
                      key={idx}
                      className="absolute transition-all duration-300"
                      style={{ left: `${header.colIndex * 24}px` }} // 24px is box (18px) + gap (6px)
                    >
                      {header.label}
                    </span>
                  );
                })}
              </div>

              <div className="flex items-start gap-2">
                {/* Weekday indicator on left */}
                <div 
                  className="grid gap-1.5 text-[8px] font-mono font-bold text-slate-500 pt-1 select-none pr-1 shrink-0 w-[26px]"
                  style={{ gridTemplateRows: 'repeat(7, 18px)' }}
                >
                  <span>Pon</span>
                  <span></span>
                  <span>Śr</span>
                  <span></span>
                  <span>Pt</span>
                  <span></span>
                  <span>Ndz</span>
                </div>

                {/* The contribution graph grid. Uses vertical columns (grid-flow-col) with 7 rows */}
                <div 
                  className="grid grid-flow-col gap-1.5"
                  style={{ gridTemplateRows: 'repeat(7, 18px)' }}
                >
                  {gridCells.map((cell, idx) => {
                    if (cell.isEmpty || !cell.date) {
                      return (
                        <div 
                          key={`empty-${idx}`} 
                          className="w-4.5 h-4.5 rounded-sm bg-slate-950/25 border border-slate-900/10 shrink-0" 
                        />
                      );
                    }

                    const date = cell.date;
                    const dateKey = date.toDateString();
                    const dayInfo = activityData.get(dateKey) || {
                      date,
                      dateStr: dateKey,
                      formattedDate: date.toLocaleDateString(),
                      isCompleted: false,
                      isGolden: false,
                      xpEarned: 0
                    };

                    const isCompleted = dayInfo.isCompleted;
                    const isGolden = dayInfo.isGolden;

                    // Color mapping: gray for uncompleted, emerald for completed, amber/gold for golden
                    let colorClass = "bg-slate-850/40 border border-slate-800/40 hover:bg-slate-700/60";
                    if (isCompleted) {
                      colorClass = isGolden
                        ? "bg-gradient-to-br from-amber-400 to-yellow-500 border border-amber-300 shadow-sm shadow-amber-400/20 hover:from-amber-300 hover:to-yellow-400 scale-105"
                        : "bg-emerald-500 border border-emerald-400 shadow-sm shadow-emerald-500/15 hover:bg-emerald-400 scale-105";
                    }

                    const isSelected = activeTooltip === dateKey;

                    return (
                      <div key={`cell-${idx}`} className="relative w-4.5 h-4.5 shrink-0">
                        <button
                          type="button"
                          onMouseEnter={() => setActiveTooltip(dateKey)}
                          onClick={() => setActiveTooltip(activeTooltip === dateKey ? null : dateKey)}
                          className={`w-4.5 h-4.5 rounded-md transition-all duration-200 cursor-pointer ${colorClass} ${
                            isSelected ? "ring-2 ring-indigo-500 ring-offset-2 ring-offset-slate-950 scale-110" : ""
                          }`}
                          aria-label={`${dayInfo.formattedDate}: ${isCompleted ? `Ukończone (${dayInfo.xpEarned} XP)` : "Brak aktywności"}`}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>

            </div>
          </div>

          {/* Color Scale Legend */}
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mt-4 pt-3 border-t border-slate-900/60 text-[10px] text-slate-500">
            <span className="italic flex items-center gap-1 font-medium">
              <Sparkles className="w-3 h-3 text-indigo-400 animate-pulse" />
              Wybierz kwadrat, aby poznać szczegóły dnia
            </span>
            <div className="flex items-center gap-2">
              <span>Mniej</span>
              <div className="w-3.5 h-3.5 rounded-md bg-slate-850/40 border border-slate-800/40" title="Brak aktywności" />
              <div className="w-3.5 h-3.5 rounded-md bg-emerald-500 border border-emerald-400 shadow-sm" title="Zwykły dzień" />
              <div className="w-3.5 h-3.5 rounded-md bg-gradient-to-br from-amber-400 to-yellow-500 border border-amber-300 shadow-sm" title="Złoty dzień (x3 XP)" />
              <span>Więcej</span>
            </div>
          </div>

          {/* Dynamic Details Panel at the bottom of the widget */}
          <div className="mt-4 p-3.5 rounded-xl bg-slate-900/80 border border-slate-800/50 min-h-[64px] flex items-center justify-between gap-3 transition-all duration-300">
            {activeTooltip ? (() => {
              const dayInfo = activityData.get(activeTooltip);
              if (!dayInfo) return null;
              return (
                <div className="flex items-center justify-between w-full gap-3 animate-fadeIn">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className={`p-2 rounded-lg shrink-0 ${
                      dayInfo.isCompleted 
                        ? dayInfo.isGolden 
                          ? "bg-amber-500/10 text-amber-400 border border-amber-500/25" 
                          : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/25"
                        : "bg-slate-800/50 text-slate-500 border border-slate-800/40"
                    }`}>
                      {dayInfo.isCompleted ? (
                        <Check className="w-4 h-4" />
                      ) : (
                        <Info className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-black text-white">{dayInfo.formattedDate}</span>
                        <span className={`text-[8px] px-1.5 py-0.5 rounded-full font-bold uppercase tracking-wider ${
                          dayInfo.isCompleted 
                            ? dayInfo.isGolden 
                              ? "bg-amber-500/10 text-amber-400 border border-amber-500/20" 
                              : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                            : "bg-slate-800 text-slate-500"
                        }`}>
                          {dayInfo.isCompleted ? (dayInfo.isGolden ? "Złoty dzień" : "Ukończone") : "Brak aktywności"}
                        </span>
                      </div>
                      <p className="text-xs text-slate-300 truncate mt-1 max-w-[190px] sm:max-w-[400px]">
                        {dayInfo.isCompleted 
                          ? dayInfo.challengeTitle 
                            ? `"${dayInfo.challengeTitle}"` 
                            : "Zrealizowano wyzwanie"
                          : "Nie zarejestrowano aktywności w tym dniu."}
                      </p>
                    </div>
                  </div>
                  {dayInfo.isCompleted && (
                    <div className={`text-xs font-black px-2.5 py-1 rounded-xl shrink-0 font-mono ${
                      dayInfo.isGolden 
                        ? "bg-gradient-to-r from-amber-400 to-yellow-500 text-slate-950 shadow-md shadow-amber-500/10" 
                        : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                    }`}>
                      +{dayInfo.xpEarned} XP
                    </div>
                  )}
                </div>
              );
            })() : (
              <div className="flex items-center gap-2.5 text-slate-400 text-xs w-full">
                <Info className="w-4 h-4 text-indigo-400 shrink-0" />
                <span className="italic">Wybierz dowolny kwadracik powyżej, aby zobaczyć szczegóły z tego dnia.</span>
              </div>
            )}
          </div>

        </div>
      )}

      {/* Motivation Footer message */}
      <div className="mt-5 pt-4 border-t border-slate-800 flex flex-col sm:flex-row justify-between items-center gap-3">
        <p className="text-xs text-slate-300 leading-relaxed text-center sm:text-left">
          {consistencyRate >= 75 ? (
            <span className="flex items-center gap-1.5 justify-center sm:justify-start">
              <Sparkles className="w-4 h-4 text-amber-400 fill-amber-400/10 animate-pulse" />
              <span>Niesamowita spójność! Jesteś w elitarnym gronie 5% najbardziej konsekwentnych osób. 🚀</span>
            </span>
          ) : consistencyRate >= 40 ? (
            <span>Świetna robota! Twoja regularność buduje trwałe, zdrowe nawyki. Podkręcaj tempo! 🔥</span>
          ) : (
            <span>Każde ukończone wyzwanie to krok do mistrzostwa. Zacznij nową serię już dzisiaj! 🌱</span>
          )}
        </p>
      </div>
    </div>
  );
}

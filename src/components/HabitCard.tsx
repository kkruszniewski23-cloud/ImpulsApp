import React, { useState } from "react";
import { Habit } from "../types";
import { Flame, Check, Sparkles, ChevronUp, Pencil, Trash2, Lock } from "lucide-react";
import { feedback } from "../utils/feedbackUtils";
import { getWarsawDayKey } from "../utils/dateUtils";

interface HabitCardProps {
  key?: React.Key;
  habit: Habit;
  onComplete: (id: string) => void;
  onLevelUp: (id: string) => void;
  onKeepCurrent: (id: string) => void;
  onEdit: (habit: Habit) => void;
  onDelete: (id: string) => void;
}

export default function HabitCard({
  habit,
  onComplete,
  onLevelUp,
  onKeepCurrent,
  onEdit,
  onDelete
}: HabitCardProps) {
  const isReadyForLevelUp = habit.currentStreak > 0 && habit.currentStreak % 14 === 0;
  // Custom-habits feature: a habit beyond the caller's plan limit (1 free,
  // 10 premium) is frozen by revenueCatWebhook.ts on a subscription lapse
  // -- read-only (firestore.rules blocks edit, completeHabitAction.ts
  // blocks complete/levelup/keep) until premium is regained or enough
  // habits are deleted to fit the free limit again. `!== false` treats a
  // legacy/never-set field as active, matching the server-side checks.
  const isFrozen = habit.active === false;

  // Check if habit was completed today. Warsaw calendar day (audit G4), not
  // the device's own timezone -- consistent with every other "is this today"
  // check in the app (streaks, golden day, monthly/weekly XP rollover).
  const isCompletedToday = (() => {
    if (!habit.lastCompletedAt) return false;
    const lastDate = getWarsawDayKey(new Date(habit.lastCompletedAt));
    const today = getWarsawDayKey();
    return lastDate === today;
  })();

  const [isLoading, setIsLoading] = useState(false);

  const handleComplete = async () => {
    if (isCompletedToday || isReadyForLevelUp) return;
    setIsLoading(true);
    try {
      feedback.success();
      feedback.playSuccess();
      await onComplete(habit.id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  const handleLevelUp = async () => {
    setIsLoading(true);
    try {
      feedback.success();
      feedback.playSuccess();
      await onLevelUp(habit.id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeepCurrent = async () => {
    setIsLoading(true);
    try {
      feedback.light();
      feedback.playTap();
      await onKeepCurrent(habit.id);
    } catch (e) {
      console.error(e);
    } finally {
      setIsLoading(false);
    }
  };

  const handleDelete = () => {
    feedback.warning();
    feedback.playWarning();
    onDelete(habit.id);
  };

  return (
    <div
      id={`habit-card-${habit.id}`}
      className={`relative p-5 rounded-[24px] bg-slate-900 border transition-all duration-300 flex flex-col justify-between overflow-hidden ${
        isFrozen
          ? "border-slate-800/60 opacity-70"
          : isReadyForLevelUp
          ? "border-amber-500/80 ring-2 ring-amber-500/30 bg-gradient-to-br from-slate-900 via-slate-900 to-amber-950/20 shadow-[0_0_15px_rgba(245,158,11,0.15)] scale-[1.01]"
          : "border-slate-800 hover:border-slate-700/80 bg-slate-900 shadow-md"
      }`}
    >
      {/* Golden glow effect behind the card when ready for level up */}
      {!isFrozen && isReadyForLevelUp && (
        <div className="absolute top-0 right-0 w-24 h-24 bg-amber-500/10 rounded-full blur-2xl pointer-events-none" />
      )}

      {/* Main Information */}
      <div className="flex justify-between items-start gap-3 mb-4">
        <div className="text-left">
          <span className="text-[9px] uppercase tracking-wider font-bold text-slate-500 font-mono block mb-1 flex items-center gap-1">
            {isFrozen && <Lock className="w-2.5 h-2.5 text-slate-500" />}
            Poziom {habit.level}
          </span>
          <h4 className="text-sm font-bold text-white leading-snug">{habit.title}</h4>
          <p className="text-[11px] text-slate-400 mt-1">
            Cel: <span className="text-indigo-400 font-semibold">{habit.targetValue} {habit.unit}</span>
          </p>
        </div>

        <div className="flex flex-col items-end gap-2 shrink-0">
          {/* Streak counter badge */}
          <div className="flex items-center gap-1 bg-slate-950 border border-slate-850 px-2.5 py-1 rounded-xl">
            <Flame className={`w-3.5 h-3.5 ${habit.currentStreak > 0 ? "text-orange-500 fill-orange-500/20 animate-pulse" : "text-slate-600"}`} />
            <span className={`text-xs font-bold font-mono ${habit.currentStreak > 0 ? "text-orange-400" : "text-slate-400"}`}>
              {habit.currentStreak}d
            </span>
          </div>

          {/* Edit/delete affordances -- edit hidden while frozen (rules
              block it), delete always available (the documented way back
              under the free limit). */}
          <div className="flex items-center gap-1">
            {!isFrozen && (
              <button
                id={`habit-edit-${habit.id}`}
                onClick={() => onEdit(habit)}
                aria-label={`Edytuj nawyk ${habit.title}`}
                className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-400 hover:bg-slate-950 transition-colors cursor-pointer"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              id={`habit-delete-${habit.id}`}
              onClick={handleDelete}
              aria-label={`Usuń nawyk ${habit.title}`}
              className="p-1.5 rounded-lg text-slate-500 hover:text-red-400 hover:bg-slate-950 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {isFrozen ? (
        <div className="mt-2 pt-3 border-t border-slate-800/80">
          <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 text-left flex items-start gap-2">
            <Lock className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
            <p className="text-[11px] text-slate-400 leading-relaxed">
              Ten nawyk jest zamrożony -- przekroczono limit planu darmowego (1 nawyk). Usuń go albo wróć do Premium, aby go odblokować.
            </p>
          </div>
        </div>
      ) : (
        <>
          {/* Standard Action button */}
          {!isReadyForLevelUp && (
            <div className="flex items-center justify-between gap-2.5 mt-2">
              <button
                onClick={handleComplete}
                disabled={isCompletedToday || isLoading}
                className={`flex-1 py-2 rounded-xl text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  isCompletedToday
                    ? "bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 cursor-not-allowed"
                    : "bg-white hover:bg-slate-100 text-slate-950"
                }`}
              >
                {isCompletedToday ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    Zrobione
                  </>
                ) : (
                  "Zrobione"
                )}
              </button>
            </div>
          )}

          {/* Progressive Overload level-up offer popup view */}
          {isReadyForLevelUp && (
            <div className="mt-2 pt-3 border-t border-slate-800/80 animate-fadeIn">
              <div className="bg-amber-500/10 border border-amber-500/20 rounded-xl p-3 mb-3 text-left">
                <div className="flex items-center gap-1.5 text-amber-400 mb-1">
                  <Sparkles className="w-4 h-4 text-amber-400" />
                  <span className="text-[11px] font-bold font-mono uppercase tracking-wider">Czas podnieść poprzeczkę!</span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Realizujesz ten nawyk bezbłędnie już przez 14 dni! Jesteś gotowy na <span className="text-white font-bold">Poziom {habit.level + 1}</span>?
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={handleLevelUp}
                  disabled={isLoading}
                  className="py-2 px-3 bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl text-[10px] font-extrabold uppercase tracking-wider transition-all cursor-pointer text-center flex items-center justify-center gap-1"
                >
                  <ChevronUp className="w-3 h-3 stroke-[3]" />
                  Akceptuj (+10%)
                </button>
                <button
                  onClick={handleKeepCurrent}
                  disabled={isLoading}
                  className="py-2 px-3 bg-slate-800 hover:bg-slate-750 text-slate-300 rounded-xl text-[10px] font-bold uppercase tracking-wider transition-all cursor-pointer text-center"
                >
                  Zostaję przy obecnym
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

import React from "react";
import { Flame, Battery, BatteryCharging, ShieldAlert, Sparkles, Plus, RotateCcw, HelpCircle } from "lucide-react";
import { motion } from "motion/react";
import { UserStats } from "../types";

interface StreakCounterWidgetProps {
  stats: UserStats;
  onUpdateStats: (updated: Partial<UserStats>) => void;
  onOpenNotifications?: (text: string) => void;
}

export default function StreakCounterWidget({
  stats,
  onUpdateStats,
  onOpenNotifications,
}: StreakCounterWidgetProps) {
  // Ensure we have defaults
  const streak = stats.streak ?? 0;
  const availableRestDays = stats.availableRestDays !== undefined ? stats.availableRestDays : 1;
  const isRestDayActive = !!stats.isRestDayActive;

  const handleActivateRestDay = () => {
    if (isRestDayActive) {
      if (onOpenNotifications) {
        onOpenNotifications("Dzień regeneracji jest już aktywny!");
      }
      return;
    }

    if (availableRestDays <= 0) {
      if (onOpenNotifications) {
        onOpenNotifications("Nie masz dostępnych dni regeneracji!");
      }
      return;
    }

    onUpdateStats({
      availableRestDays: availableRestDays - 1,
      isRestDayActive: true,
      restDayDate: new Date().toDateString(),
    });

    if (onOpenNotifications) {
      onOpenNotifications("Aktywowano dzień regeneracji! Twoja seria jest dziś bezpieczna. 🧘🔋");
    }
  };

  // Helper/Test methods for seamless testing of the application
  const handleAddRestDayTest = () => {
    onUpdateStats({
      availableRestDays: availableRestDays + 1,
    });
    if (onOpenNotifications) {
      onOpenNotifications("Dodano 1 dzień regeneracji do testów! 🧪");
    }
  };

  const handleResetRestDaysTest = () => {
    onUpdateStats({
      availableRestDays: 1,
      isRestDayActive: false,
      restDayDate: "",
    });
    if (onOpenNotifications) {
      onOpenNotifications("Zresetowano ustawienia regeneracji do wartości domyślnych (1 dzień, nieaktywny). 🧪");
    }
  };

  return (
    <div 
      id="streak-counter-widget"
      className={`relative p-5 rounded-[24px] border transition-all duration-300 shadow-sm ${
        isRestDayActive
          ? "bg-slate-800 border-blue-500/30 text-blue-100"
          : "bg-slate-900 border-slate-800 text-slate-100"
      }`}
    >
      {/* Top section: Main status & badge */}
      <div className="flex items-center justify-between gap-4 mb-4">
        <div className="flex items-center gap-3">
          {/* Animated icon based on state */}
          <motion.div
            animate={isRestDayActive ? { scale: [1, 1.05, 1] } : { scale: 1 }}
            transition={isRestDayActive ? { repeat: Infinity, duration: 2, ease: "easeInOut" } : {}}
            className={`w-12 h-12 rounded-full flex items-center justify-center ${
              isRestDayActive ? "bg-blue-500/15 text-blue-400" : "bg-orange-500/10 text-orange-400"
            }`}
          >
            {isRestDayActive ? (
              <BatteryCharging className="w-6 h-6 animate-pulse" />
            ) : (
              <Flame className="w-6 h-6 fill-current animate-pulse text-orange-500" />
            )}
          </motion.div>

          <div>
            <div className="flex items-baseline gap-1.5">
              <span className={`text-2xl font-black ${isRestDayActive ? "text-blue-400" : "text-orange-500"}`}>
                {streak}
              </span>
              <span className="text-xs font-bold text-slate-400">
                {streak === 1 ? "Dzień" : streak > 1 && streak < 5 ? "Dni" : "Dni"}
              </span>
            </div>
            <p className="text-[10px] uppercase font-bold text-slate-500 tracking-wider">
              {isRestDayActive ? "Tryb Regeneracji" : "Aktualna seria"}
            </p>
          </div>
        </div>

        {/* Counter of available rest days */}
        <div className="text-right">
          <div className="text-sm font-extrabold text-slate-300">
            {availableRestDays}
          </div>
          <p className="text-[9px] uppercase font-bold text-slate-500 tracking-wider">
            Regeneracje
          </p>
        </div>
      </div>

      {/* Main informative text / call to action */}
      <div className="space-y-4">
        {isRestDayActive ? (
          <motion.div
            initial={{ opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            className="p-3 rounded-xl bg-blue-500/5 border border-blue-500/10 flex items-start gap-2.5"
          >
            <span className="text-xl shrink-0">🧘</span>
            <div>
              <p className="text-xs font-semibold text-blue-300 leading-snug">
                Dzień Regeneracji aktywny
              </p>
              <p className="text-[11px] text-blue-400/85 mt-0.5 leading-relaxed">
                Odpoczywasz. Twoja seria jest bezpieczna i nie zostanie wyzerowana, nawet jeśli dzisiaj nie wykonasz zadań.
              </p>
            </div>
          </motion.div>
        ) : (
          <div>
            <p className="text-xs text-slate-400 leading-relaxed">
              Ochrona serii pozwala zachować postępy. Użyj Dnia Regeneracji, aby zabezpieczyć serię przed przerwaniem w dni o niższej aktywności.
            </p>
          </div>
        )}

        {/* Action button */}
        {!isRestDayActive && (
          <div className="flex items-center gap-2">
            {availableRestDays > 0 ? (
              <button
                onClick={handleActivateRestDay}
                className="w-full py-2.5 px-4 rounded-xl text-xs font-bold bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white shadow-md transition-all active:scale-[0.98] flex items-center justify-center gap-1.5"
              >
                <Battery className="w-4 h-4" />
                Użyj dnia regeneracji
              </button>
            ) : (
              <div className="w-full p-2.5 rounded-xl bg-slate-950/40 border border-slate-800 text-slate-500 text-center text-xs font-medium flex items-center justify-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-slate-600" />
                Brak dostępnych regeneracji
              </div>
            )}
          </div>
        )}
      </div>


    </div>
  );
}

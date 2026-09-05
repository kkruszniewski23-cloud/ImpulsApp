import React, { useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Moon, Sparkles, X, Heart, Smile, BatteryMedium } from "lucide-react";
import Modal from "./Modal";

interface DailyReviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (energyLevel: number) => void;
}

export default function DailyReviewModal({
  isOpen,
  onClose,
  onSubmit,
}: DailyReviewModalProps) {
  const [energyLevel, setEnergyLevel] = useState<number>(5);

  // Dynamic feedback generator
  const getFeedback = (level: number) => {
    if (level <= 3) {
      return {
        label: "Całkowicie wyczerpany",
        color: "text-red-400 bg-red-500/10 border-red-500/20",
        emoji: "🔴",
        emojiChar: "🥱",
        desc: "Dzisiejszy dzień wycisnął z Ciebie ostatnie soki. Odpocznij i zregeneruj siły!",
      };
    } else if (level <= 7) {
      return {
        label: "Stabilnie, w normie",
        color: "text-yellow-400 bg-yellow-500/10 border-yellow-500/20",
        emoji: "🟡",
        emojiChar: "🙂",
        desc: "Całkiem dobry, zrównoważony dzień. Trzymasz stabilne tempo!",
      };
    } else {
      return {
        label: "Pełen energii!",
        color: "text-green-400 bg-green-500/10 border-green-500/20",
        emoji: "🟢",
        emojiChar: "⚡",
        desc: "Świetna forma! Masz w sobie mnóstwo energii na kolejne wyzwania!",
      };
    }
  };

  const feedback = getFeedback(energyLevel);

  const handleSubmit = () => {
    onSubmit(energyLevel);
    onClose();
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <Modal
          onClose={onClose}
          ariaLabel="Zamknięcie dnia"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-x-hidden overflow-y-auto"
        >
          {/* Backdrop with nice dark blur */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 bg-black/80 backdrop-blur-sm"
          />

          {/* Modal Container */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            transition={{ type: "spring", damping: 25, stiffness: 350 }}
            className="relative w-full max-w-md overflow-hidden rounded-[28px] bg-slate-900 border border-slate-800 p-6 shadow-2xl z-10 text-slate-100"
          >
            {/* Header decoration */}
            <div className="absolute top-0 right-0 left-0 h-1.5 bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500" />

            {/* Close button */}
            <button
              onClick={onClose}
              aria-label="Zamknij"
              className="absolute top-4 right-4 p-1.5 rounded-full bg-slate-850 hover:bg-slate-800 text-slate-400 hover:text-white transition-all active:scale-95"
            >
              <X className="w-4 h-4" />
            </button>

            {/* Title & Icon */}
            <div className="text-center mt-3 mb-6">
              <div className="w-14 h-14 rounded-full bg-indigo-500/15 text-indigo-400 flex items-center justify-center mx-auto mb-4 border border-indigo-500/20 shadow-inner">
                <Moon className="w-7 h-7 text-indigo-400 fill-indigo-400/20 animate-pulse" />
              </div>
              <h3 className="text-xl font-black text-white tracking-tight leading-tight">
                Zamknięcie dnia
              </h3>
              <p className="text-xs text-slate-400 mt-1 font-medium">
                Jak się dzisiaj czujesz?
              </p>
            </div>

            {/* Slider Section */}
            <div className="space-y-6 px-1">
              <div className="bg-slate-950/40 p-5 rounded-2xl border border-slate-850">
                <div className="flex items-center justify-between mb-4">
                  <span className="text-xs font-bold text-slate-400 uppercase tracking-wider font-mono flex items-center gap-1.5">
                    <BatteryMedium className="w-4 h-4 text-slate-400" /> Poziom energii
                  </span>
                  <span className="text-2xl font-black text-indigo-400 font-mono">
                    {energyLevel} <span className="text-xs text-slate-600 font-bold">/10</span>
                  </span>
                </div>

                {/* Styled slider */}
                <div className="relative flex items-center h-8">
                  <input
                    type="range"
                    min="1"
                    max="10"
                    value={energyLevel}
                    onChange={(e) => setEnergyLevel(parseInt(e.target.value))}
                    className="w-full h-2 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-indigo-500 focus:outline-none focus:ring-0
                    [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-indigo-500 [&::-webkit-slider-thumb]:shadow-lg [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-slate-900 [&::-webkit-slider-thumb]:transition-all [&::-webkit-slider-thumb]:hover:scale-110
                    [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:bg-indigo-500 [&::-moz-range-thumb]:border-none [&::-moz-range-thumb]:shadow-lg"
                  />
                </div>

                {/* Standard scale labels */}
                <div className="flex justify-between text-[10px] text-slate-500 font-semibold font-mono mt-2 px-1">
                  <span>1 (Dno)</span>
                  <span>5</span>
                  <span>10 (Moc)</span>
                </div>
              </div>

              {/* Dynamic feedback panel with responsive animations */}
              <motion.div
                key={energyLevel}
                initial={{ opacity: 0, scale: 0.98, y: 5 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={{ duration: 0.15 }}
                className={`p-4 rounded-2xl border flex items-start gap-3.5 transition-colors ${feedback.color}`}
              >
                <span className="text-3xl select-none leading-none pt-0.5" role="img" aria-label="energy-emoji">
                  {feedback.emojiChar}
                </span>
                <div className="space-y-1">
                  <h4 className="text-sm font-extrabold flex items-center gap-1.5 leading-none">
                    {feedback.label}
                  </h4>
                  <p className="text-xs opacity-90 leading-relaxed font-normal">
                    {feedback.desc}
                  </p>
                </div>
              </motion.div>
            </div>

            {/* Action buttons */}
            <div className="mt-8 flex flex-col gap-2.5">
              <button
                onClick={handleSubmit}
                className="w-full py-3.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 hover:from-indigo-500 hover:to-purple-500 text-white font-extrabold text-xs tracking-wider uppercase shadow-lg transition-all active:scale-[0.98] flex items-center justify-center gap-2 cursor-pointer"
              >
                <Sparkles className="w-4 h-4 fill-current text-white/30" />
                Zapisz i zakończ dzień
              </button>
              <button
                onClick={onClose}
                className="w-full py-3 rounded-xl bg-slate-800/45 hover:bg-slate-800 text-slate-400 hover:text-slate-300 font-bold text-xs tracking-wider transition-all active:scale-[0.98]"
              >
                Anuluj
              </button>
            </div>
          </motion.div>
        </Modal>
      )}
    </AnimatePresence>
  );
}

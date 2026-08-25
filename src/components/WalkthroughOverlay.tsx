import React, { useEffect, useState } from "react";
import { useWalkthrough } from "./WalkthroughContext";
import { motion, AnimatePresence } from "motion/react";
import { Sparkles, HelpCircle, X } from "lucide-react";

interface Coords {
  top: number;
  left: number;
  width: number;
  height: number;
}

export const WalkthroughOverlay: React.FC = () => {
  const { isActive, currentStep, steps, completeWalkthrough } = useWalkthrough();
  const [coords, setCoords] = useState<Coords | null>(null);

  const step = steps[currentStep];

  useEffect(() => {
    if (!isActive || !step) return;

    const updateCoords = () => {
      const element = document.getElementById(step.target);
      if (element) {
        const rect = element.getBoundingClientRect();
        setCoords({
          top: rect.top,
          left: rect.left,
          width: rect.width,
          height: rect.height
        });
        
        // Scroll target element gently into view if needed
        element.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
      } else {
        setCoords(null);
      }
    };

    // Initial check
    updateCoords();

    // Check again in case of rendering delay
    const timer = setTimeout(updateCoords, 100);

    // Track on resize & scroll
    window.addEventListener("resize", updateCoords);
    window.addEventListener("scroll", updateCoords);

    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", updateCoords);
      window.removeEventListener("scroll", updateCoords);
    };
  }, [isActive, currentStep, step]);

  if (!isActive || !step) return null;

  // Position of tooltip: Since target is always bottom nav, place it above
  const tooltipStyle: React.CSSProperties = coords
    ? {
        position: "fixed",
        bottom: `${window.innerHeight - coords.top + 16}px`, // 16px offset above element
        left: `${Math.max(16, Math.min(window.innerWidth - 336, coords.left + coords.width / 2 - 160))}px`,
        width: "320px",
      }
    : {
        position: "fixed",
        bottom: "100px",
        left: "50%",
        transform: "translateX(-50%)",
        width: "320px",
      };

  return (
    <div 
      id="walkthrough-portal-overlay" 
      className="fixed inset-0 z-50 pointer-events-none select-none"
    >
      {/* Semi-transparent backdrop to mask everything else but target */}
      <div className="fixed inset-0 bg-black/70 z-50 pointer-events-auto transition-all duration-300" />

      {/* Spotlight on the active bottom navigation item */}
      {coords && (
        <div
          className="absolute border border-yellow-400/40 shadow-[0_0_20px_rgba(234,179,8,0.4)] pointer-events-none rounded-2xl animate-pulse transition-all duration-300"
          style={{
            top: coords.top - 8,
            left: coords.left - 8,
            width: coords.width + 16,
            height: coords.height + 16,
            backgroundColor: "rgba(15, 23, 42, 0.4)",
            zIndex: 51,
          }}
        />
      )}

      {/* Tooltip Card */}
      <AnimatePresence mode="wait">
        <motion.div
          key={currentStep}
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -15 }}
          transition={{ duration: 0.25 }}
          className="pointer-events-auto bg-slate-900 border border-slate-800 rounded-[24px] p-5 shadow-2xl relative select-none"
          style={{ ...tooltipStyle, zIndex: 60 }}
        >
          {/* Arrow pointing down to the element */}
          {coords && (
            <div 
              className="absolute -bottom-2 w-4 h-4 bg-slate-900 border-r border-b border-slate-800 transform rotate-45"
              style={{
                left: `${Math.max(12, Math.min(300, coords.left + coords.width / 2 - (coords.left + coords.width / 2 - 160) - 8))}px`
              }}
            />
          )}

          {/* Header */}
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2">
              <span className="p-1.5 rounded-lg bg-indigo-500/10 text-indigo-400">
                <Sparkles className="w-4 h-4" />
              </span>
              <h4 className="text-sm font-bold text-slate-100">{step.title}</h4>
            </div>
            
            <button
              onClick={completeWalkthrough}
              className="text-slate-400 hover:text-white transition-colors cursor-pointer"
              title="Pomiń samouczek"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Message */}
          <p className="text-xs text-slate-350 leading-relaxed mb-4">
            {step.message}
          </p>

          {/* Action Call for User */}
          <div className="flex items-center justify-between border-t border-slate-800/60 pt-3">
            <div className="flex gap-1">
              {steps.map((_, idx) => (
                <div
                  key={idx}
                  className={`w-1.5 h-1.5 rounded-full transition-all duration-300 ${
                    idx === currentStep ? "bg-indigo-400 w-3.5" : "bg-slate-700"
                  }`}
                />
              ))}
            </div>

            <span className="text-[10px] uppercase font-bold tracking-widest text-indigo-400 animate-pulse">
              Kliknij podświetlony tab ↓
            </span>
          </div>
        </motion.div>
      </AnimatePresence>
    </div>
  );
};

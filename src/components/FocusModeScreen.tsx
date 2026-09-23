import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import { App } from "@capacitor/app";
import { KeepAwake } from "@capacitor-community/keep-awake";
import { 
  X, 
  ShieldAlert, 
  Lock, 
  Award,
  Volume2,
  VolumeX
} from "lucide-react";

interface FocusModeScreenProps {
  durationMinutes: number;
  taskName?: string;
  onSuccess: () => void;
  onFail: (reason: string) => void;
}

export default function FocusModeScreen({
  durationMinutes,
  taskName = "Zadanie głębokiego skupienia",
  onSuccess,
  onFail
}: FocusModeScreenProps) {
  const totalSeconds = durationMinutes * 60;
  const [timeLeft, setTimeLeft] = useState<number>(totalSeconds);
  const [isCompleted, setIsCompleted] = useState<boolean>(false);
  const [isFailed, setIsFailed] = useState<boolean>(false);
  const [failReason, setFailReason] = useState<string>("");
  
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const startTimeRef = useRef<number>(Date.now());
  const activeRef = useRef<boolean>(true);

  // Sound effects logic (gentle alert tones or ticks if needed, fully optional and non-blocking)
  const [isMuted, setIsMuted] = useState<boolean>(true);
  const audioContextRef = useRef<AudioContext | null>(null);

  // Security/perf audit round 14 (task #243): the ref-held AudioContext
  // created lazily by playBeep below was never closed on unmount -- the
  // same leak PomodoroTimer.tsx's own audit comment (I12) already fixed
  // there. Chrome caps live AudioContext instances at roughly 6; since this
  // whole screen mounts/unmounts once per focus session (not just once per
  // app lifetime like PomodoroTimer's), a handful of completed/aborted
  // sessions in a row exhausted that cap and started silencing every beep
  // for the rest of the app session.
  useEffect(() => {
    return () => {
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, []);

  // Play a brief synth bip to give feedback
  const playBeep = (freq: number, type: OscillatorType = "sine", duration = 0.1) => {
    if (isMuted) return;
    try {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const ctx = audioContextRef.current;
      if (ctx.state === "suspended") {
        ctx.resume();
      }
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, ctx.currentTime);
      
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
      
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + duration);
    } catch (e) {
      console.warn("Audio playback failed:", e);
    }
  };

  // Helper to handle fail state safely
  const handleFail = (reason: string) => {
    if (!activeRef.current) return;
    activeRef.current = false;
    
    // Clear timer
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    
    // Release wake lock
    try {
      KeepAwake.allowSleep().catch(() => {});
    } catch {
      // KeepAwake is a no-op stub outside a native runtime -- nothing to react to here.
    }

    // Play subtle low alert beep
    playBeep(180, "triangle", 0.4);

    setFailReason(reason);
    setIsFailed(true);
    
    // Call callback after a short transition delay to let user see they failed
    setTimeout(() => {
      onFail(reason);
    }, 2500);
  };

  // Helper to handle success state safely
  const handleSuccess = () => {
    if (!activeRef.current) return;
    activeRef.current = false;

    // Clear timer
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    // Release wake lock
    try {
      KeepAwake.allowSleep().catch(() => {});
    } catch {
      // KeepAwake is a no-op stub outside a native runtime -- nothing to react to here.
    }

    // Play triumphant sound
    playBeep(523.25, "sine", 0.15); // C5
    setTimeout(() => playBeep(659.25, "sine", 0.15), 150); // E5
    setTimeout(() => playBeep(783.99, "sine", 0.3), 300); // G5

    setIsCompleted(true);

    // Call callback after showing success checkmark
    setTimeout(() => {
      onSuccess();
    }, 3000);
  };

  // Deliberately depends only on durationMinutes -- this sets up the
  // countdown interval and native listeners exactly once per focus session
  // and must NOT tear down/re-run on every render (it re-stamps
  // startTimeRef.current = Date.now(), which would reset the elapsed-time
  // calculation). handleFail, handleSuccess and playBeep are plain
  // functions re-created every render, and totalSeconds is a value
  // derived straight from durationMinutes, so none of them are safe or
  // meaningful additions to this array; they're read via closure and
  // guarded by activeRef/timerRef against double-firing.
  useEffect(() => {
    activeRef.current = true;
    startTimeRef.current = Date.now();

    // 1. Lock screen to prevent sleep
    const enableWakeLock = async () => {
      try {
        await KeepAwake.keepAwake();
        console.log("KeepAwake successfully enabled.");
      } catch (err) {
        console.warn("KeepAwake is not supported on this platform:", err);
      }
    };
    enableWakeLock();

    // 2. Listen to Capacitor App state changes (minimization / backgrounding)
    let appStateListener: any = null;
    const registerAppListener = async () => {
      try {
        appStateListener = await App.addListener("appStateChange", ({ isActive }) => {
          console.log("App state changed. Active:", isActive);
          if (!isActive && activeRef.current) {
            handleFail("Aplikacja została zminimalizowana lub opuszczona.");
          }
        });
      } catch (err) {
        console.warn("App state changes are not supported in this browser:", err);
      }
    };
    registerAppListener();

    // 3. Start high-precision interval countdown
    timerRef.current = setInterval(() => {
      const elapsedSeconds = Math.floor((Date.now() - startTimeRef.current) / 1000);
      const remaining = Math.max(0, totalSeconds - elapsedSeconds);
      
      setTimeLeft(remaining);

      // Sound notification on last 3 seconds
      if (remaining > 0 && remaining <= 3) {
        playBeep(440, "sine", 0.08);
      }

      if (remaining <= 0) {
        handleSuccess();
      }
    }, 1000);

    // Cleanup on unmount
    return () => {
      activeRef.current = false;
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
      try {
        KeepAwake.allowSleep().catch(() => {});
      } catch {
        // KeepAwake is a no-op stub outside a native runtime -- nothing to react to here.
      }
      if (appStateListener) {
        try {
          appStateListener.remove();
        } catch {
          // Listener may already be torn down by the platform; nothing to react to.
        }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [durationMinutes]);

  // Handle manual cancel (treat as fail)
  const handleManualAbort = () => {
    handleFail("Zadanie zostało przerwane przez użytkownika.");
  };

  // Helper formatting seconds to MM:SS
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  };

  // Calculate circular progress ring stroke details
  const radius = 110;
  const circumference = 2 * Math.PI * radius;
  const progress = timeLeft / totalSeconds;
  const strokeDashoffset = circumference * (1 - progress);

  return (
    <div id="focus-mode-overlay" className="fixed inset-0 z-50 bg-[#FAF6F0] text-[#2D2926] flex flex-col justify-between p-6 overflow-hidden select-none">
      
      {/* Background soft focus rings / ambient light */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-[20%] -left-[20%] w-[80%] h-[80%] rounded-full bg-[#C5A377]/10 blur-[120px] animate-pulse" />
        <div className="absolute -bottom-[20%] -right-[20%] w-[80%] h-[80%] rounded-full bg-[#C5A377]/10 blur-[120px] animate-pulse" />
      </div>

      <AnimatePresence mode="wait">
        {isCompleted ? (
          /* SUCCESS STATE PANEL */
          <motion.div 
            key="success"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            className="flex-1 flex flex-col items-center justify-center text-center space-y-6"
          >
            <motion.div 
              initial={{ scale: 0 }}
              animate={{ scale: [0, 1.2, 1] }}
              transition={{ duration: 0.6, times: [0, 0.7, 1] }}
              className="w-24 h-24 rounded-full bg-[#C5A377] flex items-center justify-center shadow-lg shadow-[#C5A377]/20"
            >
              <Award className="w-12 h-12 text-[#FAF6F0]" strokeWidth={2} />
            </motion.div>
            
            <div className="space-y-2">
              <h1 className="text-3xl font-extrabold tracking-tight font-sans text-[#1E3932]">
                Doskonała robota!
              </h1>
              <p className="text-sm text-[#2D2926]/80 max-w-xs mx-auto leading-relaxed font-sans">
                Ukończyłeś całą sesję głębokiego skupienia dla zadania: <br />
                <span className="text-[#C5A377] font-bold">"{taskName}"</span>
              </p>
            </div>
            
            <p className="text-xs text-[#C5A377] font-mono tracking-widest uppercase font-bold bg-[#F5EBE1] px-4 py-1.5 rounded-full border border-[#C5A377]/20 shadow-sm">
              + XP przyznane!
            </p>
          </motion.div>

        ) : isFailed ? (
          /* FAILED STATE PANEL */
          <motion.div 
            key="failed"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0 }}
            className="flex-1 flex flex-col items-center justify-center text-center space-y-6"
          >
            <motion.div 
              initial={{ rotate: -15, scale: 0 }}
              animate={{ rotate: 0, scale: 1 }}
              transition={{ type: "spring", stiffness: 200, damping: 10 }}
              className="w-20 h-20 rounded-full bg-red-50 border border-red-200/50 flex items-center justify-center shadow-lg shadow-red-100/50"
            >
              <ShieldAlert className="w-10 h-10 text-red-500" strokeWidth={1.8} />
            </motion.div>
            
            <div className="space-y-2">
              <h1 className="text-2xl font-extrabold tracking-tight text-red-600 font-sans">
                Skupienie Przerwane
              </h1>
              <p className="text-sm text-[#2D2926]/90 max-w-xs mx-auto leading-relaxed font-sans">
                {failReason}
              </p>
            </div>
            
            <p className="text-xs text-[#2D2926]/60 max-w-[240px] leading-relaxed mx-auto font-sans">
              Zasada "miękkiej blokady" wymaga, aby aplikacja była cały czas otwarta na ekranie telefonu.
            </p>
          </motion.div>

        ) : (
          /* RUNNING SESSION PANEL */
          <motion.div 
            key="running"
            initial={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="flex-1 flex flex-col items-center justify-between py-6 w-full"
          >
            {/* Top Indicator */}
            <div className="w-full flex items-center justify-between px-2">
              <div className="flex items-center gap-2 bg-[#F5EBE1] border border-[#C5A377]/30 rounded-full px-3.5 py-1.5 shadow-sm">
                <span className="w-2 h-2 rounded-full bg-[#C5A377] animate-ping" />
                <span className="text-xs font-semibold tracking-wider text-[#C5A377] uppercase font-mono">Tryb Skupienia Active</span>
              </div>

              {/* Sound toggling */}
              <button 
                onClick={() => setIsMuted(!isMuted)}
                className="p-2 bg-[#F5EBE1] border border-[#C5A377]/20 hover:bg-[#EBDDD0] text-[#C5A377] rounded-full transition-colors cursor-pointer"
                aria-label={isMuted ? "Wyłącz wyciszenie" : "Wycisz dźwięki"}
              >
                {isMuted ? (
                  <VolumeX className="w-4 h-4 text-stone-500" />
                ) : (
                  <Volume2 className="w-4 h-4 text-[#C5A377]" />
                )}
              </button>
            </div>

            {/* Middle Section: Circular clock */}
            <div className="relative flex items-center justify-center my-auto">
              
              {/* Outer pulsing shadow effect */}
              <div className="absolute w-[240px] h-[240px] md:w-[280px] md:h-[280px] rounded-full border border-[#C5A377]/10 animate-pulse bg-[#C5A377]/2 pointer-events-none" />
              
              {/* SVG Ring container */}
              <svg className="w-[250px] h-[250px] md:w-[290px] md:h-[290px] -rotate-90 transform" viewBox="0 0 250 250">
                {/* Background Ring */}
                <circle
                  cx="125"
                  cy="125"
                  r={radius}
                  className="stroke-[#F5EBE1]"
                  strokeWidth="6"
                  fill="transparent"
                />
                
                {/* Running active Ring */}
                <circle
                  cx="125"
                  cy="125"
                  r={radius}
                  className="stroke-[#C5A377]"
                  strokeWidth="6"
                  fill="transparent"
                  strokeDasharray={circumference}
                  strokeDashoffset={strokeDashoffset}
                  strokeLinecap="round"
                />
              </svg>

              {/* Centered Timer Text */}
              <div className="absolute flex flex-col items-center justify-center text-center">
                <span className="text-xs font-mono tracking-[0.25em] text-[#2D2926]/50 uppercase mb-1">Pozostało</span>
                <span className="font-mono text-5xl md:text-6xl font-bold tracking-tight text-[#1E3932] select-all">
                  {formatTime(timeLeft)}
                </span>
                <div className="flex items-center gap-1.5 mt-2 bg-white px-2.5 py-1 rounded-full border border-[#C5A377]/30 shadow-sm">
                  <Lock className="w-3 h-3 text-[#C5A377]" />
                  <span className="text-[9px] font-mono tracking-wider text-[#C5A377] uppercase font-bold">Ekran Zablokowany</span>
                </div>
              </div>
            </div>

            {/* Text details */}
            <div className="text-center space-y-2 px-6 max-w-sm">
              <span className="text-[10px] font-bold text-[#C5A377] tracking-[0.3em] uppercase font-sans">Aktualne zadanie</span>
              <h2 className="text-lg font-bold text-[#1E3932] tracking-tight line-clamp-1 font-sans">{taskName}</h2>
              <p className="text-xs text-[#2D2926]/70 leading-relaxed font-sans">
                Trzymaj telefon z włączonym ekranem. Jeśli zmienisz aplikację lub zablokujesz telefon ręcznie, zadanie skończy się niepowodzeniem.
              </p>
            </div>

            {/* Bottom Actions: Cancel button */}
            <div className="w-full px-4 pt-4">
              <button
                onClick={handleManualAbort}
                className="w-full py-3.5 rounded-2xl border border-red-200/60 bg-white hover:bg-red-50 text-red-600 font-extrabold text-xs tracking-widest uppercase transition-all duration-250 cursor-pointer flex items-center justify-center gap-2 shadow-sm font-sans"
              >
                <X className="w-4 h-4" />
                Przerwij i poddaj się
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

import React, { useState, useEffect, useRef } from "react";
import confetti from "canvas-confetti";
import { Challenge, SmartGoal, RewardXpReason, RewardXpProof } from "../types";
import { feedback } from "../utils/feedbackUtils";
import { functions, CALLABLE_TIMEOUT_MS } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { useOnlineStatus } from "../hooks/useOnlineStatus";
import FocusModeScreen from "./FocusModeScreen";
import { 
  Play, 
  Pause, 
  RotateCcw, 
  Volume2, 
  Zap, 
  Coffee, 
  Compass,
  AlertCircle,
  Timer,
  BellOff,
  ShieldAlert,
  Check,
  Lock
} from "lucide-react";

interface PomodoroTimerProps {
  currentChallenge: Challenge | null;
  goals: SmartGoal[];
  onAddXp: (reason: RewardXpReason, proof?: RewardXpProof) => void;
  onOpenNotifications: (text: string) => void;
  onFocusMinutesUpdated?: (newFocusMinutesSpent: number) => void;
}

// Safe helper to check if running in a native Capacitor environment
const isNativeApp = () => {
  return (window as any).Capacitor !== undefined;
};

// Helper to retrieve required focus minutes from a challenge
export const getRequiredMinutesForChallenge = (challenge: Challenge | null): number => {
  if (!challenge) return 0;
  if (challenge.requiredFocusMinutes !== undefined && challenge.requiredFocusMinutes !== null) {
    return challenge.requiredFocusMinutes;
  }
  return 0;
};

// Safe bridge for toggling Do Not Disturb (DND) / focus mode on devices
const toggleNativeDnd = async (active: boolean, onNotification: (text: string) => void) => {
  if (!isNativeApp()) {
    console.warn("DND plugin call is ignored in the browser.");
    return;
  }

  try {
    const { Capacitor } = window as any;
    const Dnd = Capacitor.Plugins.DndPlugin;

    if (!Dnd) {
      console.warn("DndPlugin is not registered in Capacitor.");
      return;
    }

    if (active) {
      // Turn on DND: check permissions first
      const permResult = await Dnd.checkPermissions();
      if (permResult.permission !== "granted") {
        // Request permissions
        const reqResult = await Dnd.requestPermissions();
        if (reqResult.permission !== "granted") {
          onNotification("⚠️ Nadaj aplikacji uprawnienia DND w ustawieniach systemowych, aby automatycznie wyciszać powiadomienia.");
          return;
        }
      }
      
      // Permission granted, set DND active
      await Dnd.setDndMode({ active: true });
      onNotification("📴 Tryb Pełnego Skupienia: Włączono wyciszenie powiadomień i dźwięków tła.");
    } else {
      // Turn off DND
      await Dnd.setDndMode({ active: false });
      onNotification("🔔 Przywrócono standardowy profil dźwiękowy i powiadomienia systemowe.");
    }
  } catch (error) {
    console.warn("Failed to communicate with native DndPlugin:", error);
  }
};

export default function PomodoroTimer({
  currentChallenge,
  goals,
  onAddXp,
  onOpenNotifications,
  onFocusMinutesUpdated
}: PomodoroTimerProps) {
  // Session parameters
  const [selectedTaskType, setSelectedTaskType] = useState<"challenge" | "goal" | "custom">("custom");
  const [selectedGoalId, setSelectedGoalId] = useState<string>("");
  const [customTaskName, setCustomTaskName] = useState<string>("");
  const [durationMinutes, setDurationMinutes] = useState<number>(25);
  
  // Timer mode: work (work session), shortBreak (short break), longBreak (long break)
  const [timerMode, setTimerMode] = useState<"work" | "shortBreak" | "longBreak">("work");
  const [completedWorkSessions, setCompletedWorkSessions] = useState<number>(0);
  
  // Timer state
  const [timeLeft, setTimeLeft] = useState<number>(25 * 60);
  const [totalDuration, setTotalDuration] = useState<number>(25 * 60);
  const [isRunning, setIsRunning] = useState<boolean>(false);
  const [isCompleted, setIsCompleted] = useState<boolean>(false);

  // Tryb Pełnego Skupienia (DND) state
  const [isDndActive, setIsDndActive] = useState<boolean>(false);
  const [isForestActive, setIsForestActive] = useState<boolean>(false);
  const [showFocusScreen, setShowFocusScreen] = useState<boolean>(false);
  const isOnline = useOnlineStatus();
  const [isStartingFocusSession, setIsStartingFocusSession] = useState<boolean>(false);

  // Server-tracked focus session for the current Forest-lock run, if any --
  // real elapsed minutes are only ever credited via endFocusSession, keyed
  // by this id, never computed or asserted by the client (audit B13).
  const activeFocusSessionIdRef = useRef<string | null>(null);
  const activeFocusChallengeIdRef = useRef<string | null>(null);
  const callStartFocusSession = httpsCallable(functions, "startFocusSession", { timeout: CALLABLE_TIMEOUT_MS });
  const callEndFocusSession = httpsCallable(functions, "endFocusSession", { timeout: CALLABLE_TIMEOUT_MS });

  // Audio synthesis state (Web Audio API for zero dependencies)
  const [ambientSound, setAmbientSound] = useState<"none" | "binaural" | "whitenoise">("none");
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioNodesRef = useRef<{
    osc1?: OscillatorNode;
    osc2?: OscillatorNode;
    noise?: AudioWorkletNode | AudioBufferSourceNode;
    filter?: BiquadFilterNode;
    gain?: GainNode;
  }>({});

  // Reset timer whenever duration selection or mode changes
  useEffect(() => {
    if (!isRunning) {
      let mins = 25;
      if (timerMode === "work") {
        mins = durationMinutes;
      } else if (timerMode === "shortBreak") {
        mins = 5;
      } else if (timerMode === "longBreak") {
        mins = 15;
      }
      setTimeLeft(mins * 60);
      setTotalDuration(mins * 60);
    }
  }, [durationMinutes, timerMode, isRunning]);

  // Main countdown timer tick. handleTimerComplete is declared further down
  // (it's a plain function re-created every render, and is itself defined
  // after this effect in source order, so referencing it in the deps array
  // would throw a temporal-dead-zone error) -- it's read via closure once
  // the interval callback actually runs, which is safe since this effect
  // already re-runs every second as timeLeft ticks down.
  useEffect(() => {
    if (!isRunning) return;

    if (timeLeft <= 0) {
      handleTimerComplete();
      return;
    }

    const timerInterval = setInterval(() => {
      setTimeLeft((prev) => Math.max(0, prev - 1));
    }, 1000);

    return () => clearInterval(timerInterval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRunning, timeLeft]);

  // Stop sound if timer stops
  useEffect(() => {
    if (!isRunning && ambientSound !== "none") {
      stopAmbientSound();
    }
  }, [isRunning, ambientSound]);

  // Determine current focus task display string
  const getActiveTaskTitle = () => {
    if (selectedTaskType === "challenge" && currentChallenge) {
      return `Wyzwanie: ${currentChallenge.title}`;
    }
    if (selectedTaskType === "goal") {
      const matchedGoal = goals.find((g) => g.id === selectedGoalId);
      return matchedGoal ? `Cel SMART: ${matchedGoal.title}` : "Wybierz cel SMART";
    }
    return customTaskName.trim() ? `Zadanie: ${customTaskName}` : "Własna sesja skupienia";
  };

  // Preset quick-set handlers
  const handlePresetSelect = (minutes: number) => {
    if (isRunning) {
      if (!confirm("Czy chcesz zresetować obecną sesję i ustawić nowy czas?")) {
        return;
      }
    }
    const wasRunning = isRunning;
    setIsRunning(false);
    setIsCompleted(false);
    if (timerMode === "work") {
      setDurationMinutes(minutes);
    }
    setTimeLeft(minutes * 60);
    setTotalDuration(minutes * 60);
    // audit (independent review, 2026-09-07): this stopped the timer but
    // never turned DND back off, unlike resetTimer/toggleTimer's pause
    // branch -- changing the preset mid-session with "Tryb Nie przeszkadzać"
    // on left the phone silently muted indefinitely, with no visual sign
    // anything was wrong.
    if (wasRunning && isDndActive) {
      toggleNativeDnd(false, onOpenNotifications);
    }
  };

  // Play / Pause toggle
  const toggleTimer = async () => {
    if (timerMode === "work" && isForestActive) {
      feedback.selection();
      feedback.playTap();

      // Only challenge-linked sessions need a server-tracked session (that's
      // the only case that ever unlocks a focus-gated challenge). Goal/custom
      // Forest sessions still work exactly as before, no session needed.
      if (selectedTaskType === "challenge" && currentChallenge) {
        // Security/perf audit (2026-09-18, round 13): fail fast instead of
        // letting the "starting session" spinner spin for ~70s before the
        // SDK's default timeout surfaces a generic error -- see
        // useOnlineStatus's own comment for why this is best-effort, not
        // authoritative.
        if (!isOnline) {
          onOpenNotifications("Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.");
          return;
        }
        setIsStartingFocusSession(true);
        try {
          const response: any = await callStartFocusSession({ challengeId: currentChallenge.id });
          activeFocusSessionIdRef.current = response.data?.sessionId || null;
          activeFocusChallengeIdRef.current = currentChallenge.id;
        } catch (err) {
          console.error("Failed to start focus session:", err);
          onOpenNotifications("⚠️ Nie udało się rozpocząć sesji skupienia. Spróbuj ponownie.");
          setIsStartingFocusSession(false);
          return;
        }
        setIsStartingFocusSession(false);
      } else {
        activeFocusSessionIdRef.current = null;
        activeFocusChallengeIdRef.current = null;
      }

      setShowFocusScreen(true);
      return;
    }

    if (isCompleted) {
      setIsCompleted(false);
      let mins = 25;
      if (timerMode === "work") {
        mins = durationMinutes;
      } else if (timerMode === "shortBreak") {
        mins = 5;
      } else if (timerMode === "longBreak") {
        mins = 15;
      }
      setTimeLeft(mins * 60);
      setTotalDuration(mins * 60);
    }
    
    if (!isRunning) {
      setIsRunning(true);
      // Resume ambient sound if selected
      if (ambientSound !== "none") {
        startAmbientSound(ambientSound);
      }
      // Activate DND if setting is enabled
      if (isDndActive) {
        toggleNativeDnd(true, onOpenNotifications);
      }
    } else {
      setIsRunning(false);
      stopAmbientSound();
      // Deactivate DND if it was active
      if (isDndActive) {
        toggleNativeDnd(false, onOpenNotifications);
      }
    }
  };

  // Reset current timer
  const resetTimer = () => {
    setIsRunning(false);
    setIsCompleted(false);
    let mins = 25;
    if (timerMode === "work") {
      mins = durationMinutes;
    } else if (timerMode === "shortBreak") {
      mins = 5;
    } else if (timerMode === "longBreak") {
      mins = 15;
    }
    setTimeLeft(mins * 60);
    setTotalDuration(mins * 60);
    stopAmbientSound();
    
    // Deactivate DND
    if (isDndActive) {
      toggleNativeDnd(false, onOpenNotifications);
    }
  };

  // Web Audio API Synthesis: Play satisfying chime on completion
  const playCompletionChime = () => {
    try {
      // audit I12: this used to open a brand new AudioContext every single
      // completion and never close it. Chrome caps live AudioContext
      // instances at roughly 6 -- after that many Pomodoro sessions the
      // constructor itself starts throwing, silencing the chime. Reuse the
      // same ref-held context startAmbientSound already maintains below
      // instead of a throwaway one per call.
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const ctx = audioContextRef.current;
      const now = ctx.currentTime;
      
      // Node chains
      const gain = ctx.createGain();
      gain.connect(ctx.destination);
      
      // Arpeggio chord: C5 -> E5 -> G5 -> C6
      const freqs = [523.25, 659.25, 783.99, 1046.50];
      freqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.12);
        
        // Volume envelope
        gain.gain.setValueAtTime(0, now + idx * 0.12);
        gain.gain.linearRampToValueAtTime(0.2, now + idx * 0.12 + 0.05);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.8);
        
        osc.connect(gain);
        osc.start(now + idx * 0.12);
        osc.stop(now + idx * 0.12 + 0.9);
      });
    } catch (e) {
      console.warn("Failed to synthesize completion chime:", e);
    }
  };

  // Start synthesizing focus sounds in real-time
  const startAmbientSound = (type: "binaural" | "whitenoise") => {
    try {
      // Initialize AudioContext if not already created
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const ctx = audioContextRef.current;
      
      // Resume if suspended (browser security autoplays)
      if (ctx.state === "suspended") {
        ctx.resume();
      }

      // Stop any existing sounds
      stopAmbientSound();

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.15, ctx.currentTime);
      masterGain.connect(ctx.destination);
      audioNodesRef.current.gain = masterGain;

      if (type === "binaural") {
        // Binaural beats: 140Hz in left ear, 145Hz in right ear (5Hz Theta waves for deep focus)
        const oscLeft = ctx.createOscillator();
        const oscRight = ctx.createOscillator();
        const pannerLeft = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
        const pannerRight = ctx.createStereoPanner ? ctx.createStereoPanner() : null;

        oscLeft.type = "sine";
        oscLeft.frequency.setValueAtTime(140, ctx.currentTime);

        oscRight.type = "sine";
        oscRight.frequency.setValueAtTime(145, ctx.currentTime);

        if (pannerLeft && pannerRight) {
          pannerLeft.pan.setValueAtTime(-1, ctx.currentTime);
          pannerRight.pan.setValueAtTime(1, ctx.currentTime);
          oscLeft.connect(pannerLeft).connect(masterGain);
          oscRight.connect(pannerRight).connect(masterGain);
        } else {
          oscLeft.connect(masterGain);
          oscRight.connect(masterGain);
        }

        oscLeft.start();
        oscRight.start();

        audioNodesRef.current.osc1 = oscLeft;
        audioNodesRef.current.osc2 = oscRight;
      } else if (type === "whitenoise") {
        // White noise synthesizer with lowpass filter sweep (Rain sound emulation)
        const bufferSize = 2 * ctx.sampleRate;
        const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
        const output = noiseBuffer.getChannelData(0);
        
        for (let i = 0; i < bufferSize; i++) {
          output[i] = Math.random() * 2 - 1;
        }

        const whiteNoiseSource = ctx.createBufferSource();
        whiteNoiseSource.buffer = noiseBuffer;
        whiteNoiseSource.loop = true;

        // Custom filter to emulate rain
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.setValueAtTime(600, ctx.currentTime);
        filter.Q.setValueAtTime(1, ctx.currentTime);

        whiteNoiseSource.connect(filter).connect(masterGain);
        whiteNoiseSource.start();

        audioNodesRef.current.noise = whiteNoiseSource;
        audioNodesRef.current.filter = filter;
      }

      setAmbientSound(type);
    } catch (err) {
      console.warn("Failed to play focus sound generator:", err);
    }
  };

  // Stop sound synthesis
  const stopAmbientSound = () => {
    try {
      const nodes = audioNodesRef.current;
      if (nodes.osc1) {
        nodes.osc1.stop();
        nodes.osc1.disconnect();
      }
      if (nodes.osc2) {
        nodes.osc2.stop();
        nodes.osc2.disconnect();
      }
      if (nodes.noise) {
        (nodes.noise as AudioBufferSourceNode).stop();
        nodes.noise.disconnect();
      }
      if (nodes.filter) {
        nodes.filter.disconnect();
      }
      if (nodes.gain) {
        nodes.gain.disconnect();
      }
      audioNodesRef.current = {};
      setAmbientSound("none");
    } catch {
      // Ignored
    }
  };

  // Clean up audio context on unmount
  useEffect(() => {
    return () => {
      stopAmbientSound();
      if (audioContextRef.current) {
        audioContextRef.current.close();
      }
    };
  }, []);

  // Handle successful completion of focus timer
  const handleTimerComplete = () => {
    setIsRunning(false);
    setIsCompleted(true);
    stopAmbientSound();
    playCompletionChime();
    feedback.success();

    // Disable DND automatically
    if (isDndActive) {
      toggleNativeDnd(false, onOpenNotifications);
    }

    // Trigger fireworks and confetti
    confetti({
      particleCount: 140,
      spread: 80,
      origin: { y: 0.6 }
    });

    if (timerMode === "work") {
      // Award +10 XP to user
      const focusXPBonus = 10;
      onAddXp("pomodoro_session");
      
      // Credit focus minutes if we focused on a challenge in lock/Forest mode.
      // Ends the server-tracked session started in toggleTimer -- the
      // credited amount is real elapsed server time, not durationMinutes
      // (which is just what the user selected, not proof they stayed).
      if (isForestActive && selectedTaskType === "challenge" && currentChallenge && activeFocusSessionIdRef.current) {
        const sessionId = activeFocusSessionIdRef.current;
        const challengeId = activeFocusChallengeIdRef.current;
        activeFocusSessionIdRef.current = null;
        activeFocusChallengeIdRef.current = null;
        // Security/perf audit (2026-09-18, round 13): this used to be
        // fire-and-forget with only a console.error -- a lost connection
        // right at the end of a 25-minute session silently failed to credit
        // focusMinutesSpent, permanently blocking any focus-gated challenge
        // with no explanation anywhere in the UI. Still fire-and-forget (the
        // completion celebration above already fired and shouldn't be held
        // up by this call), but a failure now surfaces a specific, visible
        // notification instead of vanishing into the console.
        callEndFocusSession({ sessionId })
          .then((response: any) => {
            const newSpent = response.data?.focusMinutesSpent;
            if (typeof newSpent === "number" && challengeId === currentChallenge.id) {
              onFocusMinutesUpdated?.(newSpent);
            }
          })
          .catch((err) => {
            console.error("Failed to end focus session:", err);
            onOpenNotifications(
              "⚠️ Nie udało się zapisać czasu skupienia na serwerze (brak połączenia?). Wyzwania wymagające skupienia mogą nie zostać odblokowane -- spróbuj ukończyć kolejną sesję, gdy masz połączenie z internetem."
            );
          });
      }

      const nextCount = completedWorkSessions + 1;
      setCompletedWorkSessions(nextCount);
      
      if (nextCount >= 3) {
        // Automatically switch to longBreak mode for resting after 3 work sessions
        setTimerMode("longBreak");
        setCompletedWorkSessions(0);
        onOpenNotifications(`Wspaniale! Ukończyłeś 3. sesję pracy z rzędu! 🏆 Otrzymujesz +${focusXPBonus} XP! Nadszedł czas na dłuższą, zasłużoną przerwę (15 minut)! 🧘‍♂️☕`);
      } else {
        // Automatically switch to shortBreak mode for resting
        setTimerMode("shortBreak");
        onOpenNotifications(`Wspaniale! Ukończyłeś sesję skupienia (${nextCount}/3) nad "${getActiveTaskTitle()}"! Otrzymujesz +${focusXPBonus} XP! Czas na krótką przerwę! 🧠⏱️☕`);
      }
    } else {
      const modeText = timerMode === "shortBreak" ? "krótką przerwę" : "długą przerwę";
      onOpenNotifications(`Ukończyłeś ${modeText}! Twoje ciało i umysł są zregenerowane. Czas wrócić do realizacji celów! 💪🔥`);
      
      // Automatically switch back to work mode
      setTimerMode("work");
    }
  };

  // Toggle background noise option
  const handleAmbientSoundToggle = (type: "binaural" | "whitenoise") => {
    if (ambientSound === type) {
      stopAmbientSound();
    } else {
      if (!isRunning) {
        onOpenNotifications("Włączono generator dźwięków. Zaczną grać, gdy uruchomisz stoper! 🎧");
        setAmbientSound(type);
      } else {
        startAmbientSound(type);
      }
    }
  };

  // Format seconds to text countdown `MM:SS`
  const formatTime = (secs: number) => {
    const mins = Math.floor(secs / 60);
    const remainingSecs = secs % 60;
    return `${mins.toString().padStart(2, "0")}:${remainingSecs.toString().padStart(2, "0")}`;
  };

  // Math for SVG progress circle
  const radius = 90;
  const circumference = 2 * Math.PI * radius;
  const progressRatio = totalDuration > 0 ? timeLeft / totalDuration : 0;
  const strokeDashoffset = circumference - progressRatio * circumference;

  // Dynamic color customization based on active timer mode
  const getStrokeColor = () => {
    if (timerMode === "work") return "stroke-indigo-500";
    if (timerMode === "shortBreak") return "stroke-emerald-500";
    return "stroke-teal-500";
  };

  const getShadowColor = () => {
    if (timerMode === "work") return "rgba(99, 102, 241, 0.5)";
    if (timerMode === "shortBreak") return "rgba(16, 185, 129, 0.5)";
    return "rgba(20, 184, 166, 0.5)";
  };

  const getPulsingColor = () => {
    if (timerMode === "work") return "bg-indigo-500/10";
    if (timerMode === "shortBreak") return "bg-emerald-500/10";
    return "bg-teal-500/10";
  };

  const getPlayButtonColor = () => {
    if (isRunning) return "bg-amber-600 hover:bg-amber-500 text-white shadow-amber-600/10";
    if (timerMode === "work") return "bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-600/10";
    if (timerMode === "shortBreak") return "bg-emerald-600 hover:bg-emerald-500 text-white shadow-emerald-600/10";
    return "bg-teal-600 hover:bg-teal-500 text-white shadow-teal-600/10";
  };

  return (
    <div id="pomodoro-focus-panel" className="p-6 rounded-[28px] bg-slate-900 border border-slate-800/80 shadow-2xl relative overflow-hidden flex flex-col gap-6 font-sans">
      
      {/* Decorative ambient background glows */}
      <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/5 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-violet-500/5 rounded-full blur-3xl pointer-events-none" />

      {/* Header bar */}
      <div className="flex justify-between items-center pb-3.5 border-b border-slate-800/60">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-indigo-500/10 flex items-center justify-center text-indigo-400">
            <Timer className="w-5 h-5 animate-pulse" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-white uppercase tracking-wider font-sans">Focus Timer & Pomodoro</h3>
            <p className="text-[10px] text-slate-400 leading-normal">Skoncentruj się na celach i zyskaj darmowe +10 XP za każdą udaną sesję</p>
          </div>
        </div>
        <span className="text-[10px] bg-indigo-500/15 border border-indigo-500/25 text-indigo-300 font-bold px-2 py-0.5 rounded-full uppercase tracking-wider font-mono">
          Focus Mode
        </span>
      </div>

      {/* 1. Timer Mode Selector (Focus vs Breaks) */}
      <div className="space-y-2">
        <div id="lbl-pomodoro-mode" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
          ⏱️ Wybierz tryb sesji
        </div>
        <div role="group" aria-labelledby="lbl-pomodoro-mode" className="grid grid-cols-3 gap-2 p-1 bg-slate-950 rounded-xl border border-slate-900">
          <button
            type="button"
            onClick={() => {
              // audit (independent review, 2026-09-07): switching modes
              // stopped the timer but never turned DND back off, unlike
              // resetTimer/toggleTimer's pause branch -- left the phone
              // silently muted indefinitely if "Tryb Nie przeszkadzać" was
              // on. Same fix applied to all three mode buttons below.
              if (isRunning && isDndActive) {
                toggleNativeDnd(false, onOpenNotifications);
              }
              setIsRunning(false);
              setIsCompleted(false);
              setTimerMode("work");
            }}
            className={`py-2 px-1 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center justify-center gap-1 ${
              timerMode === "work"
                ? "bg-indigo-600 text-white shadow"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            Praca
          </button>
          
          <button
            type="button"
            onClick={() => {
              if (isRunning && isDndActive) {
                toggleNativeDnd(false, onOpenNotifications);
              }
              setIsRunning(false);
              setIsCompleted(false);
              setTimerMode("shortBreak");
            }}
            className={`py-2 px-1 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center justify-center gap-1 ${
              timerMode === "shortBreak"
                ? "bg-emerald-600 text-white shadow"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Coffee className="w-3.5 h-3.5" />
            Krótka przerwa
          </button>
          
          <button
            type="button"
            onClick={() => {
              if (isRunning && isDndActive) {
                toggleNativeDnd(false, onOpenNotifications);
              }
              setIsRunning(false);
              setIsCompleted(false);
              setTimerMode("longBreak");
            }}
            className={`py-2 px-1 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer flex items-center justify-center gap-1 ${
              timerMode === "longBreak"
                ? "bg-teal-600 text-white shadow"
                : "text-slate-400 hover:text-white"
            }`}
          >
            <Coffee className="w-3.5 h-3.5 animate-bounce" style={{ animationDuration: "3s" }} />
            Długa przerwa
          </button>
        </div>
      </div>

      {/* 2. Selector for Active Challenge / SMART Goal / Custom Task */}
      {timerMode === "work" ? (
        <div className="space-y-3.5">
          <div id="lbl-pomodoro-task" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono">
            🎯 Nad czym chcesz teraz pracować?
          </div>

          {/* Toggle Pills */}
          <div role="group" aria-labelledby="lbl-pomodoro-task" className="grid grid-cols-3 gap-2 p-1 bg-slate-950 rounded-xl border border-slate-900">
            <button
              type="button"
              onClick={() => setSelectedTaskType("challenge")}
              className={`py-2 px-1.5 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer ${
                selectedTaskType === "challenge"
                  ? "bg-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Wyzwanie Dnia
            </button>
            
            <button
              type="button"
              onClick={() => setSelectedTaskType("goal")}
              className={`py-2 px-1.5 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer ${
                selectedTaskType === "goal"
                  ? "bg-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Cel SMART
            </button>
            
            <button
              type="button"
              onClick={() => setSelectedTaskType("custom")}
              className={`py-2 px-1.5 rounded-lg text-[10px] font-bold tracking-wide transition-all cursor-pointer ${
                selectedTaskType === "custom"
                  ? "bg-indigo-600 text-white shadow"
                  : "text-slate-400 hover:text-white"
              }`}
            >
              Własne zadanie
            </button>
          </div>

          {/* Dynamic Inner Forms */}
          <div className="bg-slate-950 p-4 rounded-2xl border border-slate-900 text-left min-h-[76px] flex flex-col justify-center">
            {selectedTaskType === "challenge" && (
              currentChallenge ? (
                <div className="flex gap-3 items-start">
                  <div className="w-8 h-8 rounded-lg bg-orange-500/10 border border-orange-500/20 text-orange-400 flex items-center justify-center shrink-0 mt-0.5">
                    <Zap className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="text-xs font-bold text-white truncate">{currentChallenge.title}</h4>
                    <p className="text-[9px] text-slate-500 leading-relaxed truncate">{currentChallenge.description}</p>
                    {(() => {
                      const reqMin = getRequiredMinutesForChallenge(currentChallenge);
                      if (reqMin > 0) {
                        const spent = currentChallenge.focusMinutesSpent || 0;
                        return (
                          <div className="mt-1.5 flex items-center gap-1 text-[10px]">
                            {spent >= reqMin ? (
                              <span className="text-emerald-400 font-bold flex items-center gap-1 font-sans">
                                <Check className="w-3 h-3 shrink-0" /> Warunek skupienia spełniony ({Math.round(spent)}/{reqMin} min)
                              </span>
                            ) : (
                              <span className="text-amber-400 flex items-center gap-1 font-sans font-medium">
                                <Lock className="w-3 h-3 shrink-0" /> Tryb blokady: {Math.round(spent)}/{reqMin} min
                              </span>
                            )}
                          </div>
                        );
                      }
                      return null;
                    })()}
                  </div>
                </div>
              ) : (
                <div className="flex gap-2 items-center text-slate-500 text-xs">
                  <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>Brak aktywnego wyzwania dzisiaj. Wylosuj je u góry lub wybierz inną opcję.</span>
                </div>
              )
            )}

            {selectedTaskType === "goal" && (
              goals && goals.length > 0 ? (
                <div className="space-y-2">
                  <select
                    value={selectedGoalId}
                    onChange={(e) => setSelectedGoalId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white focus:outline-none focus:border-indigo-500 cursor-pointer"
                  >
                    <option value="">-- Wybierz cel ze swojej listy --</option>
                    {goals.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.title} ({g.category})
                      </option>
                    ))}
                  </select>
                  {selectedGoalId && (
                    <p className="text-[9px] text-slate-500 italic px-1">
                      Trzymamy kciuki za zbliżenie się do realizacji celu! 💪
                    </p>
                  )}
                </div>
              ) : (
                <div className="flex gap-2 items-center text-slate-500 text-xs">
                  <AlertCircle className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>Brak dodanych celów SMART. Możesz je utworzyć w zakładce Cele SMART!</span>
                </div>
              )
            )}

            {selectedTaskType === "custom" && (
              <div className="space-y-1.5">
                <input
                  id="input-pomodoro-custom-task"
                  type="text"
                  maxLength={80}
                  placeholder="Np. Pisanie dziennika, Ćwiczenie rozciągania..."
                  value={customTaskName}
                  onChange={(e) => setCustomTaskName(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-800 rounded-xl px-3 py-2 text-xs text-white placeholder-slate-600 focus:outline-none focus:border-indigo-500 font-sans"
                />
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="bg-slate-950 p-4 rounded-2xl border border-slate-900 text-left flex gap-3.5 items-center min-h-[76px] animate-fadeIn">
          <div className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
            timerMode === "shortBreak" 
              ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-400"
              : "bg-teal-500/10 border-teal-500/25 text-teal-400"
          }`}>
            <Coffee className="w-5 h-5" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-white">
              {timerMode === "shortBreak" ? "Zasłużona krótka przerwa" : "Regenerująca długa przerwa"}
            </h4>
            <p className="text-[10px] text-slate-400 leading-normal">
              {timerMode === "shortBreak" 
                ? "Wstań, napij się wody, weź głęboki oddech lub zrób lekkie rozciąganie. 💧" 
                : "Idealny moment na krótką medytację, przewietrzenie pokoju lub odpięcie się od ekranu. 🧘‍♂️"
              }
            </p>
          </div>
        </div>
      )}

      {/* 3. Beautiful Circular Interactive Visual Timer */}
      <div className="flex flex-col items-center justify-center py-2 relative">
        <div className="relative w-[210px] h-[210px] flex items-center justify-center">
          
          {/* Animated pulsing neon halo behind */}
          <div className={`absolute inset-4 rounded-full transition-all duration-1000 blur-xl ${isRunning ? `${getPulsingColor()} scale-105` : "bg-transparent scale-95"}`} />

          {/* SVG Progress Circle */}
          <svg className="w-full h-full transform -rotate-95">
            <circle
              cx="105"
              cy="105"
              r={radius}
              className="stroke-slate-850 fill-none"
              strokeWidth="10"
            />
            <circle
              cx="105"
              cy="105"
              r={radius}
              className={`fill-none transition-all duration-300 ${getStrokeColor()}`}
              strokeWidth="10"
              strokeDasharray={circumference}
              strokeDashoffset={strokeDashoffset}
              strokeLinecap="round"
              style={{
                filter: `drop-shadow(0px 0px 5px ${getShadowColor()})`
              }}
            />
          </svg>

          {/* Absolute Centered Content */}
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
            {/* Clock emoji or focus mode indicator */}
            <span className="text-[10px] font-mono font-bold tracking-widest text-slate-500 uppercase mb-0.5">
              {isRunning 
                ? (timerMode === "work" ? "Skupienie" : "Odpoczynek ☕") 
                : isCompleted 
                  ? "Sukces! 🎉" 
                  : (timerMode === "work" ? "Gotowy do pracy" : "Czas na relaks")
              }
            </span>

            {/* Session cycle progress dots */}
            <div className="flex gap-1.5 items-center justify-center my-1.5" title={`Ukończone sesje pracy: ${completedWorkSessions}/3`}>
              {[0, 1, 2].map((idx) => {
                const isCompletedDot = idx < completedWorkSessions;
                const isCurrentDot = idx === completedWorkSessions && timerMode === "work" && isRunning;
                return (
                  <span
                    key={idx}
                    className={`w-2 h-2 rounded-full transition-all duration-300 ${
                      isCompletedDot 
                        ? "bg-indigo-500 shadow-[0_0_8px_rgba(99,102,241,0.7)]" 
                        : isCurrentDot
                          ? "bg-indigo-400 animate-pulse"
                          : "bg-slate-800"
                    }`}
                  />
                );
              })}
            </div>
            
            {/* Countdown Text */}
            <span className="text-3xl font-black font-mono tracking-tight text-white leading-none">
              {formatTime(timeLeft)}
            </span>

            {/* Selected Task Miniature Tag */}
            <span className="text-[8px] font-bold text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded-full border border-indigo-500/10 mt-2 max-w-[150px] truncate">
              {timerMode === "work" ? (
                selectedTaskType === "challenge" && currentChallenge 
                  ? currentChallenge.title 
                  : selectedTaskType === "goal" && selectedGoalId 
                    ? (goals.find(g => g.id === selectedGoalId)?.title || "Wybierz cel") 
                    : customTaskName || "Własna sesja"
              ) : (
                timerMode === "shortBreak" ? "Krótka przerwa" : "Długa przerwa"
              )}
            </span>
          </div>
        </div>
      </div>

      {/* Deep Focus Mode (Tryb Pełnego Skupienia / DND Toggle Card) */}
      {timerMode === "work" && (
        <div className="space-y-2">
          <div className="p-4 bg-emerald-500/5 rounded-2xl border border-emerald-900/10 flex items-center justify-between gap-4 transition-all hover:bg-emerald-500/10">
            <div className="flex items-center gap-3 text-left">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                <BellOff className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-200">Tryb Pełnego Skupienia</h4>
                <p className="text-[10px] text-slate-400 leading-normal">
                  Wycisza powiadomienia i dźwięki w telefonie podczas trwania sesji.
                </p>
              </div>
            </div>
            <button
              id="toggle-dnd"
              type="button"
              onClick={() => {
                feedback.selection();
                feedback.playTap();
                setIsDndActive(!isDndActive);
              }}
              className={`w-11 h-6 rounded-full transition-colors duration-300 relative focus:outline-none shrink-0 cursor-pointer ${
                isDndActive ? "bg-emerald-500 animate-pulse-subtle" : "bg-slate-800"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 bg-white w-5 h-5 rounded-full transition-transform duration-300 shadow-md ${
                  isDndActive ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          {/* Blokada Skupienia (Forest-style) card */}
          <div className="p-4 bg-[#C5A377]/5 rounded-2xl border border-[#C5A377]/10 flex items-center justify-between gap-4 transition-all hover:bg-[#C5A377]/10">
            <div className="flex items-center gap-3 text-left">
              <div className="w-10 h-10 rounded-xl bg-[#C5A377]/10 border border-[#C5A377]/20 text-[#C5A377] flex items-center justify-center shrink-0">
                <ShieldAlert className="w-5 h-5" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-slate-200">Tryb Blokady (Forest)</h4>
                <p className="text-[10px] text-slate-400 leading-normal">
                  Opuścisz aplikację = przegrywasz. Zapobiega wygaszaniu ekranu telefonu.
                </p>
              </div>
            </div>
            <button
              id="toggle-forest"
              type="button"
              onClick={() => {
                feedback.selection();
                feedback.playTap();
                setIsForestActive(!isForestActive);
              }}
              className={`w-11 h-6 rounded-full transition-colors duration-300 relative focus:outline-none shrink-0 cursor-pointer ${
                isForestActive ? "bg-[#C5A377] animate-pulse-subtle" : "bg-slate-800"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 bg-white w-5 h-5 rounded-full transition-transform duration-300 shadow-md ${
                  isForestActive ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>
        </div>
      )}

      {/* 4. Preset Time Quick Selectors */}
      {timerMode === "work" && (
        <div role="group" aria-labelledby="lbl-pomodoro-duration" className="space-y-2">
          <div id="lbl-pomodoro-duration" className="block text-[10px] font-bold text-slate-500 uppercase tracking-widest font-mono text-center">
            ⚡ Szybka zmiana czasu sesji (minuty)
          </div>
          <div className="flex justify-center items-center gap-2">
            {[5, 10, 15, 25, 45].map((mins) => {
              const isActive = durationMinutes === mins;
              return (
                <button
                  key={mins}
                  type="button"
                  onClick={() => handlePresetSelect(mins)}
                  className={`py-1.5 px-3 rounded-full text-xs font-bold transition-all cursor-pointer ${
                    isActive
                      ? "bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 font-extrabold"
                      : "bg-slate-950 border border-slate-900 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {mins}m
                </button>
              );
            })}
          </div>
          
          {/* Custom duration slider */}
          <div className="pt-2 px-6 flex items-center justify-between gap-4">
            <span className="text-[9px] font-bold text-slate-500 font-mono">1m</span>
            <input
              type="range"
              min="1"
              max="60"
              value={durationMinutes}
              onChange={(e) => handlePresetSelect(parseInt(e.target.value))}
              className="flex-1 accent-indigo-500 h-1 bg-slate-950 rounded-lg appearance-none cursor-pointer border border-slate-900"
            />
            <span className="text-[9px] font-bold text-slate-500 font-mono">60m</span>
          </div>
        </div>
      )}

      {/* 5. Play / Pause / Reset & Skip Controls */}
      <div className="grid grid-cols-1 gap-3 pt-2">
        <div className="flex justify-center items-center gap-4">
          {/* Reset button */}
          <button
            type="button"
            onClick={resetTimer}
            className="w-12 h-12 rounded-full bg-slate-950 border border-slate-800 text-slate-400 hover:text-white flex items-center justify-center transition-all cursor-pointer hover:scale-105 active:scale-95"
            title="Zresetuj czas"
          >
            <RotateCcw className="w-5 h-5" />
          </button>

          {/* Main Play/Pause Button */}
          <button
            type="button"
            onClick={toggleTimer}
            disabled={isStartingFocusSession}
            className={`w-16 h-16 rounded-full flex items-center justify-center transition-all cursor-pointer hover:scale-105 active:scale-95 shadow-lg disabled:opacity-50 disabled:cursor-not-allowed ${getPlayButtonColor()}`}
          >
            {isRunning ? <Pause className="w-7 h-7 fill-current" /> : <Play className="w-7 h-7 fill-current ml-1" />}
          </button>
        </div>
      </div>

      {/* 6. Cozy Focus Sound Enhancer (Web Audio API Synthesizers) */}
      <div className="p-4 bg-slate-950 rounded-2xl border border-slate-900 space-y-3 text-left">
        <h4 className="text-[10px] font-bold text-slate-400 uppercase tracking-widest font-mono flex items-center gap-1.5">
          <Volume2 className="w-3.5 h-3.5 text-indigo-400" />
          <span>Generator dźwięków tła ułatwiających skupienie (Binaural Beats)</span>
        </h4>
        <p className="text-[9px] text-slate-500 leading-normal pb-1">
          Wbudowane, spersonalizowane generatory częstotliwości ułatwiające pełne wejście w stan głębokiego przepływu (flow). Grają tylko podczas aktywnego czasu sesji.
        </p>
        
        <div className="grid grid-cols-2 gap-2">
          {/* Binaural beats waves */}
          <button
            type="button"
            onClick={() => handleAmbientSoundToggle("binaural")}
            className={`py-2 px-3 rounded-xl border text-left flex items-center gap-2 transition-all cursor-pointer ${
              ambientSound === "binaural"
                ? "bg-indigo-500/15 border-indigo-500 text-white"
                : "bg-slate-900 border-slate-800/80 text-slate-400 hover:text-white"
            }`}
          >
            <Compass className={`w-4 h-4 shrink-0 ${ambientSound === "binaural" ? "text-indigo-400 animate-spin" : ""}`} style={{ animationDuration: '6s' }} />
            <div className="text-[10px] leading-tight min-w-0">
              <span className="font-bold block truncate">Fale Alfa (Binaural)</span>
              <span className="text-[8px] text-slate-500 block truncate">5Hz stymulacja mózgu</span>
            </div>
          </button>

          {/* White noise / Rain sweep */}
          <button
            type="button"
            onClick={() => handleAmbientSoundToggle("whitenoise")}
            className={`py-2 px-3 rounded-xl border text-left flex items-center gap-2 transition-all cursor-pointer ${
              ambientSound === "whitenoise"
                ? "bg-indigo-500/15 border-indigo-500 text-white"
                : "bg-slate-900 border-slate-800/80 text-slate-400 hover:text-white"
            }`}
          >
            <Coffee className={`w-4 h-4 shrink-0 ${ambientSound === "whitenoise" ? "text-indigo-400 animate-bounce" : ""}`} />
            <div className="text-[10px] leading-tight min-w-0">
              <span className="font-bold block truncate">Szum Deszczu</span>
              <span className="text-[8px] text-slate-500 block truncate">Biały szum zen</span>
            </div>
          </button>
        </div>
      </div>

      {showFocusScreen && (
        <FocusModeScreen
          durationMinutes={durationMinutes}
          taskName={getActiveTaskTitle()}
          onSuccess={() => {
            setShowFocusScreen(false);
            handleTimerComplete();
          }}
          onFail={(reason) => {
            // No credit on failure -- matches the original behavior (only a
            // natural completion ever bumped the counter). The session doc
            // is simply left active/unfinished server-side; harmless.
            activeFocusSessionIdRef.current = null;
            activeFocusChallengeIdRef.current = null;
            setShowFocusScreen(false);
            onOpenNotifications(`⚠️ Skupienie przerwane: ${reason}`);
            resetTimer();
          }}
        />
      )}

    </div>
  );
}

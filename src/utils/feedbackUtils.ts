import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";

/**
 * Unified Feedback System for Impuls Planner
 * Combines native Capacitor haptics (iOS/Android), Web Vibrate API fallbacks,
 * and high-fidelity real-time Web Audio API sound synthesis.
 * 
 * Works completely offline with zero assets to download!
 */

// Safe helper to check if running in a native Capacitor environment
const isNative = () => {
  return (window as any).Capacitor !== undefined;
};

// Safe wrapper for AudioContext to prevent load-time errors
let sharedAudioCtx: AudioContext | null = null;
const getAudioContext = (): AudioContext | null => {
  if (typeof window === "undefined") return null;
  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    }
    if (sharedAudioCtx.state === "suspended") {
      sharedAudioCtx.resume();
    }
    return sharedAudioCtx;
  } catch (e) {
    console.warn("AudioContext is not supported on this platform:", e);
    return null;
  }
};

export const feedback = {
  // ==========================================
  // HAPTIC FEEDBACK (Tactile vibrations)
  // ==========================================
  
  /**
   * Selection feedback - light, gentle tick (best for simple selections or checkbox toggles)
   */
  async selection(): Promise<void> {
    try {
      if (isNative()) {
        await Haptics.selectionStart();
        setTimeout(async () => {
          await Haptics.selectionEnd();
        }, 10);
      } else if (navigator.vibrate) {
        navigator.vibrate(10); // Very short vibrate on Android/Web
      }
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Light impact - standard clean physical tap (best for button clicks)
   */
  async light(): Promise<void> {
    try {
      if (isNative()) {
        await Haptics.impact({ style: ImpactStyle.Light });
      } else if (navigator.vibrate) {
        navigator.vibrate(15);
      }
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Medium impact - stronger positive physical click
   */
  async medium(): Promise<void> {
    try {
      if (isNative()) {
        await Haptics.impact({ style: ImpactStyle.Medium });
      } else if (navigator.vibrate) {
        navigator.vibrate(30);
      }
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Heavy impact - strong tactile alert (best for milestones, completions)
   */
  async heavy(): Promise<void> {
    try {
      if (isNative()) {
        await Haptics.impact({ style: ImpactStyle.Heavy });
      } else if (navigator.vibrate) {
        navigator.vibrate(50);
      }
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Success pattern - rhythmic multi-pulsed feedback (perfect for completing streaks/habits)
   */
  async success(): Promise<void> {
    try {
      if (isNative()) {
        await Haptics.notification({ type: NotificationType.Success });
      } else if (navigator.vibrate) {
        navigator.vibrate([20, 40, 20, 50, 40]); // Happy sequence
      }
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Warning/Error pattern - standard warning notification pulse
   */
  async warning(): Promise<void> {
    try {
      if (isNative()) {
        await Haptics.notification({ type: NotificationType.Warning });
      } else if (navigator.vibrate) {
        navigator.vibrate([60, 50, 60]);
      }
    } catch (e) {
      // Fail silently
    }
  },

  // ==========================================
  // REAL-TIME SYNTHESIZED SOUND EFFECTS (Web Audio API)
  // ==========================================

  /**
   * Play clean click/pop sound - highly satisfying and fast
   */
  playTap() {
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(600, now);
      // Fast pitch drop to emulate physical transient pop
      osc.frequency.exponentialRampToValueAtTime(150, now + 0.08);

      gain.gain.setValueAtTime(0.12, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      osc.stop(now + 0.1);
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Play a gorgeous, arpeggiated major chord (success, completed task)
   */
  playSuccess() {
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const gainNode = ctx.createGain();
      gainNode.connect(ctx.destination);
      
      // Beautiful rising major arpeggio chord: C5 -> E5 -> G5 -> C6
      const freqs = [523.25, 659.25, 783.99, 1046.50];
      freqs.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const oscGain = ctx.createGain();
        
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.1);
        
        // Custom volume envelopes for each note in chord
        oscGain.gain.setValueAtTime(0, now + idx * 0.1);
        oscGain.gain.linearRampToValueAtTime(0.12, now + idx * 0.1 + 0.03);
        oscGain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.1 + 0.7);
        
        osc.connect(oscGain);
        oscGain.connect(gainNode);
        
        osc.start(now + idx * 0.1);
        osc.stop(now + idx * 0.1 + 0.8);
      });
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Play an energetic level-up, streak-milestone fanfare!
   */
  playLevelUp() {
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const gainNode = ctx.createGain();
      gainNode.gain.setValueAtTime(0.15, now);
      gainNode.connect(ctx.destination);

      // C5 -> G5 -> C6 -> E6 -> G6 -> C7 (Harmonic series triumph)
      const notes = [523.25, 783.99, 1046.50, 1318.51, 1567.98, 2093.00];
      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const noteGain = ctx.createGain();
        
        // Triangle wave for warm retro synthesizer vibe
        osc.type = "triangle";
        osc.frequency.setValueAtTime(freq, now + idx * 0.08);

        noteGain.gain.setValueAtTime(0, now + idx * 0.08);
        noteGain.gain.linearRampToValueAtTime(0.15, now + idx * 0.08 + 0.02);
        noteGain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.08 + 0.9);

        osc.connect(noteGain);
        noteGain.connect(gainNode);

        osc.start(now + idx * 0.08);
        osc.stop(now + idx * 0.08 + 1.0);
      });
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Play clean warning tone (two quick, low-mid pulses)
   */
  playWarning() {
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      
      const playBeep = (time: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "sine";
        osc.frequency.setValueAtTime(220, time);
        // Low growl sweep
        osc.frequency.linearRampToValueAtTime(140, time + 0.2);

        gain.gain.setValueAtTime(0.15, time);
        gain.gain.exponentialRampToValueAtTime(0.001, time + 0.18);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(time);
        osc.stop(time + 0.2);
      };

      playBeep(now);
      playBeep(now + 0.25);
    } catch (e) {
      // Fail silently
    }
  },

  /**
   * Play generic notification bubble chime (harmonious high C and E)
   */
  playNotify() {
    const ctx = getAudioContext();
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const notes = [880.00, 1318.51]; // A5 and E6

      notes.forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.06);

        gain.gain.setValueAtTime(0, now + idx * 0.06);
        gain.gain.linearRampToValueAtTime(0.1, now + idx * 0.06 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.4);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + idx * 0.06);
        osc.stop(now + idx * 0.06 + 0.5);
      });
    } catch (e) {
      // Fail silently
    }
  }
};

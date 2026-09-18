import { useEffect, useState } from "react";

/**
 * Security/perf audit (2026-09-18, round 13): round 12 added connectivity
 * detection, but only as local state inside App.tsx -- no other component
 * that fires a network-dependent httpsCallable (duel actions, focus
 * sessions, onboarding, rest day activation) had any way to read it, so
 * those calls kept hanging on the SDK's ~70s default timeout with no
 * fast-fail message when offline. This hook is the same
 * navigator.onLine + window online/offline listener pattern App.tsx already
 * used, extracted so every component that needs it can subscribe
 * independently, instead of threading isOnline down through props.
 *
 * navigator.onLine/the online/offline window events aren't a perfect signal
 * (a captive portal or a flaky connection can report "online" while
 * requests still fail) -- this is a fast, honest "definitely offline"
 * short-circuit for an immediate, specific message, never a substitute for
 * a call's own error handling.
 */
export function useOnlineStatus(): boolean {
  const [isOnline, setIsOnline] = useState<boolean>(() => (typeof navigator === "undefined" ? true : navigator.onLine));

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return isOnline;
}

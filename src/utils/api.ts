// Helper to resolve API paths across Web and Native (Capacitor/Android Emulator) environments.

export const isNativeApp = (): boolean => {
  if (typeof window === "undefined") return false;
  
  // If Capacitor is explicitly available on native platforms
  if ((window as any).Capacitor !== undefined) {
    const platform = (window as any).Capacitor.getPlatform?.() || (window as any).Capacitor.platform;
    if (platform === "ios" || platform === "android") {
      return true;
    }
    if (platform === "web") {
      return false;
    }
  }
  
  const hostname = window.location.hostname;
  const port = window.location.port;
  
  // If we are running directly on the Google Cloud Run server or custom web domains like .ai.studio
  const isCloudRun = hostname.endsWith(".run.app") || hostname.includes("run.app") || hostname.endsWith(".ai.studio") || hostname.includes("ai.studio");
  
  // If we are running on a local development server running both client and server on port 3000
  const isLocalCombinedServer = hostname === "localhost" && port === "3000";
  
  // If it's NOT Cloud Run AND NOT local combined server, it is a remote wrapper/emulator client!
  const isRemoteClient = !isCloudRun && !isLocalCombinedServer;
  
  return isRemoteClient;
};

// Default deployed dev/shared server URL resolved dynamically
const getFallbackCloudUrl = (): string => {
  const PRODUCTION_URL = "https://daily-challenge-783538008441.europe-west2.run.app";

  if (typeof window === "undefined") return PRODUCTION_URL;
  
  // If we are running in a web browser on one of the preview or production domains, use the current origin
  if (window.location.origin && (window.location.origin.includes("run.app") || window.location.origin.includes("ai.studio"))) {
    return window.location.origin.replace(/\/$/, "");
  }

  // Otherwise, always default to the user's primary environment URL
  return PRODUCTION_URL;
};

export const DEFAULT_CLOUD_API_URL = getFallbackCloudUrl();
export const DEFAULT_EMULATOR_API_URL = "http://10.0.2.2:3000";

export const getApiServerUrl = (): string => {
  if (typeof window === "undefined") return "";

  // If we are on standard web, relative pathing is always perfect and avoids origin issues:
  if (!isNativeApp()) {
    return "";
  }

  // Under native clients (Capacitor/Mobile wrappers), respect explicit localStorage
  // overrides -- but only in dev builds. This is a developer convenience for
  // pointing a locally-built app at an emulator/LAN dev server; honoring it in a
  // shipped build would mean anything that can write localStorage (a future XSS,
  // or physical device access) can silently redirect every /api/* call -- OTP
  // codes and password-reset requests included -- to an attacker-controlled host.
  if (import.meta.env.DEV) {
    const savedUrl = localStorage.getItem("API_SERVER_URL");
    if (savedUrl && savedUrl.trim() !== "") {
      return savedUrl.trim().replace(/\/$/, "").replace(/\.+$/, "");
    }
  }

  // Fallback default for native wrappers: use the resolved cloud development/production URL
  return DEFAULT_CLOUD_API_URL;
};

export const getApiUrl = (path: string): string => {
  const base = getApiServerUrl();
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${base}${cleanPath}`;
};

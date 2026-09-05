import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import './i18n';
import { WalkthroughProvider } from "./components/WalkthroughContext";
import ErrorBoundary from "./components/ErrorBoundary";

// Handle Safari/WebKit low-level bugs where backgrounding the app loses IndexedDB connection
if (typeof window !== "undefined") {
  const RELOAD_ATTEMPT_KEY = "dc_indexeddb_reload_attempted";

  const handleIndexedDBError = (error: any) => {
    const errorStr = String(error?.message || error || "").toLowerCase();
    if (
      errorStr.includes("indexed database server lost") ||
      errorStr.includes("indexeddb") ||
      errorStr.includes("connection to indexed database")
    ) {
      // A one-shot reload can fix a transient IndexedDB hiccup, but a
      // persistent cause (private browsing, site data blocked entirely)
      // means the reload lands back here and reloads again forever -- a
      // flashing white screen with no way out (audit F13). sessionStorage
      // caps this at one automatic attempt per tab session; a second
      // occurrence shows a static message instead of reloading again.
      let alreadyAttempted = false;
      try {
        alreadyAttempted = sessionStorage.getItem(RELOAD_ATTEMPT_KEY) === "true";
      } catch (e) {
        // sessionStorage itself can be blocked (same private-browsing cases)
        // -- treat that as "already attempted" so we fail toward showing the
        // error screen instead of risking an unguarded reload loop.
        alreadyAttempted = true;
      }

      if (alreadyAttempted) {
        console.error("IndexedDB connection loss persisted after a reload. Not reloading again.", error);
        const root = document.getElementById("root");
        if (root) {
          root.innerHTML = `
            <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:100vh;padding:24px;text-align:center;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0;">
              <h1 style="font-size:18px;font-weight:700;margin-bottom:8px;">Nie udało się załadować aplikacji</h1>
              <p style="font-size:13px;color:#94a3b8;max-width:320px;line-height:1.5;">
                Twoja przeglądarka blokuje lokalne przechowywanie danych (np. tryb prywatny). Włącz przechowywanie danych witryny i odśwież stronę ręcznie.
              </p>
            </div>
          `;
        }
        return;
      }

      try {
        sessionStorage.setItem(RELOAD_ATTEMPT_KEY, "true");
      } catch (e) {
        // Can't persist the attempt marker -- don't reload, since we'd have
        // no way to tell this apart from a first attempt next time either.
        return;
      }
      console.warn("Detected low-level IndexedDB connection loss. Performing a single automatic graceful reload to restore state.");
      window.location.reload();
    }
  };

  window.addEventListener("unhandledrejection", (event) => {
    handleIndexedDBError(event.reason);
  });

  window.addEventListener("error", (event) => {
    handleIndexedDBError(event.error);
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <WalkthroughProvider>
        <App />
      </WalkthroughProvider>
    </ErrorBoundary>
  </StrictMode>,
);

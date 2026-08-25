import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { WalkthroughProvider } from "./components/WalkthroughContext";

// Handle Safari/WebKit low-level bugs where backgrounding the app loses IndexedDB connection
if (typeof window !== "undefined") {
  const handleIndexedDBError = (error: any) => {
    const errorStr = String(error?.message || error || "").toLowerCase();
    if (
      errorStr.includes("indexed database server lost") || 
      errorStr.includes("indexeddb") || 
      errorStr.includes("connection to indexed database")
    ) {
      console.warn("Detected low-level IndexedDB connection loss. Performing an automatic graceful reload to restore state.");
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
    <WalkthroughProvider>
      <App />
    </WalkthroughProvider>
  </StrictMode>,
);

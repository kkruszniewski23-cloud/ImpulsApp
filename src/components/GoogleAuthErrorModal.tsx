import React, { memo } from "react";
import { AlertCircle, X } from "lucide-react";
import Modal from "./Modal";

interface GoogleAuthErrorModalProps {
  errorDetail: string;
  onClose: () => void;
}

function GoogleAuthErrorModal({ errorDetail, onClose }: GoogleAuthErrorModalProps) {
  return (
    <Modal
      onClose={onClose}
      ariaLabel="Pomoc w rozwiązaniu błędu logowania Google"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-sm select-none animate-fade-in font-sans"
    >
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-[28px] p-6 shadow-2xl relative overflow-hidden animate-scale-up">
        {/* Header */}
        <div className="flex items-start justify-between mb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0">
              <AlertCircle className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">Logowanie Google / Gmail</h3>
              <p className="text-[10px] text-slate-450 text-slate-400">Pomoc w rozwiązaniu błędu autoryzacji</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Zamknij"
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/50 transition-all cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Error Detail Pill */}
        <div className="mb-4 bg-slate-950/60 border border-red-500/10 rounded-xl p-3 text-red-400/95 font-mono text-[9px] break-all leading-normal">
          <span className="font-bold uppercase tracking-wider block mb-0.5 text-red-500/80">KOD BŁĘDU:</span>
          {errorDetail}
        </div>

        {/* Troubleshooting steps */}
        <div className="space-y-3.5 mb-6 text-xs text-slate-300 leading-relaxed max-h-[280px] overflow-y-auto pr-1">
          <div className="bg-slate-950/40 p-3 rounded-2xl border border-slate-850">
            <h4 className="font-bold text-white mb-1 flex items-center gap-1.5">
              <span className="text-[10px] bg-indigo-500/20 text-indigo-400 px-1.5 py-0.5 rounded font-mono">1</span>
              Blokowanie w ramce (iFrame)
            </h4>
            <p className="text-[11px] text-slate-400">
              Podgląd aplikacji w środowisku testowym działa wewnątrz ramki (iframe), która ze względów bezpieczeństwa blokuje pop-upy autoryzacyjne oraz ciasteczka Google.
            </p>
            <p className="text-[11px] text-indigo-400 mt-1.5 font-bold">
              👉 Kliknij przycisk "Otwórz w nowej karcie" (Open in New Tab) w prawym górnym rogu paska podglądu, aby przejść do bezpośredniej wersji aplikacji!
            </p>
          </div>

          <div className="bg-slate-950/40 p-3 rounded-2xl border border-slate-850">
            <h4 className="font-bold text-white mb-1 flex items-center gap-1.5">
              <span className="text-[10px] bg-indigo-500/20 text-indigo-400 px-1.5 py-0.5 rounded font-mono">2</span>
              Brak konfiguracji dostawcy w konsoli
            </h4>
            <p className="text-[11px] text-slate-400">
              Metoda logowania Google musi być włączona w Twojej konsoli zarządzania Firebase.
            </p>
            <p className="text-[11px] text-slate-400 mt-1">
              Przejdź do panelu: <span className="text-indigo-400 font-mono text-[10px]">Firebase Console → Authentication → Sign-in method</span> i dodaj/włącz dostawcę **Google / Gmail**.
            </p>
          </div>


        </div>

        {/* Action button */}
        <button
          type="button"
          onClick={onClose}
          className="w-full py-3 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs tracking-wider uppercase text-center transition-all cursor-pointer font-sans shadow-lg shadow-indigo-600/20"
        >
          Zamknij i spróbuj ponownie
        </button>
      </div>
    </Modal>
  );
}

export default memo(GoogleAuthErrorModal);

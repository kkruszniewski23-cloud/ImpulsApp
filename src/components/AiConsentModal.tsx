import React, { useState } from "react";
import { Sparkles } from "lucide-react";
import Modal from "./Modal";

interface AiConsentModalProps {
  onAccept: () => Promise<void>;
  onDecline: () => void;
}

/**
 * Audit round 20 (App Store Guideline 5.1.2(i), Google Play AI-generated
 * content policy): AI features send personal data to a third party (Google
 * Gemini), which requires clear disclosure and explicit consent before the
 * first request. Declining keeps every AI feature off (owner decision after
 * audit round 20); consent can be changed later in Profile -> Settings.
 * Escape does not count as a decision -- closeOnEscape=false.
 */
export default function AiConsentModal({ onAccept, onDecline }: AiConsentModalProps) {
  const [saving, setSaving] = useState(false);

  const handleAccept = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await onAccept();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      onClose={onDecline}
      closeOnEscape={false}
      ariaLabel="Zgoda na przetwarzanie danych przez AI"
      id="ai-consent-modal"
      className="fixed inset-0 z-[70] bg-black/85 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-5 shadow-2xl max-h-[85vh] overflow-y-auto">
        <div className="w-12 h-12 rounded-full bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mx-auto mb-3">
          <Sparkles className="w-6 h-6 text-indigo-400" />
        </div>
        <h3 className="text-base font-bold text-white text-center">Funkcje AI w Impuls</h3>
        <p className="text-xs text-slate-300 mt-3 leading-relaxed">
          Codzienne wyzwania i analizy postępów tworzy model sztucznej inteligencji <strong>Google Gemini</strong>.
          Aby je spersonalizować, przesyłamy do Google (Google LLC, jako naszego podmiotu przetwarzającego):
        </p>
        <ul className="text-xs text-slate-400 mt-2 space-y-1 list-disc pl-5">
          <li>Twoje imię, przedział wiekowy i poziom trudności,</li>
          <li>wybrane zainteresowania i cele oraz nazwy Twoich nawyków,</li>
          <li>tytuły ukończonych wyzwań, statystyki aktywności i treść Twoich refleksji.</li>
        </ul>
        <p className="text-xs text-slate-400 mt-3 leading-relaxed">
          Nie przesyłamy adresu e-mail, zdjęć ani danych płatności. Szczegóły znajdziesz w{" "}
          <a
            href="https://impulsapp.pl/polityka-prywatnosci.html"
            target="_blank"
            rel="noopener noreferrer"
            className="text-indigo-400 font-semibold hover:underline"
          >
            Polityce prywatności
          </a>
          . Zgodę możesz w każdej chwili wycofać w Profil → Ustawienia.
        </p>
        <p className="text-[11px] text-amber-300/90 mt-3 leading-relaxed">
          Bez zgody funkcje AI (codzienne wyzwania i analiza AI) będą niedostępne.
        </p>
        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            id="ai-consent-accept"
            onClick={handleAccept}
            disabled={saving}
            className="w-full py-3 rounded-xl bg-white text-slate-950 font-bold text-sm cursor-pointer disabled:opacity-60"
          >
            {saving ? "Zapisywanie..." : "Zgadzam się"}
          </button>
          <button
            type="button"
            id="ai-consent-decline"
            onClick={onDecline}
            disabled={saving}
            className="w-full py-2.5 rounded-xl bg-slate-800 text-slate-300 font-semibold text-xs cursor-pointer"
          >
            Nie teraz
          </button>
        </div>
      </div>
    </Modal>
  );
}

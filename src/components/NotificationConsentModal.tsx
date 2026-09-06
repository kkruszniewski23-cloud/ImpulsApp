import React from "react";
import { motion, AnimatePresence } from "motion/react";
import { Bell, ShieldCheck } from "lucide-react";
import Modal from "./Modal";

interface NotificationConsentModalProps {
  isOpen: boolean;
  onAccept: () => void;
  onDecline: () => void;
}

export default function NotificationConsentModal({
  isOpen,
  onAccept,
  onDecline
}: NotificationConsentModalProps) {
  return (
    <AnimatePresence>
      {isOpen && (
        <Modal
          id="notification-consent-overlay"
          onClose={onDecline}
          closeOnEscape={false}
          ariaLabel="Zgoda na powiadomienia"
          className="fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-md"
        >
          <motion.div
            id="notification-consent-card"
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 20 }}
            transition={{ type: "spring", duration: 0.5 }}
            className="w-full max-w-md p-6 bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl relative overflow-hidden"
          >
            {/* Ambient Background Glow */}
            <div className="absolute top-0 right-0 w-32 h-32 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute bottom-0 left-0 w-32 h-32 bg-pink-500/10 rounded-full blur-3xl pointer-events-none" />

            {/* Icon Group */}
            <div className="flex items-center justify-center mb-6">
              <div className="relative">
                <div className="p-4 bg-indigo-600/10 border border-indigo-500/20 rounded-full text-indigo-400">
                  <Bell className="w-8 h-8 animate-bounce" />
                </div>
                <div className="absolute -top-1 -right-1 p-1 bg-pink-500 rounded-full text-white text-[10px] font-bold">
                  🔥
                </div>
              </div>
            </div>

            {/* Title / Heading */}
            <h3 id="consent-modal-title" className="text-xl font-bold text-center text-white tracking-tight mb-3">
              Bądź na bieżąco!
            </h3>

            {/* Polish Prompt specified in Requirement 1 */}
            <p id="consent-modal-body" className="text-sm text-slate-300 text-center leading-relaxed mb-6 font-sans">
              📅 Aby nie tracić swojego day streaku, włącz powiadomienia! Dzięki nim przypomnimy Ci o realizacji dziennego zadania, zanim stracisz serię aktywności. Czy wyrażasz zgodę na otrzymywanie powiadomień?
            </p>

            {/* Information note */}
            <div className="mb-6 p-3 rounded-xl bg-slate-950 border border-slate-850 flex items-start gap-2.5">
              <ShieldCheck className="w-4.5 h-4.5 text-indigo-400 shrink-0 mt-0.5" />
              <p className="text-[10px] text-slate-400 leading-normal">
                Bez spamu. Wysyłamy wyłącznie przydatne przypomnienia o Twojej serii (streak) i zadaniach dnia. Możesz zmienić to w każdej chwili w ustawieniach profilu.
              </p>
            </div>

            {/* Buttons */}
            <div className="flex flex-col gap-2.5">
              <button
                id="btn-enable-notifications"
                type="button"
                onClick={onAccept}
                className="w-full py-3 px-4 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm rounded-xl tracking-wide shadow-md hover:shadow-indigo-600/20 active:scale-[0.98] transition-all cursor-pointer text-center"
              >
                Włącz powiadomienia
              </button>
              
              <button
                id="btn-decline-notifications"
                type="button"
                onClick={onDecline}
                className="w-full py-3 px-4 bg-slate-800/60 hover:bg-slate-800 text-slate-400 hover:text-white font-semibold text-sm rounded-xl transition-all cursor-pointer text-center"
              >
                Nie, dziękuję
              </button>
            </div>
          </motion.div>
        </Modal>
      )}
    </AnimatePresence>
  );
}

import React, { useState } from "react";
import { Mail, User, Lock, X, AlertCircle, CheckCircle2, Loader } from "lucide-react";
import { getApiUrl } from "../utils/api";
import { collection, query, where, getDocs, limit } from "firebase/firestore";
import { db } from "../firebase";

interface ForgotPasswordModalProps {
  isOpen: boolean;
  onClose: () => void;
  triggerAlert?: (message: string) => void;
}

export default function ForgotPasswordModal({ isOpen, onClose, triggerAlert }: ForgotPasswordModalProps) {
  const [email, setEmail] = useState("");
  const [nickname, setNickname] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email.trim() || !nickname.trim()) {
      setError("Wprowadź adres e-mail oraz pseudonim.");
      return;
    }

    setIsLoading(true);
    setError(null);
    setSuccess(null);

    try {
      // 1. Walidacja na froncie - czy taki pseudonim istnieje w bazie Firestore
      const cleanNickname = nickname.trim().toLowerCase();
      const usersRef = collection(db, "users");
      const q = query(usersRef, where("nicknameLowercase", "==", cleanNickname), limit(1));
      const querySnapshot = await getDocs(q);

      if (querySnapshot.empty) {
        throw new Error("Podany pseudonim nie został znaleziony w bazie danych. Upewnij się, że wpisałeś go poprawnie.");
      }

      // 2. Jeśli istnieje, wysyłamy żądanie do API
      const response = await fetch(getApiUrl("/api/password-reset"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          nickname: nickname.trim(),
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Wystąpił błąd podczas resetowania hasła.");
      }

      setSuccess("Nowe bezpieczne hasło tymczasowe zostało pomyślnie wysłane na Twój adres e-mail!");
      if (triggerAlert) {
        triggerAlert("Wysłano nowe hasło tymczasowe! 🔑");
      }
      setEmail("");
      setNickname("");
    } catch (err: any) {
      console.error("Błąd resetowania hasła w komponencie:", err);
      setError(err.message || "Nie udało się zresetować hasła. Spróbuj ponownie później.");
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 select-none animate-fade-in font-sans">
      <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-[28px] p-6 shadow-2xl relative overflow-hidden animate-scale-up">
        {/* Przycisk zamknięcia */}
        <button
          onClick={onClose}
          type="button"
          className="absolute top-4 right-4 text-slate-400 hover:text-white transition-colors cursor-pointer p-1 rounded-full hover:bg-slate-850"
        >
          <X className="w-5 h-5" />
        </button>

        {/* Nagłówek */}
        <div className="flex flex-col items-center text-center mt-2 mb-6">
          <div className="w-12 h-12 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 mb-4 shadow-inner">
            <Lock className="w-5 h-5" />
          </div>
          <h3 className="text-xl font-bold text-white">Odzyskiwanie hasła</h3>
          <p className="text-xs text-slate-400 mt-1.5 max-w-xs leading-relaxed">
            Podaj adres e-mail oraz swój unikalny pseudonim. Zweryfikujemy dane i prześlemy nowe, bezpieczne hasło tymczasowe na Twój e-mail.
          </p>
        </div>

        {/* Formularz */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && (
            <div className="p-4 rounded-xl bg-red-950/40 border border-red-900/60 text-slate-200 text-xs text-left flex items-start gap-2.5">
              <AlertCircle className="w-4.5 h-4.5 text-red-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{error}</span>
            </div>
          )}

          {success && (
            <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-900/60 text-slate-200 text-xs text-left flex items-start gap-2.5">
              <CheckCircle2 className="w-4.5 h-4.5 text-emerald-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{success}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5 font-mono">
              Adres e-mail
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                <Mail className="w-4 h-4" />
              </div>
              <input
                type="email"
                required
                disabled={isLoading}
                placeholder="twoj-email@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full pl-11 pr-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all text-white placeholder-slate-650"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5 font-mono">
              Pseudonim (Nickname)
            </label>
            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                <User className="w-4 h-4" />
              </div>
              <input
                type="text"
                required
                disabled={isLoading}
                placeholder="twoj_pseudonim"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                className="w-full pl-11 pr-4 py-3 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all text-white placeholder-slate-650"
              />
            </div>
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              disabled={isLoading}
              className="flex-1 py-3 px-4 rounded-xl border border-slate-800 bg-slate-900 text-slate-300 font-bold text-center text-xs tracking-wider uppercase hover:bg-slate-850 transition-all cursor-pointer disabled:opacity-50"
            >
              Anuluj
            </button>
            <button
              type="submit"
              disabled={isLoading || !email.trim() || !nickname.trim()}
              className="flex-1 py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-550 text-white font-bold text-center text-xs tracking-wider uppercase shadow-lg shadow-indigo-500/10 cursor-pointer transition-all flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isLoading ? (
                <>
                  <Loader className="w-4.5 h-4.5 animate-spin text-white" />
                  <span>Resetowanie...</span>
                </>
              ) : (
                <span>Resetuj hasło</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

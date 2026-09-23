import React, { memo } from "react";
import { AlertCircle } from "lucide-react";

interface LoginScreenProps {
  loginEmail: string;
  onChangeLoginEmail: (value: string) => void;
  loginPassword: string;
  onChangeLoginPassword: (value: string) => void;
  loginError: string | null;
  unconfirmedEmailToVerify: string | null;
  isSubmitting: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onGoBack: () => void;
  onForgotPassword: () => void;
  onGoogleSignIn: () => void;
  onAppleSignIn: () => void;
  onRedirectToVerification: (email: string) => void;
}

function LoginScreen({
  loginEmail,
  onChangeLoginEmail,
  loginPassword,
  onChangeLoginPassword,
  loginError,
  unconfirmedEmailToVerify,
  isSubmitting,
  onSubmit,
  onGoBack,
  onForgotPassword,
  onGoogleSignIn,
  onAppleSignIn,
  onRedirectToVerification
}: LoginScreenProps) {
  return (
    <div className="flex flex-col h-full bg-slate-950 p-6 justify-between pt-4 md:pt-8">
      <div>
        <button
          onClick={onGoBack}
          className="text-xs text-slate-400 hover:text-white mb-6 cursor-pointer bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg font-sans"
        >
          &larr; Powrót
        </button>
        <h2 className="text-2xl font-bold tracking-tight text-white mb-2 font-sans">Zaloguj się</h2>
        <p className="text-sm text-slate-400 mb-6 font-sans">Witamy z powrotem! Zaloguj się na swoje konto.</p>

        <form onSubmit={onSubmit} className="space-y-4">
          {loginError && (
            <div id="login-error-container" className="p-4 rounded-xl bg-red-950/40 border border-red-900/60 text-slate-200 text-xs text-left flex flex-col gap-2.5 font-sans">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4.5 h-4.5 text-red-400 shrink-0 mt-0.5" />
                <span className="leading-relaxed">{loginError}</span>
              </div>
              {unconfirmedEmailToVerify && (
                <button
                  id="btn-confirm-from-login"
                  type="button"
                  onClick={() => onRedirectToVerification(unconfirmedEmailToVerify)}
                  className="w-full py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-center text-[10px] uppercase tracking-wider transition-all cursor-pointer shadow-md"
                >
                  Kliknij tutaj, aby teraz potwierdzić email ✉️
                </button>
              )}
            </div>
          )}

          <div>
            <label htmlFor="input-login-email" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5 font-mono">
              Adres e-mail
            </label>
            <input
              id="input-login-email"
              type="email"
              required
              placeholder=""
              value={loginEmail}
              onChange={(e) => onChangeLoginEmail(e.target.value)}
              className="w-full px-4 py-3 bg-slate-900 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none transition-all text-white placeholder-slate-650"
            />
          </div>
          <div>
            <label htmlFor="input-login-password" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5 font-mono">
              Hasło
            </label>
            <input
              id="input-login-password"
              type="password"
              required
              placeholder=""
              value={loginPassword}
              onChange={(e) => onChangeLoginPassword(e.target.value)}
              className="w-full px-4 py-3 bg-slate-900 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none transition-all text-white placeholder-slate-650"
            />
            <div className="text-right mt-1.5">
              <button
                type="button"
                onClick={onForgotPassword}
                className="text-xs text-indigo-400 hover:text-indigo-300 font-sans transition-all cursor-pointer bg-transparent border-none p-0"
              >
                Zapomniałem hasła
              </button>
            </div>
          </div>

          <div className="pt-4">
            <button
              id="mock-login-submit"
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3.5 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-center text-sm tracking-wider uppercase shadow-lg shadow-indigo-500/10 cursor-pointer font-sans disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isSubmitting ? "Logowanie..." : "Zaloguj się"}
            </button>
          </div>

          <div className="relative my-4">
            <div className="absolute inset-0 flex items-center"><span className="w-full border-t border-slate-800" /></div>
            <div className="relative flex justify-center text-[10px] uppercase"><span className="bg-slate-950 px-2 font-semibold font-mono text-slate-500">LUB</span></div>
          </div>

          <div>
            <button
              id="btn-google-login"
              type="button"
              onClick={onGoogleSignIn}
              className="w-full py-3 rounded-full border border-slate-800 bg-slate-900 text-white font-bold text-xs tracking-wider uppercase text-center hover:bg-slate-850 flex items-center justify-center gap-2.5 transition-all cursor-pointer font-sans"
            >
              <svg className="w-4 h-4 text-white fill-current" viewBox="0 0 24 24">
                <path d="M12.24 10.285V14.4h6.887c-.648 2.41-2.519 4.114-5.136 4.114-3.55 0-6.45-2.9-6.45-6.45s2.9-6.45 6.45-6.45c1.624 0 3.096.6 4.248 1.572l3.12-3.12C19.29 2.16 15.93 1 12.24 1 5.922 1 1 5.922 1 12.24s4.922 11.24 11.24 11.24c6.31 0 11.24-4.93 11.24-11.24 0-.693-.07-1.372-.19-2.035H12.24z"/>
              </svg>
              Zaloguj się przez Google
            </button>
          </div>

          <div className="mt-3">
            <button
              id="btn-apple-login"
              type="button"
              onClick={onAppleSignIn}
              className="w-full py-3 rounded-full border border-slate-800 bg-slate-900 text-white font-bold text-xs tracking-wider uppercase text-center hover:bg-slate-850 flex items-center justify-center gap-2.5 transition-all cursor-pointer font-sans"
            >
              <svg className="w-4 h-4 text-white fill-current" viewBox="0 0 24 24">
                <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 4.17c.66-.81 1.11-1.93.99-3.06-.96.04-2.13.64-2.82 1.45-.6.69-1.12 1.84-.98 2.94.1.08.21.12.33.12.91 0 2.02-.57 2.48-1.45z"/>
              </svg>
              Zaloguj się przez Apple
            </button>
          </div>
        </form>
      </div>

      <div className="text-xs text-slate-500 text-center pb-4 font-sans">
        Nie masz jeszcze konta?{" "}
        <button onClick={onGoBack} className="text-indigo-400 hover:underline font-bold cursor-pointer bg-transparent border-none">
          Zarejestruj się
        </button>
      </div>
    </div>
  );
}

export default memo(LoginScreen);

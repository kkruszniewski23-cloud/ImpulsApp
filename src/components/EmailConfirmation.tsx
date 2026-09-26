import React, { useState, useEffect, useRef } from "react";
import { Mail, RefreshCw, ChevronLeft, ShieldCheck, AlertCircle, Sparkles, Settings, Globe, Smartphone, Laptop, Save } from "lucide-react";
import { getApiUrl, getApiServerUrl, DEFAULT_CLOUD_API_URL, DEFAULT_EMULATOR_API_URL } from "../utils/api";
import Modal from "./Modal";

interface EmailConfirmationProps {
  email: string;
  onConfirmSuccess: () => Promise<void>;
  onBackToRegister: () => void;
  onOpenNotifications: (text: string) => void;
  // Set when verifying an account that already exists and is signed in:
  // the ID token lets server.ts mark that account's email verified directly.
  getAuthToken?: () => Promise<string | null>;
}

export default function EmailConfirmation({ email, onConfirmSuccess, onBackToRegister, onOpenNotifications, getAuthToken }: EmailConfirmationProps) {
  const cleanedEmail = email.trim().toLowerCase();
  const [code, setCode] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isResending, setIsResending] = useState(false);
  const [firebaseError, setFirebaseError] = useState<string | null>(null);
  
  // Sandbox helper to help developers preview the generated code
  const [sandboxCode, setSandboxCode] = useState<string | null>(null);
  const [sendMethod, setSendMethod] = useState<"smtp" | "resend" | "sandbox" | null>(null);

  const [showConfig, setShowConfig] = useState(false);
  const [configUrl, setConfigUrl] = useState(() => {
    return localStorage.getItem("API_SERVER_URL") || "";
  });

  const triggerSendCode = async (isManualResend: boolean = false) => {
    if (isManualResend) {
      setIsResending(true);
    }
    setErrorText(null);
    setFirebaseError(null);

    try {
      const response = await fetch(getApiUrl("/api/send-code"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: cleanedEmail })
      });
      
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error || "Wystąpił błąd podczas wysyłania kodu.");
      }

      setSendMethod(data.method);
      if (data.method === "sandbox" && data.code) {
        setSandboxCode(data.code);
      } else {
        setSandboxCode(null);
      }

      onOpenNotifications(data.message || "Kod weryfikacyjny został pomyślnie wysłany!");
    } catch (err: any) {
      console.error("Failed to trigger verification code on server:", err);
      setErrorText(err.message || "Problem z serwerem podczas wysyłania kodu verification.");
    } finally {
      if (isManualResend) {
        setIsResending(false);
      }
    }
  };

  const sentEmailRef = useRef<string | null>(null);

  // Trigger code generation on render mount. Deliberately omits
  // triggerSendCode -- it's a plain function re-created every render, and
  // the sentEmailRef guard above already ensures the actual send only fires
  // once per distinct email, so adding it would just make the effect
  // re-run (and immediately bail) on every render for no benefit.
  useEffect(() => {
    if (sentEmailRef.current === cleanedEmail) return;
    sentEmailRef.current = cleanedEmail;
    triggerSendCode(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanedEmail]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (code.trim().length !== 6) {
      setErrorText("Kod weryfikacyjny musi składać się dokładnie z 6 cyfr.");
      return;
    }

    setErrorText(null);
    setFirebaseError(null);
    setIsConfirming(true);

    try {
      // 1. Verify code against backend express state
      const idToken = getAuthToken ? await getAuthToken() : null;
      const verifyResponse = await fetch(getApiUrl("/api/verify-code"), {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(idToken ? { Authorization: `Bearer ${idToken}` } : {}) },
        body: JSON.stringify({ email: cleanedEmail, code: code.trim() })
      });

      const verifyData = await verifyResponse.json();
      if (!verifyResponse.ok) {
        throw new Error(verifyData.error || "Kod weryfikacyjny jest nieprawidłowy.");
      }

      // 2. Code is validated on server, proceed to Firebase account creation
      await onConfirmSuccess();
      onOpenNotifications(getAuthToken ? "Adres e-mail potwierdzony! ✅" : "Konto zostało pomyślnie aktywowane! Witaj w Impuls! 🎉");
    } catch (err: any) {
      console.error("Verification code confirmation failed:", err);
      const errMsg = err?.message || String(err);
      
      if (errMsg.includes("auth/operation-not-allowed")) {
        setFirebaseError(
          "Tryb logowania E-mail/Hasło nie jest włączony w Twoim projekcie Firebase. Zobacz instrukcję poniżej, aby go włączyć!"
        );
      } else if (errMsg.includes("auth/email-already-in-use")) {
        setFirebaseError("Ten adres e-mail jest już przypisany do innego konta w Firebase.");
      } else if (errMsg.includes("auth/invalid-email")) {
        setFirebaseError("Podany adres e-mail jest nieprawidłowy.");
      } else if (errMsg.includes("auth/weak-password")) {
        setFirebaseError("Hasło musi mieć co najmniej 6 znaków.");
      } else if (errMsg === "NICKNAME_UNAVAILABLE") {
        // registerUserInFirebase already showed the specific reason via a
        // toast (reserveNickname's own triggerAlert) -- no second, more
        // generic error needed here, just a short pointer back to the form.
        setErrorText("Wróć i wybierz inny pseudonim, aby dokończyć rejestrację.");
      } else {
        setErrorText(errMsg || "Niepoprawny kod weryfikacji. Spróbuj ponownie.");
      }
    } finally {
      setIsConfirming(false);
    }
  };

  const handleResendClick = () => {
    triggerSendCode(true);
  };

  return (
    <div className="flex flex-col h-full bg-slate-950 p-6 justify-between pt-4 md:pt-6 font-sans">
      <div className="max-h-[85vh] overflow-y-auto pr-1">
        <div className="flex items-center justify-between mb-6">
          <button 
            id="back-confirm-to-register"
            onClick={onBackToRegister}
            className="text-xs text-slate-400 hover:text-white cursor-pointer bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg flex items-center gap-1.5"
          >
            <ChevronLeft className="w-3.5 h-3.5" /> Powrót do rejestracji
          </button>

          {import.meta.env.DEV && (
            <button
              type="button"
              onClick={() => setShowConfig(true)}
              className="text-xs text-slate-400 hover:text-white cursor-pointer bg-slate-900 border border-slate-800 p-1.5 rounded-lg flex items-center justify-center"
              title="Ustawienia połączenia serwera"
            >
              <Settings className="w-4 h-4" />
            </button>
          )}
        </div>
        
        <div className="text-center mb-6">
          <div className="w-14 h-14 rounded-2xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mx-auto mb-3 text-indigo-400">
            <Mail className="w-7 h-7" />
          </div>
          <h2 id="confirmation-header" className="text-xl font-bold tracking-tight text-white mb-1.5">Potwierdź swój adres e-mail</h2>
          
          {sendMethod === "sandbox" ? (
            <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
              Wygenerowaliśmy kod weryfikacyjny w trybie piaskownicy dla: <strong className="text-indigo-300 font-bold block mt-0.5">{cleanedEmail}</strong>
            </p>
          ) : (
            <p className="text-xs text-slate-400 max-w-sm mx-auto leading-relaxed">
              Wysłaliśmy jednorazowy kod bezpieczeństwa OTP na adres: <strong className="text-indigo-300 font-bold block mt-0.5">{cleanedEmail}</strong>
            </p>
          )}
        </div>

        {/* Demo Warning & Sandbox Guidance Notice */}
        <div className="mb-5 bg-indigo-950/20 border border-indigo-500/20 rounded-xl p-3.5 text-xs text-indigo-300 leading-normal max-w-sm mx-auto">
          <div className="flex items-start gap-2">
            <Sparkles className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
            <div className="text-left">
              <p className="font-semibold mb-0.5">Integracja Serwerowa OTP ✉️</p>
              {!sendMethod ? (
                <div className="text-slate-400 text-[11px] space-y-1">
                  {errorText ? (
                    <p className="text-red-400 font-semibold leading-relaxed">
                      ⚠️ Błąd połączenia: Nie udało się wysłać kodu weryfikacyjnego. Kliknij "Ponownie wyślij kod" poniżej lub spróbuj za chwilę.
                    </p>
                  ) : (
                    <p className="animate-pulse">Inicjowanie połączenia z serwerem i generowanie kodu...</p>
                  )}
                </div>
              ) : sendMethod === "sandbox" ? (
                <div className="text-slate-400 text-[11px] space-y-1">
                  <p>Aplikacja jest uruchomiona w trybie piaskownicy weryfikacyjnej. Możesz użyć wygenerowanego kodu:</p>
                  <p className="font-mono text-center text-sm font-black bg-indigo-950/40 text-indigo-300 py-1 rounded border border-indigo-500/20 my-1">{sandboxCode || "Ładowanie..."}</p>
                  <p className="text-[10px] text-slate-500">Aby włączyć dostawę na fizyczną skrzynkę pocztową, skonfiguruj <strong>RESEND_API_KEY</strong> lub klucze <strong>SMTP_*</strong> w panelu Secrets.</p>
                </div>
              ) : (
                <p className="text-slate-400 text-[11px]">
                  Kod został wysłany za pośrednictwem aktywnej usługi e-mail ({sendMethod === "resend" ? "Serwis Resend" : "Serwer SMTP"}). Sprawdź swoją skrzynkę odbiorczą oraz folder SPAM!
                </p>
              )}
            </div>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 max-w-sm mx-auto">
          <div>
            <label htmlFor="input-verification-code" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2 text-center font-mono">
              Wpisz 6-cyfrowy kod autoryzacji
            </label>
            <input
              id="input-verification-code"
              type="text"
              required
              maxLength={6}
              minLength={6}
              placeholder="000000"
              value={code}
              disabled={isConfirming}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, ""); // Allow only digits
                setCode(val);
                setErrorText(null);
                setFirebaseError(null);
              }}
              className="w-full text-center tracking-[0.5em] font-mono text-xl px-4 py-3 bg-slate-900 border border-slate-800 rounded-xl focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all text-white placeholder-slate-700 disabled:opacity-50"
            />
            
            {errorText && (
              <p id="verification-error" className="text-[11px] text-red-400 mt-2 text-center flex items-center gap-1 justify-center">
                <span>⚠️ {errorText}</span>
              </p>
            )}
          </div>

          <button
            id="verification-submit-btn"
            type="submit"
            disabled={isConfirming || code.length !== 6}
            className="w-full py-3 rounded-full bg-white hover:bg-slate-50 text-slate-950 font-bold text-center text-sm tracking-wider uppercase transition-all shadow-lg cursor-pointer flex items-center justify-center gap-2 disabled:opacity-50"
          >
            {isConfirming ? (
              <>
                <RefreshCw className="w-4 h-4 text-slate-950 animate-spin" />
                Tworzenie konta...
              </>
            ) : (
              <>
                <ShieldCheck className="w-4 h-4 text-slate-950" />
                Potwierdź e-mail i wejdź
              </>
            )}
          </button>
        </form>

        {/* Firebase Error & Guide box */}
        {firebaseError && (
          <div className="mt-5 p-4 rounded-xl bg-red-950/40 border border-red-900/60 text-slate-300 text-xs text-left max-w-sm mx-auto space-y-3 font-sans animate-fade-in">
            <div className="flex items-start gap-2 text-red-400">
              <AlertCircle className="w-4.5 h-4.5 shrink-0 mt-0.5" />
              <span className="font-bold leading-normal">Błąd rejestracji Firebase</span>
            </div>
            <p className="text-[11px] text-slate-400 leading-normal">
              {firebaseError}
            </p>

            {/* Step by step fix for email auth disabled */}
            {firebaseError.includes("E-mail/Hasło") && (
              <div className="bg-slate-950/60 rounded-lg p-3 border border-indigo-500/20 text-[11px] text-slate-300 space-y-2">
                <p className="font-bold text-indigo-400 flex items-center gap-1.5">
                  🔧 Jak to naprawić w Twojej konsoli:
                </p>
                <ol className="list-decimal pl-4 space-y-1 text-slate-400">
                  <li>
                    Przejdź do: <a href="https://console.firebase.google.com/" target="_blank" rel="noopener noreferrer" className="text-indigo-400 hover:underline font-bold">konsoli Firebase</a> i wybierz swój projekt.
                  </li>
                  <li>
                    W menu bocznym wejdź w sekcję <strong>Build &rarr; Authentication</strong>.
                  </li>
                  <li>
                    Przejdź do zakładki <strong>Sign-in method</strong> na górze ekranu.
                  </li>
                  <li>
                    Kliknij przycisk <strong>Add new provider</strong> i wybierz <strong>Email/Password</strong>.
                  </li>
                  <li>
                    Włącz opcję <strong>Email/Password</strong> (pierwszy przełącznik) i kliknij <strong>Save</strong>.
                  </li>
                </ol>
                <p className="text-indigo-300 font-medium text-[10px] mt-2 bg-indigo-500/5 p-1 rounded">
                  💡 Możesz też po prostu kliknąć przycisk "Powrót", a następnie wybrać <strong>Logowanie przez Google</strong> lub <strong>Szybkie logowanie demo 🚀</strong>, żeby od razu przetestować aplikację bez konfigurowania metod!
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="text-center pb-4 mt-6 flex flex-col items-center gap-2">
        <button
          id="verification-resend-btn"
          onClick={handleResendClick}
          disabled={isResending || isConfirming}
          className="text-xs text-indigo-400 hover:underline font-bold cursor-pointer bg-transparent border-none flex items-center gap-1.5 hover:text-indigo-300 disabled:opacity-40"
        >
          {isResending ? (
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <RefreshCw className="w-3.5 h-3.5" />
          )}
          Zgłoś ponowne wysłanie kodu
        </button>
        
      </div>
      {import.meta.env.DEV && showConfig && (
        <Modal
          onClose={() => setShowConfig(false)}
          ariaLabel="Konfiguracja serwera API"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-sm animate-fade-in"
        >
          <div className="w-full max-w-sm bg-slate-900 border border-slate-800 rounded-2xl p-5 shadow-2xl relative text-left">
            <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-1.5">
              <Settings className="w-4 h-4 text-indigo-400 animate-spin-slow" />
              Konfiguracja Serwera API
            </h3>
            <p className="text-[11px] text-slate-400 mb-4 leading-normal">
              Aby połączyć aplikację mobilną lub emulator z serwerem, wskaż właściwy adres URL backendu.
            </p>

            <div className="space-y-3 mb-4">
              {/* Presets */}
              <button
                type="button"
                onClick={() => setConfigUrl(DEFAULT_CLOUD_API_URL)}
                className="w-full text-left text-xs bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-indigo-500/30 p-2.5 rounded-xl transition-all flex items-center justify-between"
              >
                <div className="flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-indigo-400" />
                  <div>
                    <p className="font-semibold text-white text-[11px]">Chmura (Domyślny)</p>
                    <p className="text-[9px] text-slate-500 truncate max-w-[200px]">{DEFAULT_CLOUD_API_URL}</p>
                  </div>
                </div>
                {(configUrl === DEFAULT_CLOUD_API_URL || (!configUrl && getApiServerUrl() === DEFAULT_CLOUD_API_URL)) && <span className="text-indigo-400 font-bold text-[10px]">✔</span>}
              </button>

              <button
                type="button"
                onClick={() => setConfigUrl(DEFAULT_EMULATOR_API_URL)}
                className="w-full text-left text-xs bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-indigo-500/30 p-2.5 rounded-xl transition-all flex items-center justify-between"
              >
                <div className="flex items-center gap-2">
                  <Smartphone className="w-3.5 h-3.5 text-indigo-400" />
                  <div>
                    <p className="font-semibold text-white text-[11px]">Android Emulator (10.0.2.2)</p>
                    <p className="text-[9px] text-slate-500">{DEFAULT_EMULATOR_API_URL}</p>
                  </div>
                </div>
                {configUrl === DEFAULT_EMULATOR_API_URL && <span className="text-indigo-400 font-bold text-[10px]">✔</span>}
              </button>

              <button
                type="button"
                onClick={() => setConfigUrl("http://localhost:3000")}
                className="w-full text-left text-xs bg-slate-950 hover:bg-slate-800 border border-slate-800 hover:border-indigo-500/30 p-2.5 rounded-xl transition-all flex items-center justify-between"
              >
                <div className="flex items-center gap-2">
                  <Laptop className="w-3.5 h-3.5 text-indigo-400" />
                  <div>
                    <p className="font-semibold text-white text-[11px]">Localhost (3000)</p>
                    <p className="text-[9px] text-slate-500">http://localhost:3000</p>
                  </div>
                </div>
                {configUrl === "http://localhost:3000" && <span className="text-indigo-400 font-bold text-[10px]">✔</span>}
              </button>
            </div>

            {/* Manual input */}
            <div className="space-y-1.5 mb-5">
              <label htmlFor="dev-custom-server-url" className="block text-[10px] font-semibold text-slate-500 uppercase tracking-wider">
                Własny adres URL (np. IP komputera)
              </label>
              <input
                id="dev-custom-server-url"
                type="text"
                placeholder="http://192.168.1.100:3000"
                value={configUrl}
                onChange={(e) => setConfigUrl(e.target.value)}
                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-xs focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 text-white font-mono"
              />
              <p className="text-[9px] text-slate-500 leading-normal">
                Wpisz <code>http://[IP_TWOJEGO_PC]:3000</code> jeśli testujesz na prawdziwym telefonie w tej samej sieci Wi-Fi.
              </p>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2 justify-end">
              <button
                type="button"
                onClick={() => setShowConfig(false)}
                className="px-3 py-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-white text-xs cursor-pointer"
              >
                Anuluj
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = configUrl.trim();
                  if (target) {
                    localStorage.setItem("API_SERVER_URL", target);
                  } else {
                    localStorage.removeItem("API_SERVER_URL");
                  }
                  setShowConfig(false);
                  window.location.reload(); // reload to retrigger API fetch on mount
                }}
                className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5" />
                Zapisz i przeładuj
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

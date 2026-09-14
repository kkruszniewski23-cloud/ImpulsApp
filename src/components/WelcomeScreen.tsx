import React, { memo } from "react";
import { ChevronRight } from "lucide-react";

interface WelcomeScreenProps {
  currentSlide: number;
  onSelectSlide: (index: number) => void;
  onCreateAccount: () => void;
  onGoToLogin: () => void;
  onGoogleSignIn: () => void;
  onAppleSignIn: () => void;
}

function WelcomeScreen({
  currentSlide,
  onSelectSlide,
  onCreateAccount,
  onGoToLogin,
  onGoogleSignIn,
  onAppleSignIn
}: WelcomeScreenProps) {
  return (
    <div className="flex flex-col h-full justify-between bg-[#FAF6F0] px-6 py-4 md:py-8 text-[#2D2926] overflow-y-auto scrollbar-none">

      {/* Top Brand Header */}
      <div className="flex flex-col items-center justify-center pt-1 pb-2 md:pb-4">
        <img
          src="/bolt-logo.png"
          alt="Impuls Logo"
          className="w-8 h-8 object-contain aspect-square"
          referrerPolicy="no-referrer"
        />
        <span className="text-[10px] md:text-xs font-bold text-[#3B2314]/70 uppercase tracking-[0.25em] mt-1 font-sans">Impuls</span>
      </div>

      {/* Carousel UI (Top Section) */}
      <div className="flex-1 flex flex-col justify-center min-h-0 py-1 md:py-2">
        {/* Carousel Overflow wrapper */}
        <div className="relative w-full overflow-hidden mb-3 md:mb-6">
          <div
            className="flex transition-transform duration-500 ease-in-out"
            style={{ transform: `translateX(-${currentSlide * 100}%)` }}
          >
            {/* Slide 1 */}
            <div className="w-full shrink-0 flex flex-col items-center text-center px-4">
              <div className="mb-3 md:mb-6 flex items-center justify-center">
                <div className="w-24 h-24 md:w-32 md:h-32 rounded-full bg-[#F5EBE1] border-2 border-[#C5A377]/40 shadow-xl flex items-center justify-center hover:scale-105 transition-transform duration-300">
                  {/* Lightning bolt with custom fill to prevent CSS color overrides */}
                  <svg viewBox="0 0 100 100" className="w-14 h-14 md:w-18 md:h-18">
                    <polygon
                      points="55,12 37,52 49,52 45,88 63,44 50,44"
                      fill="#C5A377"
                      stroke="#C5A377"
                      strokeWidth="0.5"
                      strokeLinejoin="round"
                    />
                  </svg>
                </div>
              </div>
              <h2 className="text-lg md:text-xl font-bold tracking-tight text-[#1E3932] mb-1 md:mb-2 font-sans">
                Spersonalizowane wyzwania
              </h2>
              <p className="text-xs md:text-sm text-slate-600 leading-relaxed max-w-xs font-sans">
                Spersonalizowane do Twoich celów każdego dnia
              </p>
            </div>

            {/* Slide 2 */}
            <div className="w-full shrink-0 flex flex-col items-center text-center px-4">
              <div className="mb-3 md:mb-6 flex items-center justify-center">
                <div className="w-24 h-24 md:w-32 md:h-32 rounded-full bg-[#F5EBE1] border-2 border-[#C5A377]/40 shadow-xl flex items-center justify-center hover:scale-105 transition-transform duration-300">
                  {/* Users icon with custom stroke to prevent CSS color overrides */}
                  <svg viewBox="0 0 24 24" className="w-14 h-14 md:w-18 md:h-18" fill="none">
                    <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" stroke="#C5A377" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <circle cx="9" cy="7" r="4" stroke="#C5A377" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M23 21v-2a4 4 0 0 0-3-3.87" stroke="#C5A377" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M16 3.13a4 4 0 0 1 0 7.75" stroke="#C5A377" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
              </div>
              <h2 className="text-lg md:text-xl font-bold tracking-tight text-[#1E3932] mb-1 md:mb-2 font-sans">
                Społeczność
              </h2>
              <p className="text-xs md:text-sm text-slate-600 leading-relaxed max-w-xs font-sans">
                Dziel się sukcesami i bądź odpowiedzialny
              </p>
            </div>

            {/* Slide 3 */}
            <div className="w-full shrink-0 flex flex-col items-center text-center px-4">
              <div className="mb-3 md:mb-6 flex items-center justify-center">
                <div className="w-24 h-24 md:w-32 md:h-32 rounded-full bg-[#F5EBE1] border-2 border-[#C5A377]/40 shadow-xl flex items-center justify-center hover:scale-105 transition-transform duration-300">
                  {/* Badge/Award medal icon with custom stroke to prevent CSS color overrides */}
                  <svg viewBox="0 0 24 24" className="w-14 h-14 md:w-18 md:h-18" fill="none">
                    <circle cx="12" cy="8" r="7" stroke="#C5A377" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    <path d="M8.21 13.89L7 23l5-3 5 3-1.21-9.12" stroke="#C5A377" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
              </div>
              <h2 className="text-lg md:text-xl font-bold tracking-tight text-[#1E3932] mb-1 md:mb-2 font-sans">
                Grywalizacja
              </h2>
              <p className="text-xs md:text-sm text-slate-600 leading-relaxed max-w-xs font-sans">
                XP, odznaki, serie dni, rankingi
              </p>
            </div>
          </div>
        </div>

        {/* Pagination Dots */}
        <div className="flex justify-center gap-2 mb-3 md:mb-6">
          {[0, 1, 2].map((idx) => (
            <button
              key={idx}
              onClick={() => onSelectSlide(idx)}
              className={`w-2 h-2 rounded-full transition-all duration-300 cursor-pointer ${
                currentSlide === idx ? "bg-[#C5A377] w-5" : "bg-[#C5A377]/25 hover:bg-[#C5A377]/45"
              }`}
              aria-label={`Slide ${idx + 1}`}
            />
          ))}
        </div>
      </div>

      {/* Interactive bottom buttons */}
      <div className="space-y-2 md:space-y-3 pt-1 md:pt-2">
        <button
          id="start-registration-trigger"
          onClick={onCreateAccount}
          className="w-full py-2.5 md:py-3.5 rounded-full bg-white hover:bg-slate-50 text-slate-950 font-extrabold text-xs md:text-sm tracking-wider uppercase text-center shadow-lg shadow-indigo-500/5 flex items-center justify-center gap-2 hover:opacity-90 transition-all cursor-pointer font-sans"
        >
          Utwórz konto <ChevronRight className="w-4 h-4 md:w-4.5 md:h-4.5" />
        </button>

        <button
          id="start-login-trigger"
          onClick={onGoToLogin}
          className="w-full py-2 md:py-3 rounded-full border border-slate-800 bg-slate-900 text-slate-300 font-bold text-[11px] md:text-xs tracking-wider uppercase text-center hover:bg-slate-800 hover:text-white transition-all cursor-pointer font-sans"
        >
          Mam już konto — zaloguj się
        </button>

        <div className="relative my-1 md:my-2">
          <div className="absolute inset-0 flex items-center"><span className="w-full border-t border-slate-800" /></div>
          <div className="relative flex justify-center text-[9px] uppercase"><span className="bg-[#FAF6F0] px-3 font-mono font-bold text-[#2D2926]/60 tracking-wider">LUB</span></div>
        </div>

        <button
          id="btn-apple-quick"
          onClick={onAppleSignIn}
          className="w-full py-2 md:py-3 rounded-full border border-slate-800 bg-slate-900 hover:bg-slate-850 text-white font-extrabold text-[11px] md:text-xs tracking-wider uppercase text-center flex items-center justify-center gap-2 md:gap-2.5 transition-all cursor-pointer font-sans"
        >
          <svg className="w-3.5 h-3.5 md:w-4 md:h-4 text-white fill-current" viewBox="0 0 24 24">
            <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 4.17c.66-.81 1.11-1.93.99-3.06-.96.04-2.13.64-2.82 1.45-.6.69-1.12 1.84-.98 2.94.1.08.21.12.33.12.91 0 2.02-.57 2.48-1.45z"/>
          </svg>
          Kontynuuj z Apple
        </button>

        <button
          id="btn-google-quick"
          onClick={onGoogleSignIn}
          className="w-full py-2 md:py-3 rounded-full border border-slate-800 bg-slate-900 hover:bg-slate-850 text-white font-extrabold text-[11px] md:text-xs tracking-wider uppercase text-center flex items-center justify-center gap-2 md:gap-2.5 transition-all cursor-pointer font-sans"
        >
          <svg className="w-3.5 h-3.5 md:w-4 md:h-4 text-white fill-current" viewBox="0 0 24 24">
            <path d="M12.24 10.285V14.4h6.887c-.648 2.41-2.519 4.114-5.136 4.114-3.55 0-6.45-2.9-6.45-6.45s2.9-6.45 6.45-6.45c1.624 0 3.096.6 4.248 1.572l3.12-3.12C19.29 2.16 15.93 1 12.24 1 5.922 1 1 5.922 1 12.24s4.922 11.24 11.24 11.24c6.31 0 11.24-4.93 11.24-11.24 0-.693-.07-1.372-.19-2.035H12.24z"/>
          </svg>
          Kontynuuj z Google
        </button>

      </div>
    </div>
  );
}

export default memo(WelcomeScreen);

import React, { useState, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { UserPreferences } from "../types";
import { Briefcase, TrendingUp, DollarSign, Dumbbell, Clock, Heart, Users, Cpu, Palette, Flame, BookOpen, ChevronRight, User, Mail, Lock, Eye, EyeOff, Loader, AlertCircle, CheckCircle2 } from "lucide-react";
import { functions, CALLABLE_TIMEOUT_MS } from "../firebase";
import { httpsCallable } from "firebase/functions";
import { useOnlineStatus } from "../hooks/useOnlineStatus";

interface OnboardingProps {
  onComplete: (prefs: UserPreferences) => void;
  onBackToWelcome?: () => void;
  // Audit round 16: set when the account already exists via Google/Apple
  // sign-in. The email/password fields used to be mandatory here anyway --
  // the password was then silently discarded, and the typed email (not the
  // Google one) was stored as the account's email.
  socialEmail?: string | null;
}

export default function Onboarding({ onComplete, onBackToWelcome, socialEmail }: OnboardingProps) {
  const isSocial = !!socialEmail;
  const { t } = useTranslation();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [selectedInterests, setSelectedInterests] = useState<string[]>([]);
  const [selectedGoals, setSelectedGoals] = useState<string[]>([]);
  
  // Form fields
  const [name, setName] = useState("");
  const [nickname, setNickname] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [ageRange, setAgeRange] = useState("25-34");

  // Nickname checking states
  const [isCheckingNickname, setIsCheckingNickname] = useState(false);
  const [isNicknameTaken, setIsNicknameTaken] = useState(false);
  const [nicknameError, setNicknameError] = useState("");
  const [nicknameSuccess, setNicknameSuccess] = useState("");
  const isOnline = useOnlineStatus();

  // Found while live-testing registration: this used to query /users
  // directly, but firestore.rules requires isSignedIn() to list that
  // collection, and this check necessarily runs before the account (and its
  // auth session) exists -- every call has always failed with
  // permission-denied in production, so nickname uniqueness was never
  // actually enforced pre-signup. A callable running server-side under the
  // Admin SDK works for a not-yet-authenticated caller.
  const checkNicknameUnique = async (nick: string) => {
    const normalizedNickname = nick.trim().toLowerCase();
    if (!normalizedNickname || normalizedNickname.length < 3) {
      return true;
    }
    const callCheckNickname = httpsCallable(functions, "checkNicknameAvailable", { timeout: CALLABLE_TIMEOUT_MS });
    const result = await callCheckNickname({ nickname: normalizedNickname });
    return (result.data as { available: boolean }).available;
  };

  useEffect(() => {
    const normalized = nickname.trim().toLowerCase();
    if (!normalized || normalized.length < 3) {
      setIsCheckingNickname(false);
      setIsNicknameTaken(false);
      setNicknameError(normalized.length > 0 ? t("onboarding.step3.nicknameTooShort") : "");
      setNicknameSuccess("");
      return;
    }

    setIsCheckingNickname(true);
    setIsNicknameTaken(false);
    setNicknameError("");
    setNicknameSuccess("");

    const delayDebounceFn = setTimeout(async () => {
      // Security/perf audit (2026-09-18, round 13): fail fast instead of
      // leaving the "sprawdzanie..." spinner running for ~70s before the
      // SDK's default httpsCallable timeout finally surfaces a generic
      // error -- see useOnlineStatus's own comment for why this is a
      // best-effort, not authoritative, signal.
      if (!isOnline) {
        setIsCheckingNickname(false);
        setIsNicknameTaken(false);
        setNicknameSuccess("");
        setNicknameError(t("onboarding.step3.nicknameCheckFailed"));
        return;
      }
      try {
        const isUnique = await checkNicknameUnique(normalized);
        if (!isUnique) {
          setIsNicknameTaken(true);
          setNicknameError(t("onboarding.step3.nicknameTaken"));
          setNicknameSuccess("");
        } else {
          setIsNicknameTaken(false);
          setNicknameError("");
          setNicknameSuccess(t("onboarding.step3.nicknameAvailable"));
        }
      } catch (error: any) {
        console.error("FIREBASE NICKNAME CHECK ERROR:", error?.code, error?.message);
        if (error?.code === "permission-denied") {
          setNicknameError(t("onboarding.step3.nicknamePermissionError"));
        } else {
          setNicknameError(t("onboarding.step3.nicknameCheckFailed"));
        }
      } finally {
        setIsCheckingNickname(false);
      }
    }, 500);

    return () => clearTimeout(delayDebounceFn);
  }, [nickname, t, isOnline]);

  // Walidacja haseł w czasie rzeczywistym
  const hasMinLength = password.length >= 8;
  const hasUppercase = /[A-Z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSpecialChar = /[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password);
  const passwordsMatch = password === confirmPassword && password.length > 0;
  
  const isPasswordValid = hasMinLength && hasUppercase && hasDigit && hasSpecialChar && passwordsMatch;
  const credentialsOk = isSocial || (!!email.trim() && isPasswordValid);
  const [difficulty, setDifficulty] = useState<"beginner" | "intermediate" | "advanced" | "expert">("intermediate");
  // audit E5: no acceptance was ever collected or recorded at registration,
  // despite Regulamin/Polityka Prywatności existing as linked documents --
  // there was no proof of consent. Required before account creation can
  // proceed; App.tsx records the moment this was checked (policyAcceptedAt)
  // into the account's private/pii doc, and firestore.rules requires that
  // field to be present on account creation.
  const [policyAccepted, setPolicyAccepted] = useState(false);

  const interestsList = [
    { name: "Biznes", icon: Briefcase },
    { name: "Sprzedaż", icon: TrendingUp },
    { name: "Finanse", icon: DollarSign },
    { name: "Fitness", icon: Dumbbell },
    { name: "Produktywność", icon: Clock },
    { name: "Relacje", icon: Heart },
    { name: "Przywództwo", icon: Users },
    { name: "Technologia", icon: Cpu },
    { name: "Kreatywność", icon: Palette },
    { name: "Uważność", icon: Flame },
    { name: "Edukacja", icon: BookOpen },
    { name: "Przedsiębiorczość", icon: Briefcase },
  ];

  const goalsList = [
    "Budować lepsze codzienne nawyki",
    "Awansować w karierze",
    "Poprawić zdrowie i kondycję",
    "Rozwijać swój biznes",
    "Wzmocnić siłę psychiczną",
    "Budować silniejsze relacje",
    "Uczyć się nowych umiejętności każdego dnia"
  ];

  const toggleInterest = (interest: string) => {
    if (selectedInterests.includes(interest)) {
      setSelectedInterests(selectedInterests.filter(i => i !== interest));
    } else {
      setSelectedInterests([...selectedInterests, interest]);
    }
  };

  const toggleGoal = (goal: string) => {
    if (selectedGoals.includes(goal)) {
      setSelectedGoals(selectedGoals.filter(g => g !== goal));
    } else {
      setSelectedGoals([...selectedGoals, goal]);
    }
  };

  return (
    <div className="flex flex-col h-full bg-slate-950 text-white">
      {/* Progress Bar / Indicator */}
      <div className="pt-6 px-6">
        <div className="flex justify-between text-xs text-slate-400 mb-2">
          <span>{t("onboarding.stepIndicator", { step })}</span>
          <span className="font-mono text-indigo-400 font-semibold">
            {t(`onboarding.stepLabel.${step}`)}
          </span>
        </div>
        <div className="h-1 bg-slate-800 rounded-full overflow-hidden">
          <div 
            className="h-full bg-gradient-to-r from-indigo-500 to-indigo-600 transition-all duration-300"
            style={{ width: `${(step / 3) * 100}%` }}
          />
        </div>
      </div>

      {step === 1 && (
        <div className="flex flex-col flex-1 px-6 pt-8 pb-6 overflow-y-auto justify-between">
          <div>
            {onBackToWelcome && (
              <div className="mb-4">
                <button
                  id="btn-back-to-welcome"
                  type="button"
                  onClick={onBackToWelcome}
                  className="text-xs text-slate-400 hover:text-white cursor-pointer bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg flex items-center gap-1 font-sans"
                >
                  {t("onboarding.backToLogin")}
                </button>
              </div>
            )}
            <h2 id="q-interests-title" className="text-2xl font-bold tracking-tight text-white mb-2 font-sans">
              {t("onboarding.step1.title")}
            </h2>
            <p className="text-sm text-slate-400 mb-6">
              {t("onboarding.step1.subtitle")}
            </p>

            <div className="grid grid-cols-2 gap-3">
              {interestsList.map((interest) => {
                const Icon = interest.icon;
                const isSelected = selectedInterests.includes(interest.name);
                return (
                  <button
                    key={interest.name}
                    id={`interest-btn-${interest.name}`}
                    type="button"
                    onClick={() => toggleInterest(interest.name)}
                    className={`flex items-center gap-3 px-4 py-3.5 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected 
                        ? "bg-gradient-to-br from-indigo-500/20 to-indigo-600/10 border-indigo-500 text-white shadow-lg shadow-indigo-500/10" 
                        : "bg-slate-900 border-slate-800/80 hover:border-slate-700 hover:bg-slate-800/60 text-slate-300"
                    }`}
                  >
                    <Icon className={`w-5 h-5 ${isSelected ? "text-indigo-400" : "text-slate-400"}`} />
                    <span className="text-sm font-medium">{interest.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-8 pt-4 border-t border-slate-900">
            <div className="text-xs text-slate-500 mb-3 text-center">
              {selectedInterests.length === 0
                ? t("onboarding.step1.hintNone")
                : t("onboarding.step1.hintCount", { count: selectedInterests.length })}
            </div>
            <button
              id="next-step-1"
              type="button"
              disabled={selectedInterests.length === 0}
              onClick={() => setStep(2)}
              className={`w-full flex items-center justify-center gap-2 py-4 rounded-xl font-semibold text-base transition-all duration-300 ${
                selectedInterests.length > 0
                  ? "bg-white text-slate-950 hover:bg-indigo-50 shadow-lg shadow-indigo-500/10 cursor-pointer"
                  : "bg-slate-800 text-slate-500 cursor-not-allowed"
              }`}
            >
              {t("onboarding.next")} <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col flex-1 px-6 pt-8 pb-6 overflow-y-auto justify-between">
          <div>
            <div className="flex items-center gap-2 mb-2">
              <button 
                id="back-to-step-1"
                onClick={() => setStep(1)} 
                className="text-slate-400 hover:text-white text-xs cursor-pointer"
              >
                {t("onboarding.back")}
              </button>
            </div>
            <h2 id="q-goals-title" className="text-2xl font-bold tracking-tight text-white mb-2">
              {t("onboarding.step2.title")}
            </h2>
            <p className="text-sm text-slate-400 mb-6">
              {t("onboarding.step2.subtitle")}
            </p>

            <div className="flex flex-col gap-3">
              {goalsList.map((goal) => {
                const isSelected = selectedGoals.includes(goal);
                return (
                  <button
                    key={goal}
                    id={`goal-btn-${goal.replace(/\s+/g, '-')}`}
                    type="button"
                    onClick={() => toggleGoal(goal)}
                    className={`flex items-center justify-between p-4 rounded-xl border text-left transition-all cursor-pointer ${
                      isSelected 
                        ? "bg-gradient-to-r from-indigo-500/10 to-transparent border-indigo-500 text-white" 
                        : "bg-slate-900 border-slate-800/80 hover:border-slate-700 text-slate-300"
                    }`}
                  >
                    <span className="text-sm font-medium pr-4">{goal}</span>
                    <div className={`w-5 h-5 rounded-md flex items-center justify-center border transition-all ${
                      isSelected ? "bg-indigo-500 border-indigo-500" : "border-slate-700"
                    }`}>
                      {isSelected && (
                        <svg className="w-3.5 h-3.5 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3}>
                           <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
                        </svg>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="mt-8 pt-4 border-t border-slate-900">
            <div className="text-xs text-slate-500 mb-3 text-center">
              {selectedGoals.length === 0
                ? t("onboarding.step2.hintNone")
                : t("onboarding.step2.hintCount", { count: selectedGoals.length })}
            </div>
            <button
              id="next-step-2"
              type="button"
              disabled={selectedGoals.length === 0}
              onClick={() => setStep(3)}
              className={`w-full flex items-center justify-center gap-2 py-4 rounded-xl font-semibold text-base transition-all duration-300 ${
                selectedGoals.length > 0
                  ? "bg-white text-slate-950 hover:bg-slate-50 shadow-lg cursor-pointer"
                  : "bg-slate-800 text-slate-500 cursor-not-allowed"
              }`}
            >
              {t("onboarding.next")} <ChevronRight className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="flex flex-col flex-1 px-6 pt-6 pb-6 overflow-y-auto">
          <div className="flex items-center gap-2 mb-2">
            <button 
              id="back-to-step-2"
              onClick={() => setStep(2)} 
              className="text-slate-400 hover:text-white text-xs cursor-pointer"
            >
              {t("onboarding.back")}
            </button>
          </div>
          <h2 id="register-title" className="text-2xl font-bold tracking-tight text-white mb-1">
            {t("onboarding.step3.title")}
          </h2>
          <p className="text-sm text-slate-400 mb-5">
            {t("onboarding.step3.subtitle")}
          </p>

          <form onSubmit={(e) => { e.preventDefault(); }} className="space-y-4 flex-1">
            {/* Name */}
            <div>
              <label htmlFor="input-name" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
                {t("onboarding.step3.nameLabel")}
              </label>
              <div className="relative">
                <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-slate-500" />
                <input
                  id="input-name"
                  type="text"
                  required
                  placeholder=""
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-slate-900 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all text-white placeholder-slate-600"
                />
              </div>
            </div>

            {/* Nickname */}
            <div>
              <label htmlFor="input-nickname" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5 flex items-center justify-between">
                <span>{t("onboarding.step3.nicknameLabel")}</span>
                <span className="text-[10px] text-slate-500 lowercase font-mono">{t("onboarding.step3.nicknameHint")}</span>
              </label>
              <div className="relative">
                <User className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-indigo-400" />
                <input
                  id="input-nickname"
                  type="text"
                  required
                  placeholder=""
                  value={nickname}
                  onChange={(e) => setNickname(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))}
                  className="w-full pl-11 pr-4 py-3 bg-slate-900 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all text-white font-mono placeholder-slate-600"
                />
              </div>
              {/* Sprawdzanie unikalności nicku */}
              {isCheckingNickname && (
                <div className="flex items-center gap-1.5 mt-1.5 text-xs text-slate-400 font-mono">
                  <Loader className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                  <span>{t("onboarding.step3.nicknameChecking")}</span>
                </div>
              )}
              {!isCheckingNickname && nicknameError && (
                <div className="flex items-center gap-1.5 mt-1.5 text-xs text-red-400 font-mono">
                  <AlertCircle className="w-3.5 h-3.5 text-red-400" />
                  <span>{nicknameError}</span>
                </div>
              )}
              {!isCheckingNickname && nicknameSuccess && (
                <div className="flex items-center gap-1.5 mt-1.5 text-xs text-emerald-400 font-mono">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{nicknameSuccess}</span>
                </div>
              )}
            </div>

            {!isSocial && (<>
            {/* Email */}
            <div>
              <label htmlFor="input-email" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
                {t("onboarding.step3.emailLabel")}
              </label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-slate-500" />
                <input
                  id="input-email"
                  type="email"
                  required
                  placeholder=""
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="w-full pl-11 pr-4 py-3 bg-slate-900 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all text-white placeholder-slate-600"
                />
              </div>
            </div>

            {/* Password */}
            <div>
              <label htmlFor="input-password" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5 flex justify-between">
                <span>{t("onboarding.step3.passwordLabel")}</span>
                <span className="text-[10px] text-slate-500 font-mono">{t("onboarding.step3.passwordHint")}</span>
              </label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-slate-500" />
                <input
                  id="input-password"
                  type={showPassword ? "text" : "password"}
                  required
                  placeholder={t("onboarding.step3.passwordPlaceholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full pl-11 pr-11 py-3 bg-slate-900 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none focus:ring-1 focus:ring-indigo-500 transition-all text-white placeholder-slate-600"
                />
                <button
                  id="toggle-pass-visibility"
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {/* Dynamic Real-time strength check list */}
              {password.length > 0 && (
                <div className="mt-2.5 p-3 rounded-xl bg-slate-900/30 border border-slate-900/60 space-y-1.5 text-[11px] font-sans">
                  <div className="text-[10px] uppercase font-bold tracking-wider text-slate-500 mb-1">{t("onboarding.step3.passwordStrengthTitle")}</div>
                  <div className="flex items-center gap-2">
                    <span id="chk-length" className={`w-2 h-2 rounded-full ${hasMinLength ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`} />
                    <span className={hasMinLength ? "text-slate-300" : "text-slate-500"}>{t("onboarding.step3.passwordRuleLength", { count: password.length })}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span id="chk-uppercase" className={`w-2 h-2 rounded-full ${hasUppercase ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`} />
                    <span className={hasUppercase ? "text-slate-300" : "text-slate-500"}>{t("onboarding.step3.passwordRuleUppercase")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span id="chk-digit" className={`w-2 h-2 rounded-full ${hasDigit ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`} />
                    <span className={hasDigit ? "text-slate-300" : "text-slate-500"}>{t("onboarding.step3.passwordRuleDigit")}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span id="chk-special" className={`w-2 h-2 rounded-full ${hasSpecialChar ? "bg-emerald-500 animate-pulse" : "bg-red-500"}`} />
                    <span className={hasSpecialChar ? "text-slate-300" : "text-slate-500"}>{t("onboarding.step3.passwordRuleSpecial")}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Confirm Password */}
            <div>
              <label htmlFor="input-confirm-password" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5 flex justify-between">
                <span>{t("onboarding.step3.confirmPasswordLabel")}</span>
                {confirmPassword.length > 0 && !passwordsMatch && (
                  <span className="text-[10px] text-red-400 font-semibold font-mono">{t("onboarding.step3.passwordsMismatch")}</span>
                )}
                {confirmPassword.length > 0 && passwordsMatch && (
                  <span className="text-[10px] text-emerald-400 font-semibold font-mono">{t("onboarding.step3.passwordsMatch")}</span>
                )}
              </label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-slate-500" />
                <input
                  id="input-confirm-password"
                  type={showConfirmPassword ? "text" : "password"}
                  required
                  placeholder={t("onboarding.step3.confirmPasswordPlaceholder")}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className={`w-full pl-11 pr-11 py-3 bg-slate-900 border rounded-xl text-sm focus:outline-none transition-all text-white placeholder-slate-600 ${
                    confirmPassword.length > 0 
                      ? passwordsMatch 
                        ? "border-emerald-500/50 focus:border-emerald-500" 
                        : "border-red-500/50 focus:border-red-500"
                      : "border-slate-800 focus:border-indigo-500"
                  }`}
                />
                <button
                  id="toggle-confirm-pass-visibility"
                  type="button"
                  onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-white cursor-pointer"
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
            </>)}

            {/* Age Segment */}
            <div>
              {/* audit H5: this labels a group of buttons, not one input --
                  <label> semantically implies a single associated control,
                  so a heading + aria-labelledby on the group is the correct
                  pairing instead of htmlFor (which would have nothing valid
                  to point to). */}
              <div id="lbl-age" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">
                {t("onboarding.step3.ageRangeLabel")}
              </div>
              <div role="group" aria-labelledby="lbl-age" className="grid grid-cols-3 gap-2">
                {/* Audit round 20: minimum age is 16 (owner decision; Polish GDPR consent age). */}
                {["16-17", "18-24", "25-34", "35-44", "45-54", "55+"].map((age) => (
                  <button
                    key={age}
                    id={`age-btn-${age.replace(/\s+/g, '-')}`}
                    type="button"
                    onClick={() => setAgeRange(age)}
                    className={`py-2 rounded-lg text-xs font-medium border cursor-pointer transition-all ${
                      ageRange === age 
                        ? "border-indigo-500 bg-indigo-500/10 text-white" 
                        : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-white hover:border-slate-700"
                    }`}
                  >
                    {age}
                  </button>
                ))}
              </div>
            </div>

            {/* Difficulty Level with Details */}
            <div>
              <div id="lbl-diff" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">
                {t("onboarding.step3.difficultyLabel")}
              </div>
              <div className="p-3 bg-indigo-500/10 border border-indigo-500/20 rounded-xl mb-3 text-[11px] text-indigo-300 leading-normal">
                ⚡ <strong>{t("onboarding.step3.difficultyXpInfoBold")}</strong> {t("onboarding.step3.difficultyXpInfo")}
              </div>
              <div role="group" aria-labelledby="lbl-diff" className="space-y-2">
                {(["beginner", "intermediate", "advanced", "expert"] as const).map((diffKey) => {
                  const diffLevel = {
                    key: diffKey,
                    name: t(`onboarding.step3.difficulty.${diffKey}.name`),
                    desc: t(`onboarding.step3.difficulty.${diffKey}.desc`),
                    reward: t(`onboarding.step3.difficulty.${diffKey}.reward`)
                  };
                  return (
                  <button
                    key={diffLevel.key}
                    id={`diff-btn-${diffLevel.key}`}
                    type="button"
                    onClick={() => setDifficulty(diffLevel.key as any)}
                    className={`w-full text-left p-3 rounded-xl border flex items-start gap-3 transition-all cursor-pointer ${
                      difficulty === diffLevel.key
                        ? "border-indigo-500 bg-gradient-to-r from-indigo-500/10 to-transparent text-white"
                        : "border-slate-800/80 bg-slate-900/60 text-slate-400 hover:text-white hover:border-slate-750"
                    }`}
                  >
                    <div className="pt-0.5">
                      <div className={`w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center ${
                        difficulty === diffLevel.key ? "border-indigo-500" : "border-slate-700"
                      }`}>
                        {difficulty === diffLevel.key && <div className="w-1.5 h-1.5 rounded-full bg-indigo-500" />}
                      </div>
                    </div>
                    <div className="flex-1">
                      <div className="flex justify-between items-baseline mb-0.5">
                        <div className="text-sm font-semibold text-white">{diffLevel.name}</div>
                        <div className="text-[10px] font-mono font-bold text-indigo-400">{diffLevel.reward}</div>
                      </div>
                      <div className="text-xs text-slate-400 leading-snug">{diffLevel.desc}</div>
                    </div>
                  </button>
                  );
                })}
              </div>
            </div>

            {/* Acceptance checkbox (audit E5) */}
            <label
              id="policy-acceptance-checkbox"
              className="flex items-start gap-2.5 pt-2 cursor-pointer select-none"
            >
              <input
                type="checkbox"
                checked={policyAccepted}
                onChange={(e) => setPolicyAccepted(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-slate-700 bg-slate-900 accent-indigo-500 cursor-pointer flex-shrink-0"
              />
              <span className="text-xs text-slate-400 leading-relaxed">
                {t("onboarding.step3.consentPrefix")}{" "}
                <a
                  href="https://impulsapp.pl/regulamin.html"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="text-indigo-400 font-semibold hover:underline"
                >
                  {t("onboarding.step3.consentTerms")}
                </a>{" "}
                {t("onboarding.step3.consentAnd")}{" "}
                <a
                  href="https://impulsapp.pl/polityka-prywatnosci.html"
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="text-indigo-400 font-semibold hover:underline"
                >
                  {t("onboarding.step3.consentPrivacy")}
                </a>{" "}
                {t("onboarding.step3.consentSuffix")}
              </span>
            </label>

            <div className="pt-4 pb-2">
              <button
                id="submit-onboarding"
                type="button"
                disabled={
                  !name.trim() ||
                  !nickname.trim() ||
                  nickname.trim().length < 3 ||
                  isNicknameTaken ||
                  isCheckingNickname ||
                  !credentialsOk ||
                  !policyAccepted
                }
                onClick={() => {
                  if (
                    name.trim() &&
                    nickname.trim() &&
                    nickname.trim().length >= 3 &&
                    !isNicknameTaken &&
                    !isCheckingNickname &&
                    credentialsOk &&
                    policyAccepted
                  ) {
                    onComplete({
                      name: name.trim(),
                      nickname: nickname.trim().toLowerCase(),
                      email: isSocial ? (socialEmail as string) : email.trim(),
                      password: isSocial ? "" : password,
                      interests: selectedInterests,
                      goals: selectedGoals,
                      ageRange,
                      difficulty,
                      policyAccepted: true
                    });
                  }
                }}
                className={`w-full py-4 rounded-xl font-bold text-center text-base transition-all ${
                  name.trim() &&
                  nickname.trim() &&
                  nickname.trim().length >= 3 &&
                  !isNicknameTaken &&
                  !isCheckingNickname &&
                  credentialsOk &&
                  policyAccepted
                    ? "bg-white text-slate-950 hover:bg-slate-50 shadow-lg cursor-pointer"
                    : "bg-slate-800 text-slate-500 cursor-not-allowed"
                }`}
              >
                {t("onboarding.step3.submit")}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

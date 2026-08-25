import React, { useState } from "react";
import { Zap, TrendingUp, Award, ChevronRight, Check } from "lucide-react";

interface OnboardingScreenProps {
  onComplete: () => void;
}

interface OnboardingStep {
  title: string;
  description: string;
  badge: string;
  icon: React.ReactNode;
}

export default function OnboardingScreen({ onComplete }: OnboardingScreenProps) {
  const [currentStep, setCurrentStep] = useState(0);

  const steps: OnboardingStep[] = [
    {
      title: "Osobiste Mistrzostwo",
      description: "Śledź swoje codzienne wyzwania. Od satysfakcjonujących treningów po świadome i konsekwentne dbanie o nawyki. Twój streak to Twoja siła.",
      badge: "KONSEKWENCJA",
      icon: (
        <div className="w-20 h-20 rounded-3xl bg-[#2D6A4F]/10 border border-[#2D6A4F]/20 flex items-center justify-center text-[#2D6A4F] shadow-lg shadow-[#2D6A4F]/5">
          <Zap className="w-10 h-10 stroke-[2.5]" />
        </div>
      ),
    },
    {
      title: "Elitarna Ścieżka Rozwoju",
      description: "Optymalizuj swój dzień. Zarządzaj swoimi celami, rozwijaj kluczowe kompetencje osobiste i realizuj ambitne cele życiowe.",
      badge: "EFEKTYWNOŚĆ",
      icon: (
        <div className="w-20 h-20 rounded-3xl bg-indigo-50 border border-indigo-100 flex items-center justify-center text-indigo-600 shadow-lg shadow-indigo-100">
          <TrendingUp className="w-10 h-10 stroke-[2.5]" />
        </div>
      ),
    },
    {
      title: "Dołącz do Społeczności",
      description: "Zdobywaj odznaki za konsekwencję. Rywalizuj z innymi w duchu wspierającej grywalizacji i utrzymaj wspaniałe nawyki każdego dnia.",
      badge: "SPOŁECZNOŚĆ",
      icon: (
        <div className="w-20 h-20 rounded-3xl bg-amber-50 border border-amber-100 flex items-center justify-center text-amber-600 shadow-lg shadow-amber-100">
          <Award className="w-10 h-10 stroke-[2.5]" />
        </div>
      ),
    },
  ];

  const handleNext = () => {
    if (currentStep < 2) {
      setCurrentStep(currentStep + 1);
    } else {
      onComplete();
    }
  };

  const step = steps[currentStep];

  return (
    <div 
      id="onboarding-screen" 
      className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-[#F5EBE1] text-slate-800 font-sans p-6 overflow-y-auto"
    >
      {/* Decorative top header / brand name */}
      <div className="w-full text-center pt-6 z-10">
        <h1 className="text-sm font-black uppercase tracking-[0.25em] text-[#2D6A4F] font-mono">
          Impuls
        </h1>
      </div>

      {/* Main Slide Card Container */}
      <div className="w-full max-w-md bg-white/80 backdrop-blur-md border border-white/60 rounded-[32px] p-8 sm:p-10 shadow-xl shadow-slate-900/5 flex flex-col items-center text-center space-y-6 my-auto">
        
        {/* Step Badge */}
        <span className="text-[10px] bg-slate-900/5 text-slate-600 border border-slate-900/10 px-3 py-1 rounded-full uppercase tracking-widest font-extrabold font-mono">
          {step.badge}
        </span>

        {/* Step Icon */}
        <div className="py-4">
          {step.icon}
        </div>

        {/* Text Content */}
        <div className="space-y-3.5">
          <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-slate-950">
            {step.title}
          </h2>
          <p className="text-xs sm:text-sm text-slate-650 leading-relaxed font-medium px-1">
            {step.description}
          </p>
        </div>

        {/* Navigation Dot Indicators */}
        <div className="flex gap-2 pt-2">
          {steps.map((_, idx) => (
            <div
              key={idx}
              className={`h-1.5 rounded-full transition-all duration-300 ${
                idx === currentStep ? "w-6 bg-[#2D6A4F]" : "w-1.5 bg-slate-300"
              }`}
            />
          ))}
        </div>
      </div>

      {/* Action CTA Button at the bottom */}
      <div className="w-full max-w-md pb-6 z-10">
        <button
          id="onboarding-next-btn"
          onClick={handleNext}
          className={`w-full py-4 rounded-full text-white font-extrabold text-xs uppercase tracking-wider text-center cursor-pointer transition-all duration-200 flex items-center justify-center gap-2 shadow-lg ${
            currentStep === 2 
              ? "bg-[#2D6A4F] hover:bg-[#224f3b] shadow-[#2D6A4F]/20 hover:shadow-[#2D6A4F]/30" 
              : "bg-slate-900 hover:bg-slate-800 shadow-slate-950/10"
          }`}
        >
          <span>{currentStep === 2 ? "Odkryj swój potencjał" : "Dalej"}</span>
          {currentStep === 2 ? (
            <Check className="w-4 h-4 text-white" />
          ) : (
            <ChevronRight className="w-4 h-4 text-white" />
          )}
        </button>
      </div>
    </div>
  );
}

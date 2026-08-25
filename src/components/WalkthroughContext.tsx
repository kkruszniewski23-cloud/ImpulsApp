import React, { createContext, useContext, useState, useEffect } from "react";
import { auth, db } from "../firebase";
import { doc, updateDoc } from "firebase/firestore";

export interface WalkthroughStep {
  target: string;
  message: string;
  title: string;
}

interface WalkthroughContextType {
  isActive: boolean;
  currentStep: number;
  steps: WalkthroughStep[];
  startWalkthrough: () => void;
  nextStep: () => void;
  completeWalkthrough: () => void;
  setIsActive: (active: boolean) => void;
}

const WalkthroughContext = createContext<WalkthroughContextType | undefined>(undefined);

const STEPS: WalkthroughStep[] = [
  {
    target: "tab-community",
    title: "Społeczność i Odpowiedzialność 👥",
    message: "Kliknij tutaj, aby zobaczyć co robi zespół! Możesz wspierać innych, zostawiać reakcje i dzielić się swoimi codziennymi wyzwaniami, co drastycznie zwiększa motywację."
  },
  {
    target: "tab-duels",
    title: "Pojedynki 1v1 PvP ⚔️",
    message: "Kliknij tutaj, aby rzucić wyzwanie znajomym na pojedynki konsekwencji. Zaryzykuj XP, ustal własną karę dla przegranego i walcz o zwycięstwo!"
  },
  {
    target: "tab-goals",
    title: "Cele SMART 📐",
    message: "Kliknij tutaj, aby przejść do planera celów SMART. Podziel cele na mniejsze kroki i śledź swój postęp krok po kroku."
  },
  {
    target: "tab-profile",
    title: "Mój Profil i Ustawienia ⚙️",
    message: "Kliknij tutaj, aby wejść do profilu, zmienić swój poziom trudności, wybrać preferowany motyw graficzny lub dostosować powiadomienia."
  },
  {
    target: "tab-home",
    title: "Powrót do Wyzwań 🎯",
    message: "Kliknij tutaj, aby wrócić do głównego ekranu z wyzwaniem dnia i utrzymać swój streak aktywności!"
  }
];

export const WalkthroughProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [isActive, setIsActive] = useState<boolean>(false);
  const [currentStep, setCurrentStep] = useState<number>(0);

  // Load status from local storage on mount
  useEffect(() => {
    const isCompleted = localStorage.getItem("impuls_walkthrough_completed") === "true";
    const hasUser = auth.currentUser !== null;
    
    // If not completed and user exists, we can prompt or auto-start it
    if (!isCompleted && hasUser) {
      // Delay slightly to allow main screen to load
      const timer = setTimeout(() => {
        setIsActive(true);
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, []);

  const startWalkthrough = () => {
    setCurrentStep(0);
    setIsActive(true);
  };

  const completeWalkthrough = async () => {
    setIsActive(false);
    localStorage.setItem("impuls_walkthrough_completed", "true");
    
    // Also save to firebase if user logged in
    const user = auth.currentUser;
    if (user) {
      try {
        await updateDoc(doc(db, "users", user.uid), {
          walkthroughCompleted: true,
          updatedAt: new Date().toISOString()
        });
      } catch (err) {
        console.error("Failed to update walkthrough status in Firestore:", err);
      }
    }
  };

  const nextStep = () => {
    if (currentStep < STEPS.length - 1) {
      setCurrentStep((prev) => prev + 1);
    } else {
      completeWalkthrough();
    }
  };

  return (
    <WalkthroughContext.Provider
      value={{
        isActive,
        currentStep,
        steps: STEPS,
        startWalkthrough,
        nextStep,
        completeWalkthrough,
        setIsActive
      }}
    >
      {children}
    </WalkthroughContext.Provider>
  );
};

export const useWalkthrough = () => {
  const context = useContext(WalkthroughContext);
  if (context === undefined) {
    throw new Error("useWalkthrough must be used within a WalkthroughProvider");
  }
  return context;
};

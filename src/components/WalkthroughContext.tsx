import React, { createContext, useContext, useState, useEffect, useRef } from "react";
import { auth, db } from "../firebase";
import { doc, getDoc, updateDoc } from "firebase/firestore";
import { onAuthStateChanged } from "firebase/auth";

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
  // LOW fix (security/perf audit round 15): "has this account already
  // completed onboarding" used to be tracked only in localStorage --
  // completeWalkthrough below always wrote walkthroughCompleted to the
  // account's own Firestore doc too, but nothing ever read it back. A
  // returning user signing in on a new device/browser (empty localStorage
  // there) got the walkthrough force-started again by every
  // startWalkthrough() call site in App.tsx (after the notification-consent
  // screen, after becoming premium), even though their account had already
  // finished it elsewhere. isCompletedRef mirrors localStorage, refreshed
  // from Firestore once per sign-in when localStorage doesn't already know
  // -- both the auto-start effect and startWalkthrough() itself check it
  // before ever activating, and a Firestore "already completed" result
  // syncs localStorage so this device doesn't need to ask again.
  const isCompletedRef = useRef<boolean>(localStorage.getItem("impuls_walkthrough_completed") === "true");

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      if (!user || isCompletedRef.current) return;
      let profileExists = false;
      let alreadyCompletedRemotely = false;
      try {
        const snap = await getDoc(doc(db, "users", user.uid));
        profileExists = snap.exists();
        alreadyCompletedRemotely = profileExists && snap.data()?.walkthroughCompleted === true;
      } catch (err) {
        console.error("Failed to check walkthrough completion status from Firestore:", err);
      }
      if (alreadyCompletedRemotely) {
        isCompletedRef.current = true;
        localStorage.setItem("impuls_walkthrough_completed", "true");
        return;
      }
      // Bug found live-testing registration: Firebase Auth fires this
      // listener the instant createUserWithEmailAndPassword resolves in
      // App.tsx's registerUserInFirebase -- well before that function's own
      // nickname reservation, claimTrialStartDate call and users/{uid}
      // writes finish (each a network round trip). On a slow connection
      // this unconditional 1500ms timer used to fire while the app was
      // still showing "Tworzenie konta..." on the OTP screen, and since
      // WalkthroughOverlay mounts unconditionally at the app root with an
      // opaque pointer-events-auto backdrop, it hijacked that screen (no
      // bottom nav exists yet to spotlight, so it fell back to a floating
      // tooltip blocking the whole form). A brand-new account has no
      // users/{uid} doc yet at this exact moment; a genuinely returning
      // user always does -- gating on profileExists lets this effect stay a
      // fallback for "returning user, no local completion flag" while
      // leaving the fresh-signup tour to App.tsx's own explicit
      // startWalkthrough() calls, which already run only once the main
      // screen is actually showing.
      if (!profileExists) return;
      setTimeout(() => {
        if (!isCompletedRef.current) setIsActive(true);
      }, 1500);
    });
    return () => unsubscribe();
  }, []);

  const startWalkthrough = () => {
    if (isCompletedRef.current) return;
    setCurrentStep(0);
    setIsActive(true);
  };

  const completeWalkthrough = async () => {
    setIsActive(false);
    isCompletedRef.current = true;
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

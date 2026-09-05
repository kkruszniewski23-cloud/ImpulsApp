import React, { useState, useEffect, useRef, useCallback, Suspense, lazy } from "react";
import Onboarding from "./components/Onboarding";
import { useWalkthrough } from "./components/WalkthroughContext";
import { WalkthroughOverlay } from "./components/WalkthroughOverlay";
import EmailConfirmation from "./components/EmailConfirmation";
import UserProfileModal from "./components/UserProfileModal";
import NotificationConsentModal from "./components/NotificationConsentModal";
import ImpulsLogo from "./components/ImpulsLogo";
import ForgotPasswordModal from "./components/ForgotPasswordModal";
// audit I6: these are the main per-tab screens -- previously all statically
// imported, bundled into the single 964 KB initial chunk regardless of
// which tab (if any) the user ever opens. AdminPanel alone is ~32 KB of
// source for the one account that can ever see it. Lazy-loading means each
// only downloads the first time its tab is actually opened.
const Dashboard = lazy(() => import("./components/Dashboard"));
const Community = lazy(() => import("./components/Community"));
const GoalsView = lazy(() => import("./components/GoalsView"));
const ProfileView = lazy(() => import("./components/ProfileView"));
const Leaderboard = lazy(() => import("./components/Leaderboard"));
const LeagueScreen = lazy(() => import("./components/LeagueScreen"));
const AdminPanel = lazy(() => import("./components/AdminPanel"));
const DuelsScreen = lazy(() => import("./components/DuelsScreen"));
import { markAppOpened } from "./utils/notificationsService";
import { requestPushPermission, persistPushDenial } from "./utils/pushNotificationUtils";
import { getWeekKey, getWarsawMonthKey, getWarsawDayKey, isGoldenDayForUser } from "./utils/dateUtils";
import { UserPreferences, UserStats, Challenge, FeedPost, Badge, SmartGoal, GoalStep, DailyReflection, InAppNotification, Habit } from "./types";
import { Flame, Users, Shield, Award, ChevronRight, Bell, AlertCircle, X, Laptop, Target, Trophy, Zap, RefreshCw } from "lucide-react";
import { getApiUrl, isNativeApp } from "./utils/api";
import { revenueCatService } from "./utils/revenueCatService";
import { RevenueCatUI, PAYWALL_RESULT } from "@revenuecat/purchases-capacitor-ui";
import { feedback } from "./utils/feedbackUtils";

// Firebase imports
import { auth, db, googleProvider, appleProvider, handleFirestoreError, OperationType, functions } from "./firebase";
import { httpsCallable } from "firebase/functions";
import { 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword, 
  signInWithPopup, 
  onAuthStateChanged, 
  signOut,
  reauthenticateWithCredential,
  EmailAuthProvider,
  GoogleAuthProvider
} from "firebase/auth";
import { 
  doc, 
  setDoc, 
  getDoc, 
  collection, 
  getDocs, 
  addDoc, 
  updateDoc, 
  deleteDoc, 
  query, 
  where, 
  orderBy, 
  limit, 
  startAfter,
  onSnapshot,
  getDocFromServer,
  writeBatch,
  serverTimestamp
} from "firebase/firestore";

// Matches the "Aktualizacja: 8 lipca 2026 r." date shown on both
// public/regulamin.html and public/polityka-prywatnosci.html -- bump this
// alongside those documents whenever their terms materially change, so a
// past acceptance record stays tied to the version actually accepted
// (audit E5).
const PRIVACY_POLICY_VERSION = "2026-07-08";

const DEFAULT_BADGES: Badge[] = [
  // BRONZE (Łatwe - Pierwsze interakcje)
  { id: "b_szybki_start", title: "Szybki Start", description: "Zrealizuj wyzwanie w tym samym dniu, w którym założono konto.", tier: "Bronze", icon: "Zap", xpBonus: 50 },
  { id: "b_odkrywca", title: "Odkrywca", description: "Zaloguj się do aplikacji przez 3 dni z rzędu (nawet bez wykonania wyzwania).", tier: "Bronze", icon: "Calendar", xpBonus: 50 },
  { id: "b_srodek_tygodnia", title: "Środek Tygodnia", description: "Ukończ wyzwanie w środę, przełamując kryzys połowy tygodnia.", tier: "Bronze", icon: "Award", xpBonus: 50 },
  { id: "b_punktualny", title: "Punktualny", description: "Zrealizuj wyzwanie dokładnie w południe (między 12:00 a 13:00).", tier: "Bronze", icon: "Clock", xpBonus: 50 },
  { id: "b_pierwsze_slowo", title: "Pierwsze Słowo", description: "Skomentuj post na tablicy innego użytkownika.", tier: "Bronze", icon: "MessageSquare", xpBonus: 50 },

  // SILVER (Średnie - Przełamywanie barier)
  { id: "s_przed_switem", title: "Przed Świtem", description: "Ukończ wyzwanie przed 6:00 rano.", tier: "Silver", icon: "Zap", xpBonus: 150 },
  { id: "s_stabilny_krok", title: "Stabilny Krok", description: "Osiągnij serię 14 dni bez przerwy.", tier: "Silver", icon: "Shield", xpBonus: 150 },
  { id: "s_wielki_powrot", title: "Wielki Powrót", description: "Wykonaj wyzwanie i rozpocznij nową serię natychmiast następnego dnia po utracie streaku trwającego min. 7 dni.", tier: "Silver", icon: "Flame", xpBonus: 150 },
  { id: "s_fotoreporter", title: "Fotoreporter", description: "Dodaj zdjęcie do swojego zrealizowanego wyzwania na tablicy.", tier: "Silver", icon: "Camera", xpBonus: 150 },
  { id: "s_lodolamacz", title: "Lodołamacz", description: "Zareaguj na posty 5 różnych osób, z którymi wcześniej nie wchodziłeś w interakcję.", tier: "Silver", icon: "Heart", xpBonus: 150 },

  // GOLD (Trudne - Konsekwencja i wpływ)
  { id: "g_sila_nawykow", title: "Siła Nawyków", description: "Osiągnij imponującą serię 60 dni.", tier: "Gold", icon: "Star", xpBonus: 300 },
  { id: "g_nocny_cien", title: "Nocny Cień", description: "Ukończ łącznie 10 wyzwań w późnych godzinach wieczornych (między 22:00 a północą).", tier: "Gold", icon: "Moon", xpBonus: 300 },
  { id: "g_lowca_wyzwan", title: "Łowca Wyzwań", description: "Zrealizuj łącznie 50 dowolnych wyzwań w aplikacji.", tier: "Gold", icon: "CheckCircle2", xpBonus: 300 },
  { id: "g_hojny_darczynca", title: "Hojny Darczyńca", description: "Rozdaj łącznie 100 reakcji innym członkom społeczności.", tier: "Gold", icon: "Heart", xpBonus: 300 },
  { id: "g_goracy_wpis", title: "Gorący Wpis", description: "Twój zrealizowany post zebrał ponad 20 reakcji lub komentarzy.", tier: "Gold", icon: "Flame", xpBonus: 300 },

  // PLATINUM (Elitarne - Mistrzostwo)
  { id: "p_pol_roku_skupienia", title: "Pół Roku Skupienia", description: "Osiągnij serię 180 dni.", tier: "Platinum", icon: "Shield", xpBonus: 600 },
  { id: "p_weteran_xp", title: "Weteran XP", description: "Zdobądź łącznie 50 000 punktów doświadczenia.", tier: "Platinum", icon: "Sparkles", xpBonus: 600 },
  { id: "p_maratonczyk", title: "Maratończyk", description: "Wykonaj łącznie 200 wyzwań.", tier: "Platinum", icon: "Award", xpBonus: 600 },
  { id: "p_ulubieniec_tlumow", title: "Ulubieniec Tłumów", description: "Jeden z Twoich postów stał się viralem społeczności i zdobył 100 reakcji.", tier: "Platinum", icon: "Users", xpBonus: 600 },
  { id: "p_zawsze_na_czas", title: "Zawsze na Czas", description: "Wykonaj codzienne wyzwanie dokładnie w tym samym, dwugodzinnym oknie czasowym przez 30 dni z rzędu.", tier: "Platinum", icon: "Zap", xpBonus: 600 },

  // DIAMOND (Legendarne - Ikona Aplikacji)
  { id: "d_wladca_czasu", title: "Władca Czasu", description: "Osiągnij monumentalną serię 500 dni.", tier: "Diamond", icon: "Award", xpBonus: 2000 },
  { id: "d_gora_olimp", title: "Góra Olimp", description: "Zdobądź łącznie 250 000 punktów doświadczenia.", tier: "Diamond", icon: "Gem", xpBonus: 2500 },
  { id: "d_panteon_impulsu", title: "Panteon Impulsu", description: "Ukończ 500 wyzwań w aplikacji.", tier: "Diamond", icon: "Sparkles", xpBonus: 3000 },
  { id: "d_serce_spolecznosci", title: "Serce Społeczności", description: "Bądź największym wsparciem – rozdaj 5 000 reakcji innym.", tier: "Diamond", icon: "Heart", xpBonus: 2500 },
  { id: "d_wielki_wplyw", title: "Wielki Wpływ", description: "Zbierz łącznie 5 000 reakcji pod wszystkimi swoimi postami od początku istnienia konta.", tier: "Diamond", icon: "Users", xpBonus: 3000 }
];

export function mapCategoryToAttribute(category: string): 'Ciało' | 'Umysł' | 'Praca' {
  const cat = (category || "").toLowerCase();
  if (cat.includes("fitness") || cat.includes("sport") || cat.includes("zdrowie") || cat.includes("ciało")) {
    return 'Ciało';
  }
  if (cat.includes("finanse") || cat.includes("biznes") || cat.includes("sprzedaż") || cat.includes("praca") || cat.includes("przedsiębiorczość") || cat.includes("technologia") || cat.includes("produktywność") || cat.includes("przywództwo")) {
    return 'Praca';
  }
  return 'Umysł';
}

export function enrichChallengeWithRPG(challenge: Challenge | null): Challenge | null {
  if (!challenge) return null;
  const attr = mapCategoryToAttribute(challenge.category);
  const xpMultiplier = challenge.isGolden ? (challenge.xpMultiplier || 3) : 1;
  const xpReward = (challenge.xp || 50) * xpMultiplier;
  return {
    ...challenge,
    xpReward,
    attributeCategory: attr
  };
}

interface PaywallScreenProps {
  onSuccess: () => void;
  onDismiss: () => void;
  onLogout: () => void;
}

function PaywallScreen({ onSuccess, onDismiss, onLogout }: PaywallScreenProps) {
  useEffect(() => {
    let active = true;

    async function showPaywall() {
      if (!isNativeApp()) {
        // No native paywall UI on web. Check the real status (synced into
        // Firestore by the RevenueCat webhook) instead of granting Pro for
        // free -- if the user isn't actually premium, let them into the free
        // tier of the app rather than blocking on a screen they can't act on;
        // upgrading happens via handleShowPaywall's web purchase-link redirect.
        const uid = auth.currentUser?.uid;
        const hasActive = uid ? await revenueCatService.checkPremiumStatus(uid) : false;
        if (active) {
          if (hasActive) {
            onSuccess();
          } else {
            onDismiss();
          }
        }
        return;
      }

      // Native App logic
      try {
        console.log("[RevenueCat] Native environment: showing paywall instantly.");
        const paywallResult = await RevenueCatUI.presentPaywall({
          displayCloseButton: true
        });
        console.log("[RevenueCat] Paywall result:", paywallResult);

        const hasActive = await revenueCatService.checkPremiumStatus();

        if (
          paywallResult?.result === PAYWALL_RESULT.PURCHASED ||
          paywallResult?.result === PAYWALL_RESULT.RESTORED ||
          (paywallResult as any)?.result === "PURCHASED" ||
          (paywallResult as any)?.result === "RESTORED" ||
          hasActive
        ) {
          console.log("[RevenueCat] Purchase or restore successful.");
          if (active) {
            onSuccess();
          }
        } else {
          console.log("[RevenueCat] User closed paywall or didn't buy.");
          if (active) {
            onDismiss();
          }
        }
      } catch (error) {
        console.error("[RevenueCat] Error displaying paywall:", error);
        if (active) {
          onDismiss();
        }
      }
    }

    showPaywall();

    return () => {
      active = false;
    };
  }, [onSuccess, onDismiss, onLogout]);

  if (!isNativeApp()) {
    return null;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#090D16]">
      <div className="flex flex-col items-center gap-3">
        <RefreshCw className="w-8 h-8 animate-spin text-indigo-500" />
        <span className="text-xs text-slate-400 tracking-wider">Wczytywanie subskrypcji...</span>
      </div>
    </div>
  );
}

// audit C1: email/phone/notification_token/aiInsight live only in
// users/{userId}/private/pii (owner-read-only), never on the public users
// doc that any signed-in user can get/list. Every login/hydration path pulls
// them from here instead.
async function fetchPrivatePii(userId: string): Promise<{ notification_token?: string; aiInsight?: string; phone?: string }> {
  try {
    const piiDoc = await getDoc(doc(db, "users", userId, "private", "pii"));
    return piiDoc.exists() ? piiDoc.data() : {};
  } catch (err) {
    console.error("Failed to fetch private/pii doc:", err);
    return {};
  }
}

export default function App() {
  const { isActive: isWalkthroughActive, currentStep: walkthroughStep, steps: walkthroughSteps, nextStep: handleWalkthroughNextStep, startWalkthrough } = useWalkthrough();
  const handleStartTutorial = useCallback(() => startWalkthrough(), [startWalkthrough]);

  const getWalkthroughTabClasses = (tabId: string) => {
    if (isWalkthroughActive && walkthroughSteps[walkthroughStep]?.target === tabId) {
      return "relative z-[60] animate-pulse ring-4 ring-yellow-400 bg-slate-900 rounded-xl px-2 py-1";
    }
    return "";
  };

  const handleTabClick = (tabId: "home" | "community" | "leaderboard" | "goals" | "profile" | "admin" | "duels") => {
    feedback.selection();
    feedback.playTap();
    if (tabId === "profile") {
      setProfileInitialSubTab("profile");
    }
    if (isWalkthroughActive) {
      const currentTarget = walkthroughSteps[walkthroughStep]?.target;
      if (currentTarget === `tab-${tabId}`) {
        setActiveTab(tabId);
        handleWalkthroughNextStep();
      }
    } else {
      setActiveTab(tabId);
    }
  };

  // App View/State managers
  const [isRegistered, setIsRegistered] = useState<boolean>(false);
  const [showLogin, setShowLogin] = useState<boolean>(false);
  const [showForgotPassword, setShowForgotPassword] = useState<boolean>(false);
  const [showOnboarding, setShowOnboarding] = useState<boolean>(false);
  const [currentSlide, setCurrentSlide] = useState<number>(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentSlide((prev) => (prev + 1) % 3);
    }, 4000);
    return () => clearInterval(interval);
  }, []);
  const [generatingChallenge, setGeneratingChallenge] = useState<boolean>(false);
  const [isRefreshingCommunity, setIsRefreshingCommunity] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<"home" | "community" | "leaderboard" | "goals" | "profile" | "admin" | "duels">("home");
  const [profileInitialSubTab, setProfileInitialSubTab] = useState<"profile" | "analytics">("profile");
  const [communitySubTab, setCommunitySubTab] = useState<"publications" | "friends" | "private">("publications");
  const [rankingSubTab, setRankingSubTab] = useState<"global" | "leagues">("leagues");
  const [showEmailVerify, setShowEmailVerify] = useState<boolean>(false);
  const [tempUser, setTempUser] = useState<UserPreferences | null>(null);
  const [isEmailConfirmed, setIsEmailConfirmed] = useState<boolean>(false);

  // Authenticated accounts system & Confirmation login gate state
  const [registeredAccounts, setRegisteredAccounts] = useState<any[]>([]);
  const [loginEmail, setLoginEmail] = useState<string>("");
  const [loginPassword, setLoginPassword] = useState<string>("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [unconfirmedEmailToVerify, setUnconfirmedEmailToVerify] = useState<string | null>(null);
  const [selectedProfileName, setSelectedProfileName] = useState<string | null>(null);
  const handleViewUserProfile = useCallback((name: string) => setSelectedProfileName(name), []);

  // User custom preferences and stats
  const [user, setUser] = useState<UserPreferences | null>(null);
  const isInitialFriendsLoaded = useRef(false);
  const habitsSeedAttemptedRef = useRef(false);
  const [goals, setGoals] = useState<SmartGoal[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [reflections, setReflections] = useState<DailyReflection[]>([]);
  const [stats, setStats] = useState<UserStats>({
    level: 1,
    xp: 0,
    streak: 0,
    completedCount: 0,
    badges: DEFAULT_BADGES,
    availableRestDays: 1,
    isRestDayActive: false,
    bodyXp: 0,
    mindXp: 0,
    workXp: 0,
    bodyLevel: 1,
    mindLevel: 1,
    workLevel: 1,
    totalBodyXp: 0,
    totalMindXp: 0,
    totalWorkXp: 0
  });

  const [isGoldenDay, setIsGoldenDay] = useState<boolean>(false);
  const [xpMultiplier, setXpMultiplier] = useState<number>(1);

  // Daily challenge and lists
  const [currentChallenge, setCurrentChallenge] = useState<Challenge | null>(null);

  const [drawnChallengesThisDay, setDrawnChallengesThisDay] = useState<Challenge[]>([]);
  const [history, setHistory] = useState<Challenge[]>([]);

  // Community collections loaded from API
  const [feedPosts, setFeedPosts] = useState<FeedPost[]>([]);
  const [feedCursors, setFeedCursors] = useState<{ public: any | null; own: any | null; audience: any | null }>({ public: null, own: null, audience: null });
  const [hasMoreFeed, setHasMoreFeed] = useState<boolean>(true);
  const [isLoadingFeedMore, setIsLoadingFeedMore] = useState<boolean>(false);
  const [registeredUsers, setRegisteredUsers] = useState<{ id?: string; name: string; nickname: string; level: number; xp?: number; streak?: number; category: string; friends?: string[]; avatarUrl?: string; isBanned?: boolean; premiumPlan?: string; isPremium?: boolean }[]>([]);
  const [friendsList, setFriendsList] = useState<string[]>(() => {
    const cached = localStorage.getItem("dc_friends");
    return cached ? JSON.parse(cached) : [];
  });
  const [sentRequests, setSentRequests] = useState<string[]>(() => {
    const cached = localStorage.getItem("dc_sent_requests");
    return cached ? JSON.parse(cached) : [];
  });
  const [receivedRequests, setReceivedRequests] = useState<string[]>(() => {
    const cached = localStorage.getItem("dc_received_requests");
    return cached ? JSON.parse(cached) : [];
  });
  
  // Premium subscription state
  const [premiumPlan, setPremiumPlan] = useState<"free" | "premium">("free");
  const [paymentPlan, setPaymentPlan] = useState<"none" | "monthly" | "lifetime">("none");
  // audit H6: isPro used to be its own piece of state, manually kept in sync
  // with premiumPlan/paymentPlan at 13 separate call sites -- every one of
  // them happened to agree in practice, but that was never structurally
  // guaranteed, and the audit's own example (paymentPlan: "lifetime" but
  // premiumPlan: "free", or vice versa) is exactly the shape of bug a
  // fourth independently-set boolean invites. Deriving it removes the
  // possibility of drift entirely: there's nothing left to fall out of sync.
  const isPro = premiumPlan === "premium" || paymentPlan !== "none";
  const [dismissedPaywall, setDismissedPaywall] = useState<boolean>(false);
  const [trialStartDate, setTrialStartDate] = useState<string | null>(null);
  const [subscriptionStartDate, setSubscriptionStartDate] = useState<string | null>(() => {
    return localStorage.getItem("dc_subscription_start_date") || null;
  });
  const [subscriptionCancelled, setSubscriptionCancelled] = useState<boolean>(() => {
    return localStorage.getItem("dc_subscription_cancelled") === "true";
  });
  const [subscriptionEndDate, setSubscriptionEndDate] = useState<string | null>(() => {
    return localStorage.getItem("dc_subscription_end_date") || null;
  });
  
  // App dynamic theme support
  const [theme, setTheme] = useState<"light" | "dark">("dark");

  // In-app notifications
  const [notifications, setNotifications] = useState<InAppNotification[]>([]);
  const [showNotificationsModal, setShowNotificationsModal] = useState<boolean>(false);

  // Notification consent state - WYMAGANIE 1
  const [showNotificationConsent, setShowNotificationConsent] = useState<boolean>(false);
  const [userIdForConsent, setUserIdForConsent] = useState<string | null>(null);
  const [pendingUserPrefs, setPendingUserPrefs] = useState<UserPreferences | null>(null);

  const handleNotificationConsentDecision = async (enabledRequested: boolean) => {
    const uid = userIdForConsent || auth.currentUser?.uid;
    if (!uid) return;

    // audit F4/F5: this used to unconditionally write a hardcoded fake token
    // ("mock-device-fcm-token-is-active") regardless of whether the OS
    // actually granted permission or a real device token came back --
    // requestPushPermission() now does the real registration (native
    // Capacitor plugin / web VAPID) and only reports "granted" once a real
    // token round-tripped through Firebase.
    let enabled = false;
    let grantedToken: string | undefined;
    let alertMessage = "🔕 Powiadomienia wyłączone. Możesz je zmienić w każdej chwili w profilu.";

    try {
      if (enabledRequested) {
        const result = await requestPushPermission();
        if (result.status === "granted") {
          enabled = true;
          grantedToken = result.token;
          alertMessage = "🔔 Zgoda udzielona! Będziemy Ci przypominać o Twoim streaku.";
        } else if (result.status === "unsupported") {
          alertMessage = "⚠️ To urządzenie nie obsługuje powiadomień push.";
        } else if (result.status !== "denied") {
          alertMessage = "⚠️ Nie udało się włączyć powiadomień. Spróbuj ponownie w profilu.";
        }
      } else {
        await persistPushDenial(uid).catch(e => console.error("Failed to persist notification denial:", e));
      }

      // last_app_open_date isn't part of requestPushPermission/persistPushDenial's
      // job -- update it separately regardless of the outcome above.
      // Warsaw day key (audit G4): sendStreakReminders (Cloud Function) compares
      // this against getWarsawDayKey(now) -- writing a UTC date here could
      // disagree by a day right around Warsaw midnight, either suppressing a
      // reminder that should have fired or sending one that shouldn't have.
      const todayDate = getWarsawDayKey();
      await updateDoc(doc(db, "users", uid), {
        last_app_open_date: todayDate
      }).catch(e => console.error("Failed to update last_app_open_date:", e));

      // Synchronizuj lokalnego użytkownika o status zgody
      if (user) {
        setUser({
          ...user,
          notifications_enabled: enabled,
          notification_token: grantedToken ?? "",
          last_app_open_date: todayDate
        });
      } else if (pendingUserPrefs) {
        setUser({
          ...pendingUserPrefs,
          notifications_enabled: enabled,
          notification_token: grantedToken ?? "",
          last_app_open_date: todayDate
        });
      }

      triggerAlert(alertMessage);
    } catch (err) {
      console.error("Błąd podczas zapisywania zgody na powiadomienia:", err);
    } finally {
      setShowNotificationConsent(false);
      setUserIdForConsent(null);
      setPendingUserPrefs(null);
      startWalkthrough(); // Force guided interactive tutorial after notification consent
    }
  };

  // Challenge reflection custom publish dialog states
  const [showShareReflectionModal, setShowShareReflectionModal] = useState<boolean>(false);
  const [reflectionText, setReflectionText] = useState<string>("");
  const [lastFinishedChallenge, setLastFinishedChallenge] = useState<{ title: string; category: string; xp: number } | null>(null);

  // Notifications alerts
  const [alertText, setAlertText] = useState<string | null>(null);

  // Utility to fire local alert banners. Defined this early (rather than
  // near its original call sites) so every useCallback-memoized handler
  // throughout this component can safely list it as a dependency --
  // referencing a later-declared const from an earlier hook's dependency
  // array throws "used before initialization" (temporal dead zone) at
  // render time, since the deps array is evaluated eagerly when the hook
  // runs, not lazily when the callback is actually invoked.
  const triggerAlert = useCallback((text: string) => {
    setAlertText(text);
    setTimeout(() => {
      setAlertText((prev) => (prev === text ? null : prev));
    }, 4000);
  }, []);

  const [googleAuthErrorDetail, setGoogleAuthErrorDetail] = useState<string | null>(null);
  const [showGoogleMockSelection, setShowGoogleMockSelection] = useState<boolean>(false);

  // Dynamic Capacitor StatusBar setup for immersive mobile notch support
  useEffect(() => {
    if (isNativeApp()) {
      import("@capacitor/status-bar")
        .then(({ StatusBar }) => {
          StatusBar.setOverlaysWebView({ overlay: true }).catch(err => {
            console.log("Could not overlay status bar", err);
          });
          StatusBar.setBackgroundColor({ color: "#00000000" }).catch(err => {
            console.log("Could not set status bar bg to transparent", err);
          });
        })
        .catch(err => {
          console.log("Capacitor StatusBar plugin not found/installed", err);
        });
    }
  }, []);

  // audit H3: there was no routing at all -- navigation was a plain useState
  // with 7 tab variants, so the Android hardware back button had nothing to
  // hook into and just closed the whole app instead of returning to the
  // previous tab (or closing whatever modal was open). This doesn't
  // introduce a real router (that's a much bigger change); it just gives the
  // OS back button a sane, minimal target: close the topmost app-level
  // modal if one is open, else return to the Home tab, else let the app
  // actually exit (matches standard Android bottom-nav behavior).
  useEffect(() => {
    if (!isNativeApp()) return;
    let removeListener: (() => void) | undefined;
    let cancelled = false;
    import("@capacitor/app")
      .then(({ App: CapacitorApp }) => {
        if (cancelled) return;
        CapacitorApp.addListener("backButton", () => {
          if (showNotificationsModal) { setShowNotificationsModal(false); return; }
          if (showShareReflectionModal) { setShowShareReflectionModal(false); return; }
          if (showGoogleMockSelection) { setShowGoogleMockSelection(false); return; }
          if (showNotificationConsent) { setShowNotificationConsent(false); return; }
          if (showForgotPassword) { setShowForgotPassword(false); return; }
          if (showLogin) { setShowLogin(false); return; }
          if (activeTab !== "home") {
            setActiveTab("home");
          } else {
            CapacitorApp.exitApp();
          }
        }).then(handle => {
          removeListener = () => handle.remove();
        });
      })
      .catch(err => {
        console.log("Capacitor App plugin not found/installed", err);
      });
    return () => {
      cancelled = true;
      removeListener?.();
    };
  }, [activeTab, showNotificationsModal, showShareReflectionModal, showGoogleMockSelection, showNotificationConsent, showForgotPassword, showLogin]);

  // audit H5: none of the app's modals closed on Escape (or had a focus
  // trap -- that part is a much larger retrofit across every modal
  // component and is not attempted here). This covers the keyboard
  // equivalent of the back-button handler just above for the same
  // App.tsx-level modals, which is the single highest-value, lowest-risk
  // slice of H5 available without touching every modal's own component.
  useEffect(() => {
    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showNotificationsModal) { setShowNotificationsModal(false); return; }
      if (showShareReflectionModal) { setShowShareReflectionModal(false); return; }
      if (showGoogleMockSelection) { setShowGoogleMockSelection(false); return; }
      if (showNotificationConsent) { setShowNotificationConsent(false); return; }
      if (showForgotPassword) { setShowForgotPassword(false); return; }
      if (showLogin) { setShowLogin(false); return; }
    };
    window.addEventListener("keydown", handleEscapeKey);
    return () => window.removeEventListener("keydown", handleEscapeKey);
  }, [showNotificationsModal, showShareReflectionModal, showGoogleMockSelection, showNotificationConsent, showForgotPassword, showLogin]);

  // Sync friendsList to localStorage (as a cache/backup) and Firestore
  useEffect(() => {
    localStorage.setItem("dc_friends", JSON.stringify(friendsList));
    if (auth.currentUser && isRegistered && isInitialFriendsLoaded.current) {
      const userId = auth.currentUser.uid;
      updateDoc(doc(db, "users", userId), {
        friends: friendsList
      }).catch(err => console.error("Failed syncing friends to firestore:", err));
    }
  }, [friendsList, isRegistered]);

  // Sync sentRequests to localStorage
  useEffect(() => {
    localStorage.setItem("dc_sent_requests", JSON.stringify(sentRequests));
  }, [sentRequests]);

  // Sync receivedRequests to localStorage
  useEffect(() => {
    localStorage.setItem("dc_received_requests", JSON.stringify(receivedRequests));
  }, [receivedRequests]);

  // Connect to Firebase and listen to changes
  useEffect(() => {
    const unsubscribeAuth = onAuthStateChanged(auth, async (firebaseUser) => {
      if (firebaseUser) {
        // Test connection as required by SKILL.md rules
        try {
          await getDocFromServer(doc(db, "test", "connection"));
        } catch (error) {
          if (error instanceof Error && error.message.includes("the client is offline")) {
            console.error("Please check your Firebase configuration.");
          }
        }

        const userId = firebaseUser.uid;

        // Initialize/retrieve 3-day free trial start date
        let tStart = localStorage.getItem(`trial_start_${userId}`);
        if (!tStart) {
          tStart = new Date().toISOString();
          localStorage.setItem(`trial_start_${userId}`, tStart);
        }
        setTrialStartDate(tStart);

        try {
          const userDoc = await getDoc(doc(db, "users", userId));
          if (userDoc.exists()) {
            const userData = userDoc.data();
            if (userData.isBanned === true) {
              await signOut(auth);
              setUser(null);
              setIsRegistered(false);
              triggerAlert("Twoje konto zostało zablokowane za złamanie regulaminu aplikacji.");
              return;
            }

            // Check RevenueCat subscription status silently on auth load
            const loginRes = await revenueCatService.logIn(userId);
            const rcProActive = loginRes.hasActiveEntitlement;
            // Local state mirrors RevenueCat's own answer; premiumPlan/paymentPlan
            // in Firestore are written exclusively by the RevenueCat webhook
            // (Admin SDK) now, so there's nothing for the client to sync back --
            // firestore.rules rejects a client write to those fields outright.
            if (rcProActive) {
              setPaymentPlan("lifetime");
              setPremiumPlan("premium");
              localStorage.setItem("dc_payment_plan", "lifetime");
              localStorage.setItem("dc_premium", "premium");
            } else {
              setPaymentPlan("none");
              setPremiumPlan("free");
              localStorage.setItem("dc_payment_plan", "none");
              localStorage.setItem("dc_premium", "free");
            }

            // audit B14/G4: this used to roll Math.random() <= 0.10 here AND
            // separately in checkAndAdvanceDay below, keyed off
            // toDateString() (device-local day) -- two independent rolls for
            // the same calendar day could disagree with each other and with
            // what completeChallenge actually awards server-side (it
            // recomputes this same hash independently and never trusts
            // anything stored here). isGoldenDayForUser is a cheap pure
            // function, so there's nothing to persist or re-roll -- just
            // compute it fresh, keyed by the real Warsaw calendar day.
            const isGolden = isGoldenDayForUser(userId, getWarsawDayKey());
            const multiplier = isGolden ? 3 : 1;

            setIsGoldenDay(isGolden);
            setXpMultiplier(multiplier);

            const currentMonthStr = getWarsawMonthKey();
            let userMonthlyXp = userData.monthlyXp || 0;
            let userLastMonth = userData.lastXpUpdateMonth || "";

            if (userLastMonth !== currentMonthStr) {
              userMonthlyXp = 0;
              userLastMonth = currentMonthStr;
              updateDoc(doc(db, "users", userId), {
                monthlyXp: 0,
                lastXpUpdateMonth: currentMonthStr,
                updatedAt: new Date().toISOString()
              }).catch(err => console.error("Failed to reset monthly XP for new month on auth state change:", err));
            }

            const currentWeekStr = getWeekKey();
            let userWeeklyXp = userData.weeklyXp || 0;
            let userLastWeek = userData.lastXpUpdateWeek || "";

            if (userLastWeek !== currentWeekStr) {
              userWeeklyXp = 0;
              userLastWeek = currentWeekStr;
              updateDoc(doc(db, "users", userId), {
                weeklyXp: 0,
                lastXpUpdateWeek: currentWeekStr,
                updatedAt: new Date().toISOString()
              }).catch(err => console.error("Failed to reset weekly XP for new week on auth state change:", err));
            }

            const piiData = await fetchPrivatePii(userId);
            const loggedUser: UserPreferences = {
              name: userData.name || firebaseUser.displayName || "Użytkownik",
              nickname: userData.nickname || "",
              email: firebaseUser.email || "",
              avatarUrl: userData.avatarUrl || "",
              interests: userData.interests || [],
              goals: userData.goals || [],
              ageRange: userData.ageRange || "25-34",
              difficulty: userData.difficulty || "intermediate",
              savedQuotes: userData.savedQuotes || [],
              notifications_enabled: userData.notifications_enabled ?? false,
              last_app_open_date: userData.last_app_open_date || null,
              current_streak: userData.current_streak || 0,
              notification_token: piiData.notification_token || "",
              aiInsight: piiData.aiInsight || undefined,
              created_at: userData.created_at || "",
              monthlyXp: userMonthlyXp,
              lastXpUpdateMonth: userLastMonth,
              weeklyXp: userWeeklyXp,
              lastXpUpdateWeek: userLastWeek,
              leagueTier: userData.leagueTier || "BRONZE",
              leagueGroupId: userData.leagueGroupId || "bronze_group_1"
            };
            setUser(loggedUser);
            if (userData.friends && Array.isArray(userData.friends)) {
              setFriendsList(userData.friends);
            }
            isInitialFriendsLoaded.current = true;
            setStats({
              level: userData.level || 1,
              xp: userData.xp || 0,
              streak: userData.streak || 0,
              completedCount: userData.completedCount || 0,
              badges: userData.badges || DEFAULT_BADGES,
              lastCompletedAt: userData.lastCompletedAt || null,
              monthlyXp: userMonthlyXp,
              lastXpUpdateMonth: userLastMonth,
              weeklyXp: userWeeklyXp,
              lastXpUpdateWeek: userLastWeek,
              leagueTier: userData.leagueTier || "BRONZE",
              leagueGroupId: userData.leagueGroupId || "bronze_group_1",
              bodyXp: userData.bodyXp || 0,
              mindXp: userData.mindXp || 0,
              workXp: userData.workXp || 0,
              bodyLevel: userData.bodyLevel || 1,
              mindLevel: userData.mindLevel || 1,
              workLevel: userData.workLevel || 1,
              totalBodyXp: userData.totalBodyXp || userData.bodyXp || 0,
              totalMindXp: userData.totalMindXp || userData.mindXp || 0,
              totalWorkXp: userData.totalWorkXp || userData.workXp || 0
            });

            // Sync local subscription status with RevenueCat results as the source of truth
            let firestorePaymentPlan = rcProActive ? "lifetime" : "none";
            let firestorePremiumPlan = rcProActive ? "premium" : "free";
            let firestoreSubStart = userData.subscriptionStartDate || null;
            let firestoreSubCancelled = userData.subscriptionCancelled || false;
            let firestoreSubEnd = userData.subscriptionEndDate || null;

            // Load persistent subscription details from Firestore / RevenueCat source of truth
            setPaymentPlan(firestorePaymentPlan);
            setPremiumPlan(firestorePremiumPlan);
            setSubscriptionStartDate(firestoreSubStart);
            setSubscriptionCancelled(firestoreSubCancelled);
            setSubscriptionEndDate(firestoreSubEnd);

            localStorage.setItem("dc_payment_plan", firestorePaymentPlan);
            localStorage.setItem("dc_premium", firestorePremiumPlan);
            if (firestoreSubStart) {
              localStorage.setItem("dc_subscription_start_date", firestoreSubStart);
            } else {
              localStorage.removeItem("dc_subscription_start_date");
            }
            localStorage.setItem("dc_subscription_cancelled", firestoreSubCancelled ? "true" : "false");
            if (firestoreSubEnd) {
              localStorage.setItem("dc_subscription_end_date", firestoreSubEnd);
            } else {
              localStorage.removeItem("dc_subscription_end_date");
            }

            setIsRegistered(true);
            setIsEmailConfirmed(true);

            const firestoreDrawn = userData.drawnChallengesThisDay || [];
            await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn);
          } else {
            // Uncompleted onboarding - redirect to onboarding wizard to finish profile setup
            setUser({
              name: firebaseUser.displayName || "Użytkownik",
              email: firebaseUser.email || "",
              interests: [],
              goals: [],
              ageRange: "25-34",
              difficulty: "intermediate",
              savedQuotes: []
            });
            setIsRegistered(false);
            setShowOnboarding(true);
          }
        } catch (error) {
          handleFirestoreError(error, OperationType.GET, `users/${userId}`);
        }
      } else {
        revenueCatService.logOut().catch(err => console.error("[RevenueCat] LogOut error:", err));
        setUser(null);
        setIsRegistered(false);
        setIsEmailConfirmed(false);
        setTrialStartDate(null);
        // audit H6: this reset isPro directly but never touched premiumPlan/
        // paymentPlan, so a session ending any way other than through
        // handleLogout (which does reset both) left them stale -- now that
        // isPro is derived from these two, that gap would have meant a
        // signed-out user still reading as "pro" from leftover state.
        setPremiumPlan("free");
        setPaymentPlan("none");
      }
    });

    return () => unsubscribeAuth();
  }, []);

  // Listen to Firestore real-time collections
  useEffect(() => {
    if (!isRegistered || !auth.currentUser) {
      return;
    }
    // 1. Fetch first page of community feed (Timeline Fan-Out approach)
    fetchFeedPage(true);

    // 3a. Live sync of the current user's OWN doc: banned-check, rest-day
    // state, XP/streak/premiumPlan. Split out from the collection-wide
    // listener below because a single-document `get` isn't subject to the
    // `request.query.limit <= 50` rule added for /users -- an unbounded
    // `onSnapshot(collection(db,"users"))` is rejected by that rule, and
    // used to silently break exactly this self-sync (see 3b).
    const ownUserRef = doc(db, "users", auth.currentUser.uid);
    const unsubscribeOwnUser = onSnapshot(ownUserRef, (userDoc) => {
      if (!userDoc.exists()) return;
      const d = userDoc.data();
      if (d.isBanned === true) {
        signOut(auth).catch(() => {});
        setUser(null);
        setIsRegistered(false);
        triggerAlert("Twoje konto zostało zablokowane za złamanie regulaminu aplikacji.");
        return;
      }
      const todayStr = getWarsawDayKey();
      const dbIsActive = d.isRestDayActive !== undefined ? !!d.isRestDayActive : (stats.isRestDayActive ?? false);
      const dbRestDayDate = d.restDayDate || stats.restDayDate || "";
      let resolvedIsRestDayActive = dbIsActive;
      if (dbIsActive && dbRestDayDate && dbRestDayDate !== todayStr) {
        resolvedIsRestDayActive = false;
        updateDoc(ownUserRef, { isRestDayActive: false }).catch(err => {
          console.error("Failed to automatically deactivate expired rest day in firestore:", err);
        });
      }

      setStats(prev => ({
        ...prev,
        xp: d.xp || 0,
        level: d.level || 1,
        streak: d.streak || 0,
        completedCount: d.completedCount || 0,
        monthlyXp: d.monthlyXp || 0,
        lastXpUpdateMonth: d.lastXpUpdateMonth || "",
        availableRestDays: d.availableRestDays !== undefined ? d.availableRestDays : (prev.availableRestDays ?? 1),
        isRestDayActive: resolvedIsRestDayActive,
        restDayDate: dbRestDayDate
      }));
      setPremiumPlan(d.premiumPlan || "free");
      setPaymentPlan(d.paymentPlan || "none");
      setSubscriptionStartDate(d.subscriptionStartDate || null);
      setSubscriptionCancelled(d.subscriptionCancelled || false);
      setSubscriptionEndDate(d.subscriptionEndDate || null);
    }, (error) => {
      console.error("Failed to sync own user doc:", error);
    });

    // 3b. Live sync of OTHER registered users (search/friends/leaderboard
    // lookups). Capped at 50 docs to satisfy the /users list-size rule --
    // this is a stopgap, not a fix: at more than a handful of users this
    // cannot show "all registered users" any more. The real fix (audit I1)
    // is to replace this whole-collection listener with targeted queries
    // (search-by-nickname, friends-by-id) instead of syncing everyone.
    const usersQuery = query(collection(db, "users"), limit(50));
    const unsubscribeUsers = onSnapshot(usersQuery, (snapshot) => {
      const loadedUsers: { id: string; name: string; nickname: string; level: number; xp: number; streak: number; category: string; friends?: string[]; avatarUrl?: string; isBanned?: boolean; monthlyXp?: number; lastXpUpdateMonth?: string; premiumPlan?: string; isPremium?: boolean }[] = [];
      snapshot.forEach((userDoc) => {
        const d = userDoc.data();
        if (d.name) {
          loadedUsers.push({
            id: userDoc.id,
            name: d.name,
            nickname: (d.nickname || d.name.toLowerCase().replace(/\s+/g, "")).trim().toLowerCase(),
            level: d.level || 1,
            xp: d.xp || 0,
            streak: d.streak || 0,
            category: d.interests && d.interests[0] ? d.interests[0] : "Ogólne",
            friends: d.friends || [],
            avatarUrl: d.avatarUrl || "",
            isBanned: d.isBanned || false,
            monthlyXp: d.monthlyXp || 0,
            lastXpUpdateMonth: d.lastXpUpdateMonth || "",
            premiumPlan: d.premiumPlan || "free",
            isPremium: d.premiumPlan === "premium"
          });
        }
      });
      setRegisteredUsers(loadedUsers);
    }, (error) => {
      console.error("Failed to sync registered users:", error);
    });

    // 4. Live sync of friend requests. Was one onSnapshot over the whole
    // unfiltered collection, filtered client-side to "mine" -- any
    // signed-in user's own direct query could list the entire friend graph
    // of every account (audit C12). firestore.rules now only allows list
    // queries firestore can prove are scoped to the caller, so this is two
    // listeners (as sender, as receiver) merged the same way the single
    // unfiltered snapshot used to be filtered.
    let sentDocsById = new Map<string, any>();
    let receivedDocsById = new Map<string, any>();
    const recomputeFriendState = () => {
      const sent: string[] = [];
      const received: string[] = [];
      const dbFriends: string[] = [];
      const currentUid = auth.currentUser?.uid;
      const currentNick = (user?.nickname || "").trim().toLowerCase();

      // IF USER OBJECT IS NOT FULLY LOADED YET, DO NOT UPDATE FRIENDS LIST TO PREVENT OVERWRITING RACE CONDITIONS!
      if (!user || !user.nickname) {
        return;
      }

      for (const d of [...sentDocsById.values(), ...receivedDocsById.values()]) {
        const sNick = (d.senderNickname || "").trim().toLowerCase();
        const rNick = (d.receiverNickname || "").trim().toLowerCase();

        if (d.status === "pending") {
          if (d.senderId === currentUid || (sNick && sNick === currentNick)) {
            sent.push(rNick);
          }
          if (d.receiverId === currentUid || (rNick && rNick === currentNick)) {
            received.push(sNick);
          }
        } else if (d.status === "accepted") {
          if (d.senderId === currentUid || (sNick && sNick === currentNick)) {
            if (rNick) dbFriends.push(rNick);
          }
          if (d.receiverId === currentUid || (rNick && rNick === currentNick)) {
            if (sNick) dbFriends.push(sNick);
          }
        }
      }
      setSentRequests(sent);
      setReceivedRequests(received);

      if (currentUid) {
        setFriendsList([...new Set(dbFriends)]);
      }
    };

    const unsubscribeRequestsSent = onSnapshot(
      query(collection(db, "friend_requests"), where("senderId", "==", auth.currentUser.uid), limit(500)),
      (snapshot) => {
        sentDocsById = new Map(snapshot.docs.map(d => [d.id, d.data()]));
        recomputeFriendState();
      },
      (error) => console.error("Failed to sync sent friend requests:", error)
    );
    const unsubscribeRequestsReceived = onSnapshot(
      query(collection(db, "friend_requests"), where("receiverId", "==", auth.currentUser.uid), limit(500)),
      (snapshot) => {
        receivedDocsById = new Map(snapshot.docs.map(d => [d.id, d.data()]));
        recomputeFriendState();
      },
      (error) => console.error("Failed to sync received friend requests:", error)
    );

    return () => {
      unsubscribeOwnUser();
      unsubscribeUsers();
      unsubscribeRequestsSent();
      unsubscribeRequestsReceived();
    };
    // audit F7: this used to depend on the whole `user` object, which gets a
    // new reference on every single field update (xp, streak, badges...) --
    // each one tore down and re-subscribed all four listeners here plus a
    // full fetchFeedPage(true) refetch, well beyond the one thing this
    // effect's closure actually reads off `user` (nickname, inside
    // recomputeFriendState). Depending on that specifically instead lets the
    // effect still react to the case it needs to (nickname becoming
    // available/changing) without re-running on unrelated stat changes.
  }, [isRegistered, user?.nickname]);

  // Listen to user goals & reflections
  useEffect(() => {
    if (!auth.currentUser) return;
    const userId = auth.currentUser.uid;

    const goalsQuery = query(collection(db, "goals"), where("userId", "==", userId));
    const unsubscribeGoals = onSnapshot(goalsQuery, (snapshot) => {
      const loadedGoals: SmartGoal[] = [];
      snapshot.forEach((doc) => {
        loadedGoals.push({ id: doc.id, ...doc.data() } as SmartGoal);
      });
      setGoals(loadedGoals);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "goals");
    });

    const reflectionsQuery = query(collection(db, "reflections"), where("userId", "==", userId));
    const unsubscribeReflections = onSnapshot(reflectionsQuery, (snapshot) => {
      const loadedReflections: DailyReflection[] = [];
      snapshot.forEach((doc) => {
        loadedReflections.push({ id: doc.id, ...doc.data() } as DailyReflection);
      });
      setReflections(loadedReflections);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "reflections");
    });

    const habitsQuery = query(collection(db, "habits"), where("userId", "==", userId));
    const unsubscribeHabits = onSnapshot(habitsQuery, (snapshot) => {
      const loadedHabits: Habit[] = [];
      snapshot.forEach((doc) => {
        loadedHabits.push({ id: doc.id, ...doc.data() } as Habit);
      });
      if (loadedHabits.length === 0) {
        // Guards against re-seeding: this listener callback can fire again
        // (React 19 StrictMode double-mounts effects in dev, and a fresh
        // empty snapshot could in principle arrive more than once) before
        // the batch below has round-tripped back through this same
        // onSnapshot -- without this, `loadedHabits.length === 0` would
        // still read true on a second call and re-run the seed (audit F20).
        if (habitsSeedAttemptedRef.current) {
          return;
        }
        habitsSeedAttemptedRef.current = true;

        const defaultHabits: Habit[] = [
          {
            id: `habit-${userId}-1`,
            userId,
            title: "Poranna medytacja",
            currentStreak: 0,
            targetValue: 15,
            unit: "minut",
            level: 1,
            lastCompletedAt: null
          },
          {
            id: `habit-${userId}-2`,
            userId,
            title: "Picie wody",
            currentStreak: 0,
            targetValue: 2000,
            unit: "ml",
            level: 1,
            lastCompletedAt: null
          },
          {
            id: `habit-${userId}-3`,
            userId,
            title: "Trening siłowy/bieg",
            currentStreak: 0,
            targetValue: 30,
            unit: "minut",
            level: 1,
            lastCompletedAt: null
          },
          {
            id: `habit-${userId}-4`,
            userId,
            title: "Czytanie książki",
            currentStreak: 0,
            targetValue: 20,
            unit: "stron",
            level: 1,
            lastCompletedAt: null
          }
        ];
        const seedBatch = writeBatch(db);
        defaultHabits.forEach((h) => {
          seedBatch.set(doc(db, "habits", h.id), h);
        });
        seedBatch.commit().catch((err) => {
          console.error("Error seeding default habits:", err);
        });
        setHabits(defaultHabits);
      } else {
        setHabits(loadedHabits);
      }
    }, (error) => {
      console.warn("Habits sync warning:", error);
    });

    const notificationsQuery = query(collection(db, "notifications"), where("recipientId", "==", userId), orderBy("createdAt", "desc"), limit(200));
    const unsubscribeNotifications = onSnapshot(notificationsQuery, (snapshot) => {
      const loaded: InAppNotification[] = [];
      snapshot.forEach((doc) => {
        const d = doc.data();
        loaded.push({
          id: doc.id,
          recipientId: d.recipientId,
          senderName: d.senderName,
          type: d.type,
          postId: d.postId,
          commentText: d.commentText,
          postContentSnippet: d.postContentSnippet,
          read: !!d.read,
          createdAt: d.createdAt
        });
      });
      setNotifications(loaded);
    }, (error) => {
      console.warn("Notifications sync silent warning (e.g. index build or empty rules):", error);
    });

    return () => {
      unsubscribeGoals();
      unsubscribeReflections();
      unsubscribeNotifications();
      unsubscribeHabits();
    };
    // audit F8: this reads auth.currentUser (not React state, so changes to
    // it don't re-run the effect) but only depended on [isRegistered]. If
    // isRegistered was already true from a restored localStorage flag before
    // onAuthStateChanged actually populated auth.currentUser, this effect
    // ran once, hit the `if (!auth.currentUser) return;` guard, and then
    // never ran again -- no goals/reflections/habits/notifications for the
    // rest of the session, until a manual reload. user?.email becomes
    // non-null once any sign-in path actually completes, giving this effect
    // a second, reactive chance to run at that point.
  }, [isRegistered, user?.email]);

  // Automatic "Last App Open" marking - WYMAGANIE 4
  useEffect(() => {
    if (auth.currentUser && isRegistered) {
      const userId = auth.currentUser.uid;
      markAppOpened(userId).catch(err => console.error("Could not trigger last app open mark:", err));
    }
  }, [isRegistered]);

  // Push notifications live banner listener inside sandbox
  useEffect(() => {
    const handlePushNotification = (event: Event) => {
      const customEvent = event as CustomEvent;
      const { title, body } = customEvent.detail || {};
      triggerAlert(`📱 [POWIADOMIENIE PUSH] ${title}\n👉 ${body}`);
    };

    if (typeof window !== "undefined") {
      window.addEventListener("mobile_push_notification_received", handlePushNotification);
    }
    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("mobile_push_notification_received", handlePushNotification);
      }
    };
  }, []);

  // Load local backups on startup (as fallbacks or setup cache)
  useEffect(() => {
    const savedTempUser = localStorage.getItem("dc_temp_user");
    if (savedTempUser) {
      try {
        const parsedTemp = JSON.parse(savedTempUser);
        setTempUser(parsedTemp);
        setShowEmailVerify(true);
        setShowLogin(false);
      } catch (e) {
        console.error("Failed restoring temp registration user:", e);
      }
    }

    const savedUser = localStorage.getItem("dc_user");
    const savedStats = localStorage.getItem("dc_stats");
    const savedChallenge = localStorage.getItem("dc_challenge");
    const savedHistory = localStorage.getItem("dc_history");
    const savedPremium = localStorage.getItem("dc_premium");
    const savedGoals = localStorage.getItem("dc_goals");
    const savedReflections = localStorage.getItem("dc_reflections");
    const savedEmailConfirmed = localStorage.getItem("dc_email_confirmed");
    const savedPaymentPlan = localStorage.getItem("dc_payment_plan");
    const savedFriends = localStorage.getItem("dc_friends");

    if (savedFriends) {
      try {
        setFriendsList(JSON.parse(savedFriends));
      } catch (e) {
        console.error(e);
      }
    }

    const savedAccounts = localStorage.getItem("dc_registered_accounts");
    if (savedAccounts) {
      setRegisteredAccounts(JSON.parse(savedAccounts));
    }

    if (!auth.currentUser && savedUser && savedStats) {
      const isConfirmed = savedEmailConfirmed === "true";
      const parsedUser = JSON.parse(savedUser);
      const parsedStats = JSON.parse(savedStats);
      if (parsedStats.availableRestDays === undefined) parsedStats.availableRestDays = 1;
      if (parsedStats.isRestDayActive === undefined) parsedStats.isRestDayActive = false;
      if (parsedStats.bodyXp === undefined) parsedStats.bodyXp = 0;
      if (parsedStats.mindXp === undefined) parsedStats.mindXp = 0;
      if (parsedStats.workXp === undefined) parsedStats.workXp = 0;
      if (parsedStats.bodyLevel === undefined) parsedStats.bodyLevel = 1;
      if (parsedStats.mindLevel === undefined) parsedStats.mindLevel = 1;
      if (parsedStats.workLevel === undefined) parsedStats.workLevel = 1;
      if (parsedStats.totalBodyXp === undefined) parsedStats.totalBodyXp = parsedStats.bodyXp || 0;
      if (parsedStats.totalMindXp === undefined) parsedStats.totalMindXp = parsedStats.mindXp || 0;
      if (parsedStats.totalWorkXp === undefined) parsedStats.totalWorkXp = parsedStats.workXp || 0;
      const todayStr = getWarsawDayKey();
      if (parsedStats.isRestDayActive && parsedStats.restDayDate && parsedStats.restDayDate !== todayStr) {
        parsedStats.isRestDayActive = false;
        localStorage.setItem("dc_stats", JSON.stringify(parsedStats));
      }
      setUser(parsedUser);
      setStats(parsedStats);
      setIsRegistered(isConfirmed);
      setIsEmailConfirmed(isConfirmed);
      
      let parsedChallenge: Challenge | null = null;
      if (savedChallenge) {
        try {
          parsedChallenge = JSON.parse(savedChallenge);
          setCurrentChallenge(parsedChallenge);
        } catch (e) {
          // audit H8: silently swallowed corrupted localStorage (common after
          // an interrupted write on mobile) with zero trace -- at minimum
          // this should be diagnosable from the console.
          console.error("Failed to parse cached dc_challenge, ignoring:", e);
        }
      }
      let parsedDrawn: Challenge[] = [];
      const savedDrawn = localStorage.getItem("dc_drawn_challenges");
      if (savedDrawn) {
        try {
          parsedDrawn = JSON.parse(savedDrawn);
          setDrawnChallengesThisDay(parsedDrawn);
        } catch (e) {
          console.error("Failed to parse cached dc_drawn_challenges, ignoring:", e);
        }
      }
      if (savedHistory) {
        setHistory(JSON.parse(savedHistory));
      }
      if (savedPremium) {
        setPremiumPlan(savedPremium as "free" | "premium");
      }
      if (savedGoals) {
        setGoals(JSON.parse(savedGoals));
      }
      const savedHabits = localStorage.getItem("dc_habits");
      if (savedHabits) {
        try {
          setHabits(JSON.parse(savedHabits));
        } catch (e) {
          console.error("Failed to parse cached dc_habits, ignoring:", e);
        }
      }
      if (savedReflections) {
        setReflections(JSON.parse(savedReflections));
      }
      if (savedPaymentPlan) {
        setPaymentPlan(savedPaymentPlan as "none" | "monthly" | "lifetime");
      }
      // audit H6: isPro is now derived straight from premiumPlan/paymentPlan
      // (see its declaration above), so it automatically follows from the
      // two restores just above -- nothing further to do here. This used to
      // need its own separate restoration logic (and, before last night's
      // fix, had a real bug where two independent conditions could each set
      // isPro=true with no corresponding false-branch).

      // Sprawdź czy nadszedł nowy dzień dla odtworzonego stanu offline
      if (isConfirmed && parsedUser) {
        checkDailyChallengeAndGenerateIfNeeded(parsedUser, parsedStats.streak, parsedStats.completedCount, parsedChallenge, parsedDrawn);
      }
    }

    // Clean up APIs
    fetchFeed();
  }, []);

  // Save to local storage when state updates
  // audit I7: this used to run all ~9 JSON.stringify+setItem calls
  // synchronously on the main thread on every single change to any of these
  // 12 dependencies -- typing in a reflection or racking up a long history
  // could visibly jank the UI, with an uncaught QuotaExceededError as an
  // unhandled edge case on top. Debounced so a burst of rapid state changes
  // (e.g. completing a challenge, which touches several of these at once)
  // coalesces into one write instead of one per change.
  const localStorageSyncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!(user && isRegistered)) return;
    if (localStorageSyncTimer.current) clearTimeout(localStorageSyncTimer.current);
    localStorageSyncTimer.current = setTimeout(() => {
      try {
        localStorage.setItem("dc_user", JSON.stringify(user));
        localStorage.setItem("dc_stats", JSON.stringify(stats));
        localStorage.setItem("dc_premium", premiumPlan);
        localStorage.setItem("dc_email_confirmed", isEmailConfirmed ? "true" : "false");
        localStorage.setItem("dc_goals", JSON.stringify(goals));
        localStorage.setItem("dc_habits", JSON.stringify(habits));
        localStorage.setItem("dc_reflections", JSON.stringify(reflections));
        localStorage.setItem("dc_payment_plan", paymentPlan);

        if (currentChallenge) {
          localStorage.setItem("dc_challenge", JSON.stringify(currentChallenge));
        } else {
          localStorage.removeItem("dc_challenge");
        }
        if (drawnChallengesThisDay.length > 0) {
          localStorage.setItem("dc_drawn_challenges", JSON.stringify(drawnChallengesThisDay));
        } else {
          localStorage.removeItem("dc_drawn_challenges");
        }
        if (history.length > 0) {
          localStorage.setItem("dc_history", JSON.stringify(history));
        }
      } catch (err) {
        console.error("Failed to sync local backup to localStorage (quota exceeded?):", err);
      }
    }, 400);
    return () => {
      if (localStorageSyncTimer.current) clearTimeout(localStorageSyncTimer.current);
    };
  }, [user, stats, currentChallenge, drawnChallengesThisDay, history, isRegistered, premiumPlan, isEmailConfirmed, goals, habits, reflections, paymentPlan]);

  // Dynamic 3-day free trial calculation helper
  const getTrialDaysLeft = () => {
    if (!trialStartDate) return 3;
    const startMs = new Date(trialStartDate).getTime();
    const elapsedMs = Date.now() - startMs;
    const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
    const timeLeftMs = threeDaysMs - elapsedMs;
    if (timeLeftMs <= 0) return 0;
    return Math.ceil(timeLeftMs / (24 * 60 * 60 * 1000));
  };

  // Cancelled subscription expiration checker
  useEffect(() => {
    if (paymentPlan === "monthly" && subscriptionCancelled && subscriptionEndDate) {
      const isExpired = new Date(subscriptionEndDate).getTime() <= Date.now();
      if (isExpired) {
        setPaymentPlan("none");
        setPremiumPlan("free");
        setSubscriptionCancelled(false);
        setSubscriptionEndDate(null);
        localStorage.setItem("dc_payment_plan", "none");
        localStorage.setItem("dc_premium", "free");
        localStorage.removeItem("dc_subscription_cancelled");
        localStorage.removeItem("dc_subscription_end_date");
        triggerAlert("Twój opłacony abonament wygasł. Dostęp do funkcji premium został odebrany.");
      }
    }
  }, [paymentPlan, subscriptionCancelled, subscriptionEndDate]);

  // Sync premiumPlan state to active trial start date + actual paid sub
  useEffect(() => {
    if (!isRegistered) return;
    if (paymentPlan === "monthly" || paymentPlan === "lifetime") {
      setPremiumPlan("premium");
    } else {
      const daysLeft = getTrialDaysLeft();
      if (daysLeft > 0) {
        setPremiumPlan("premium");
      } else {
        setPremiumPlan("free");
      }
    }
  }, [trialStartDate, paymentPlan, isRegistered]);

  // Unified automatic badge monitoring and rewarding hook
  useEffect(() => {
    if (!isRegistered || !user) return;

    const currentBadges = stats.badges || DEFAULT_BADGES;
    let extraXpEarned = 0;
    const newlyUnlockedTitles: string[] = [];

    // Helper statistics calculations for badge evaluation
    const activeNick = (user?.nickname || user?.name?.replace(/\s+/g, "").toLowerCase() || auth.currentUser?.email?.split("@")[0] || "uzytkownik").trim().toLowerCase();
    
    const reactionsGivenCount = feedPosts?.reduce((acc: number, post) => {
      if (post.authorId === auth.currentUser?.uid) return acc;
      const reactions = post.reactions || {};
      const hasReacted = Object.values(reactions).some(arr => 
        Array.isArray(arr) && arr.map(x => typeof x === "string" ? x.trim().toLowerCase() : "").includes(activeNick)
      );
      return acc + (hasReacted ? 1 : 0);
    }, 0) || 0;

    const commentsGivenCount = feedPosts?.reduce((acc: number, post) => {
      const comments = post.comments || [];
      const userComments = comments.filter(c => c.authorName === user?.name);
      return acc + userComments.length;
    }, 0) || 0;

    const reactionsReceivedCount = feedPosts?.reduce((acc: number, post) => {
      if (post.authorId !== auth.currentUser?.uid) return acc;
      const reactions = post.reactions || {};
      const totalReactionsOnPost = Object.values(reactions).reduce((pAcc: number, arr) => {
        return pAcc + (Array.isArray(arr) ? arr.length : 0);
      }, 0) as number;
      return acc + totalReactionsOnPost;
    }, 0) || 0;

    const cumulativeXp = (stats.level - 1) * 200 + stats.xp;

    const updatedBadges = currentBadges.map(badge => {
      // If user logs in first time or has missing badges from the new system, we should map them appropriately.
      // If badge with this ID doesn't exist in currentBadges, we skip it or sync.
      const matchInDefaults = DEFAULT_BADGES.find(b => b.id === badge.id);
      let badgeToUse = { ...badge };
      if (matchInDefaults) {
        badgeToUse.title = matchInDefaults.title;
        badgeToUse.description = matchInDefaults.description;
        badgeToUse.tier = matchInDefaults.tier;
        badgeToUse.icon = matchInDefaults.icon;
        badgeToUse.xpBonus = matchInDefaults.xpBonus;
      }

      if (badgeToUse.unlockedAt) return badgeToUse; // Already unlocked

      let unlockCondition = false;
      
      // BRONZE
      if (badgeToUse.id === "b_szybki_start") {
        const isSameDay = (d1: string | Date, d2: string | Date) => new Date(d1).toDateString() === new Date(d2).toDateString();
        const createdDateStr = user?.created_at || (history.length > 0 ? history[history.length - 1].completedAt : null);
        unlockCondition = !!(createdDateStr && history.some(h => h.completed && h.completedAt && isSameDay(h.completedAt, createdDateStr)));
      }
      else if (badgeToUse.id === "b_odkrywca" && stats.streak >= 3) unlockCondition = true;
      else if (badgeToUse.id === "b_srodek_tygodnia" && history.some(h => h.completed && h.completedAt && new Date(h.completedAt).getDay() === 3)) unlockCondition = true;
      else if (badgeToUse.id === "b_punktualny" && history.some(h => h.completed && h.completedAt && new Date(h.completedAt).getHours() === 12)) unlockCondition = true;
      else if (badgeToUse.id === "b_pierwsze_slowo" && commentsGivenCount >= 1) unlockCondition = true;
      
      // SILVER
      else if (badgeToUse.id === "s_przed_switem" && history.some(h => h.completed && h.completedAt && new Date(h.completedAt).getHours() < 6)) unlockCondition = true;
      else if (badgeToUse.id === "s_stabilny_krok" && stats.streak >= 14) unlockCondition = true;
      else if (badgeToUse.id === "s_wielki_powrot" && stats.streak >= 1 && stats.completedCount >= 8) unlockCondition = true;
      else if (badgeToUse.id === "s_fotoreporter" && feedPosts?.some(p => p.authorId === auth.currentUser?.uid && p.mediaUrl && p.mediaType === "image")) unlockCondition = true;
      else if (badgeToUse.id === "s_lodolamacz") {
        const reactedAuthors = new Set<string>();
        feedPosts?.forEach(post => {
          if (post.authorId !== auth.currentUser?.uid && post.authorId) {
            const reactions = post.reactions || {};
            const hasReacted = Object.values(reactions).some(arr => 
              Array.isArray(arr) && arr.map(x => typeof x === "string" ? x.trim().toLowerCase() : "").includes(activeNick)
            );
            if (hasReacted) reactedAuthors.add(post.authorId);
          }
        });
        if (reactedAuthors.size >= 5) unlockCondition = true;
      }

      // GOLD
      else if (badgeToUse.id === "g_sila_nawykow" && stats.streak >= 60) unlockCondition = true;
      else if (badgeToUse.id === "g_nocny_cien") {
        const lateNightCount = history.filter(h => {
          if (!h.completed || !h.completedAt) return false;
          const hours = new Date(h.completedAt).getHours();
          return hours >= 22 || hours < 2;
        }).length;
        if (lateNightCount >= 10) unlockCondition = true;
      }
      else if (badgeToUse.id === "g_lowca_wyzwan" && stats.completedCount >= 50) unlockCondition = true;
      else if (badgeToUse.id === "g_hojny_darczynca" && reactionsGivenCount >= 100) unlockCondition = true;
      else if (badgeToUse.id === "g_goracy_wpis" && feedPosts?.some(p => {
        if (p.authorId !== auth.currentUser?.uid) return false;
        const reactionsCount = Object.values(p.reactions || {}).reduce((sum: number, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0) as number;
        const commentsCount = (p.commentsCount || p.comments?.length || 0) as number;
        return (reactionsCount + commentsCount) > 20;
      })) unlockCondition = true;

      // PLATINUM
      else if (badgeToUse.id === "p_pol_roku_skupienia" && stats.streak >= 180) unlockCondition = true;
      else if (badgeToUse.id === "p_weteran_xp" && cumulativeXp >= 50000) unlockCondition = true;
      else if (badgeToUse.id === "p_maratonczyk" && stats.completedCount >= 200) unlockCondition = true;
      else if (badgeToUse.id === "p_ulubieniec_tlumow" && feedPosts?.some(p => {
        if (p.authorId !== auth.currentUser?.uid) return false;
        const reactionsCount = Object.values(p.reactions || {}).reduce((sum: number, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0) as number;
        return reactionsCount >= 100;
      })) unlockCondition = true;
      else if (badgeToUse.id === "p_zawsze_na_czas" && stats.streak >= 30) unlockCondition = true;

      // DIAMOND
      else if (badgeToUse.id === "d_wladca_czasu" && stats.streak >= 500) unlockCondition = true;
      else if (badgeToUse.id === "d_gora_olimp" && cumulativeXp >= 250000) unlockCondition = true;
      else if (badgeToUse.id === "d_panteon_impulsu" && stats.completedCount >= 500) unlockCondition = true;
      else if (badgeToUse.id === "d_serce_spolecznosci" && reactionsGivenCount >= 5000) unlockCondition = true;
      else if (badgeToUse.id === "d_wielki_wplyw" && reactionsReceivedCount >= 5000) unlockCondition = true;

      if (unlockCondition) {
        extraXpEarned += (badgeToUse.xpBonus || 100);
        newlyUnlockedTitles.push(`${badgeToUse.title} (+${badgeToUse.xpBonus || 100} XP)`);
        return { ...badgeToUse, unlockedAt: new Date().toISOString() };
      }

      return badgeToUse;
    });

    // Handle case where some badges are missing in user's profile state entirely (e.g. legacy structure)
    let finalBadges = [...updatedBadges];
    DEFAULT_BADGES.forEach(defaultBadge => {
      const hasBadge = finalBadges.some(b => b.id === defaultBadge.id);
      if (!hasBadge) {
        finalBadges.push(defaultBadge);
      }
    });

    if (newlyUnlockedTitles.length > 0 || finalBadges.length !== currentBadges.length) {
      let totalXp = stats.xp + extraXpEarned;
      let newLevel = stats.level;
      const XP_PER_LEVEL = 200;
      let leveledUp = false;
      
      while (totalXp >= XP_PER_LEVEL) {
        totalXp -= XP_PER_LEVEL;
        newLevel += 1;
        leveledUp = true;
      }

      if (leveledUp) {
        const targetLevel = newLevel;
        setTimeout(() => {
          triggerAlert(`AWANS! Osiągnąłeś poziom ${targetLevel}! Gratulacje! 🎉`);
        }, 300);
      }

      setStats(prev => ({
        ...prev,
        xp: totalXp,
        level: newLevel,
        badges: finalBadges
      }));

      if (newlyUnlockedTitles.length > 0) {
        setTimeout(() => {
          triggerAlert(`Zdobycz! Odblokowałeś odznaki: ${newlyUnlockedTitles.join(", ")}! 🏆`);
        }, 100);
      }

      if (auth.currentUser) {
        const userId = auth.currentUser.uid;
        updateDoc(doc(db, "users", userId), {
          xp: totalXp,
          level: newLevel,
          badges: finalBadges,
          updatedAt: new Date().toISOString()
        }).catch(err => {
          console.error("Failed to sync new badge state to firestore:", err);
        });
      }
    }
    // audit H2: this used to depend on the whole `user` object, which gets a
    // new reference on nearly every field update (xp, streak, badges...) --
    // each one re-ran three full .reduce() passes over feedPosts plus a Set
    // build over authors, just to re-check badge unlock conditions that
    // hadn't changed. Only user?.nickname/name/created_at are actually read
    // in this effect's body; narrowed to those instead of the whole object.
  }, [
    isRegistered,
    user?.nickname,
    user?.name,
    user?.created_at,
    stats.completedCount,
    stats.streak,
    stats.xp,
    stats.level,
    friendsList.length,
    goals.length,
    reflections.length,
    history,
    feedPosts
  ]);

  // Handle light/dark appearance style toggling
  const handleToggleTheme = useCallback(() => {
    const nextTheme = theme === "light" ? "dark" : "light";
    setTheme(nextTheme);
    localStorage.setItem("impuls_theme", nextTheme);
    triggerAlert(`Przełączono na tryb ${nextTheme === "light" ? "jasny ☀️" : "ciemny 🌙"}`);
  }, [theme, triggerAlert]);

  // Handle updating user profile picture / avatar
  const handleUpdateAvatar = useCallback(async (avatarUrl: string) => {
    if (!user) return;
    const updatedUser = {
      ...user,
      avatarUrl,
      photoURL: avatarUrl,
      photoUrl: avatarUrl
    };
    setUser(updatedUser);
    localStorage.setItem("dc_user", JSON.stringify(updatedUser));
    localStorage.setItem("dc_onboarded_user_v2", JSON.stringify(updatedUser));

    if (auth.currentUser) {
      try {
        await updateDoc(doc(db, "users", auth.currentUser.uid), {
          avatarUrl,
          photoURL: avatarUrl,
          photoUrl: avatarUrl,
          updatedAt: new Date().toISOString()
        });
      } catch (err) {
        console.error("Failed to sync avatarUrl to Firestore:", err);
      }
    }
    triggerAlert("Pomyślnie zaktualizowano zdjęcie profilowe! 📸");
  }, [user, triggerAlert]);

  // Handle challenge difficulty updates during runtime
  const handleUpdateDifficulty = async (difficulty: "beginner" | "intermediate" | "advanced" | "expert") => {
    if (!user) return;
    const updatedUser = {
      ...user,
      difficulty
    };
    setUser(updatedUser);
    localStorage.setItem("dc_user", JSON.stringify(updatedUser));
    localStorage.setItem("dc_onboarded_user_v2", JSON.stringify(updatedUser));

    if (auth.currentUser) {
      try {
        await updateDoc(doc(db, "users", auth.currentUser.uid), {
          difficulty,
          updatedAt: new Date().toISOString()
         });
      } catch (err) {
        console.error("Failed to sync difficulty to Firestore:", err);
      }
    }

    // Po wykonaniu zadania, zmiana poziomu trudności NIE generuje kolejnego zadania
    if (currentChallenge && currentChallenge.completed) {
      triggerAlert(`Zmieniono tryb trudności na: ${
        difficulty === "beginner" ? "Łatwy" : 
        difficulty === "intermediate" ? "Średni" : 
        difficulty === "advanced" ? "Zaawansowany" : "Ekspert"
      }! Nowy poziom trudności wejdzie w życie od jutrzejszego wyzwania. ⚡`);
    } else {
      // Immediately regenerate challenge with the newly specified difficulty if not completed yet
      await generateNewChallenge(updatedUser, stats.streak, stats.completedCount, []);

      triggerAlert(`Zmieniono tryb trudności na: ${
        difficulty === "beginner" ? "Łatwy" : 
        difficulty === "intermediate" ? "Średni" : 
        difficulty === "advanced" ? "Zaawansowany" : "Ekspert"
      }! Nowe wyzwanie zostało dobrane. ⚡`);
    }
  };

  // Handle toggling notification preferences during runtime
  const handleToggleNotifications = useCallback(async (enabled: boolean) => {
    if (!auth.currentUser) {
      // No signed-in user -- nothing to persist to Firestore either way, so
      // there's no real push registration to attempt here.
      setUser(prev => prev ? {
        ...prev,
        notifications_enabled: false,
        notification_token: ""
      } : prev);
      triggerAlert("🔕 Zaloguj się, aby włączyć powiadomienia push.");
      return;
    }

    // audit F4/F5: this used to unconditionally write a hardcoded fake token
    // regardless of real OS/browser permission -- requestPushPermission()
    // now performs the real registration and only reports "granted" once a
    // real device token round-tripped through Firebase.
    let resultEnabled = false;
    let grantedToken: string | undefined;
    let alertMessage = "🔕 Wyłączono powiadomienia push. Nie przegap swojego streaku!";

    try {
      if (enabled) {
        const result = await requestPushPermission();
        if (result.status === "granted") {
          resultEnabled = true;
          grantedToken = result.token;
          alertMessage = "🔔 Powiadomienia push zostały włączone!";
        } else if (result.status === "unsupported") {
          alertMessage = "⚠️ To urządzenie nie obsługuje powiadomień push.";
        } else if (result.status !== "denied") {
          alertMessage = "⚠️ Nie udało się włączyć powiadomień. Spróbuj ponownie.";
        }
      } else {
        await persistPushDenial(auth.currentUser.uid);
      }

      setUser(prev => prev ? {
        ...prev,
        notifications_enabled: resultEnabled,
        notification_token: grantedToken ?? ""
      } : prev);

      triggerAlert(alertMessage);
    } catch (err) {
      console.error("Failed updating notifications preference:", err);
      triggerAlert("⚠️ Nie udało się zaktualizować preferencji powiadomień.");
    }
  }, [triggerAlert]);

  const handleUpdateNotificationTime = useCallback(async (time: string) => {
    if (!auth.currentUser) {
      setUser(prev => prev ? {
        ...prev,
        notification_time: time
      } : prev);
      triggerAlert(`⏰ Ustawiono godzinę przypomnienia na ${time}! (Tryb symulacji)`);
      return;
    }
    try {
      const userId = auth.currentUser.uid;
      const userRef = doc(db, "users", userId);
      
      await updateDoc(userRef, {
        notification_time: time,
        updatedAt: new Date().toISOString()
      });

      setUser(prev => prev ? {
        ...prev,
        notification_time: time
      } : prev);

      triggerAlert(`⏰ Ustawiono godzinę przypomnienia na ${time}!`);
    } catch (err) {
      console.error("Failed updating notification time:", err);
      // Fallback local update
      setUser(prev => prev ? {
        ...prev,
        notification_time: time
      } : prev);
      triggerAlert(`⏰ Zmieniono godzinę przypomnienia na ${time} lokalnie!`);
    }
  }, [triggerAlert]);

  const fetchFeed = async () => {
    if (auth.currentUser) return;
    try {
      const res = await fetch(getApiUrl("/api/feed"));
      if (!res.ok) {
        throw new Error(`HTTP status ${res.status}`);
      }
      const data = await res.json();
      if (Array.isArray(data)) {
        setFeedPosts(data);
      }
    } catch (err) {
      console.log("Note: Mock feed fallback active:", err);
    }
  };

  const handleRefreshCommunity = async (isManual: boolean = false) => {
    if (!auth.currentUser) return;
    setIsRefreshingCommunity(true);
    try {
      // 1. Manually fetch latest posts from Firestore (Timeline paginated approach)
      await fetchFeedPage(true);

      // 2. Manually fetch latest registered users
      // audit I4: no limit() here either -- firestore.rules caps any /users
      // list query at limit <= 50, so this was rejected outright
      // (permission-denied) every time, silently swallowed by the catch
      // below. Pull-to-refresh has never actually refreshed the registered-
      // users list or the current user's own stats via this path.
      const usersSnap = await getDocs(query(collection(db, "users"), limit(50)));
      const loadedUsers: { id: string; name: string; nickname: string; level: number; xp: number; streak: number; category: string; friends?: string[]; avatarUrl?: string; isBanned?: boolean; monthlyXp?: number; lastXpUpdateMonth?: string; premiumPlan?: string; isPremium?: boolean }[] = [];
      usersSnap.forEach((docSnap) => {
        const d = docSnap.data();
        if (docSnap.id === auth.currentUser?.uid) {
          setStats(prev => ({
            ...prev,
            xp: d.xp || 0,
            level: d.level || 1,
            streak: d.streak || 0,
            completedCount: d.completedCount || 0,
            monthlyXp: d.monthlyXp || 0,
            lastXpUpdateMonth: d.lastXpUpdateMonth || ""
          }));
        }
        if (d.name) {
          loadedUsers.push({
            id: docSnap.id,
            name: d.name,
            nickname: (d.nickname || d.name.toLowerCase().replace(/\s+/g, "")).trim().toLowerCase(),
            level: d.level || 1,
            xp: d.xp || 0,
            streak: d.streak || 0,
            category: d.interests && d.interests[0] ? d.interests[0] : "Ogólne",
            friends: d.friends || [],
            avatarUrl: d.avatarUrl || "",
            isBanned: d.isBanned || false,
            monthlyXp: d.monthlyXp || 0,
            lastXpUpdateMonth: d.lastXpUpdateMonth || "",
            premiumPlan: d.premiumPlan || "free",
            isPremium: d.premiumPlan === "premium"
          });
        }
      });
      setRegisteredUsers(loadedUsers);

      if (isManual) {
        triggerAlert("🔄 Pomyślnie odświeżono publikacje i dane społeczności!");
      }
    } catch (err) {
      console.error("Community refresh failed:", err);
      if (isManual) {
        triggerAlert("⚠️ Błąd podczas odświeżania danych.");
      }
    } finally {
      setIsRefreshingCommunity(false);
    }
  };

  // Generate Personalized daily challenge using Gemini
  const generateNewChallenge = useCallback(async (
    customUser: UserPreferences,
    currentStreak: number,
    completedNum: number,
    currentDrawnList: Challenge[] = drawnChallengesThisDay,
    forceIsGolden?: boolean,
    forceXpMultiplier?: number
  ) => {
    if (currentDrawnList.length >= 3) {
      triggerAlert("Wykorzystałeś już limit 3 losowań na dzisiaj!");
      return;
    }

    setGeneratingChallenge(true);
    try {
      const historyTitles = history.map(h => h.title);
      const interestsToUse = customUser.interests || [];
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null;

      const res = await fetch(getApiUrl("/api/challenge/generate"), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(idToken ? { Authorization: `Bearer ${idToken}` } : {})
        },
        body: JSON.stringify({
          interests: interestsToUse,
          goals: customUser.goals,
          ageRange: customUser.ageRange,
          difficulty: customUser.difficulty,
          streak: currentStreak,
          completedCount: completedNum,
          history: historyTitles,
          reflections: reflections.map(r => ({ content: r.content, challengeTitle: r.challengeTitle }))
        }),
      });

      const data = await res.json();
      if (data && data.title) {
        let finalIsGolden = isGoldenDay;
        let finalXpMultiplier = xpMultiplier;

        if (forceIsGolden !== undefined) {
          finalIsGolden = forceIsGolden;
        }
        if (forceXpMultiplier !== undefined) {
          finalXpMultiplier = forceXpMultiplier;
        }

        const enriched: Challenge = enrichChallengeWithRPG({
          ...data,
          createdAt: data.createdAt || new Date().toISOString(),
          completed: !!data.completed,
          isGolden: finalIsGolden,
          xpMultiplier: finalXpMultiplier
        })!;
        
        const updatedDrawnList = [...currentDrawnList, enriched];
        setDrawnChallengesThisDay(updatedDrawnList);
        setCurrentChallenge(enriched);

        // Sync to Firestore if logged in
        if (auth.currentUser) {
          try {
            await updateDoc(doc(db, "users", auth.currentUser.uid), {
              currentChallenge: enriched,
              drawnChallengesThisDay: updatedDrawnList,
              updatedAt: new Date().toISOString()
            });
          } catch (err) {
            console.error("Failed to save challenge to Firestore:", err);
          }
        }
      }
    } catch (err) {
      console.error("Challenge generation failed:", err);
      triggerAlert("Wystąpił problem sieciowy. Spróbuj ponownie za chwilę.");
    } finally {
      setGeneratingChallenge(false);
    }
  }, [drawnChallengesThisDay, triggerAlert, history, reflections, isGoldenDay, xpMultiplier]);

  const handleSelectDrawnChallenge = useCallback(async (challenge: Challenge) => {
    const hasCompleted = currentChallenge?.completed || drawnChallengesThisDay.some(ch => ch.completed);
    if (hasCompleted) {
      triggerAlert("Wyzwanie zostało już pomyślnie ukończone! Nie możesz teraz wybrać innego zadania.");
      return;
    }
    const enriched = enrichChallengeWithRPG(challenge)!;
    setCurrentChallenge(enriched);
    if (auth.currentUser) {
      try {
        await updateDoc(doc(db, "users", auth.currentUser.uid), {
          currentChallenge: enriched,
          updatedAt: new Date().toISOString()
        });
      } catch (err) {
        console.error("Failed to update selected challenge in Firestore:", err);
      }
    }
  }, [currentChallenge, drawnChallengesThisDay, triggerAlert]);

  // Check if we need to generate a new daily challenge (once per calendar day)
  const checkDailyChallengeAndGenerateIfNeeded = async (
    customUser: UserPreferences,
    streakVal: number,
    completedCountVal: number,
    existingChallenge: Challenge | null,
    existingDrawn: Challenge[] = []
  ) => {
    if (!auth.currentUser) {
      // audit G4/B14: no localStorage caching needed -- isGoldenDayForUser is
      // a cheap pure function of (identity, Warsaw calendar day), so it
      // always gives the same answer for "today" without re-rolling or
      // persisting anything.
      const mockEmail = customUser.email || "guest@example.com";
      const isGolden = isGoldenDayForUser(mockEmail, getWarsawDayKey());
      const multiplier = isGolden ? 3 : 1;
      setIsGoldenDay(isGolden);
      setXpMultiplier(multiplier);
    }

    if (!existingChallenge) {
      // First access: do not automatically generate! Let user trigger it
      setCurrentChallenge(null);
      setDrawnChallengesThisDay([]);
      return;
    }

    const challengeDateStr = existingChallenge.createdAt || existingChallenge.completedAt;
    if (!challengeDateStr) {
      const enriched = enrichChallengeWithRPG({
        ...existingChallenge,
        createdAt: new Date().toISOString()
      })!;
      setCurrentChallenge(enriched);
      const initialDrawn = existingDrawn.length > 0
        ? existingDrawn.map(ch => enrichChallengeWithRPG(ch)!)
        : [enriched];
      setDrawnChallengesThisDay(initialDrawn);

      if (auth.currentUser) {
        try {
          await updateDoc(doc(db, "users", auth.currentUser.uid), {
            currentChallenge: enriched,
            drawnChallengesThisDay: initialDrawn,
            updatedAt: new Date().toISOString()
          });
        } catch (e) {
          console.error("Failed to backfill missing createdAt on current challenge:", e);
        }
      }
      return;
    }

    // audit G4: was toDateString() (device-local day) on both sides -- a
    // challenge created late at night could compare as "today" or
    // "yesterday" depending on the device's timezone, disagreeing with the
    // server's Warsaw-day-keyed rollover logic (applyXpDelta, completeChallenge).
    const createdDate = getWarsawDayKey(new Date(challengeDateStr));
    const todayDate = getWarsawDayKey();

    if (createdDate !== todayDate) {
      // It's a new day! Automatically draw/generate a fresh challenge on first login (Option B - Client-side On-demand)
      setCurrentChallenge(null);
      setDrawnChallengesThisDay([]);

      // audit B14/G4: deterministic hash, not Math.random() -- see the
      // matching comment on the auth-load golden-day check above.
      const isGolden = auth.currentUser
        ? isGoldenDayForUser(auth.currentUser.uid, todayDate)
        : isGoldenDayForUser(customUser.email || "guest@example.com", todayDate);
      const multiplier = isGolden ? 3 : 1;

      setIsGoldenDay(isGolden);
      setXpMultiplier(multiplier);

      // Deactivate rest day if it was activated on a different day.
      // Functional update (audit F11): this runs from a callback whose
      // closure can be stale (e.g. wired up in an effect with an empty
      // dependency array, capturing `stats` from the very first render --
      // level 1, XP 0). Spreading that stale `stats` here would silently
      // reset the user's real level/XP back to their starting values
      // instead of just clearing the one flag this actually means to touch.
      if (stats.isRestDayActive && stats.restDayDate && stats.restDayDate !== todayDate) {
        let capturedStats: UserStats | null = null;
        setStats(prev => {
          capturedStats = { ...prev, isRestDayActive: false };
          return capturedStats;
        });
        if (!auth.currentUser && capturedStats) {
          localStorage.setItem("dc_stats", JSON.stringify(capturedStats));
        }
      }

      // Update Firestore placeholder if user is authenticated, then generate the new challenge
      if (auth.currentUser) {
        try {
          await updateDoc(doc(db, "users", auth.currentUser.uid), {
            currentChallenge: null,
            drawnChallengesThisDay: [],
            isRestDayActive: false, // Expire the rest day on new day transition
            updatedAt: new Date().toISOString()
          });
        } catch (e) {
          console.error("Failed to clear old challenge on new day:", e);
        }
      }


      // Trigger automatic generation based on user preferences in real-time
      await generateNewChallenge(customUser, streakVal, completedCountVal, [], isGolden, multiplier);
    } else {
      // Same day: preserve state and drawn list
      const enrichedCh = enrichChallengeWithRPG(existingChallenge);
      setCurrentChallenge(enrichedCh);
      const initialDrawn = existingDrawn.length > 0
        ? existingDrawn.map(ch => enrichChallengeWithRPG(ch)!)
        : (enrichedCh ? [enrichedCh] : []);
      setDrawnChallengesThisDay(initialDrawn);
    }
  };

  // Resolves the current friendsList (names/nicknames) to actual uids from
  // registeredUsers. Shared by fanOutPostToTimelines and post creation (the
  // latter needs it to compute the `audience` field -- audit C10).
  const resolveFriendUserIds = useCallback((): string[] => {
    return registeredUsers
      .filter(u => u.id && u.id !== auth.currentUser?.uid && (
        friendsList.some(f => f.toLowerCase().trim() === u.name?.toLowerCase().trim() || f.toLowerCase().trim() === u.nickname?.toLowerCase().trim())
      ))
      .map(u => u.id) as string[];
  }, [registeredUsers, friendsList]);

  const fanOutPostToTimelines = useCallback(async (postId: string, postData: any) => {
    if (!auth.currentUser) return;
    try {
      const batch = writeBatch(db);

      // 1. Write to current user's own timeline subcollection
      const ownTimelineRef = doc(db, "users", auth.currentUser.uid, "timeline", postId);
      batch.set(ownTimelineRef, {
        postId: postId,
        createdAt: postData.createdAt || new Date().toISOString(),
        authorId: auth.currentUser.uid,
        authorName: postData.authorName || user?.name || "Krzysztof"
      });

      // 2. Find all friends (mapped from friendsList to registeredUsers ids)
      const friendsUserIds = resolveFriendUserIds();

      // 3. Fan out to their timeline subcollections
      for (const friendUid of friendsUserIds) {
        const friendTimelineRef = doc(db, "users", friendUid, "timeline", postId);
        batch.set(friendTimelineRef, {
          postId: postId,
          createdAt: postData.createdAt || new Date().toISOString(),
          authorId: auth.currentUser.uid,
          authorName: postData.authorName || user?.name || "Krzysztof"
        });
      }

      await batch.commit();
      console.log(`Successfully fanned out post ${postId} in batch to ${friendsUserIds.length + 1} timelines.`);
    } catch (err) {
      console.error("Failed executing batched fan-out of post:", err);
    }
  }, [user, resolveFriendUserIds]);

  // Complete challenge callback
  const handleCompleteChallenge = useCallback(async (
    mediaUrl: string,
    mediaType: "image" | "video",
    visibility: "private" | "friends" | "public" = "public"
  ) => {
    if (!currentChallenge || currentChallenge.completed) return;
    if (!auth.currentUser) {
      triggerAlert("Musisz być zalogowany, aby ukończyć wyzwanie.");
      return;
    }

    // Optimistic local UI: mark the challenge complete right away so the
    // button/state updates without waiting on the round-trip below. The
    // authoritative XP/level/streak numbers -- the whole point of routing
    // this through completeChallenge instead of writing Firestore directly
    // -- come back from the Cloud Function and are what actually get stored.
    const previousChallenge = currentChallenge;
    const previousDrawn = drawnChallengesThisDay;
    const optimisticChallenge = { ...currentChallenge, completed: true, completedAt: new Date().toISOString() };
    setCurrentChallenge(optimisticChallenge);
    const optimisticDrawn = drawnChallengesThisDay.map(ch =>
      ch.id === currentChallenge.id ? optimisticChallenge : ch
    );
    setDrawnChallengesThisDay(optimisticDrawn);
    localStorage.setItem("dc_drawn_challenges", JSON.stringify(optimisticDrawn));
    setHistory(prev => [optimisticChallenge, ...prev]);

    try {
      const callCompleteChallenge = httpsCallable(functions, "completeChallenge");
      const response = await callCompleteChallenge({
        challengeId: currentChallenge.id,
        visibility,
        ...(mediaUrl ? { mediaUrl, mediaType: mediaType || "image" } : {})
      });
      const result = response.data as {
        xp: number; level: number; leveledUp: boolean; streak: number; completedCount: number;
        monthlyXp: number; weeklyXp: number; availableRestDays: number; earnedRestDay: boolean;
        bodyXp: number; mindXp: number; workXp: number; bodyLevel: number; mindLevel: number; workLevel: number;
        attributeLeveledUp: boolean; leveledUpAttributeName: string | null; totalAwardedXP: number;
        postId: string; post: any;
      };

      setStats(prev => ({
        ...prev,
        xp: result.xp,
        level: result.level,
        streak: result.streak,
        completedCount: result.completedCount,
        lastCompletedAt: new Date().toISOString(),
        monthlyXp: result.monthlyXp,
        weeklyXp: result.weeklyXp,
        availableRestDays: result.availableRestDays,
        isRestDayActive: false,
        restDayDate: "",
        bodyXp: result.bodyXp,
        mindXp: result.mindXp,
        workXp: result.workXp,
        bodyLevel: result.bodyLevel,
        mindLevel: result.mindLevel,
        workLevel: result.workLevel,
        totalBodyXp: result.bodyXp,
        totalMindXp: result.mindXp,
        totalWorkXp: result.workXp
      }));
      setUser(prev => prev ? { ...prev, weeklyXp: result.weeklyXp, lastXpUpdateWeek: getWeekKey() } : null);

      setFeedPosts(prev => [{ id: result.postId, ...result.post } as unknown as FeedPost, ...prev]);
      await fanOutPostToTimelines(result.postId, { id: result.postId, ...result.post });

      if (result.leveledUp) {
        feedback.heavy();
        feedback.playLevelUp();
        triggerAlert(`AWANS! Osiągnąłeś poziom ${result.level}! Gratulacje! 🎉`);
      } else {
        feedback.success();
        feedback.playSuccess();
      }
      if (result.attributeLeveledUp && result.leveledUpAttributeName) {
        const attrLevel = result.leveledUpAttributeName === "Ciało" ? result.bodyLevel
          : result.leveledUpAttributeName === "Umysł" ? result.mindLevel
          : result.workLevel;
        setTimeout(() => {
          triggerAlert(`AWANS ATRYBUTU! Twój atrybut ${result.leveledUpAttributeName} awansował na poziom ${attrLevel}! 🌟⚔️`);
        }, 1000);
      }
      if (result.earnedRestDay) {
        setTimeout(() => {
          triggerAlert(`Wspaniała seria! Osiągnąłeś ${result.streak} dni nieprzerwanego Impulsu! Otrzymujesz +1 Dzień Regeneracji! 🧘🔋`);
        }, 1000);
      }

      const shareSuffix = visibility === "private"
        ? "🔒 (Wpis prywatny)"
        : visibility === "friends"
        ? "👥 (Udostępniono znajomym)"
        : "🎉 (Opublikowano społeczności)";
      // bonusXP always equals the resulting streak (see functions/src/completeChallenge.ts).
      const bonusXP = result.streak;
      const baseXP = result.totalAwardedXP - bonusXP;
      triggerAlert(`Wyzwanie wykonane! Zdobywasz ${baseXP} XP + ${bonusXP} XP za serię ${result.streak} dni! 🔥 ${shareSuffix}`);
    } catch (error: any) {
      console.error("completeChallenge failed:", error);
      // Roll back the optimistic completion -- the server didn't accept it.
      setCurrentChallenge(previousChallenge);
      setDrawnChallengesThisDay(previousDrawn);
      localStorage.setItem("dc_drawn_challenges", JSON.stringify(previousDrawn));
      setHistory(prev => prev.filter(h => h !== optimisticChallenge));

      const code = String(error?.code || "");
      if (code.includes("already-exists")) {
        triggerAlert("To wyzwanie zostało już wcześniej ukończone.");
      } else if (code.includes("failed-precondition")) {
        triggerAlert("Twoje wyzwanie zmieniło się w międzyczasie. Odśwież aplikację i spróbuj ponownie.");
      } else {
        triggerAlert("Błąd podczas zapisywania postępu. Spróbuj ponownie. ❌");
      }
    }
  }, [currentChallenge, drawnChallengesThisDay, triggerAlert, fanOutPostToTimelines]);

  // Award XP helper (e.g. for focus / Pomodoro completion). Functional
  // update throughout (audit F10): this reads `stats`/`user` fresh from the
  // updater's `prev` instead of the render closure, since two independent
  // awards firing in the same tick (e.g. a habit completion and a badge
  // unlock) used to both compute from the same stale `stats.xp` and the
  // second setStats() call would silently clobber the first's result --
  // "zapisują wartość absolutną" from a closure, one reward lost.
  const handleAwardXp = useCallback(async (amount: number) => {
    const currentMonthStr = getWarsawMonthKey();
    const currentWeekStr = getWeekKey();
    const XP_PER_LEVEL = 200;

    let capturedStats: UserStats | null = null;
    let levelsGained = 0;

    setStats(prev => {
      let totalXP = (prev.xp || 0) + amount;
      let newLevel = prev.level || 1;
      const startingLevel = newLevel;

      if (amount > 0) {
        while (totalXP >= XP_PER_LEVEL) {
          totalXP -= XP_PER_LEVEL;
          newLevel += 1;
        }
        levelsGained = newLevel - startingLevel;
      } else {
        // Handle negative XP values (e.g., placing stakes in duels)
        while (totalXP < 0 && newLevel > 1) {
          newLevel -= 1;
          totalXP += XP_PER_LEVEL;
        }
        if (totalXP < 0) {
          totalXP = 0;
        }
      }

      const isSameMonth = prev.lastXpUpdateMonth === currentMonthStr;
      const newMonthlyXp = isSameMonth
        ? Math.max(0, (prev.monthlyXp || 0) + amount)
        : Math.max(0, amount);

      const isSameWeek = (prev.lastXpUpdateWeek || user?.lastXpUpdateWeek) === currentWeekStr;
      const currentWeeklyXp = isSameWeek ? (user?.weeklyXp || prev.weeklyXp || 0) : 0;
      const newWeeklyXp = Math.max(0, currentWeeklyXp + amount);

      capturedStats = {
        ...prev,
        level: newLevel,
        xp: totalXP,
        monthlyXp: newMonthlyXp,
        lastXpUpdateMonth: currentMonthStr,
        weeklyXp: newWeeklyXp,
        lastXpUpdateWeek: currentWeekStr
      };
      return capturedStats;
    });

    if (!capturedStats) return;
    const finalStats: UserStats = capturedStats;

    for (let i = 0; i < levelsGained; i++) {
      triggerAlert(`AWANS! Osiągnąłeś poziom ${finalStats.level - levelsGained + i + 1}! Gratulacje! 🎉`);
    }

    if (user) {
      setUser(prev => prev ? { ...prev, weeklyXp: finalStats.weeklyXp, lastXpUpdateWeek: currentWeekStr } : null);
    }

    if (auth.currentUser) {
      const userId = auth.currentUser.uid;
      try {
        await updateDoc(doc(db, "users", userId), {
          xp: finalStats.xp,
          level: finalStats.level,
          monthlyXp: finalStats.monthlyXp,
          lastXpUpdateMonth: finalStats.lastXpUpdateMonth,
          weeklyXp: finalStats.weeklyXp,
          lastXpUpdateWeek: finalStats.lastXpUpdateWeek,
          updatedAt: new Date().toISOString()
        });
      } catch (error) {
        console.error("Failed to sync focus XP to firestore:", error);
      }
    }
  }, [user, triggerAlert]);

  const handleUpdateUserStats = useCallback(async (updated: Partial<UserStats>) => {
    // Functional update (audit F9/F10): reading `stats` from the render
    // closure and writing an absolute merged object back loses whichever of
    // two concurrent stat updates lands second, if both happen before a
    // re-render -- e.g. a habit completion and a badge unlock in the same
    // tick. The Firestore write below only ever sent the partial `updated`
    // fields already, so only the local state merge needed this.
    setStats(prev => ({ ...prev, ...updated }));

    if (auth.currentUser) {
      const userId = auth.currentUser.uid;
      try {
        await updateDoc(doc(db, "users", userId), {
          ...updated,
          updatedAt: new Date().toISOString()
        });
      } catch (error) {
        console.error("Failed to sync updated stats to firestore:", error);
      }
    }
  }, []);

  // LeagueScreen already persists its own stats writes to Firestore; this
  // only needs to merge the result into local React state.
  const handleUpdateLeagueStats = useCallback((updated: Partial<UserStats>) => {
    setStats(prev => ({ ...prev, ...updated }));
  }, []);

  const handleNavigateToTab = useCallback((tab: "home" | "community" | "leaderboard" | "goals" | "profile" | "admin" | "duels", subtab?: "profile" | "analytics") => {
    setActiveTab(tab);
    if (subtab) {
      setProfileInitialSubTab(subtab);
    }
  }, []);

  const handleFocusMinutesUpdated = useCallback((newSpent: number) => {
    setCurrentChallenge(prev => prev ? { ...prev, focusMinutesSpent: newSpent } : prev);
  }, []);

  // Manual trigger for refresh challenge
  const handleRefreshChallenge = useCallback((category?: string) => {
    if (user) {
      if (currentChallenge && currentChallenge.completed) {
        triggerAlert("Ukończyłeś już dzisiejsze wyzwanie! Nowe wyzwanie wygeneruje się jutro. 💪");
        return;
      }
      if (drawnChallengesThisDay.length >= 3) {
        triggerAlert("Wykorzystałeś już limit 3 wylosowanych zadań na dzisiaj. Wybierz jedno z wylosowanych!");
        return;
      }
      
      let selectedCategory = category;
      const userInts = user.interests || [];
      
      if (category === "Losowo") {
        if (userInts.length > 0) {
          const randomIndex = Math.floor(Math.random() * userInts.length);
          selectedCategory = userInts[randomIndex];
        } else {
          selectedCategory = "Dowolna";
        }
      }

      const userToUse = selectedCategory && selectedCategory !== "Dowolna" && selectedCategory !== "Losowo"
        ? { ...user, interests: [selectedCategory] }
        : user;

      generateNewChallenge(userToUse, stats.streak, stats.completedCount, drawnChallengesThisDay);
    }
  }, [user, currentChallenge, drawnChallengesThisDay, triggerAlert, stats.streak, stats.completedCount, generateNewChallenge]);

  // Complete onboarding wizard
  const handleOnboardingComplete = async (preferences: UserPreferences) => {
    if (auth.currentUser) {
      const userId = auth.currentUser.uid;
      try {
        const newPublicProfile = {
          name: preferences.name,
          nickname: preferences.nickname || "",
          nicknameLowercase: (preferences.nickname || "").trim().toLowerCase(),
          interests: preferences.interests,
          goals: preferences.goals,
          ageRange: preferences.ageRange,
          difficulty: preferences.difficulty,
          level: 1,
          xp: 0,
          streak: 0,
          completedCount: 0,
          badges: DEFAULT_BADGES,
          avatarUrl: preferences.avatarUrl || "",
          paymentPlan: "none",
          premiumPlan: "free",
          updatedAt: new Date().toISOString()
        };

        const newPrivatePii = {
          email: preferences.email,
          isEmailConfirmed: true,
          // Proof of consent (audit E5): recorded server-write-time, not
          // from client input, and firestore.rules requires this field on
          // account creation -- an account cannot be created without it.
          policyAcceptedAt: new Date().toISOString(),
          policyVersion: PRIVACY_POLICY_VERSION,
          updatedAt: new Date().toISOString()
        };

        await setDoc(doc(db, "users", userId), newPublicProfile);
        await setDoc(doc(db, "users", userId, "private", "pii"), newPrivatePii);

        isInitialFriendsLoaded.current = true;
        setUser(preferences);
        setStats({
          level: 1,
          xp: 0,
          streak: 0,
          completedCount: 0,
          badges: DEFAULT_BADGES
        });
        setPaymentPlan("none");
        setPremiumPlan("free");
        localStorage.setItem("dc_payment_plan", "none");
        localStorage.setItem("dc_premium", "free");
        setIsEmailConfirmed(true);
        setIsRegistered(true);
        triggerAlert("Profil został poprawnie zapisany! Witamy w programie Impuls.");
      } catch (err) {
        console.error("Failed sharing onboarding user doc:", err);
      }
    } else {
      setTempUser(preferences);
      // Password stays in memory only (tempUser state) for the rest of this
      // session -- it must never touch localStorage, where it would sit in
      // plaintext, readable by anything with device access or an XSS, until
      // registration completes (audit A13).
      const { password: _password, ...preferencesForStorage } = preferences;
      localStorage.setItem("dc_temp_user", JSON.stringify(preferencesForStorage));
      setShowEmailVerify(true);
    }
  };

  const registerUserInFirebase = async (tempUser: UserPreferences) => {
    try {
      // No fallback password: since A13, the password is no longer persisted
      // to localStorage, so it's genuinely absent (not just falsy) whenever a
      // page reload interrupted registration between the onboarding form and
      // completing email verification. Silently falling back to a fixed
      // password here would create the account with a known, guessable one
      // instead -- worse than the plaintext-storage issue it replaced.
      if (!tempUser.password) {
        throw new Error("Sesja rejestracji wygasła. Wróć i podaj swoje hasło ponownie.");
      }
      const authResult = await createUserWithEmailAndPassword(auth, tempUser.email, tempUser.password);
      const userId = authResult.user.uid;
      
      const newPublicProfile = {
        name: tempUser.name,
        nickname: tempUser.nickname || "",
        nicknameLowercase: (tempUser.nickname || "").trim().toLowerCase(),
        interests: tempUser.interests,
        goals: tempUser.goals,
        ageRange: tempUser.ageRange,
        difficulty: tempUser.difficulty,
        level: 1,
        xp: 0,
        streak: 0,
        completedCount: 0,
        badges: DEFAULT_BADGES,
        avatarUrl: tempUser.avatarUrl || "",
        paymentPlan: "none",
        premiumPlan: "free",
        updatedAt: new Date().toISOString()
      };

      const newPrivatePii = {
        email: tempUser.email,
        isEmailConfirmed: true,
        // Proof of consent (audit E5) -- see the matching comment in
        // handleOnboardingComplete above.
        policyAcceptedAt: new Date().toISOString(),
        policyVersion: PRIVACY_POLICY_VERSION,
        updatedAt: new Date().toISOString()
      };

      await setDoc(doc(db, "users", userId), newPublicProfile);
      await setDoc(doc(db, "users", userId, "private", "pii"), newPrivatePii);

      // Clean storage
      localStorage.removeItem("dc_temp_user");

      isInitialFriendsLoaded.current = true;
      setUser(tempUser);
      setStats({
        level: 1,
        xp: 0,
        streak: 0,
        completedCount: 0,
        badges: DEFAULT_BADGES
      });

      // Check RevenueCat subscription status silently on registration
      const loginRes = await revenueCatService.logIn(userId);
      const rcProActive = loginRes.hasActiveEntitlement;

      const finalPaymentPlan = rcProActive ? "lifetime" : "none";
      const finalPremiumPlan = rcProActive ? "premium" : "free";
      setPaymentPlan(finalPaymentPlan);
      setPremiumPlan(finalPremiumPlan);
      localStorage.setItem("dc_payment_plan", finalPaymentPlan);
      localStorage.setItem("dc_premium", finalPremiumPlan);
      setIsEmailConfirmed(true);
      setShowEmailVerify(false);
      setIsRegistered(true);
      triggerAlert("Konto zostało pomyślnie utworzone i połączone z Firebase!");
    } catch (error: any) {
      console.error("Error creating Firebase auth user:", error);
      throw error;
    }
  };

  const handleGoogleSignIn = async () => {
    try {
      // Clear dynamic keys to avoid session bleeding
      localStorage.removeItem("dc_user");
      localStorage.removeItem("dc_stats");
      localStorage.removeItem("dc_challenge");
      localStorage.removeItem("dc_history");
      localStorage.removeItem("dc_drawn_challenges");
      localStorage.removeItem("dc_reflections");
      localStorage.removeItem("dc_subscription_cancelled");
      localStorage.removeItem("dc_subscription_end_date");
      localStorage.removeItem("dc_subscription_start_date");
      setSubscriptionCancelled(false);
      setSubscriptionEndDate(null);
      setSubscriptionStartDate(null);

      let firebaseUser;
      if (isNativeApp()) {
        const { FirebaseAuthentication } = await import("@capacitor-firebase/authentication");
        const result = await FirebaseAuthentication.signInWithGoogle({});
        if (!result.credential?.idToken) {
          throw new Error("Nie udało się pobrać tokenu autoryzacji Google w trybie natywnym.");
        }
        const { signInWithCredential, GoogleAuthProvider } = await import("firebase/auth");
        const credential = GoogleAuthProvider.credential(result.credential.idToken);
        const authResult = await signInWithCredential(auth, credential);
        firebaseUser = authResult.user;
      } else {
        const authResult = await signInWithPopup(auth, googleProvider);
        firebaseUser = authResult.user;
      }
      const userId = firebaseUser.uid;

      const userDoc = await getDoc(doc(db, "users", userId));
      if (userDoc.exists()) {
        const userData = userDoc.data();
        const piiData = await fetchPrivatePii(userId);
        const loggedUser: UserPreferences = {
          name: userData.name || firebaseUser.displayName || "Użytkownik",
          nickname: userData.nickname || "",
          email: firebaseUser.email || "",
          avatarUrl: userData.avatarUrl || firebaseUser.photoURL || "",
          interests: userData.interests || [],
          goals: userData.goals || [],
          ageRange: userData.ageRange || "25-34",
          difficulty: userData.difficulty || "intermediate",
          savedQuotes: userData.savedQuotes || [],
          notifications_enabled: userData.notifications_enabled ?? false,
          last_app_open_date: userData.last_app_open_date || null,
          current_streak: userData.current_streak || 0,
          notification_token: piiData.notification_token || "",
          aiInsight: piiData.aiInsight || undefined,
          created_at: userData.created_at || "",
          // audit H4: this block used to omit these entirely -- Ciało/Umysł/
          // Praca attribute levels and league tier showed as 1/0/BRONZE right
          // after this specific login path, until onAuthStateChanged's own
          // (complete) hydration caught up. Monthly/weekly rollover-reset
          // logic isn't duplicated here (only onAuthStateChanged does that
          // check) since it self-corrects moments later regardless.
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1"
        };
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats({
          level: userData.level || 1,
          xp: userData.xp || 0,
          streak: userData.streak || 0,
          completedCount: userData.completedCount || 0,
          badges: userData.badges || DEFAULT_BADGES,
          lastCompletedAt: userData.lastCompletedAt || null,
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1",
          bodyXp: userData.bodyXp || 0,
          mindXp: userData.mindXp || 0,
          workXp: userData.workXp || 0,
          bodyLevel: userData.bodyLevel || 1,
          mindLevel: userData.mindLevel || 1,
          workLevel: userData.workLevel || 1,
          totalBodyXp: userData.totalBodyXp || userData.bodyXp || 0,
          totalMindXp: userData.totalMindXp || userData.mindXp || 0,
          totalWorkXp: userData.totalWorkXp || userData.workXp || 0
        });
        setIsEmailConfirmed(true);

        // Run RevenueCat subscription gating flow natively!
        // This blocks/presents the paywall BEFORE we let the user into the app.
        const rcProActive = await revenueCatService.runAuthFlow(userId);
        const finalPaymentPlan = rcProActive ? "lifetime" : "none";
        const finalPremiumPlan = rcProActive ? "premium" : "free";
        setPaymentPlan(finalPaymentPlan);
        setPremiumPlan(finalPremiumPlan);
        localStorage.setItem("dc_payment_plan", finalPaymentPlan);
        localStorage.setItem("dc_premium", finalPremiumPlan);

        setIsRegistered(true);
        setShowLogin(false);
        const firestoreDrawn = userData.drawnChallengesThisDay || [];
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn);
        triggerAlert(`Zalogowano pomyślnie przez Google! Witamy z powrotem, ${userData.name}! 🌟`);
      } else {
        const tempUserData: UserPreferences = {
          name: firebaseUser.displayName || "Użytkownik",
          email: firebaseUser.email || "",
          avatarUrl: firebaseUser.photoURL || "",
          interests: [],
          goals: [],
          ageRange: "25-34",
          difficulty: "intermediate"
        };
        setTempUser(tempUserData);
        setUser(tempUserData);
        setIsEmailConfirmed(true);
        setIsRegistered(false);
        setShowLogin(false);
        setShowOnboarding(true);
        triggerAlert("Zalogowano przez Google! Skonfiguruj teraz swoje codzienne wyzwania.");
      }
    } catch (error: any) {
      console.error("Google Auth Error", error);
      setGoogleAuthErrorDetail(error?.code || error?.message || String(error));
      if (import.meta.env.DEV) {
        setShowGoogleMockSelection(true);
      } else {
        setLoginError("Logowanie przez Google nie powiodło się. Spróbuj ponownie.");
      }
    }
  };

  const handleAppleSignIn = async () => {
    try {
      localStorage.removeItem("dc_user");
      localStorage.removeItem("dc_stats");
      localStorage.removeItem("dc_challenge");
      localStorage.removeItem("dc_history");
      localStorage.removeItem("dc_drawn_challenges");
      localStorage.removeItem("dc_reflections");
      localStorage.removeItem("dc_subscription_cancelled");
      localStorage.removeItem("dc_subscription_end_date");
      localStorage.removeItem("dc_subscription_start_date");
      setSubscriptionCancelled(false);
      setSubscriptionEndDate(null);
      setSubscriptionStartDate(null);

      let firebaseUser;
      if (isNativeApp()) {
        const { FirebaseAuthentication } = await import("@capacitor-firebase/authentication");
        const result = await FirebaseAuthentication.signInWithApple({});
        if (!result.credential?.idToken) {
          throw new Error("Nie udało się pobrać tokenu autoryzacji Apple w trybie natywnym.");
        }
        const { signInWithCredential, OAuthProvider } = await import("firebase/auth");
        const provider = new OAuthProvider("apple.com");
        const credential = provider.credential({
          idToken: result.credential.idToken,
          rawNonce: result.credential.nonce,
        });
        const authResult = await signInWithCredential(auth, credential);
        firebaseUser = authResult.user;
      } else {
        const authResult = await signInWithPopup(auth, appleProvider);
        firebaseUser = authResult.user;
      }
      const userId = firebaseUser.uid;

      const userDoc = await getDoc(doc(db, "users", userId));
      if (userDoc.exists()) {
        const userData = userDoc.data();
        const piiData = await fetchPrivatePii(userId);
        const loggedUser: UserPreferences = {
          name: userData.name || firebaseUser.displayName || "Użytkownik Apple",
          nickname: userData.nickname || "",
          email: firebaseUser.email || "",
          avatarUrl: userData.avatarUrl || firebaseUser.photoURL || "",
          interests: userData.interests || [],
          goals: userData.goals || [],
          ageRange: userData.ageRange || "25-34",
          difficulty: userData.difficulty || "intermediate",
          savedQuotes: userData.savedQuotes || [],
          notifications_enabled: userData.notifications_enabled ?? false,
          last_app_open_date: userData.last_app_open_date || null,
          current_streak: userData.current_streak || 0,
          notification_token: piiData.notification_token || "",
          aiInsight: piiData.aiInsight || undefined,
          created_at: userData.created_at || "",
          // audit H4: this block used to omit these entirely -- Ciało/Umysł/
          // Praca attribute levels and league tier showed as 1/0/BRONZE right
          // after this specific login path, until onAuthStateChanged's own
          // (complete) hydration caught up. Monthly/weekly rollover-reset
          // logic isn't duplicated here (only onAuthStateChanged does that
          // check) since it self-corrects moments later regardless.
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1"
        };
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats({
          level: userData.level || 1,
          xp: userData.xp || 0,
          streak: userData.streak || 0,
          completedCount: userData.completedCount || 0,
          badges: userData.badges || DEFAULT_BADGES,
          lastCompletedAt: userData.lastCompletedAt || null,
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1",
          bodyXp: userData.bodyXp || 0,
          mindXp: userData.mindXp || 0,
          workXp: userData.workXp || 0,
          bodyLevel: userData.bodyLevel || 1,
          mindLevel: userData.mindLevel || 1,
          workLevel: userData.workLevel || 1,
          totalBodyXp: userData.totalBodyXp || userData.bodyXp || 0,
          totalMindXp: userData.totalMindXp || userData.mindXp || 0,
          totalWorkXp: userData.totalWorkXp || userData.workXp || 0
        });
        setIsEmailConfirmed(true);

        // Run RevenueCat subscription gating flow natively!
        // This blocks/presents the paywall BEFORE we let the user into the app.
        const rcProActive = await revenueCatService.runAuthFlow(userId);
        const finalPaymentPlan = rcProActive ? "lifetime" : "none";
        const finalPremiumPlan = rcProActive ? "premium" : "free";
        setPaymentPlan(finalPaymentPlan);
        setPremiumPlan(finalPremiumPlan);
        localStorage.setItem("dc_payment_plan", finalPaymentPlan);
        localStorage.setItem("dc_premium", finalPremiumPlan);

        setIsRegistered(true);
        setShowLogin(false);
        const firestoreDrawn = userData.drawnChallengesThisDay || [];
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn);
        triggerAlert(`Zalogowano pomyślnie przez Apple! Witamy z powrotem, ${userData.name}! 🍎`);
      } else {
        const tempUserData: UserPreferences = {
          name: firebaseUser.displayName || "Użytkownik Apple",
          email: firebaseUser.email || "",
          avatarUrl: firebaseUser.photoURL || "",
          interests: [],
          goals: [],
          ageRange: "25-34",
          difficulty: "intermediate"
        };
        setTempUser(tempUserData);
        setUser(tempUserData);
        setIsEmailConfirmed(true);
        setIsRegistered(false);
        setShowLogin(false);
        setShowOnboarding(true);
        triggerAlert("Zalogowano przez Apple! Skonfiguruj teraz swoje codzienne wyzwania.");
      }
    } catch (error: any) {
      console.error("Apple Auth Error", error);
      setGoogleAuthErrorDetail(error?.code || error?.message || String(error));
      if (import.meta.env.DEV) {
        setShowGoogleMockSelection(true);
      } else {
        setLoginError("Logowanie przez Apple nie powiodło się. Spróbuj ponownie.");
      }
    }
  };

  const handleMockGoogleLogin = async (name: string, email: string, avatarUrl: string) => {
    try {
      localStorage.removeItem("dc_user");
      localStorage.removeItem("dc_stats");
      localStorage.removeItem("dc_challenge");
      localStorage.removeItem("dc_history");
      localStorage.removeItem("dc_drawn_challenges");
      localStorage.removeItem("dc_reflections");
      localStorage.removeItem("dc_subscription_cancelled");
      localStorage.removeItem("dc_subscription_end_date");
      localStorage.removeItem("dc_subscription_start_date");
      setSubscriptionCancelled(false);
      setSubscriptionEndDate(null);
      setSubscriptionStartDate(null);

      const mockUserId = `google_mock_${email.split("@")[0]}`;
      const userDoc = await getDoc(doc(db, "users", mockUserId));
      
      if (userDoc.exists()) {
        const userData = userDoc.data();
        const piiData = await fetchPrivatePii(mockUserId);
        const loggedUser: UserPreferences = {
          name: userData.name || name,
          nickname: userData.nickname || email.split("@")[0],
          email: email,
          avatarUrl: userData.avatarUrl || avatarUrl,
          interests: userData.interests || [],
          goals: userData.goals || [],
          ageRange: userData.ageRange || "25-34",
          difficulty: userData.difficulty || "intermediate",
          savedQuotes: userData.savedQuotes || [],
          notifications_enabled: userData.notifications_enabled ?? false,
          last_app_open_date: userData.last_app_open_date || null,
          current_streak: userData.current_streak || 0,
          notification_token: piiData.notification_token || "",
          aiInsight: piiData.aiInsight || undefined,
          created_at: userData.created_at || new Date().toISOString(),
          // audit H4: see the same fix on the Google/Apple sign-in handlers above.
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1"
        };
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats({
          level: userData.level || 1,
          xp: userData.xp || 0,
          streak: userData.streak || 0,
          completedCount: userData.completedCount || 0,
          badges: userData.badges || DEFAULT_BADGES,
          lastCompletedAt: userData.lastCompletedAt || null,
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1",
          bodyXp: userData.bodyXp || 0,
          mindXp: userData.mindXp || 0,
          workXp: userData.workXp || 0,
          bodyLevel: userData.bodyLevel || 1,
          mindLevel: userData.mindLevel || 1,
          workLevel: userData.workLevel || 1,
          totalBodyXp: userData.totalBodyXp || userData.bodyXp || 0,
          totalMindXp: userData.totalMindXp || userData.mindXp || 0,
          totalWorkXp: userData.totalWorkXp || userData.workXp || 0
        });
        setIsEmailConfirmed(true);
        setIsRegistered(true);
        setShowLogin(false);
        const firestoreDrawn = userData.drawnChallengesThisDay || [];
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn);
        triggerAlert(`Zalogowano pomyślnie przez Google (Mock)! Witamy z powrotem, ${loggedUser.name}! 🌟`);
      } else {
        const tempUserData: UserPreferences = {
          name: name,
          email: email,
          avatarUrl: avatarUrl,
          interests: [],
          goals: [],
          ageRange: "25-34",
          difficulty: "intermediate",
          created_at: new Date().toISOString()
        };
        setTempUser(tempUserData);
        setUser(tempUserData);
        setIsEmailConfirmed(true);
        setIsRegistered(false);
        setShowLogin(false);
        setShowOnboarding(true);
        triggerAlert("Zalogowano przez Google (Mock)! Skonfiguruj teraz swoje codzienne wyzwania.");
      }
    } catch (e: any) {
      console.error("Mock Google Login error", e);
      triggerAlert("Wystąpił problem z logowaniem demonstracyjnym.");
    }
  };

  // Friend Requests & Relationship Panel Control handlers
  const createNotification = useCallback(async (data: Record<string, unknown>) => {
    if (!auth.currentUser) return;
    const batch = writeBatch(db);
    batch.set(doc(collection(db, "notifications")), data);
    batch.set(doc(db, "rate_limits", auth.currentUser.uid), { lastNotificationAt: serverTimestamp() }, { merge: true });
    await batch.commit();
  }, []);

  const handleSendFriendRequest = useCallback(async (nickname: string) => {
    const cleanNick = nickname.trim().toLowerCase();
    const cleanName = nickname.trim();
    
    // Check if target is a registered database user
    const foundUser = registeredUsers.find(u => 
      u.nickname?.toLowerCase() === cleanNick || u.name?.toLowerCase() === cleanNick || u.name === cleanName
    );

    if (foundUser && auth.currentUser) {
      const reqId = `req_${auth.currentUser.uid}_to_${foundUser.id}`;
      try {
        await setDoc(doc(db, "friend_requests", reqId), {
          senderId: auth.currentUser.uid,
          senderNickname: user?.nickname || auth.currentUser?.email?.split("@")[0] || "uzytkownik",
          senderName: user?.name || "Krzysztof",
          receiverId: foundUser.id,
          receiverNickname: foundUser.nickname || foundUser.name.toLowerCase().replace(/\s+/g, ""),
          receiverName: foundUser.name,
          status: "pending",
          createdAt: new Date().toISOString()
        });

        // Add real-time in-app notification for the recipient
        await createNotification({
          recipientId: foundUser.id,
          senderId: auth.currentUser.uid,
          senderName: user?.nickname || user?.name || auth.currentUser?.email?.split("@")[0] || "Użytkownik",
          type: "friend_request",
          postId: "",
          commentText: user?.name ? `${user.name} zaprosił Cię do grona znajomych! 👤` : "Dostałeś nowe zaproszenie do znajomych!",
          postContentSnippet: "",
          read: false,
          createdAt: new Date().toISOString()
        });

        triggerAlert(`Wysłano zaproszenie do znajomych do @${foundUser.nickname}! ✨`);
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `friend_requests/${reqId}`);
      }
    } else {
      // No real user was found under that nickname -- this used to silently
      // "accept" a friendship with them anyway after 2.5s, adding a name to
      // the local friends list with no Firestore record behind it at all
      // (audit F19). Report it honestly instead.
      triggerAlert(`❌ Nie znaleziono użytkownika o pseudonimie @${cleanNick}.`);
    }
  }, [registeredUsers, user, triggerAlert, createNotification]);

  const handleAcceptFriendRequest = useCallback(async (nickname: string) => {
    const cleanNick = nickname.trim().toLowerCase();
    const cleanName = nickname.trim();

    feedback.success();
    feedback.playSuccess();

    if (auth.currentUser) {
      try {
        // audit C12: scoped to receiverId==me so this query stays provable
        // against firestore.rules -- it used to fetch every pending request
        // in the whole collection and filter client-side.
        const snap = await getDocs(query(
          collection(db, "friend_requests"),
          where("receiverId", "==", auth.currentUser.uid),
          where("status", "==", "pending"),
          limit(500)
        ));
        
        let foundRealReq = false;
        for (const docSnap of snap.docs) {
          const d = docSnap.data();
          const sNick = (d.senderNickname || "").trim().toLowerCase();
          const rId = d.receiverId;
          
          if (sNick === cleanNick && rId === auth.currentUser.uid) {
            await updateDoc(doc(db, "friend_requests", docSnap.id), {
              status: "accepted"
            });
            foundRealReq = true;

            // Notify the sender that we accepted their request
            if (d.senderId) {
              await createNotification({
                recipientId: d.senderId,
                senderId: auth.currentUser.uid,
                senderName: user?.nickname || user?.name || auth.currentUser?.email?.split("@")[0] || "Użytkownik",
                type: "friend_accept",
                postId: "",
                commentText: user?.name ? `${user.name} zaakceptował Twoje zaproszenie do grona znajomych! 🎉` : "Twoje zaproszenie do znajomych zostało zaakceptowane!",
                postContentSnippet: "",
                read: false,
                createdAt: new Date().toISOString()
              });
            }
          }
        }

        // Also add them to the local friends list representation
        setReceivedRequests(prev => prev.filter(r => r !== cleanNick));
        if (!friendsList.includes(cleanName)) {
          setFriendsList(prev => [...prev, cleanName]);
          triggerAlert(`Zaakceptowano zaproszenie! Teraz ty i @${cleanNick} jesteście znajomymi. 🎉`);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `friend_requests`);
      }
    } else {
      // Standard local fallback for non-authenticated sessions
      setReceivedRequests(prev => prev.filter(r => r !== cleanNick));
      if (!friendsList.includes(cleanName)) {
        setFriendsList(prev => [...prev, cleanName]);
        triggerAlert(`Zaakceptowano zaproszenie! Teraz ty i @${cleanNick} jesteście znajomymi. 🎉`);
      }
    }
  }, [friendsList, triggerAlert, user, createNotification]);

  const handleRemoveFriend = useCallback(async (nickname: string) => {
    const cleanNick = nickname.trim().toLowerCase();
    const cleanName = nickname.trim();

    feedback.warning();
    feedback.playWarning();

    // Clean any corresponding active friend requests on both sides (accepted
    // or pending). audit C12: two scoped queries (as sender, as receiver)
    // instead of one unfiltered fetch of the whole collection.
    if (auth.currentUser) {
      try {
        const [sentSnap, receivedSnap] = await Promise.all([
          getDocs(query(collection(db, "friend_requests"), where("senderId", "==", auth.currentUser.uid), limit(500))),
          getDocs(query(collection(db, "friend_requests"), where("receiverId", "==", auth.currentUser.uid), limit(500)))
        ]);
        for (const docSnap of [...sentSnap.docs, ...receivedSnap.docs]) {
          const d = docSnap.data();
          const sNick = (d.senderNickname || "").trim().toLowerCase();
          const rNick = (d.receiverNickname || "").trim().toLowerCase();
          const sId = d.senderId;
          const rId = d.receiverId;

          if (
            (sId === auth.currentUser.uid && rNick === cleanNick) ||
            (rId === auth.currentUser.uid && sNick === cleanNick)
          ) {
            await updateDoc(doc(db, "friend_requests", docSnap.id), {
              status: "rejected" // Soft remove
            });
          }
        }
      } catch (error) {
        console.error("Failed removing friend record from DB:", error);
      }
    }

    setFriendsList(prev => prev.filter(f => f.toLowerCase() !== cleanNick && f !== cleanName));
    triggerAlert(`Usunięto @${cleanNick} ze znajomych.`);
  }, [triggerAlert]);

  const handleToggleSaveQuote = useCallback(async (text: string, author: string) => {
    if (!user) {
      triggerAlert("Zaloguj się, aby zapisać cytat!");
      return;
    }
    const currentSaved = user.savedQuotes || [];
    const exists = currentSaved.some(q => q.text === text);
    let newSaved;
    if (exists) {
      feedback.light();
      feedback.playTap();
      newSaved = currentSaved.filter(q => q.text !== text);
      triggerAlert("Usunięto cytat z profilu.");
    } else {
      feedback.success();
      feedback.playSuccess();
      newSaved = [...currentSaved, { text, author, savedAt: new Date().toISOString() }];
      triggerAlert("Zapisano cytat w Twoim profilu! ❤️");
    }

    const updatedUser = { ...user, savedQuotes: newSaved };
    setUser(updatedUser);

    if (auth.currentUser) {
      try {
        await updateDoc(doc(db, "users", auth.currentUser.uid), {
          savedQuotes: newSaved,
          updatedAt: new Date().toISOString()
        });
      } catch (err) {
        console.error("Failed to sync saved quotes to Firestore:", err);
      }
    }
  }, [user, triggerAlert]);

  // Community Feed events
  const handleReactToPost = useCallback(async (postId: string, reactionType: string, authorId?: string) => {
    const currentUser = auth.currentUser;
    if (!currentUser) return;

    const activeNick = (user?.nickname || user?.name?.replace(/\s+/g, "").toLowerCase() || currentUser.email?.split("@")[0] || "uzytkownik").trim().toLowerCase();

    // 1. Immediately update local state for fast UI reactivity (no optimistic user stats updates!)
    setFeedPosts(prev => prev.map(post => {
      if (post.id !== postId) return post;
      
      const currentReactions = post.reactions || {};
      const newReactions = { ...currentReactions };
      
      // Enforce array types on keys
      Object.keys(newReactions).forEach(key => {
        if (!Array.isArray(newReactions[key])) {
          newReactions[key] = [];
        }
      });
      
      let existingReactionType: string | null = null;
      Object.keys(newReactions).forEach((type) => {
        const arr = newReactions[type];
        if (Array.isArray(arr) && arr.map((x: any) => typeof x === "string" ? x.trim().toLowerCase() : "").includes(activeNick)) {
          existingReactionType = type;
        }
      });

      if (existingReactionType === reactionType) {
        newReactions[reactionType] = (newReactions[reactionType] || []).filter((n: string) => typeof n === "string" && n.trim().toLowerCase() !== activeNick);
      } else {
        if (existingReactionType) {
          newReactions[existingReactionType] = (newReactions[existingReactionType] || []).filter((n: string) => typeof n === "string" && n.trim().toLowerCase() !== activeNick);
        }
        newReactions[reactionType] = [...(newReactions[reactionType] || []).filter((n: string) => typeof n === "string" && n.trim().toLowerCase() !== activeNick), activeNick];
      }
      
      const totalLikes = Object.values(newReactions).reduce((acc: number, curr: any) => {
        return acc + (Array.isArray(curr) ? curr.length : 0);
      }, 0);

      return {
        ...post,
        reactions: newReactions,
        likes: totalLikes,
        likedByCurrentUser: Object.values(newReactions).some((arr: any) => 
          Array.isArray(arr) && arr.map((x: any) => typeof x === "string" ? x.trim().toLowerCase() : "").includes(activeNick)
        )
      };
    }));

    // If it's a local/temporary post during offline sync, stop here
    if (postId.startsWith("local_post_")) {
      return;
    }

    // The reaction toggle + author XP award now happens server-side
    // (awardReactionXp Cloud Function). This used to be a direct client
    // batch write that incremented another user's xp/monthlyXp/weeklyXp by
    // a client-chosen amount -- the matching firestore.rules clause let any
    // signed-in user modify any other user's xp/level for it (audit B8/F3).
    // The optimistic setFeedPosts above already gives instant feedback; the
    // call below confirms (and, if the two disagree, corrects) it.
    try {
      const callAwardReactionXp = httpsCallable(functions, "awardReactionXp");
      await callAwardReactionXp({ postId, reactionType });
    } catch (error) {
      console.error("Failed to process reaction and XP:", error);
    }
  }, [user]);

  const handleAddComment = useCallback(async (postId: string, commentText: string) => {
    // 1. Generate local comment object for instantaneous responsive feedback
    const timestampStr = new Date().toISOString();
    const newCommentLocal = {
      id: `comment-${Date.now()}`,
      authorId: auth.currentUser?.uid,
      authorName: user?.name || "Krzysztof",
      content: commentText,
      timeString: "przed chwilą",
      createdAt: timestampStr
    };

    // Update local state immediately
    setFeedPosts(prev => prev.map(post => {
      if (post.id === postId) {
        return {
          ...post,
          commentsCount: (post.commentsCount || 0) + 1,
          comments: [...(post.comments || []), newCommentLocal]
        };
      }
      return post;
    }));

    if (postId.startsWith("local_post_") || !auth.currentUser) {
      // Local mock or unsynced guest comment, skip Firestore write but keep local presentation
      return;
    }

    try {
      const postRef = doc(db, "posts", postId);
      const postSnap = await getDoc(postRef);
      if (postSnap.exists()) {
        const postData = postSnap.data();
        const currentComments = postData.comments || [];
        const currentCommentsCount = postData.commentsCount || 0;
        
        await updateDoc(postRef, {
          commentsCount: currentCommentsCount + 1,
          // authorId is required by firestore.rules (audit C8) so a comment
          // can't be appended under someone else's name -- the rule checks
          // the appended entry's authorId against request.auth.uid.
          comments: [...currentComments, {
            id: newCommentLocal.id,
            authorId: auth.currentUser.uid,
            authorName: newCommentLocal.authorName,
            content: newCommentLocal.content,
            timeString: "przed chwilą",
            createdAt: timestampStr
          }]
        });

        // Trigger in-app notification
        const postAuthorId = postData.authorId;
        const postContent = postData.content || "";
        const currentUserUid = auth.currentUser?.uid;
        if (currentUserUid && postAuthorId && postAuthorId !== currentUserUid) {
          const contentSnippet = postContent.length > 40 ? postContent.substring(0, 40) + "..." : postContent;
          await createNotification({
            recipientId: postAuthorId,
            senderId: currentUserUid,
            senderName: user?.name || "Ktoś",
            type: "comment",
            postId: postId,
            commentText: commentText,
            postContentSnippet: contentSnippet,
            read: false,
            createdAt: timestampStr
          });
        }
      }
    } catch (err) {
      console.error("Failed persisting comment to Firestore:", err);
      handleFirestoreError(err, OperationType.CREATE, `posts/${postId}/comments`);
    }
  }, [user, createNotification]);

  // Creates a post doc while also stamping rate_limits/{uid}.lastPostAt in
  // the same batch (audit C16, same pattern as createNotification below).
  const createPost = useCallback(async (newPost: Record<string, unknown>): Promise<string> => {
    if (!auth.currentUser) throw new Error("Not authenticated");
    const postRef = doc(collection(db, "posts"));
    const batch = writeBatch(db);
    batch.set(postRef, newPost);
    batch.set(doc(db, "rate_limits", auth.currentUser.uid), { lastPostAt: serverTimestamp() }, { merge: true });
    await batch.commit();
    return postRef.id;
  }, []);

  // Creates a notification doc while also stamping rate_limits/{uid}.
  // lastNotificationAt == serverTimestamp() in the same batch -- firestore.
  // rules (audit C16) requires that timestamp to move forward by the
  // cooldown window before allowing another notifications/create, and
  // resolves the serverTimestamp() sentinel to request.time when checking
  // it, so this single batched write both creates the notification and
  // proves (to the next call) that this account isn't spamming.
  const fetchFeedPage = useCallback(async (isFirstPage: boolean = false) => {
    if (!auth.currentUser) return;
    setIsLoadingFeedMore(true);
    try {
      const limitCount = 50;
      const uid = auth.currentUser.uid;

      // audit C10: a single unfiltered query can no longer pass
      // firestore.rules (visibility/audience are enforced server-side now),
      // so the feed is the union of three provably-safe queries: posts
      // that are public, posts authored by the current user, and posts
      // whose `audience` array contains the current user (the "friends"
      // tier). Cursors are tracked per-query so "load more" can resume each
      // independently.
      const cursors = isFirstPage ? { public: null, own: null, audience: null } : feedCursors;

      const buildQuery = (constraint: ReturnType<typeof where>, cursor: any) => {
        const postsRef = collection(db, "posts");
        return cursor
          ? query(postsRef, constraint, orderBy("createdAt", "desc"), startAfter(cursor), limit(limitCount))
          : query(postsRef, constraint, orderBy("createdAt", "desc"), limit(limitCount));
      };

      const [publicSnap, ownSnap, audienceSnap] = await Promise.all([
        getDocs(buildQuery(where("visibility", "==", "public"), cursors.public)),
        getDocs(buildQuery(where("authorId", "==", uid), cursors.own)),
        getDocs(buildQuery(where("audience", "array-contains", uid), cursors.audience))
      ]);

      const nextCursors = {
        public: publicSnap.empty ? cursors.public : publicSnap.docs[publicSnap.docs.length - 1],
        own: ownSnap.empty ? cursors.own : ownSnap.docs[ownSnap.docs.length - 1],
        audience: audienceSnap.empty ? cursors.audience : audienceSnap.docs[audienceSnap.docs.length - 1]
      };
      setFeedCursors(nextCursors);
      setHasMoreFeed(
        publicSnap.docs.length >= limitCount || ownSnap.docs.length >= limitCount || audienceSnap.docs.length >= limitCount
      );

      const seenIds = new Set<string>();
      const postsToResolve: any[] = [];
      for (const snap of [publicSnap, ownSnap, audienceSnap]) {
        snap.forEach(docSnap => {
          if (seenIds.has(docSnap.id)) return;
          seenIds.add(docSnap.id);
          postsToResolve.push({ id: docSnap.id, data: docSnap.data() });
        });
      }
      postsToResolve.sort((a, b) => (b.data.createdAt || "").localeCompare(a.data.createdAt || ""));

      const resolvedPosts: FeedPost[] = postsToResolve.map((item) => {
        const d = item.data;
        const activeNick = (user?.nickname || user?.name?.replace(/\s+/g, "").toLowerCase() || auth.currentUser?.email?.split("@")[0] || "uzytkownik").trim().toLowerCase();
        const reactionsMap = d.reactions || {};
        const likedByCurrentUser = Object.values(reactionsMap).some((arr: any) => 
          Array.isArray(arr) && arr.map((x: any) => typeof x === "string" ? x.trim().toLowerCase() : "").includes(activeNick)
        );

        return {
          id: item.id,
          authorId: d.authorId || "",
          authorAvatar: d.authorAvatar || "",
          authorName: d.authorName,
          authorNickname: d.authorNickname || d.authorName?.toLowerCase() || "unbekannt",
          authorLevel: d.authorLevel || 1,
          content: d.content,
          category: d.category,
          likes: d.likes || 0,
          commentsCount: d.commentsCount || 0,
          comments: d.comments || [],
          timeString: "przed chwilą",
          createdAt: d.createdAt,
          likedByCurrentUser,
          visibility: d.visibility || "public",
          targetGroup: d.targetGroup,
          mediaUrl: d.mediaUrl,
          mediaType: d.mediaType,
          reactions: reactionsMap
        } as FeedPost;
      });

      if (isFirstPage) {
        setFeedPosts(resolvedPosts);
      } else {
        setFeedPosts(prev => {
          const existingIds = new Set(prev.map(p => p.id));
          const filteredNew = resolvedPosts.filter(p => !existingIds.has(p.id));
          return [...prev, ...filteredNew];
        });
      }
    } catch (err) {
      console.error("Failed to fetch paginated feed:", err);
    } finally {
      setIsLoadingFeedMore(false);
    }
  }, [feedCursors, user]);

  const handleLoadMoreFeed = useCallback(() => fetchFeedPage(false), [fetchFeedPage]);

  const handleAddPost = useCallback(async (content: string, category: string, visibility: "private" | "friends" | "public") => {
    if (!auth.currentUser) {
      triggerAlert("Musisz być zalogowany, aby dodać wpis! ❌");
      return;
    }
    const activePseudonim = user?.nickname || user?.name?.toLowerCase().replace(/\s+/g, "") || auth.currentUser?.email?.split("@")[0] || "uzytkownik";
    // audit C10: visibility alone was never enforced server-side -- any
    // signed-in user's direct Firestore query could read every "private"
    // post from every account. `audience` gives firestore.rules something
    // provable to check for the "friends" tier: the author plus their
    // friends' uids at post time, matching the same friend-resolution
    // fanOutPostToTimelines already uses.
    const audience = visibility === "private"
      ? [auth.currentUser.uid]
      : visibility === "friends"
        ? [auth.currentUser.uid, ...resolveFriendUserIds()]
        : [];
    const newPost = {
      authorId: auth.currentUser.uid, // STRICT ENFORCEMENT: auth.currentUser.uid only, no fallbacks
      authorName: user?.name || "Krzysztof",
      authorNickname: activePseudonim,
      authorLevel: stats.level,
      authorAvatar: user?.avatarUrl || "",
      content,
      category,
      likes: 0,
      commentsCount: 0,
      comments: [],
      visibility,
      audience,
      createdAt: new Date().toISOString(),
      reactions: {
        like: [],
        great: [],
        how: [],
        exaggeration: []
      }
    };

    // Prepend locally for instantaneous responsive feedback
    const localPostId = `local_post_${Date.now()}`;
    setFeedPosts(prev => [
      {
        id: localPostId,
        ...newPost
      } as unknown as FeedPost,
      ...prev
    ]);

    try {
      if (auth.currentUser) {
        const postId = await createPost(newPost);
        await fanOutPostToTimelines(postId, newPost);
      }
      triggerAlert("Wpis dodany pomyślnie! 🚀");
    } catch (err) {
      // audit H9: this used to show the same success message on failure --
      // "it already succeeded locally", except it hadn't, and the post
      // vanished on the next refresh with the user none the wiser. Roll
      // back the optimistic insert and say so.
      console.error("Failed storing custom post to DB:", err);
      setFeedPosts(prev => prev.filter(p => p.id !== localPostId));
      triggerAlert("❌ Nie udało się zapisać wpisu. Spróbuj ponownie.");
    }
  }, [user, stats.level, resolveFriendUserIds, createPost, fanOutPostToTimelines, triggerAlert]);

  const handleTogglePostVisibility = useCallback(async (postId: string, nextVisibility: "private" | "friends" | "public") => {
    // 1. Update local state immediately for instant responsive feedback
    setFeedPosts(prev => prev.map(post => {
      if (post.id === postId) {
        return { ...post, visibility: nextVisibility };
      }
      return post;
    }));

    if (postId.startsWith("local_post_")) {
      return;
    }

    // 2. Persist to Firestore
    try {
      const postRef = doc(db, "posts", postId);
      // audience must move in lockstep with visibility (audit C10) --
      // otherwise a post switched from "public" to "friends" would keep its
      // empty audience array and become invisible to everyone including
      // the author's actual friends.
      const audience = nextVisibility === "private"
        ? [auth.currentUser?.uid].filter((v): v is string => !!v)
        : nextVisibility === "friends"
          ? [auth.currentUser?.uid, ...resolveFriendUserIds()].filter((v): v is string => !!v)
          : [];
      await updateDoc(postRef, { visibility: nextVisibility, audience });
      triggerAlert("Pomyślnie zmieniono widoczność wpisu! 🔒");
    } catch (err) {
      console.error("Failed to update post visibility in Firestore:", err);
      triggerAlert("Wystąpił błąd podczas zapisywania widoczności w bazie danych.");
    }
  }, [resolveFriendUserIds, triggerAlert]);

  const handleReportPost = useCallback(async (postId: string, reason: string, explanation: string) => {
    if (postId.startsWith("local_post_") || !auth.currentUser) {
      triggerAlert("Dziękujemy, zgłoszenie zostało przesłane do weryfikacji.");
      return;
    }
    try {
      const postRef = doc(db, "posts", postId);
      const postSnap = await getDoc(postRef);
      if (postSnap.exists()) {
        const postData = postSnap.data();
        await addDoc(collection(db, "reports"), {
          reportedPostId: postId,
          reporterId: auth.currentUser?.uid || "anonymous",
          reportedBy: auth.currentUser?.uid || "anonymous",
          reporterName: user?.name || "Krzysztof",
          reason,
          explanation: explanation || "",
          status: "pending",
          postContent: postData.content || "",
          postAuthor: postData.authorName || "",
          authorOfPostId: postData.authorId || "",
          createdAt: serverTimestamp()
        });
        triggerAlert("Dziękujemy, zgłoszenie zostało przesłane do weryfikacji.");
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, "reports");
    }
  }, [user, triggerAlert]);

  const handleMarkNotificationRead = async (notificationId: string) => {
    try {
      const notifRef = doc(db, "notifications", notificationId);
      await updateDoc(notifRef, { read: true });
    } catch (err) {
      console.error("Failed to mark notification as read:", err);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      // audit I5: this used to await one updateDoc per unread notification
      // sequentially -- 200 unread meant 200 round-trips, and the first
      // failure aborted the loop, leaving everything after it still unread.
      // One batch commits all-or-nothing in a single round-trip.
      const unread = notifications.filter(n => !n.read);
      if (unread.length === 0) return;
      const batch = writeBatch(db);
      unread.forEach(notif => {
        batch.update(doc(db, "notifications", notif.id), { read: true });
      });
      await batch.commit();
    } catch (err) {
      console.error("Failed to mark all as read:", err);
    }
  };

  // Goal Setting and Tracking Management
  const handleAddGoal = useCallback(async (newGoal: SmartGoal) => {
    setGoals(prev => {
      if (prev.some(g => g.id === newGoal.id)) return prev;
      const updated = [...prev, newGoal];
      localStorage.setItem("dc_goals", JSON.stringify(updated));
      return updated;
    });

    if (auth.currentUser) {
      try {
        await setDoc(doc(db, "goals", newGoal.id), {
          ...newGoal,
          userId: auth.currentUser.uid,
          createdAt: new Date().toISOString()
        });
        triggerAlert("Dodano nowy cel SMART! Trzymamy kciuki! 🎯");
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `goals/${newGoal.id}`);
      }
    } else {
      triggerAlert("Zapisano nowy cel SMART lokalnie! Trzymamy kciuki! 🎯");
    }
  }, [triggerAlert]);

  const handleToggleGoalStep = useCallback(async (goalId: string, stepId: string) => {
    setGoals(prev => {
      const updated = prev.map(g => {
        if (g.id === goalId) {
          const updatedSteps = g.steps.map(s => {
            if (s.id === stepId) {
              const nextVal = !s.completed;
              if (nextVal) {
                feedback.success();
                feedback.playSuccess();
                triggerAlert("Krok zaliczony! Małe kroczki tworzą potężne nawyki. 🐾✨");
              } else {
                feedback.selection();
                feedback.playTap();
              }
              return { ...s, completed: nextVal };
            }
            return s;
          });
          const completedCount = updatedSteps.filter(s => s.completed).length;
          const progress = updatedSteps.length > 0 ? (completedCount / updatedSteps.length) * 100 : 100;
          const cappedProgress = Math.min(Math.round(progress), 100);
          return { ...g, steps: updatedSteps, progress: cappedProgress };
        }
        return g;
      });
      localStorage.setItem("dc_goals", JSON.stringify(updated));
      return updated;
    });

    if (auth.currentUser) {
      try {
        const goalRef = doc(db, "goals", goalId);
        const goalSnap = await getDoc(goalRef);
        if (goalSnap.exists()) {
          const steps = goalSnap.data().steps || [];
          const updatedSteps = steps.map((s: any) => {
            if (s.id === stepId) {
              return { ...s, completed: !s.completed };
            }
            return s;
          });
          const completedCount = updatedSteps.filter((s: any) => s.completed).length;
          const progress = updatedSteps.length > 0 ? (completedCount / updatedSteps.length) * 100 : 100;
          await updateDoc(goalRef, { 
            steps: updatedSteps,
            progress: Math.min(Math.round(progress), 100)
          });
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `goals/${goalId}`);
      }
    }
  }, [triggerAlert]);

  const handleDeleteGoal = useCallback(async (goalId: string) => {
    feedback.warning();
    feedback.playWarning();
    setGoals(prev => {
      const updated = prev.filter(g => g.id !== goalId);
      localStorage.setItem("dc_goals", JSON.stringify(updated));
      return updated;
    });

    if (auth.currentUser) {
      try {
        await deleteDoc(doc(db, "goals", goalId));
        triggerAlert("Usunięto cel.");
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `goals/${goalId}`);
      }
    } else {
      triggerAlert("Usunięto cel.");
    }
  }, [triggerAlert]);

  const handleAddStepToGoal = useCallback(async (goalId: string, stepTitle: string) => {
    if (!stepTitle.trim()) return;
    const newStep: GoalStep = {
      id: `step-${Date.now()}`,
      title: stepTitle.trim(),
      completed: false
    };

    setGoals(prev => {
      const updated = prev.map(g => {
        if (g.id === goalId) {
          const updatedSteps = [...g.steps, newStep];
          const completedCount = updatedSteps.filter(s => s.completed).length;
          const progress = updatedSteps.length > 0 ? (completedCount / updatedSteps.length) * 100 : 100;
          return { ...g, steps: updatedSteps, progress: Math.min(Math.round(progress), 100) };
        }
        return g;
      });
      localStorage.setItem("dc_goals", JSON.stringify(updated));
      return updated;
    });

    if (auth.currentUser) {
      try {
        const goalRef = doc(db, "goals", goalId);
        const goalSnap = await getDoc(goalRef);
        if (goalSnap.exists()) {
          const steps = goalSnap.data().steps || [];
          const updatedSteps = [...steps, newStep];
          const completedCount = updatedSteps.filter((s: any) => s.completed).length;
          const progress = updatedSteps.length > 0 ? (completedCount / updatedSteps.length) * 100 : 100;
          await updateDoc(goalRef, { 
            steps: updatedSteps, 
            progress: Math.min(Math.round(progress), 100)
          });
          triggerAlert("Dodano nowy krok do celu SMART!");
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `goals/${goalId}`);
      }
    } else {
      triggerAlert("Dodano nowy krok do celu SMART!");
    }
  }, [triggerAlert]);

  // Habit Tracking and Progressive Overload Management
  const handleCompleteHabit = useCallback(async (habitId: string) => {
    let completedHabitTitle = "";
    setHabits(prev => {
      const updated = prev.map(h => {
        if (h.id === habitId) {
          completedHabitTitle = h.title;
          const nextStreak = h.currentStreak + 1;
          return {
            ...h,
            currentStreak: nextStreak,
            lastCompletedAt: new Date().toISOString()
          };
        }
        return h;
      });
      localStorage.setItem("dc_habits", JSON.stringify(updated));
      return updated;
    });

    // Award XP
    handleAwardXp(15);
    triggerAlert(`Nawyk "${completedHabitTitle}" zaliczony na dziś! +15 XP ⚡`);

    if (auth.currentUser) {
      try {
        const habitRef = doc(db, "habits", habitId);
        const habitSnap = await getDoc(habitRef);
        if (habitSnap.exists()) {
          const data = habitSnap.data();
          const nextStreak = (data.currentStreak || 0) + 1;
          await updateDoc(habitRef, {
            currentStreak: nextStreak,
            lastCompletedAt: new Date().toISOString()
          });
        }
      } catch (err) {
        console.error("Error completing habit:", err);
      }
    }
  }, [triggerAlert, handleAwardXp]);

  const handleLevelUpHabit = useCallback(async (habitId: string) => {
    let habitTitle = "";
    let nextLevel = 2;
    setHabits(prev => {
      const updated = prev.map(h => {
        if (h.id === habitId) {
          habitTitle = h.title;
          nextLevel = h.level + 1;
          return {
            ...h,
            level: nextLevel,
            targetValue: Math.round(h.targetValue * 1.1),
            currentStreak: 0 // Start streak fresh on new difficulty level
          };
        }
        return h;
      });
      localStorage.setItem("dc_habits", JSON.stringify(updated));
      return updated;
    });

    // Award bonus XP for level-up
    handleAwardXp(50);
    triggerAlert(`Gratulacje! Nawyk "${habitTitle}" wszedł na Poziom ${nextLevel}! Cel wzrósł o 10%. +50 XP bonusu! 🚀🎯`);

    if (auth.currentUser) {
      try {
        const habitRef = doc(db, "habits", habitId);
        const habitSnap = await getDoc(habitRef);
        if (habitSnap.exists()) {
          const data = habitSnap.data();
          await updateDoc(habitRef, {
            level: (data.level || 1) + 1,
            targetValue: Math.round((data.targetValue || 10) * 1.1),
            currentStreak: 0
          });
        }
      } catch (err) {
        console.error("Error leveling up habit:", err);
      }
    }
  }, [triggerAlert, handleAwardXp]);

  const handleKeepCurrentHabit = useCallback(async (habitId: string) => {
    let habitTitle = "";
    setHabits(prev => {
      const updated = prev.map(h => {
        if (h.id === habitId) {
          habitTitle = h.title;
          return {
            ...h,
            currentStreak: h.currentStreak + 1 // Advance streak to 15 to silence prompt and preserve progress
          };
        }
        return h;
      });
      localStorage.setItem("dc_habits", JSON.stringify(updated));
      return updated;
    });

    triggerAlert(`Wybrałeś pozostanie przy obecnej trudności dla "${habitTitle}". Kontynuuj wspaniałą serię! 💪`);

    if (auth.currentUser) {
      try {
        const habitRef = doc(db, "habits", habitId);
        const habitSnap = await getDoc(habitRef);
        if (habitSnap.exists()) {
          const data = habitSnap.data();
          await updateDoc(habitRef, {
            currentStreak: (data.currentStreak || 0) + 1
          });
        }
      } catch (err) {
        console.error("Error keeping current habit:", err);
      }
    }
  }, [triggerAlert]);

  const handleResetHabitStreak = useCallback(async (habitId: string) => {
    setHabits(prev => {
      const updated = prev.map(h => {
        if (h.id === habitId) {
          return {
            ...h,
            currentStreak: 0,
            lastCompletedAt: null
          };
        }
        return h;
      });
      localStorage.setItem("dc_habits", JSON.stringify(updated));
      return updated;
    });

    triggerAlert("Zresetowano serię nawyku!");

    if (auth.currentUser) {
      try {
        const habitRef = doc(db, "habits", habitId);
        await updateDoc(habitRef, {
          currentStreak: 0,
          lastCompletedAt: null
        });
      } catch (err) {
        console.error("Error resetting habit streak:", err);
      }
    }
  }, [triggerAlert]);

  const handleTestStreakSet = useCallback(async (habitId: string, streak: number) => {
    setHabits(prev => {
      const updated = prev.map(h => {
        if (h.id === habitId) {
          return {
            ...h,
            currentStreak: streak
          };
        }
        return h;
      });
      localStorage.setItem("dc_habits", JSON.stringify(updated));
      return updated;
    });

    triggerAlert(`Ustawiono serię nawyku na ${streak} dni!`);

    if (auth.currentUser) {
      try {
        const habitRef = doc(db, "habits", habitId);
        await updateDoc(habitRef, {
          currentStreak: streak
        });
      } catch (err) {
        console.error("Error setting test streak:", err);
      }
    }
  }, [triggerAlert]);

  const handlePublishAutomaticReflectionPost = useCallback(async (title: string, content: string) => {
    if (!auth.currentUser) {
      console.warn("No authenticated user found for automatic reflection post.");
      return;
    }
    try {
      const activePseudonim = user?.nickname || user?.name?.toLowerCase().replace(/\s+/g, "") || auth.currentUser?.email?.split("@")[0] || "uzytkownik";
      const newPost = {
        authorId: auth.currentUser.uid, // STRICT ENFORCEMENT: auth.currentUser.uid only, no fallbacks
        authorName: user?.name || "Krzysztof",
        authorNickname: activePseudonim,
        authorAvatar: user?.avatarUrl || "",
        authorLevel: stats.level,
        content: `Refleksja z dzisiejszego wyzwania "${title}":\n"${content}"`,
        category: "Uważność",
        likes: 0,
        commentsCount: 0,
        comments: [],
        visibility: "friends" as const,
        audience: [auth.currentUser.uid, ...resolveFriendUserIds()],
        createdAt: new Date().toISOString(),
        reactions: {
          like: [],
          great: [],
          how: [],
          exaggeration: []
        }
      };

      setFeedPosts(prev => [
        {
          id: `local_post_reflection_${Date.now()}`,
          ...newPost
        } as unknown as FeedPost,
        ...prev
      ]);

      const postId = await createPost(newPost);
      await fanOutPostToTimelines(postId, newPost);
    } catch (err) {
      console.error(err);
    }
  }, [user, stats.level, resolveFriendUserIds, createPost, fanOutPostToTimelines]);

  const handleSubmitReflection = useCallback(async (content: string, sharedWithPartner: boolean, sharedWithCoach: boolean) => {
    if (!currentChallenge) return;
    const refId = `reflection-${Date.now()}`;
    const newReflection: DailyReflection = {
      id: refId,
      challengeId: currentChallenge.id,
      challengeTitle: currentChallenge.title,
      content,
      sharedWithPartner,
      sharedWithCoach,
      createdAt: new Date().toISOString()
    };

    // Update local state immediately for instant feedback and persistent session preservation
    setReflections(prev => {
      // Prevent duplicates
      if (prev.some(r => r.id === refId || r.challengeId === currentChallenge.id)) return prev;
      return [...prev, newReflection];
    });

    if (auth.currentUser) {
      try {
        await setDoc(doc(db, "reflections", refId), {
          ...newReflection,
          userId: auth.currentUser.uid
        });

        // If shared with partner, post it to the community feed too!
        if (sharedWithPartner) {
          await handlePublishAutomaticReflectionPost(currentChallenge.title, content);
        }
        triggerAlert("Pomyślnie zapisano dzisiejszą refleksję! 💭");
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `reflections/${refId}`);
      }
    } else {
      // Save locally only for fallback/guest status
      const savedReflections = localStorage.getItem("dc_reflections");
      const localRefs = savedReflections ? JSON.parse(savedReflections) : [];
      if (!localRefs.some((r: any) => r.challengeId === currentChallenge.id)) {
        localStorage.setItem("dc_reflections", JSON.stringify([...localRefs, newReflection]));
      }
      triggerAlert("Zapisano refleksję lokalnie w pamięci urządzenia! 💭");
    }
  }, [currentChallenge, triggerAlert, handlePublishAutomaticReflectionPost]);

  // Subscription status (premiumPlan/paymentPlan/subscriptionStartDate/
  // subscriptionCancelled/subscriptionEndDate) is now written ONLY by the
  // RevenueCat webhook (functions/src/revenueCatWebhook.ts) via Admin SDK --
  // firestore.rules no longer lets the client write these fields directly,
  // and the live listener added above (3a) picks up webhook updates and
  // reflects them into local state automatically. These handlers now only
  // trigger the real cancel/resubscribe action through RevenueCat; they
  // don't set local "as if it already happened" state any more.
  const handleCancelSubscription = useCallback(async (reason: string) => {
    // Feedback logging is unrelated to any payment provider -- keep it.
    try {
      await fetch(getApiUrl("/api/subscription/cancel"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: auth.currentUser?.email || user?.email || "anonymous@example.com",
          userId: auth.currentUser?.uid || "anonymous",
          reason: reason,
          cancelledAt: new Date().toISOString()
        })
      });
    } catch (e) {
      console.error("Failed sending cancellation feedback to server:", e);
    }

    if (isNativeApp()) {
      await revenueCatService.presentCustomerCenter();
      triggerAlert("Zarządzaj lub anuluj subskrypcję w panelu, który się właśnie otworzył. Zmiana będzie widoczna w aplikacji po chwili.");
    } else {
      triggerAlert("Zarządzanie subskrypcją jest dostępne w aplikacji mobilnej (iOS/Android).");
    }
  }, [user, triggerAlert]);

  const handleResubscribe = useCallback(async () => {
    if (isNativeApp()) {
      await revenueCatService.presentPaywall();
    } else {
      triggerAlert("Wznowienie subskrypcji jest dostępne w aplikacji mobilnej (iOS/Android).");
    }
  }, [triggerAlert]);

  const handleSetIsPro = useCallback(async (premiumStatus: boolean) => {
    // Optimistic local UI only -- the webhook-driven listener (3a) will
    // reconcile this with the real value from RevenueCat moments later.
    // isPro follows automatically once premiumPlan is set below (audit H6).
    if (premiumStatus) {
      setPremiumPlan("premium");

      if (!currentChallenge && user) {
        generateNewChallenge(user, stats.streak, stats.completedCount);
      }

      if (auth.currentUser) {
        setUserIdForConsent(auth.currentUser.uid);
        setShowNotificationConsent(true);
      } else {
        startWalkthrough();
      }
    } else {
      setPremiumPlan("free");
    }
  }, [currentChallenge, user, stats.streak, stats.completedCount, generateNewChallenge, startWalkthrough]);

  const handleShowPaywall = useCallback(async () => {
    if (!isNativeApp()) {
      triggerAlert("Zakupy dostępne tylko w aplikacji mobilnej (iOS/Android).");
      return;
    }

    try {
      console.log("[RevenueCat] Presenting RevenueCat paywall via SDK...");
      const paywallResult = await RevenueCatUI.presentPaywall({
        displayCloseButton: true,
      });
      console.log("[RevenueCat] Paywall result:", paywallResult);

      const hasActive = await revenueCatService.checkPremiumStatus();
      if (
        paywallResult?.result === PAYWALL_RESULT.PURCHASED ||
        paywallResult?.result === PAYWALL_RESULT.RESTORED ||
        hasActive
      ) {
        console.log("[RevenueCat] Purchase/Restore successful! Unlocking premium...");
        await handleSetIsPro(true);
        triggerAlert("Witamy w gronie VIP! Twój pakiet Premium został aktywowany! 🎉");
        return;
      }
    } catch (error) {
      console.log("[RevenueCat] RevenueCatUI.presentPaywall not available natively or thrown:", error);
      triggerAlert("Natywny paywall jest niedostępny lub wystąpił błąd. Spróbuj ponownie w aplikacji mobilnej.");
    }
  }, [triggerAlert, handleSetIsPro]);

  const handleLogout = useCallback(async () => {
    try {
      await signOut(auth);
      setUser(null);
      setGoals([]);
      setReflections([]);
      setIsEmailConfirmed(false);
      setTempUser(null);
      setShowEmailVerify(false);
      setDismissedPaywall(false);
      setStats({
        level: 1,
        xp: 0,
        streak: 0,
        completedCount: 0,
        badges: DEFAULT_BADGES
      });
      setCurrentChallenge(null);
      setHistory([]);
      setPremiumPlan("free");
      setPaymentPlan("none");
      setIsRegistered(false);
      setSubscriptionCancelled(false);
      setSubscriptionEndDate(null);
      setSubscriptionStartDate(null);
      setFriendsList([]);
      setSentRequests([]);
      setReceivedRequests([]);
      setNotifications([]);
      
      // Clear dynamic keys but keep registered accounts so logins work correctly
      localStorage.removeItem("dc_user");
      localStorage.removeItem("dc_stats");
      localStorage.removeItem("dc_challenge");
      localStorage.removeItem("dc_history");
      localStorage.removeItem("dc_premium");
      localStorage.removeItem("dc_goals");
      localStorage.removeItem("dc_reflections");
      localStorage.removeItem("dc_email_confirmed");
      localStorage.removeItem("dc_payment_plan");
      localStorage.removeItem("dc_subscription_cancelled");
      localStorage.removeItem("dc_subscription_end_date");
      localStorage.removeItem("dc_subscription_start_date");
      localStorage.removeItem("dc_drawn_challenges");
      localStorage.removeItem("dc_friends");
      localStorage.removeItem("dc_sent_requests");
      localStorage.removeItem("dc_received_requests");
      triggerAlert("Wylogowano pomyślnie.");
    } catch (err) {
      console.error("Signout error:", err);
    }
  }, [triggerAlert]);

  // audit E1 / RODO art. 20: lets a user download a portable copy of their
  // own data. exportUserData (Cloud Function, Admin SDK) is always scoped to
  // request.auth.uid -- there's no way to ask it for anyone else's data.
  const handleExportData = useCallback(async () => {
    if (!auth.currentUser) {
      triggerAlert("Brak aktywnego zalogowania.");
      return;
    }
    try {
      const exportFn = httpsCallable(functions, "exportUserData");
      const result = await exportFn();
      const json = JSON.stringify(result.data, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `impuls-moje-dane-${new Date().toISOString().split("T")[0]}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      triggerAlert("Twoje dane zostały wyeksportowane do pliku JSON.");
    } catch (err) {
      console.error("Błąd podczas eksportu danych użytkownika:", err);
      triggerAlert("Nie udało się wyeksportować danych. Spróbuj ponownie później.");
    }
  }, [triggerAlert]);

  const handleDeleteAccount = useCallback(async (reason: string, details: string, password?: string) => {
    try {
      const currentUser = auth.currentUser;
      if (!currentUser) {
        triggerAlert("Brak aktywnego zalogowania.");
        return;
      }
      
      const userId = currentUser.uid;

      // Krok 1: Wymuszenie Re-autentykacji (Zabezpieczenie Firebase)
      const isGoogleUser = currentUser.providerData.some(p => p.providerId === "google.com");
      try {
        if (isGoogleUser) {
          triggerAlert("Wymagana bezpieczna re-autentykacja Google. Autoryzuj działanie w otwartym oknie.");
          let credential;
          if (isNativeApp()) {
            const { FirebaseAuthentication } = await import("@capacitor-firebase/authentication");
            const result = await FirebaseAuthentication.signInWithGoogle({});
            if (!result.credential?.idToken) {
              throw new Error("Nie udało się pobrać tokenu autoryzacji Google w trybie natywnym.");
            }
            const { GoogleAuthProvider } = await import("firebase/auth");
            credential = GoogleAuthProvider.credential(result.credential.idToken);
          } else {
            const result = await signInWithPopup(auth, googleProvider);
            credential = GoogleAuthProvider.credentialFromResult(result);
          }
          if (credential) {
            await reauthenticateWithCredential(currentUser, credential);
          }
        } else if (currentUser.email) {
          if (!password) {
            triggerAlert("Potwierdzenie hasłem jest wymagane do ukończenia tego procesu.");
            return;
          }
          const credential = EmailAuthProvider.credential(currentUser.email, password);
          await reauthenticateWithCredential(currentUser, credential);
        }
      } catch (reauthErr: any) {
        console.error("Błąd uwierzytelniania sesji przed usunięciem konta:", reauthErr);
        let errorMsg = "Błąd autoryzacji: ";
        if (reauthErr.code === "auth/wrong-password" || reauthErr.code === "auth/invalid-credential") {
          errorMsg += "Wprowadzone hasło jest błędne.";
        } else {
          errorMsg += reauthErr.message || "Upewnij się, że wpisane dane są poprawne.";
        }
        triggerAlert(errorMsg);
        throw reauthErr; // Stop execution if auth fails
      }

      // Krok 2: Czyszczenie Bazy Danych (Firestore / Cascading database purge)
      
      // 1. Zapis opinii o usunięciu w deletions_feedback (dla analityki
      // rezygnacji). Batched with a rate_limits/{uid}.lastDeletionFeedbackAt
      // write (audit C16) -- firestore.rules requires it move forward by
      // the cooldown before allowing another create here.
      try {
        const feedbackRef = doc(collection(db, "deletions_feedback"));
        const feedbackBatch = writeBatch(db);
        feedbackBatch.set(feedbackRef, {
          reason: reason,
          comments: details || "",
          userId: userId,
          createdAt: new Date().toISOString()
        });
        feedbackBatch.set(doc(db, "rate_limits", userId), { lastDeletionFeedbackAt: serverTimestamp() }, { merge: true });
        await feedbackBatch.commit();
      } catch (err) {
        console.warn("Nie udało się zapisać opinii końcowej, kontynuowanie operacji głównej:", err);
      }

      // Krok 3: Usunięcie wszystkich danych (Firestore + Storage) oraz konta
      // Auth wykonuje teraz jedna funkcja Cloud Function (Admin SDK) zamiast
      // siedmiu kolejnych round-tripów client-side (audit E2). Poprzednia
      // wersja usuwała każdą kolekcję osobno, każdy błąd był tylko logowany
      // (console.error) i NIE przerywał wykonania, po czym i tak następowało
      // deleteUser(currentUser) bezwarunkowo -- więc częściowo nieudane
      // czyszczenie Firestore i tak kończyło się usunięciem konta z Auth,
      // zostawiając osierocone dane bez właściciela, który mógłby je jeszcze
      // skasować. deleteUserAccount usuwa dane w Firestore/Storage jako
      // pierwsze i dopiero po ich powodzeniu usuwa konto z Auth (patrz
      // functions/src/deleteUserAccount.ts) -- jeśli cokolwiek po drodze się
      // nie uda, cała operacja rzuca błąd i konto NIE znika z Auth, więc
      // użytkownik (lub ponowna próba) wciąż może ją dokończyć.
      const deleteAccountFn = httpsCallable(functions, "deleteUserAccount");
      await deleteAccountFn();

      // Krok 5: Logika UI/UX, wylogowanie z sesji i reset stanu podręcznego
      localStorage.removeItem("dc_user");
      localStorage.removeItem("dc_stats");
      localStorage.removeItem("dc_challenge");
      localStorage.removeItem("dc_history");
      localStorage.removeItem("dc_premium");
      localStorage.removeItem("dc_goals");
      localStorage.removeItem("dc_reflections");
      localStorage.removeItem("dc_email_confirmed");
      localStorage.removeItem("dc_payment_plan");
      localStorage.removeItem("dc_subscription_cancelled");
      localStorage.removeItem("dc_subscription_end_date");
      localStorage.removeItem("dc_subscription_start_date");
      localStorage.removeItem("dc_drawn_challenges");
      localStorage.removeItem("dc_friends");
      localStorage.removeItem("dc_sent_requests");
      localStorage.removeItem("dc_received_requests");

      // Reset dynamicznych stanów
      setIsRegistered(false);
      setUser(null);
      setStats({
        level: 1,
        xp: 0,
        streak: 0,
        completedCount: 0,
        badges: DEFAULT_BADGES
      });
      setFriendsList([]);
      setSentRequests([]);
      setReceivedRequests([]);
      setDrawnChallengesThisDay([]);
      setGoals([]);
      setReflections([]);
      setFeedPosts([]);
      setHistory([]);
      setCurrentChallenge(null);
      
      setActiveTab("home");
      triggerAlert("Konto, pliki oraz wszelkie Twoje powiązane dane zostały bezpowrotnie usunięte. Poufność została w pełni zachowana. 🛡️ Jeśli zechcesz wrócić, zapraszamy ponownie!");

    } catch (err) {
      console.error("Krytyczny błąd w procesie usuwania konta:", err);
      triggerAlert("Wystąpił nieoczekiwany błąd podczas usuwania Twojego konta. Spróbuj powtórzyć operację lub zaloguj się ponownie.");
    }
  }, [triggerAlert]);

  const handleLoginMock = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    setUnconfirmedEmailToVerify(null);

    const emailKey = loginEmail.trim().toLowerCase();

    // Check if there is a pending, unconfirmed email registration in localStorage for this email
    const savedTempUserStr = localStorage.getItem("dc_temp_user");
    if (savedTempUserStr) {
      try {
        const parsedTemp = JSON.parse(savedTempUserStr);
        if (parsedTemp && parsedTemp.email && parsedTemp.email.trim().toLowerCase() === emailKey) {
          setTempUser(parsedTemp);
          setShowEmailVerify(true);
          setShowLogin(false);
          triggerAlert("Posiadasz niepotwierdzoną rejestrację dla tego adresu e-mail. Przekierowujemy do potwierdzenia kodem! ✉️");
          return;
        }
      } catch (err) {
        console.error("Failed parsing temp registration checking login:", err);
      }
    }

    // Clear dynamic keys before logging in a new user to prevent carrying over Krzysztof's data
    localStorage.removeItem("dc_user");
    localStorage.removeItem("dc_stats");
    localStorage.removeItem("dc_challenge");
    localStorage.removeItem("dc_history");
    localStorage.removeItem("dc_drawn_challenges");
    localStorage.removeItem("dc_reflections");
    localStorage.removeItem("dc_subscription_cancelled");
    localStorage.removeItem("dc_subscription_end_date");
    localStorage.removeItem("dc_subscription_start_date");
    setSubscriptionCancelled(false);
    setSubscriptionEndDate(null);
    setSubscriptionStartDate(null);

    try {
      const credentials = await signInWithEmailAndPassword(auth, loginEmail, loginPassword);
      const userId = credentials.user.uid;
      const userDoc = await getDoc(doc(db, "users", userId));
      
      if (userDoc.exists()) {
        const userData = userDoc.data();
        const piiData = await fetchPrivatePii(userId);
        const loggedUser: UserPreferences = {
          name: userData.name || credentials.user.displayName || "Krzysztof",
          nickname: userData.nickname || "",
          email: credentials.user.email || "",
          avatarUrl: userData.avatarUrl || "",
          interests: userData.interests || [],
          goals: userData.goals || [],
          ageRange: userData.ageRange || "25-34",
          difficulty: userData.difficulty || "intermediate",
          savedQuotes: userData.savedQuotes || [],
          notifications_enabled: userData.notifications_enabled ?? false,
          last_app_open_date: userData.last_app_open_date || null,
          current_streak: userData.current_streak || 0,
          notification_token: piiData.notification_token || "",
          aiInsight: piiData.aiInsight || undefined,
          created_at: userData.created_at || "",
          // audit H4: see the same fix on the Google/Apple sign-in handlers above.
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1"
        };
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats({
          level: userData.level || 1,
          xp: userData.xp || 0,
          streak: userData.streak || 0,
          completedCount: userData.completedCount || 0,
          badges: userData.badges || DEFAULT_BADGES,
          lastCompletedAt: userData.lastCompletedAt || null,
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          leagueTier: userData.leagueTier || "BRONZE",
          leagueGroupId: userData.leagueGroupId || "bronze_group_1",
          bodyXp: userData.bodyXp || 0,
          mindXp: userData.mindXp || 0,
          workXp: userData.workXp || 0,
          bodyLevel: userData.bodyLevel || 1,
          mindLevel: userData.mindLevel || 1,
          workLevel: userData.workLevel || 1,
          totalBodyXp: userData.totalBodyXp || userData.bodyXp || 0,
          totalMindXp: userData.totalMindXp || userData.mindXp || 0,
          totalWorkXp: userData.totalWorkXp || userData.workXp || 0
        });

        // Run RevenueCat subscription gating flow natively!
        // This blocks/presents the paywall BEFORE we let the user into the app.
        const rcProActive = await revenueCatService.runAuthFlow(userId);

        // Load and sync subscription details from RevenueCat as the source of truth
        const finalPaymentPlan = rcProActive ? "lifetime" : "none";
        const finalPremiumPlan = rcProActive ? "premium" : "free";
        setPaymentPlan(finalPaymentPlan);
        setPremiumPlan(finalPremiumPlan);
        setSubscriptionStartDate(userData.subscriptionStartDate || null);
        setSubscriptionCancelled(userData.subscriptionCancelled || false);
        setSubscriptionEndDate(userData.subscriptionEndDate || null);

        localStorage.setItem("dc_payment_plan", finalPaymentPlan);
        localStorage.setItem("dc_premium", finalPremiumPlan);
        if (userData.subscriptionStartDate) {
          localStorage.setItem("dc_subscription_start_date", userData.subscriptionStartDate);
        } else {
          localStorage.removeItem("dc_subscription_start_date");
        }
        localStorage.setItem("dc_subscription_cancelled", userData.subscriptionCancelled ? "true" : "false");
        if (userData.subscriptionEndDate) {
          localStorage.setItem("dc_subscription_end_date", userData.subscriptionEndDate);
        } else {
          localStorage.removeItem("dc_subscription_end_date");
        }

        setIsEmailConfirmed(true);
        setIsRegistered(true);
        setShowLogin(false);
        const firestoreDrawn = userData.drawnChallengesThisDay || [];
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn);
        triggerAlert(`Zalogowano pomyślnie! Witamy, ${loggedUser.name}! 🎉`);
      } else {
        // No Firestore doc -> initiate onboarding
        setUser({
          name: credentials.user.displayName || "Użytkownik",
          email: credentials.user.email || "",
          interests: [],
          goals: [],
          ageRange: "25-34",
          difficulty: "intermediate"
        });
        setIsEmailConfirmed(true);
        setIsRegistered(false);
        setShowLogin(false);
        setShowOnboarding(true);
        triggerAlert("Ukończ konfigurację profilu.");
      }
    } catch (error: any) {
      console.warn("Firebase email auth failed", error);

      if (
        error?.code === "auth/invalid-credential" ||
        error?.code === "auth/invalid-login-credentials" ||
        error?.code === "auth/user-not-found" ||
        error?.code === "auth/wrong-password" ||
        (error?.message && error.message.includes("invalid-credential"))
      ) {
        // Deliberately identical whether the email is unregistered or the
        // password is wrong -- distinguishing them (as this used to, via an
        // extra Firestore lookup) is an account-enumeration oracle: it lets
        // anyone signed in probe arbitrary emails for whether they're
        // registered, which defeats Firebase Auth's own unified error code
        // for exactly this reason.
        setLoginError("Podany adres e-mail lub hasło jest nieprawidłowe.");
      } else {
        setLoginError(`Błąd logowania Firebase: ${error?.message || error}`);
      }
    }
  };

  const handleRedirectToVerification = (email: string) => {
    const account = registeredAccounts.find(acc => acc.email.toLowerCase() === email.toLowerCase());
    if (account) {
      setTempUser(account.preferences);
      setShowLogin(false);
      setShowEmailVerify(true);
      triggerAlert("Wprowadź kod weryfikacyjny (np. 123456), aby aktywować i zalogować się do konta!");
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-105 flex flex-col md:flex-row items-center justify-center font-sans">
      
      {/* Side marketing text panel for wide desktop screens */}
      <div className="hidden lg:flex flex-col max-w-sm p-8 mr-8 space-y-4 font-sans">
        <div className="inline-flex items-center gap-2 bg-yellow-500/10 border border-yellow-500/20 px-3.5 py-1.5 rounded-full w-max">
          <Zap className="w-4 h-4 text-yellow-500 fill-yellow-500" />
          <span className="text-xs font-bold text-yellow-500 uppercase tracking-wider">Aplikacja Impuls</span>
        </div>
        <h1 className="text-4xl font-extrabold tracking-tight text-white leading-tight">
          Rozvijaj się z wyzwaniami <span className="bg-clip-text text-transparent bg-gradient-to-r from-indigo-400 via-purple-400 to-cyan-405 font-black uppercase tracking-wide">Impuls</span>
        </h1>
        <p className="text-sm text-slate-400 leading-relaxed font-sans">
          Zbuduj potężne, trwałe nawyki każdego dnia w oparciu o spersonalizowany plan rozwoju. Rywalizuj, udostępniaj wpisy odpowiedzialności i pnij się w rankingach społeczności rówieśniczej.
        </p>
        <div className="p-4 rounded-xl border border-slate-800 bg-slate-900/30 text-xs text-slate-500 flex items-center gap-3">
          <Laptop className="w-8 h-8 text-indigo-400 shrink-0" />
          <span>Wizualizujesz mobilną aplikację ukierunkowaną na smartfony. Możesz testować całą interakcję na ekranie obok.</span>
        </div>


      </div>

      {/* Main Bezel SmartPhone container */}
      <div 
        className={`w-full max-w-md h-[100dvh] md:h-[812px] md:rounded-[40px] md:border-[10px] md:border-slate-800 md:shadow-[0_25px_60px_-15px_rgba(0,0,0,0.9)] overflow-hidden flex flex-col relative transition-all ${theme === "light" ? "theme-light bg-slate-50 text-slate-900" : "bg-slate-950 text-slate-100"}`}
        style={{
          paddingTop: "max(env(safe-area-inset-top, 0px), var(--safe-padding-top, 16px))",
          paddingBottom: "max(env(safe-area-inset-bottom, 0px), 12px)"
        }}
      >
        
        {/* Sleek Alert Notification banner overlay inside application screen */}
        {alertText && (
          <div className="fixed top-6 left-4 right-4 mx-auto z-[9999] bg-slate-900/95 backdrop-blur-md border border-indigo-500/50 text-white font-medium text-xs rounded-xl px-4 py-3 shadow-2xl flex items-center gap-3 animate-slide-in select-none max-w-sm transition-all font-sans">
            <Bell className="w-4 h-4 text-indigo-400 shrink-0 animate-bounce" />
            <span className="flex-1 leading-snug text-left">{alertText}</span>
            <button onClick={() => setAlertText(null)} className="text-gray-400 hover:text-white cursor-pointer ml-1 p-1">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Notch container */}
        <div className="hidden md:block absolute top-0 left-1/2 -translate-x-1/2 w-40 h-6 bg-slate-800 rounded-b-2xl z-40" />

        {/* Dynamic Generating loading view */}
        {generatingChallenge && (
          <div className="absolute inset-0 z-50 bg-slate-950 flex flex-col items-center justify-center p-6 text-center animate-fade-in font-sans">
            <div className="relative mb-6">
              <div className="w-16 h-16 rounded-full border-4 border-slate-800 border-t-indigo-550 border-t-indigo-500 animate-spin" />
              <div className="absolute inset-0 flex items-center justify-center animate-pulse">
                <ImpulsLogo sizeClassName="w-8 h-8" boltSizeClassName="w-5 h-5" roundedClassName="rounded-lg" />
              </div>
            </div>
            <h3 className="text-lg font-bold text-white mb-2">Generowanie Twojego Wyzwania</h3>
            <p className="text-xs text-slate-400 max-w-xs leading-relaxed animate-pulse">
              Poczekaj chwilę. Nasz system łączy Twoje spersonalizowane cele i dobiera najlepszy zestaw motywacyjny.
            </p>
          </div>
        )}

        {/* Content manager */}
        {!isRegistered ? (
          showLogin ? (
            // Simple mockup Login Page
            <div className="flex flex-col h-full bg-slate-950 p-6 justify-between pt-4 md:pt-8">
              <div>
                <button 
                  onClick={() => setShowLogin(false)}
                  className="text-xs text-slate-400 hover:text-white mb-6 cursor-pointer bg-slate-900 border border-slate-800 px-3 py-1.5 rounded-lg font-sans"
                >
                  &larr; Powrót
                </button>
                <h2 className="text-2xl font-bold tracking-tight text-white mb-2 font-sans">Zaloguj się</h2>
                <p className="text-sm text-slate-400 mb-6 font-sans">Witamy z powrotem! Zaloguj się na swoje konto.</p>

                <form onSubmit={handleLoginMock} className="space-y-4">
                  {loginError && (
                    <div id="login-error-container" className="p-4 rounded-xl bg-red-950/40 border border-red-910 border-red-900/60 text-slate-200 text-xs text-left flex flex-col gap-2.5 font-sans">
                      <div className="flex items-start gap-2">
                        <AlertCircle className="w-4.5 h-4.5 text-red-400 shrink-0 mt-0.5" />
                        <span className="leading-relaxed">{loginError}</span>
                      </div>
                      {unconfirmedEmailToVerify && (
                        <button
                          id="btn-confirm-from-login"
                          type="button"
                          onClick={() => handleRedirectToVerification(unconfirmedEmailToVerify)}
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
                      onChange={(e) => {
                        setLoginEmail(e.target.value);
                        setLoginError(null);
                        setUnconfirmedEmailToVerify(null);
                      }}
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
                      onChange={(e) => {
                        setLoginPassword(e.target.value);
                        setLoginError(null);
                      }}
                      className="w-full px-4 py-3 bg-slate-900 border border-slate-800 rounded-xl text-sm focus:border-indigo-500 focus:outline-none transition-all text-white placeholder-slate-650"
                    />
                    <div className="text-right mt-1.5">
                      <button
                        type="button"
                        onClick={() => setShowForgotPassword(true)}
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
                      className="w-full py-3.5 rounded-full bg-indigo-600 hover:bg-indigo-550 text-white font-bold text-center text-sm tracking-wider uppercase shadow-lg shadow-indigo-500/10 cursor-pointer font-sans"
                    >
                      Zaloguj się
                    </button>
                  </div>

                  <div className="relative my-4">
                    <div className="absolute inset-0 flex items-center"><span className="w-full border-t border-slate-800" /></div>
                    <div className="relative flex justify-center text-[10px] uppercase"><span className="bg-slate-950 px-2 text-slate-550 font-semibold font-mono text-slate-500">LUB</span></div>
                  </div>

                  <div>
                    <button
                      id="btn-google-login"
                      type="button"
                      onClick={handleGoogleSignIn}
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
                      onClick={handleAppleSignIn}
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

              <div className="text-xs text-slate-505 text-slate-500 text-center pb-4 font-sans">
                Nie masz jeszcze konta?{" "}
                <button onClick={() => setShowLogin(false)} className="text-indigo-400 hover:underline font-bold cursor-pointer bg-transparent border-none">
                  Zarejestruj się
                </button>
              </div>
            </div>
          ) : (
            // Welcome screen (with swipeable Onboarding Carousel)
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
                            <path
                              d="M52,8 L12,56 h36 L44,88 L84,40 h-36 Z"
                              fill="#C5A377"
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
                      onClick={() => setCurrentSlide(idx)}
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
                  onClick={() => setShowOnboarding(true)}
                  className="w-full py-2.5 md:py-3.5 rounded-full bg-white hover:bg-slate-50 text-slate-950 font-extrabold text-xs md:text-sm tracking-wider uppercase text-center shadow-lg shadow-indigo-500/5 flex items-center justify-center gap-2 hover:opacity-90 transition-all cursor-pointer font-sans"
                >
                  Utwórz konto <ChevronRight className="w-4 h-4 md:w-4.5 md:h-4.5" />
                </button>

                <button
                  id="start-login-trigger"
                  onClick={() => {
                    setShowLogin(true);
                    setShowOnboarding(false);
                  }}
                  className="w-full py-2 md:py-3 rounded-full border border-slate-800 bg-slate-900 text-slate-300 font-bold text-[11px] md:text-xs tracking-wider uppercase text-center hover:bg-slate-805 hover:bg-slate-800 hover:text-white transition-all cursor-pointer font-sans"
                >
                  Mam już konto — zaloguj się
                </button>

                <div className="relative my-1 md:my-2">
                  <div className="absolute inset-0 flex items-center"><span className="w-full border-t border-slate-800" /></div>
                  <div className="relative flex justify-center text-[9px] uppercase"><span className="bg-[#FAF6F0] px-3 font-mono font-bold text-[#2D2926]/60 tracking-wider">LUB</span></div>
                </div>

                <button
                  id="btn-apple-quick"
                  onClick={handleAppleSignIn}
                  className="w-full py-2 md:py-3 rounded-full border border-slate-800 bg-slate-900 hover:bg-slate-850 text-white font-extrabold text-[11px] md:text-xs tracking-wider uppercase text-center flex items-center justify-center gap-2 md:gap-2.5 transition-all cursor-pointer font-sans"
                >
                  <svg className="w-3.5 h-3.5 md:w-4 md:h-4 text-white fill-current" viewBox="0 0 24 24">
                    <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 4.17c.66-.81 1.11-1.93.99-3.06-.96.04-2.13.64-2.82 1.45-.6.69-1.12 1.84-.98 2.94.1.08.21.12.33.12.91 0 2.02-.57 2.48-1.45z"/>
                  </svg>
                  Kontynuuj z Apple
                </button>

                <button
                  id="btn-google-quick"
                  onClick={handleGoogleSignIn}
                  className="w-full py-2 md:py-3 rounded-full border border-slate-800 bg-slate-900 hover:bg-slate-850 text-white font-extrabold text-[11px] md:text-xs tracking-wider uppercase text-center flex items-center justify-center gap-2 md:gap-2.5 transition-all cursor-pointer font-sans"
                >
                  <svg className="w-3.5 h-3.5 md:w-4 md:h-4 text-white fill-current" viewBox="0 0 24 24">
                    <path d="M12.24 10.285V14.4h6.887c-.648 2.41-2.519 4.114-5.136 4.114-3.55 0-6.45-2.9-6.45-6.45s2.9-6.45 6.45-6.45c1.624 0 3.096.6 4.248 1.572l3.12-3.12C19.29 2.16 15.93 1 12.24 1 5.922 1 1 5.922 1 12.24s4.922 11.24 11.24 11.24c6.31 0 11.24-4.93 11.24-11.24 0-.693-.07-1.372-.19-2.035H12.24z"/>
                  </svg>
                  Kontynuuj z Google
                </button>


              </div>
            </div>
          )
        ) : (
          // Authenticated views container
          user && (
            (!isPro && premiumPlan === "free" && !dismissedPaywall) ? (
              <PaywallScreen 
                onSuccess={async () => { await handleSetIsPro(true); }} 
                onDismiss={() => setDismissedPaywall(true)}
                onLogout={handleLogout} 
              />
            ) : (
              <div className="flex flex-col h-full relative">
                {/* Content viewport area */}
                <div className="flex-1 overflow-hidden h-full">
                <Suspense fallback={
                  <div className="w-full h-full flex items-center justify-center">
                    <div className="w-8 h-8 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin" />
                  </div>
                }>
                  {activeTab === "home" && (
                    <Dashboard
                      user={user}
                      stats={stats}
                      currentChallenge={currentChallenge}
                      isLoading={generatingChallenge}
                      onCompleteChallenge={handleCompleteChallenge}
                      onRefreshChallenge={handleRefreshChallenge}
                      onOpenNotifications={triggerAlert}
                      goals={goals}
                      habits={habits}
                      onCompleteHabit={handleCompleteHabit}
                      onLevelUpHabit={handleLevelUpHabit}
                      onKeepCurrentHabit={handleKeepCurrentHabit}
                      onResetHabitStreak={handleResetHabitStreak}
                      onTestStreakSet={handleTestStreakSet}
                      reflections={reflections}
                      onSubmitReflection={handleSubmitReflection}
                      drawnChallengesThisDay={drawnChallengesThisDay}
                      onSelectDrawnChallenge={handleSelectDrawnChallenge}
                      onToggleSaveQuote={handleToggleSaveQuote}
                      receivedRequests={receivedRequests}
                      allRegisteredUsers={registeredUsers}
                      onAcceptFriendRequest={handleAcceptFriendRequest}
                      onRejectFriendRequest={handleRemoveFriend}
                      onViewUserProfile={handleViewUserProfile}
                      feedPosts={feedPosts}
                      onAddXp={handleAwardXp}
                      onUpdateStats={handleUpdateUserStats}
                      onNavigateToTab={handleNavigateToTab}
                      onFocusMinutesUpdated={handleFocusMinutesUpdated}
                    />
                  )}
                  {activeTab === "community" && (
                    <Community
                      posts={feedPosts}
                      user={user}
                      stats={stats}
                      allRegisteredUsers={registeredUsers}
                      onReactToPost={handleReactToPost}
                      onAddComment={handleAddComment}
                      onAddPost={handleAddPost}
                      onOpenNotifications={triggerAlert}
                      onViewUserProfile={handleViewUserProfile}
                      friends={friendsList}
                      sentRequests={sentRequests}
                      receivedRequests={receivedRequests}
                      onAcceptFriendRequest={handleAcceptFriendRequest}
                      onRejectFriendRequest={handleRemoveFriend}
                      onAddFriend={handleSendFriendRequest}
                      onRemoveFriend={handleRemoveFriend}
                      onReportPost={handleReportPost}
                      initialSubTab={communitySubTab}
                      onChangeSubTab={setCommunitySubTab}
                      isRefreshing={isRefreshingCommunity}
                      onRefresh={handleRefreshCommunity}
                      onLoadMore={handleLoadMoreFeed}
                      hasMore={hasMoreFeed}
                      isLoadingMore={isLoadingFeedMore}
                      onTogglePostVisibility={handleTogglePostVisibility}
                    />
                  )}
                  {activeTab === "leaderboard" && (
                    <div className="flex flex-col flex-1 overflow-y-auto bg-slate-950 text-slate-100 p-6 scrollbar-none pb-24 h-full relative font-sans">
                      <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-850 pb-3">
                        <div>
                          <h2 className="text-xl font-bold tracking-tight text-white flex items-center gap-2">
                            <Trophy className="w-5 h-5 text-indigo-400" /> Rywalizacja
                          </h2>
                          <p className="text-xs text-slate-400">Mierz się z innymi i awansuj w rankingach</p>
                        </div>

                        {/* Tab Switcher */}
                        <div className="flex bg-slate-900 p-1 rounded-xl border border-slate-800 self-start sm:self-center">
                          <button
                            type="button"
                            onClick={() => setRankingSubTab("leagues")}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                              rankingSubTab === "leagues"
                                ? "bg-indigo-600 text-white font-black"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Ligi Globalne 🏆
                          </button>
                          <button
                            type="button"
                            onClick={() => setRankingSubTab("global")}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                              rankingSubTab === "global"
                                ? "bg-indigo-600 text-white font-black"
                                : "text-slate-400 hover:text-slate-200"
                            }`}
                          >
                            Poziom Globalny
                          </button>
                        </div>
                      </div>

                      {rankingSubTab === "leagues" ? (
                        <LeagueScreen
                          user={user}
                          stats={stats}
                          onUpdateUserStats={handleUpdateLeagueStats}
                          onOpenNotifications={triggerAlert}
                        />
                      ) : (
                        <Leaderboard
                          allRegisteredUsers={registeredUsers}
                          onViewUserProfile={handleViewUserProfile}
                          onOpenNotifications={triggerAlert}
                        />
                      )}
                    </div>
                  )}
                  {activeTab === "duels" && (
                    <div className="flex flex-col flex-1 overflow-y-auto bg-slate-950 text-slate-100 p-2 scrollbar-none pb-24 h-full relative font-sans">
                      <DuelsScreen
                        userXp={(stats.level - 1) * 200 + stats.xp}
                        onOpenNotifications={triggerAlert}
                      />
                    </div>
                  )}
                  {activeTab === "goals" && (
                    <GoalsView
                      user={user}
                      goals={goals}
                      onAddGoal={handleAddGoal}
                      onToggleStep={handleToggleGoalStep}
                      onDeleteGoal={handleDeleteGoal}
                      onAddStepToGoal={handleAddStepToGoal}
                      onOpenNotifications={triggerAlert}
                      isPremium={premiumPlan === "premium"}
                      onUpgradeToPremium={handleShowPaywall}
                    />
                  )}
                  {activeTab === "profile" && (
                    <ProfileView
                      user={user}
                      stats={stats}
                      history={history}
                      habits={habits}
                      premiumPlan={premiumPlan}
                      onUpgradeToPremium={handleShowPaywall}
                      onLogout={handleLogout}
                      onOpenNotifications={triggerAlert}
                      paymentPlan={paymentPlan}
                      onCancelSubscription={handleCancelSubscription}
                      activeTheme={theme}
                      onToggleTheme={handleToggleTheme}
                      trialDaysLeft={getTrialDaysLeft()}
                      trialStartDate={trialStartDate}
                      onUpdateDifficulty={handleUpdateDifficulty}
                      onUpdateAvatar={handleUpdateAvatar}
                      onToggleSaveQuote={handleToggleSaveQuote}
                      subscriptionCancelled={subscriptionCancelled}
                      onResubscribe={handleResubscribe}
                      onDeleteAccount={handleDeleteAccount}
                      onExportData={handleExportData}
                      notificationsEnabled={user?.notifications_enabled}
                      onToggleNotifications={handleToggleNotifications}
                      notificationTime={user?.notification_time}
                      onUpdateNotificationTime={handleUpdateNotificationTime}
                      onStartTutorial={handleStartTutorial}
                      initialSubTab={profileInitialSubTab}
                    />
                  )}
                  {activeTab === "admin" && (auth.currentUser?.email === 'krzychuproplay@gmail.com' || auth.currentUser?.email === 'k.kruszniewski23@gmail.com') && (
                    <AdminPanel onOpenNotifications={triggerAlert} />
                  )}
                </Suspense>
                </div>

                {/* Glowing Phone bottom navigation taskbar tabs */}
                <div className={`absolute bottom-0 inset-x-0 bg-slate-950/95 border-t border-slate-900 px-6 backdrop-blur-md ${isNativeApp() ? "pb-7 pt-4" : "py-2.5"} ${isWalkthroughActive ? "z-[60]" : "z-30"}`}>
                  <div className="flex justify-between items-center text-slate-500">
                    
                    {/* Home Widget tab */}
                    <button
                      id="tab-home"
                      onClick={() => handleTabClick("home")}
                      className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                        activeTab === "home" ? "text-indigo-400" : "hover:text-slate-200"
                       } ${getWalkthroughTabClasses("tab-home")}`}
                    >
                      <Flame className={`w-5 h-5 ${activeTab === "home" ? "fill-indigo-400 text-indigo-400" : ""}`} />
                      <span className="text-[10px] font-bold">Wyzwanie</span>
                    </button>

                    {/* Forum feed Tab */}
                    <button
                      id="tab-community"
                      onClick={() => handleTabClick("community")}
                      className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                        activeTab === "community" ? "text-indigo-400" : "hover:text-slate-200"
                      } ${getWalkthroughTabClasses("tab-community")}`}
                    >
                      <Users className="w-5 h-5" />
                      <span className="text-[10px] font-bold">Społeczność</span>
                    </button>

                    {/* Leaderboard/Ranking Tab */}
                    <button
                      id="tab-leaderboard"
                      onClick={() => handleTabClick("leaderboard")}
                      className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                        activeTab === "leaderboard" ? "text-indigo-400" : "hover:text-slate-200"
                      } ${getWalkthroughTabClasses("tab-leaderboard")}`}
                    >
                      <Trophy className={`w-5 h-5 ${activeTab === "leaderboard" ? "text-indigo-400 fill-indigo-400/25" : ""}`} />
                      <span className="text-[10px] font-bold">Ranking</span>
                    </button>

                    {/* Duels Tab */}
                    <button
                      id="tab-duels"
                      onClick={() => handleTabClick("duels")}
                      className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                        activeTab === "duels" ? "text-indigo-400" : "hover:text-slate-200"
                      } ${getWalkthroughTabClasses("tab-duels")}`}
                    >
                      <Zap className={`w-5 h-5 ${activeTab === "duels" ? "text-indigo-400 fill-indigo-400/25" : ""}`} />
                      <span className="text-[10px] font-bold">Pojedynki</span>
                    </button>

                    {/* SMART Goals Tab */}
                    <button
                      id="tab-goals"
                      onClick={() => handleTabClick("goals")}
                      className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                        activeTab === "goals" ? "text-indigo-400" : "hover:text-slate-200"
                      } ${getWalkthroughTabClasses("tab-goals")}`}
                    >
                      <Target className={`w-5 h-5 ${activeTab === "goals" ? "text-indigo-400 fill-indigo-400/20" : ""}`} />
                      <span className="text-[10px] font-bold">Cele SMART</span>
                    </button>

                    {/* Profile Tab */}
                    <button
                      id="tab-profile"
                      onClick={() => handleTabClick("profile")}
                      className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                        activeTab === "profile" ? "text-indigo-400" : "hover:text-slate-200"
                      } ${getWalkthroughTabClasses("tab-profile")}`}
                    >
                      <Award className="w-5 h-5" />
                      <span className="text-[10px] font-bold">Profil</span>
                    </button>

                    {/* Admin Panel Tab */}
                    {(auth.currentUser?.email === 'krzychuproplay@gmail.com' || auth.currentUser?.email === 'k.kruszniewski23@gmail.com') && (
                      <button
                        id="tab-admin"
                        onClick={() => setActiveTab("admin")}
                        className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                          activeTab === "admin" ? "text-red-400" : "hover:text-slate-200"
                        }`}
                      >
                        <Shield className={`w-5 h-5 ${activeTab === "admin" ? "text-red-400 fill-red-450/20" : ""}`} />
                        <span className="text-[10px] font-bold">Admin</span>
                      </button>
                    )}

                  </div>
                </div>

                 {/* Floating Notifications Bell Button */}
                 <button
                   id="bell-notification-btn"
                   onClick={async () => {
                     setShowNotificationsModal(true);
                     if (user) {
                       await requestPushPermission();
                     }
                   }}
                   className={`absolute top-4 right-4 z-40 w-10 h-10 rounded-full border flex items-center justify-center transition-all cursor-pointer shadow-lg hover:scale-105 active:scale-95 ${
                     typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && (user?.notification_token || user?.fcmToken)
                       ? "bg-slate-900/95 border-emerald-500/50 text-emerald-400 shadow-lg shadow-emerald-500/10"
                       : "bg-slate-900/90 border-slate-800 text-slate-300 hover:text-white"
                   }`}
                   title="Powiadomienia"
                 >
                   <Bell className={`w-5 h-5 ${
                     typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && (user?.notification_token || user?.fcmToken)
                       ? "text-emerald-400"
                       : "text-indigo-400"
                   }`} />
                   {notifications.filter(n => !n.read).length > 0 && (
                     <span className="absolute -top-1 -right-1 bg-red-500 text-white font-extrabold text-[9px] w-5 h-5 rounded-full flex items-center justify-center border-2 border-slate-950 animate-bounce">
                       {notifications.filter(n => !n.read).length}
                     </span>
                   )}
                 </button>

                {/* Inside-App Notifications Drawer Center */}
                {showNotificationsModal && (
                  <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-5 shadow-2xl relative select-none max-h-[80vh] flex flex-col">
                      <div className="flex justify-between items-center pb-4 border-b border-slate-800">
                        <div>
                          <h3 className="text-base font-bold text-white flex items-center gap-1.5">
                            <Bell className="w-4 h-4 text-indigo-400" /> Powiadomienia
                          </h3>
                          <p className="text-[10px] text-slate-500">Otrzymane interakcje ze społecznością</p>
                        </div>
                        <button
                          onClick={() => setShowNotificationsModal(false)}
                          className="w-7 h-7 rounded-full bg-slate-800 text-slate-400 hover:text-white flex items-center justify-center cursor-pointer font-bold text-xs"
                        >
                          ✕
                        </button>
                      </div>

                      <div className="flex-1 overflow-y-auto py-3 space-y-2 pr-1">
                        {notifications.length === 0 ? (
                          <div className="text-center py-8 text-slate-500 text-xs italic">
                            Brak nowych powiadomień. Twoja aktywność pojawi się tutaj! ✨
                          </div>
                        ) : (
                          notifications.map((notif) => (
                            <button
                              type="button"
                              key={notif.id}
                              onClick={() => {
                                handleMarkNotificationRead(notif.id);
                                setActiveTab("community");
                                if (notif.type === "friend_request" || notif.type === "friend_accept") {
                                  setCommunitySubTab("friends");
                                } else {
                                  setCommunitySubTab("publications");
                                }
                                setShowNotificationsModal(false);
                              }}
                              className={`w-full block p-3.5 rounded-xl border transition-all cursor-pointer text-left ${
                                notif.read
                                  ? "bg-slate-950/40 border-slate-900 text-slate-400"
                                  : "bg-slate-850/60 border-indigo-900/40 text-slate-200 shadow-sm"
                              }`}
                            >
                              <div className="flex items-start gap-2.5">
                                <div className="w-7 h-7 rounded-lg bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center shrink-0 mt-0.5">
                                  {notif.type === "like" ? (
                                    <span className="text-red-400 text-xs">♥</span>
                                  ) : notif.type === "friend_request" ? (
                                    <span className="text-emerald-400 text-xs">👤</span>
                                  ) : notif.type === "friend_accept" ? (
                                    <span className="text-pink-400 text-xs">🎉</span>
                                  ) : (
                                    <span className="text-indigo-400 text-xs">💬</span>
                                  )}
                                </div>
                                <div className="flex-1 min-w-0">
                                  <p className="text-xs font-semibold leading-snug">
                                    <span className="text-indigo-400 font-bold">{notif.senderName}</span>{" "}
                                    {notif.type === "like" 
                                      ? "polubił Twój wpis" 
                                      : notif.type === "friend_request" 
                                        ? "wysłał Ci zaproszenie do znajomych" 
                                        : notif.type === "friend_accept"
                                          ? "zaakceptował Twoje zaproszenie"
                                          : "skomentował Twój wpis"
                                    }
                                  </p>
                                  {notif.commentText && (
                                    <p className="text-[11px] text-slate-400 mt-1 italic line-clamp-2 bg-slate-900/50 p-2 rounded-lg border border-slate-800/40">
                                      "{notif.commentText}"
                                    </p>
                                  )}
                                  {notif.type !== "friend_request" && notif.type !== "friend_accept" && (
                                    <p className="text-[9px] text-slate-500 mt-1.5 block font-mono">
                                      Wpis: "{notif.postContentSnippet}"
                                    </p>
                                  )}
                                </div>
                              </div>
                            </button>
                          ))
                        )}
                      </div>

                      {notifications.some(n => !n.read) && (
                        <div className="pt-3 border-t border-slate-800 flex gap-2">
                          <button
                            onClick={handleMarkAllNotificationsRead}
                            className="w-full py-2 px-3 rounded-full bg-slate-800 hover:bg-slate-750 text-slate-200 font-bold text-[11px] tracking-wider uppercase cursor-pointer text-center select-none transition-all"
                          >
                            Oznacz jako przeczytane
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Challenge Completion Reflection Custom Dialog */}
                {showShareReflectionModal && lastFinishedChallenge && (
                  <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-xs flex items-center justify-center p-4">
                    <div className="w-full max-w-sm rounded-[24px] bg-slate-900 border border-slate-800 p-5 shadow-2xl relative text-center">
                      <div className="w-12 h-12 rounded-full bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center mx-auto mb-3">
                        <Flame className="w-6 h-6 text-indigo-400 fill-indigo-400" />
                      </div>
                      <h3 className="text-base font-extrabold text-white">Wyzwanie ukończone! 🎉</h3>
                      <p className="text-xs text-indigo-300 mt-1 font-semibold">
                        Gratulacje! Załadowano +{lastFinishedChallenge.xp} XP do Twego konta.
                      </p>
                      
                      <div className="my-4 bg-slate-950/60 p-4 rounded-xl border border-slate-850 text-left">
                        <label htmlFor="challenge-reflection-text" className="block text-[10px] font-bold text-slate-400 uppercase tracking-widest mb-1.5 font-mono">
                          Czy chcesz podzielić się przemyśleniami w Społeczności?
                        </label>
                        <textarea
                          id="challenge-reflection-text"
                          rows={4}
                          value={reflectionText}
                          onChange={(e) => setReflectionText(e.target.value)}
                          placeholder="Twoje przemyślenia z wykonanego zadania..."
                          className="w-full px-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs focus:border-indigo-500 focus:outline-none transition-all text-white placeholder-slate-650 resize-none font-sans leading-relaxed"
                        />
                        <p className="text-[9px] text-slate-500 mt-1 italic">
                          Wpis zostanie opublikowany w publicznym kanale Społeczności. Możesz dostosować treść powyżej przed zapisem.
                        </p>
                      </div>

                      <div className="flex flex-col gap-2">
                        <button
                          onClick={() => {
                            if (reflectionText.trim()) {
                              handleAddPost(reflectionText, lastFinishedChallenge.category, "public");
                            }
                            setShowShareReflectionModal(false);
                            setLastFinishedChallenge(null);
                          }}
                          className="w-full py-3 rounded-full bg-indigo-600 hover:bg-indigo-550 text-white font-bold text-xs tracking-wider uppercase cursor-pointer transition-all shadow-md text-center"
                        >
                          Opublikuj i podziel się wpisem 🚀
                        </button>
                        <button
                          onClick={() => {
                            setShowShareReflectionModal(false);
                            setLastFinishedChallenge(null);
                            triggerAlert("Zadanie ukończone! Droga do celu idzie do przodu. 🎯");
                          }}
                          className="w-full py-2.5 rounded-full bg-slate-800 hover:bg-slate-750 text-slate-300 font-bold text-xs tracking-wider uppercase cursor-pointer transition-all text-center"
                        >
                          Pomiń udostępnianie
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          )
        )}

        {/* Step based onboarding wrapper inside mockup frame if unregistered */}
        {!isRegistered && !showLogin && !showEmailVerify && showOnboarding && (
          <div className="absolute inset-0 z-30 bg-[#0b0914] flex flex-col justify-between overflow-y-auto">
            {/* If user clicks utwórz konto, are we in onboarding yet? */}
            <Onboarding 
              onComplete={handleOnboardingComplete} 
              onBackToWelcome={() => setShowOnboarding(false)}
            />
          </div>
        )}

        {!isRegistered && !showLogin && showEmailVerify && tempUser && (
          <div className="absolute inset-0 z-30 bg-slate-950 flex flex-col justify-between overflow-y-auto">
            <EmailConfirmation 
              email={tempUser.email}
              onConfirmSuccess={async () => {
                await registerUserInFirebase(tempUser);
              }}
              onBackToRegister={() => {
                setShowEmailVerify(false);
                setTempUser(null);
                localStorage.removeItem("dc_temp_user");
              }}
              onOpenNotifications={triggerAlert}
            />
          </div>
        )}

        {showForgotPassword && (
          <ForgotPasswordModal
            isOpen={showForgotPassword}
            onClose={() => setShowForgotPassword(false)}
            triggerAlert={triggerAlert}
          />
        )}

        {googleAuthErrorDetail && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/90 backdrop-blur-sm select-none animate-fade-in font-sans">
            <div className="w-full max-w-md bg-slate-900 border border-slate-800 rounded-[28px] p-6 shadow-2xl relative overflow-hidden animate-scale-up">
              {/* Header */}
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-indigo-400 shrink-0">
                    <AlertCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">Logowanie Google / Gmail</h3>
                    <p className="text-[10px] text-slate-450 text-slate-400">Pomoc w rozwiązaniu błędu autoryzacji</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setGoogleAuthErrorDetail(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/50 transition-all cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Error Detail Pill */}
              <div className="mb-4 bg-slate-950/60 border border-red-500/10 rounded-xl p-3 text-red-400/95 font-mono text-[9px] break-all leading-normal">
                <span className="font-bold uppercase tracking-wider block mb-0.5 text-red-500/80">KOD BŁĘDU:</span>
                {googleAuthErrorDetail}
              </div>

              {/* Troubleshooting steps */}
              <div className="space-y-3.5 mb-6 text-xs text-slate-300 leading-relaxed max-h-[280px] overflow-y-auto pr-1">
                <div className="bg-slate-950/40 p-3 rounded-2xl border border-slate-850">
                  <h4 className="font-bold text-white mb-1 flex items-center gap-1.5">
                    <span className="text-[10px] bg-indigo-500/20 text-indigo-400 px-1.5 py-0.5 rounded font-mono">1</span>
                    Blokowanie w ramce (iFrame)
                  </h4>
                  <p className="text-[11px] text-slate-400">
                    Podgląd aplikacji w środowisku testowym działa wewnątrz ramki (iframe), która ze względów bezpieczeństwa blokuje pop-upy autoryzacyjne oraz ciasteczka Google.
                  </p>
                  <p className="text-[11px] text-indigo-400 mt-1.5 font-bold">
                    👉 Kliknij przycisk "Otwórz w nowej karcie" (Open in New Tab) w prawym górnym rogu paska podglądu, aby przejść do bezpośredniej wersji aplikacji!
                  </p>
                </div>

                <div className="bg-slate-950/40 p-3 rounded-2xl border border-slate-850">
                  <h4 className="font-bold text-white mb-1 flex items-center gap-1.5">
                    <span className="text-[10px] bg-indigo-500/20 text-indigo-400 px-1.5 py-0.5 rounded font-mono">2</span>
                    Brak konfiguracji dostawcy w konsoli
                  </h4>
                  <p className="text-[11px] text-slate-400">
                    Metoda logowania Google musi być włączona w Twojej konsoli zarządzania Firebase.
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Przejdź do panelu: <span className="text-indigo-400 font-mono text-[10px]">Firebase Console → Authentication → Sign-in method</span> i dodaj/włącz dostawcę **Google / Gmail**.
                  </p>
                </div>


              </div>

              {/* Action button */}
              <button
                type="button"
                onClick={() => setGoogleAuthErrorDetail(null)}
                className="w-full py-3 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs tracking-wider uppercase text-center transition-all cursor-pointer font-sans shadow-lg shadow-indigo-600/20"
              >
                Zamknij i spróbuj ponownie
              </button>
            </div>
          </div>
        )}

        <UserProfileModal
          isOpen={selectedProfileName !== null}
          name={selectedProfileName}
          onClose={() => setSelectedProfileName(null)}
          currentUserPrefs={user}
          currentUserStats={stats}
          friendsList={friendsList}
          sentRequests={sentRequests}
          receivedRequests={receivedRequests}
          onSendFriendRequest={handleSendFriendRequest}
          onAcceptFriendRequest={handleAcceptFriendRequest}
          onRemoveFriend={handleRemoveFriend}
          allRegisteredUsers={registeredUsers}
        />



        {user && isPro && (
          <>
            {/* Powiadomienia Push - WYMAGANIE 1 */}
            <NotificationConsentModal
              isOpen={showNotificationConsent}
              onAccept={() => handleNotificationConsentDecision(true)}
              onDecline={() => handleNotificationConsentDecision(false)}
            />
          </>
        )}

        {import.meta.env.DEV && showGoogleMockSelection && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/85 backdrop-blur-xs select-none">
            <div className="w-full max-w-xs rounded-[24px] bg-slate-900 border border-slate-800 p-6 flex flex-col shadow-2xl relative text-center font-sans">
              <button 
                onClick={() => setShowGoogleMockSelection(false)} 
                className="absolute top-4 right-4 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="w-12 h-12 bg-indigo-500/10 border border-indigo-500/20 text-indigo-400 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-6 h-6 fill-current text-indigo-400" viewBox="0 0 24 24">
                  <path d="M12.24 10.285V14.4h6.887c-.648 2.41-2.519 4.114-5.136 4.114-3.55 0-6.45-2.9-6.45-6.45s2.9-6.45 6.45-6.45c1.624 0 3.096.6 4.248 1.572l3.12-3.12C19.29 2.16 15.93 1 12.24 1 5.922 1 1 5.922 1 12.24s4.922 11.24 11.24 11.24c6.31 0 11.24-4.93 11.24-11.24 0-.693-.07-1.372-.19-2.035H12.24z"/>
                </svg>
              </div>
              <h3 className="text-sm font-bold text-white mb-2">Wybierz konto Google</h3>
              <p className="text-xs text-slate-400 mb-4 leading-relaxed">
                Okienko pop-up Firebase zostało zablokowane lub jest niedostępne w tym środowisku (np. z powodu ramki podglądu). Wybierz konto demonstracyjne Google, aby kontynuować:
              </p>
              <div className="space-y-2">
                <button
                  onClick={async () => {
                    setShowGoogleMockSelection(false);
                    await handleMockGoogleLogin("Krzysztof", "krzysztof@example.com", "https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=150&q=80");
                  }}
                  className="w-full py-2.5 rounded-xl bg-slate-950 border border-slate-850 hover:bg-slate-800 text-xs font-bold text-slate-200 transition-all text-left px-4 flex items-center gap-3 cursor-pointer"
                >
                  <div className="w-6 h-6 rounded-full bg-indigo-500/10 border border-indigo-500/20 flex items-center justify-center text-[10px] font-black text-indigo-400">KK</div>
                  <div className="flex flex-col text-left">
                    <span className="font-bold text-white text-[11px]">Krzysztof Kowalski</span>
                    <span className="text-[9px] text-slate-500">krzysztof@example.com</span>
                  </div>
                </button>
                <button
                  onClick={async () => {
                    setShowGoogleMockSelection(false);
                    await handleMockGoogleLogin("Piotr", "piotr@example.com", "https://images.unsplash.com/photo-1570295999919-56ceb5ecca61?auto=format&fit=crop&w=150&q=80");
                  }}
                  className="w-full py-2.5 rounded-xl bg-slate-950 border border-slate-850 hover:bg-slate-800 text-xs font-bold text-slate-200 transition-all text-left px-4 flex items-center gap-3 cursor-pointer"
                >
                  <div className="w-6 h-6 rounded-full bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-[10px] font-black text-emerald-400">PW</div>
                  <div className="flex flex-col text-left">
                    <span className="font-bold text-white text-[11px]">Piotr Wiśniewski</span>
                    <span className="text-[9px] text-slate-500">piotr@example.com</span>
                  </div>
                </button>
              </div>
            </div>
          </div>
        )}



        <WalkthroughOverlay />

      </div>
    </div>
  );
}

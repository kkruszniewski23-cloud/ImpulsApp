import React, { useState, useEffect, useRef, useCallback, Suspense, lazy } from "react";
import Onboarding from "./components/Onboarding";
import LoginScreen from "./components/LoginScreen";
import WelcomeScreen from "./components/WelcomeScreen";
import GoogleAuthErrorModal from "./components/GoogleAuthErrorModal";
import { useWalkthrough } from "./components/WalkthroughContext";
import { WalkthroughOverlay } from "./components/WalkthroughOverlay";
import EmailConfirmation from "./components/EmailConfirmation";
import UserProfileModal from "./components/UserProfileModal";
import NotificationConsentModal from "./components/NotificationConsentModal";
import AiConsentModal from "./components/AiConsentModal";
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
import { requestPushPermission, persistPushDenial, clearPushTokenForLogout } from "./utils/pushNotificationUtils";
import { getWeekKey, getWarsawMonthKey, getWarsawDayKey, isGoldenDayForUser } from "./utils/dateUtils";
import { clearAvatarCache } from "./utils/imageCache";
import { UserPreferences, UserStats, Challenge, FeedPost, Badge, SmartGoal, GoalStep, DailyReflection, InAppNotification, Habit, RewardXpReason, RewardXpProof, CompleteHabitActionResult } from "./types";
import { checkBadgeUnlocks } from "./domain/badges";
import { applyMainXp } from "./domain/xp";
import { buildSessionFromUserData } from "./domain/session";
import { Flame, Users, Shield, Award, Bell, X, Laptop, Target, Trophy, Zap, RefreshCw, WifiOff } from "lucide-react";
import { getApiUrl, isNativeApp } from "./utils/api";
import { revenueCatService } from "./utils/revenueCatService";
import { isAdminUser } from "./utils/adminAccess";
import { blockUser, unblockUser, isUserBlocked, subscribeToBlockedUserIds } from "./utils/blockService";
import { useOnlineStatus } from "./hooks/useOnlineStatus";
import { RevenueCatUI, PAYWALL_RESULT } from "@revenuecat/purchases-capacitor-ui";
import { feedback } from "./utils/feedbackUtils";

// Firebase imports
import { auth, db, googleProvider, appleProvider, handleFirestoreError, describeWriteFailure, OperationType, functions, CALLABLE_TIMEOUT_MS, CALLABLE_TIMEOUT_MS_LONG } from "./firebase";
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
  serverTimestamp,
  arrayUnion,
  increment,
  runTransaction,
  QueryDocumentSnapshot,
  DocumentData
} from "firebase/firestore";

// Matches the "Obowiązuje od 19 grudnia 2026 r." date shown on both
// website/regulamin.html and website/polityka-prywatnosci.html (the
// impulsapp.pl site; previous version: 2026-07-08) -- bump this
// alongside those documents whenever their terms materially change, so a
// past acceptance record stays tied to the version actually accepted
// (audit E5).
const PRIVACY_POLICY_VERSION = "2026-12-19";

// Fixed reward reasons for the awardRewardXp Cloud Function (see
// handleAwardXp) -- the server looks up its own XP amount per reason; this
// table only drives this client's optimistic UI update.
const REWARD_XP: Record<RewardXpReason, number> = {
  daily_review: 20,
  pomodoro_session: 10
};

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
  // MEDIUM fix (independent audit round 8): description used to promise "restart
  // a streak the day after losing one of 7+ days" -- the actual unlock condition
  // (badges.ts) only ever checked an active streak plus 8 total completions,
  // with no streak-loss/restart history check at all. Rewritten to describe
  // what the badge actually rewards, rather than leaving a promise the code
  // never verified.
  { id: "s_wielki_powrot", title: "Wielki Powrót", description: "Ukończ swoje 8. wyzwanie w aplikacji, utrzymując aktywną serię dni z rzędu.", tier: "Silver", icon: "Flame", xpBonus: 150 },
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
  // MEDIUM fix (independent audit round 8): description promised completing
  // the challenge in the exact same 2-hour window for 30 days straight -- the
  // actual unlock condition (badges.ts) only ever checked a 30-day streak,
  // with no time-of-day consistency check at all. Rewritten to match, same
  // reasoning as s_wielki_powrot above.
  { id: "p_zawsze_na_czas", title: "Zawsze na Czas", description: "Osiągnij serię 30 dni bez przerwy.", tier: "Platinum", icon: "Zap", xpBonus: 600 },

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

const TRIAL_DAYS = 3;
/** Days left of the 3-day trial started at startIso (3 if not started yet). */
function trialDaysLeftFrom(startIso: string | null): number {
  if (!startIso) return TRIAL_DAYS;
  const startMs = new Date(startIso).getTime();
  if (Number.isNaN(startMs)) return 0;
  const timeLeftMs = TRIAL_DAYS * 24 * 60 * 60 * 1000 - (Date.now() - startMs);
  return timeLeftMs <= 0 ? 0 : Math.ceil(timeLeftMs / (24 * 60 * 60 * 1000));
}

/**
 * Decision after audit round 16: the server only honours the trial for an
 * email Firebase Auth marks verified (OTP-confirmed, or Google/Apple). The
 * UI must not show Premium the server will then refuse.
 */
function hasVerifiedEmailOrSocial(): boolean {
  const u = auth.currentUser;
  if (!u) return true;
  return u.emailVerified || !u.providerData.some(p => p.providerId === "password");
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

// Security/perf audit (2026-09-18): mirrors the timeout pattern already
// established in src/utils/pushNotificationUtils.ts (audit finding #42) and
// src/utils/revenueCatService.ts (this same audit round) for a native
// Capacitor plugin call that can simply never resolve -- a hung bridge, a
// dead native module -- leaving the caller's `await` (and everything
// downstream of it, here the whole Google/Apple login screen) frozen with
// no spinner limit or way to recover short of a full app restart. Used only
// for the native FirebaseAuthentication.signInWith* calls below: those
// present a quick native account picker (not an extended data-entry flow
// like a payment sheet), so a generous-but-finite budget here matches
// pushNotificationUtils' own precedent rather than leaving it unbounded.
const AUTH_CALL_TIMEOUT_MS = 20000;
function withAuthTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${AUTH_CALL_TIMEOUT_MS}ms.`));
    }, AUTH_CALL_TIMEOUT_MS);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
}

// audit C1: email/phone/notification_token/aiInsight live only in
// users/{userId}/private/pii (owner-read-only), never on the public users
// doc that any signed-in user can get/list. Every login/hydration path pulls
// them from here instead.
async function fetchPrivatePii(userId: string): Promise<{ notification_token?: string; aiInsight?: string; phone?: string; aiConsent?: boolean }> {
  try {
    const piiDoc = await getDoc(doc(db, "users", userId, "private", "pii"));
    return piiDoc.exists() ? piiDoc.data() : {};
  } catch (err) {
    console.error("Failed to fetch private/pii doc:", err);
    return {};
  }
}

// Strips `targetUid` from the audience[] of every "friends"-tier post
// authored by the signed-in caller -- factored out of handleRemoveFriend
// (post-merge review finding #7) so handleBlockUser can reuse the exact
// same revocation (App Store release readiness review, independent audit
// round 7): blocking someone left them with indefinite read/comment access
// to any "friends"-tier post they were already on the audience of, the
// identical gap unfriending had before this same fix, just never carried
// over to the newer block flow. Paginated (firestore.rules' posts `list`
// rule caps request.query.limit at 100) since a prolific poster can have
// more than 100 posts.
async function scrubUserFromMyPostsAudience(targetUid: string): Promise<void> {
  if (!auth.currentUser) return;
  try {
    let cursor: QueryDocumentSnapshot<DocumentData> | undefined;
    const postsBatch = writeBatch(db);
    let hasPostMatches = false;
    for (;;) {
      let pageQuery = query(
        collection(db, "posts"),
        where("authorId", "==", auth.currentUser.uid),
        orderBy("createdAt", "desc"),
        limit(100)
      );
      if (cursor) {
        pageQuery = query(pageQuery, startAfter(cursor));
      }
      const page = await getDocs(pageQuery);
      if (page.empty) break;
      page.forEach(postDoc => {
        const audience: string[] = postDoc.data().audience || [];
        if (audience.includes(targetUid)) {
          postsBatch.update(postDoc.ref, { audience: audience.filter(id => id !== targetUid) });
          hasPostMatches = true;
        }
      });
      cursor = page.docs[page.docs.length - 1];
      if (page.docs.length < 100) break;
    }
    if (hasPostMatches) {
      await postsBatch.commit();
    }
  } catch (err) {
    console.error("Failed to revoke a user's access to past posts:", err);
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
  // Audit round 20 (App Store 5.1.2(i)): AI features need explicit consent;
  // a generation attempted without it is parked here until the user decides.
  const [showAiConsentModal, setShowAiConsentModal] = useState<boolean>(false);
  const aiConsentRef = useRef<boolean>(false);
  const pendingAiGenerationRef = useRef<(() => void) | null>(null);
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
  // Decision after audit round 16: email/password accounts whose address
  // Firebase Auth doesn't mark verified (legacy accounts, or a failed
  // confirm call right after registration) can verify from inside the app.
  const [showVerifyExistingEmail, setShowVerifyExistingEmail] = useState(false);
  const [emailVerifiedTick, setEmailVerifiedTick] = useState(0);
  // MEDIUM fix (security/perf audit round 15): handleLoginMock had no guard
  // against a double submit -- the submit button had no disabled state at
  // all, so a double tap (or Enter-key repeat) while the first
  // signInWithEmailAndPassword call was still in flight could fire two
  // concurrent sign-in attempts.
  const [isLoggingIn, setIsLoggingIn] = useState<boolean>(false);
  const [selectedProfileName, setSelectedProfileName] = useState<string | null>(null);
  const handleViewUserProfile = useCallback((name: string) => setSelectedProfileName(name), []);

  // User custom preferences and stats
  const [user, setUser] = useState<UserPreferences | null>(null);
  const isInitialFriendsLoaded = useRef(false);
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
  // audit finding #37: was useState -- these cursors are never rendered
  // anywhere (only read/written inside fetchFeedPage below), so keeping
  // them as state bought nothing but two costs: an extra re-render on every
  // page load, and fetchFeedPage's own useCallback depending on this value,
  // which it ALSO updates every time it runs -- giving fetchFeedPage a new
  // reference on every single call, cascading through every useCallback
  // that lists fetchFeedPage as a dependency (handleLoadMoreFeed,
  // handleRefreshCommunity) and defeating their memoization too. A ref reads
  // the latest cursors without needing to be a dependency at all.
  const feedCursorsRef = useRef<{ public: any | null; own: any | null; audience: any | null }>({ public: null, own: null, audience: null });
  // Security/perf audit (2026-09-18, round 13): guards handleReactToPost
  // against overlapping calls for the same post from a rapid repeated tap --
  // see that callback's own comment.
  const pendingReactionPostIdsRef = useRef<Set<string>>(new Set());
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
  // Users this account has blocked (App Store release readiness review) --
  // deliberately not localStorage-cached like the friend lists above: a
  // stale block list surviving in cache after an unblock elsewhere would
  // keep hiding someone's content for no reason, and unlike friend
  // requests there's no offline-first UX reason to show a stale list
  // before the live listener catches up.
  const [blockedUserIds, setBlockedUserIds] = useState<string[]>([]);
  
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
  // Security/perf audit (2026-09-18, round 12): nothing in this app
  // previously checked connectivity at all -- an httpsCallable
  // (completeChallenge, completeHabitAction, etc.) fired while offline just
  // hung on the SDK's own ~70s default timeout with no feedback beyond a
  // spinner, before finally showing a generic error.
  //
  // audit (round 13): this used to be local state declared right here, with
  // its own online/offline listener effect further down -- every other
  // component that fires its own network-dependent httpsCallable (duel
  // actions, focus sessions, onboarding, rest day activation) had no way to
  // read it, so those calls kept hanging with no fast-fail message. Moved to
  // a shared hook (src/hooks/useOnlineStatus.ts) that any component can call
  // independently; see its own comment for why navigator.onLine is a
  // best-effort, not authoritative, signal.
  const isOnline = useOnlineStatus();
  // Tracked (synced from Firestore/RevenueCat, persisted to localStorage) but
  // not currently read anywhere -- kept for a future "member since" display
  // rather than removed, since the write side already does the real work.
  const [_subscriptionStartDate, setSubscriptionStartDate] = useState<string | null>(() => {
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

  // audit (post-merge review, finding #10): only onAuthStateChanged checked
  // userData.isBanned before hydrating a session -- the other 4 login paths
  // (Google, Apple, mock dev login, email/password) didn't, so a banned
  // account signing in through any of those got a real, if brief, window
  // where the app was fully live (able to fire Firestore writes via
  // checkDailyChallengeAndGenerateIfNeeded etc.) before the separate "own
  // user" onSnapshot listener (which also checks isBanned) caught up and
  // signed them back out moments later. This is the same H4 gap class --
  // one piece of session-establishment logic left outside that
  // consolidation. A single shared check now guards all 5 paths at once, so
  // a future 6th login path can't silently miss it either.
  const rejectIfBanned = useCallback(async (userData: Record<string, any>): Promise<boolean> => {
    if (userData?.isBanned === true) {
      await signOut(auth);
      setUser(null);
      setIsRegistered(false);
      triggerAlert("Twoje konto zostało zablokowane za złamanie regulaminu aplikacji.");
      return true;
    }
    return false;
  }, [triggerAlert]);

  const [googleAuthErrorDetail, setGoogleAuthErrorDetail] = useState<string | null>(null);
  const [showGoogleMockSelection, setShowGoogleMockSelection] = useState<boolean>(false);

  // Dynamic Capacitor StatusBar setup for immersive mobile notch support
  useEffect(() => {
    if (isNativeApp()) {
      import("@capacitor/status-bar")
        .then(({ StatusBar, Style }) => {
          StatusBar.setOverlaysWebView({ overlay: true }).catch(err => {
            console.log("Could not overlay status bar", err);
          });
          // The UI is always the light cream palette (src/index.css): without
          // an explicit style the status bar follows the system theme, and in
          // dark mode its white text was invisible on the cream background.
          StatusBar.setStyle({ style: Style.Light }).catch(err => {
            console.log("Could not set status bar style", err);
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

  // audit H5 (comment corrected in a post-merge review, finding #20): this
  // originally covered Escape for all 6 App.tsx-level modals below, none of
  // which had their own Escape handling yet. Since then, a separate H5 pass
  // added a shared Modal.tsx wrapper (focus trap + Escape, capture-phase,
  // with stopImmediatePropagation) that ForgotPasswordModal and
  // NotificationConsentModal now render through -- Modal's capture-phase
  // document listener always intercepts Escape before it can reach this
  // window-level bubble-phase listener, so the showForgotPassword/
  // showNotificationConsent branches that used to live here are now
  // provably unreachable (removed below) rather than just redundant. The
  // other 4 modals (notifications drawer, share-reflection dialog, the
  // dev-only Google mock picker, the full-screen login replacement) are
  // still plain markup with no Modal.tsx of their own, so this remains the
  // only thing that closes them on Escape.
  useEffect(() => {
    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showNotificationsModal) { setShowNotificationsModal(false); return; }
      if (showShareReflectionModal) { setShowShareReflectionModal(false); return; }
      if (showGoogleMockSelection) { setShowGoogleMockSelection(false); return; }
      if (showLogin) { setShowLogin(false); return; }
    };
    window.addEventListener("keydown", handleEscapeKey);
    return () => window.removeEventListener("keydown", handleEscapeKey);
  }, [showNotificationsModal, showShareReflectionModal, showGoogleMockSelection, showLogin]);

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

        try {
          const userDoc = await getDoc(doc(db, "users", userId));
          if (userDoc.exists()) {
            const userData = userDoc.data();
            if (await rejectIfBanned(userData)) return;

            // Security/perf audit (2026-09-18): trialStartDate now lives on
            // the Firestore doc (set once, at account creation, permanently
            // immutable -- see firestore.rules) instead of purely in
            // per-device localStorage. Firestore is the source of truth
            // whenever it's present; the localStorage fallback only serves
            // accounts created BEFORE this field existed (which never had
            // it written), so their already-in-progress trial isn't cut
            // short by this change.
            let tStart: string;
            if (typeof userData.trialStartDate === "string") {
              tStart = userData.trialStartDate;
            } else {
              const legacyStart = localStorage.getItem(`trial_start_${userId}`);
              tStart = legacyStart || new Date().toISOString();
              localStorage.setItem(`trial_start_${userId}`, tStart);
            }
            setTrialStartDate(tStart);

            // Check RevenueCat subscription status silently on auth load
            const loginRes = await revenueCatService.logIn(userId);
            // Security/perf audit (2026-09-18): loginRes.checked distinguishes
            // "RevenueCat confirmed no active entitlement" from "couldn't be
            // verified at all" (offline, network error, timeout -- see
            // revenueCatService.logIn's own comment). This used to treat
            // both the same way and unconditionally trust
            // hasActiveEntitlement -- a premium user opening the app offline
            // (e.g. in a plane) briefly got downgraded to "free" locally
            // (and had that written to localStorage), even though the
            // Firestore doc just fetched above already has the correct,
            // cached premiumPlan. When RevenueCat couldn't be checked, keep
            // whatever Firestore already says instead of overwriting it.
            const rcProActive = loginRes.checked ? loginRes.hasActiveEntitlement : userData.premiumPlan === "premium";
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

            // audit finding #19: this used to also updateDoc() these resets
            // straight to Firestore, but monthlyXp/lastXpUpdateMonth/weeklyXp/
            // lastXpUpdateWeek aren't in the owner-writable hasOnly() list on
            // /users/{userId} (they're Admin-SDK-only, rolled over server-side
            // by completeChallenge/processWeeklyLeagues) -- every such write
            // was silently rejected as permission-denied and just logged.
            // These locals still exist to hydrate this session's in-memory
            // stats with the correct post-rollover value without waiting for
            // a server round trip.
            const currentMonthStr = getWarsawMonthKey();
            let userMonthlyXp = userData.monthlyXp || 0;
            let userLastMonth = userData.lastXpUpdateMonth || "";

            if (userLastMonth !== currentMonthStr) {
              userMonthlyXp = 0;
              userLastMonth = currentMonthStr;
            }

            const currentWeekStr = getWeekKey();
            let userWeeklyXp = userData.weeklyXp || 0;
            let userLastWeek = userData.lastXpUpdateWeek || "";

            if (userLastWeek !== currentWeekStr) {
              userWeeklyXp = 0;
              userLastWeek = currentWeekStr;
            }

            const piiData = await fetchPrivatePii(userId);
            // audit H4/H1: single shared mapping (src/domain/session.ts) instead
            // of a hand-copied object literal per login path -- see that file's
            // comment for why this specific duplication was a real, shipped bug.
            const { loggedUser, stats: hydratedStats } = buildSessionFromUserData({
              userData,
              piiData,
              name: userData.name || firebaseUser.displayName || "Użytkownik",
              nickname: userData.nickname || "",
              email: firebaseUser.email || "",
              avatarUrl: userData.avatarUrl || "",
              createdAtFallback: "",
              monthlyXp: userMonthlyXp,
              lastXpUpdateMonth: userLastMonth,
              weeklyXp: userWeeklyXp,
              lastXpUpdateWeek: userLastWeek,
              defaultBadges: DEFAULT_BADGES
            });
            setUser(loggedUser);
            if (userData.friends && Array.isArray(userData.friends)) {
              setFriendsList(userData.friends);
            }
            isInitialFriendsLoaded.current = true;
            setStats(hydratedStats);

            // Re-derived from rcProActive (already reconciled with Firestore
            // above when RevenueCat couldn't be checked) -- despite the
            // variable names below, this is NOT a second independent read of
            // userData.premiumPlan/paymentPlan, just the same resolved value
            // applied to the rest of this session's local state.
            const firestorePaymentPlan = rcProActive ? "lifetime" : "none";
            const firestorePremiumPlan = rcProActive ? "premium" : "free";
            const firestoreSubStart = userData.subscriptionStartDate || null;
            const firestoreSubCancelled = userData.subscriptionCancelled || false;
            const firestoreSubEnd = userData.subscriptionEndDate || null;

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
            await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn, !!userData.isRestDayActive, userData.restDayDate || "");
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
    // checkDailyChallengeAndGenerateIfNeeded isn't memoized, but it takes
    // every piece of state it needs as parameters and only touches stable
    // setters + auth.currentUser internally -- it has no outer-scope
    // closure to go stale, so the mount-time reference this effect
    // captures behaves identically to a fresh one on every call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggerAlert]);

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
      // Security/perf audit (2026-09-18): this used to ALSO write
      // isRestDayActive:false straight back to Firestore here, as a side
      // effect of this listener firing for ANY reason (not just an actual
      // day transition -- e.g. a duel XP payout landing while a stale rest
      // day sat unexpired). That nontransactional updateDoc could arrive
      // AFTER a fresh, legitimate activateRestDay() call and blindly stomp
      // it back to false -- the user's availableRestDays had already been
      // decremented by that call's own transaction, so the rest day they
      // just spent a limited resource on was silently voided with nothing
      // to show for it. activateRestDay.ts now recognizes and self-heals a
      // stale isRestDayActive on its own (see that function's own comment),
      // so this only needs to resolve the value for LOCAL display -- it
      // never writes anything back.
      const resolvedIsRestDayActive = dbIsActive && (!dbRestDayDate || dbRestDayDate === todayStr);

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
      // Audit round 17: this listener fires on EVERY change to the user doc
      // (a completed challenge, XP, a duel payout...) and used to write the
      // raw Firestore premiumPlan -- "free" for a trial user, since only the
      // webhook writes that field -- silently ending the trial in the UI
      // after the first profile update. Paid plan, or an active trial the
      // server also honours, keeps "premium".
      const hasPaidPlan = typeof d.paymentPlan === "string" && d.paymentPlan !== "none";
      const trialOn = hasVerifiedEmailOrSocial() && trialDaysLeftFrom(typeof d.trialStartDate === "string" ? d.trialStartDate : null) > 0;
      setPremiumPlan(d.premiumPlan === "premium" || hasPaidPlan || trialOn ? "premium" : "free");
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
    // cannot show "all registered users" any more, and worse, it's an
    // ARBITRARY 50-doc sample in whatever order Firestore happens to
    // return them -- not sorted by anything, not scoped to friends. The
    // real fix (audit I1) is to replace this whole-collection listener
    // with targeted queries (search-by-nickname, friends-by-id) instead of
    // syncing everyone; still not done for most consumers of
    // registeredUsers below (Community.tsx's commenter/author/friend-
    // suggestion lookups, Dashboard's incoming-friend-request display,
    // handleSendFriendRequest/handleRemoveFriend's nickname search,
    // fetchFeedPage's audience resolution -- all still read from this
    // array and inherit its imprecision).
    //
    // One consumer IS fixed now (independent review, 2026-09-07, extended
    // task #173): Leaderboard.tsx no longer sorts this arbitrary sample and
    // calls it a ranking for ANY of its tabs. Global (all-time) and monthly
    // each run their own real top-50 query (orderBy level/xp or monthlyXp
    // desc), friends runs a direct nicknameLowercase lookup of the caller's
    // actual friend list, and its "your rank" header always reads the
    // caller's own doc directly instead of hoping they happened to land in
    // this sample. This array is still read there, but only as a live-
    // avatar enrichment fallback, not as a ranking source.
    const usersQuery = query(collection(db, "users"), limit(50));
    const unsubscribeUsers = onSnapshot(usersQuery, (snapshot) => {
      // audit (independent review, 5th audit round): interests/goals/
      // completedCount/badges were never copied into this array, even
      // though UserProfileModal.tsx's getUserProfileData reads exactly
      // these fields off `dbUser` for any profile that isn't the viewer's
      // own -- becoming friends with someone correctly UNLOCKED the view
      // (this round's canViewPrivateData fix), but the "unlocked" data was
      // always empty/zero regardless of friendship, since it was never
      // actually fetched here in the first place.
      const loadedUsers: { id: string; name: string; nickname: string; level: number; xp: number; streak: number; category: string; friends?: string[]; avatarUrl?: string; isBanned?: boolean; monthlyXp?: number; lastXpUpdateMonth?: string; premiumPlan?: string; isPremium?: boolean; interests?: string[]; goals?: string[]; completedCount?: number; badges?: unknown[] }[] = [];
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
            isPremium: d.premiumPlan === "premium",
            interests: d.interests || [],
            goals: d.goals || [],
            completedCount: d.completedCount || 0,
            badges: d.badges || []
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
    // fetchFeedPage/triggerAlert/stats.* below are read inside this same
    // effect but are exactly the audit F7 tradeoff above: fetchFeedPage
    // depends on `user` itself (would reintroduce the churn this fix
    // removed), and stats.isRestDayActive/restDayDate are only a fallback
    // for an undefined Firestore field, not a value this effect needs to
    // stay current on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isRegistered, user?.nickname]);

  // Live sync of the current user's own outgoing blocks (App Store release
  // readiness review) -- feeds blockedUserIds, used to filter the
  // community feed/comments and to stop a blocked account's incoming
  // friend requests/duel invites from reaching this one. Deliberately a
  // separate, minimal listener rather than folded into the friend-requests
  // effect above: it has nothing to do with friendship state, and
  // firestore.rules scopes blocked_users' `list` rule to
  // blockerId == auth.uid only, matching this single query shape.
  useEffect(() => {
    if (!auth.currentUser) return;
    const unsubscribe = subscribeToBlockedUserIds(auth.currentUser.uid, setBlockedUserIds);
    return () => unsubscribe();
  }, [isRegistered]);

  // Listen to user goals & reflections
  useEffect(() => {
    if (!auth.currentUser) return;
    const userId = auth.currentUser.uid;

    // limit(500) matches firestore.rules' new request.query.limit cap on
    // this collection's `list` rule (independent review, 2026-09-07).
    const goalsQuery = query(collection(db, "goals"), where("userId", "==", userId), limit(500));
    const unsubscribeGoals = onSnapshot(goalsQuery, (snapshot) => {
      const loadedGoals: SmartGoal[] = [];
      snapshot.forEach((doc) => {
        loadedGoals.push({ id: doc.id, ...doc.data() } as SmartGoal);
      });
      setGoals(loadedGoals);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "goals");
    });

    const reflectionsQuery = query(collection(db, "reflections"), where("userId", "==", userId), limit(500));
    const unsubscribeReflections = onSnapshot(reflectionsQuery, (snapshot) => {
      const loadedReflections: DailyReflection[] = [];
      snapshot.forEach((doc) => {
        loadedReflections.push({ id: doc.id, ...doc.data() } as DailyReflection);
      });
      setReflections(loadedReflections);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, "reflections");
    });

    // Custom-habits feature: habits are now entirely user-authored (via
    // createHabit, see handleAddHabit below) -- this used to auto-seed 4
    // fixed default habits on an empty collection (removed entirely, along
    // with the id-field/hasOnly() bug that made every seed attempt fail
    // silently). An empty snapshot now just means the user hasn't created
    // any habits yet; Dashboard.tsx's empty state prompts them to add one.
    const habitsQuery = query(collection(db, "habits"), where("userId", "==", userId), limit(500));
    const unsubscribeHabits = onSnapshot(habitsQuery, (snapshot) => {
      const loadedHabits: Habit[] = [];
      snapshot.forEach((doc) => {
        loadedHabits.push({ id: doc.id, ...doc.data() } as Habit);
      });
      setHabits(loadedHabits);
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
          title: typeof d.title === "string" ? d.title : undefined,
          content: typeof d.content === "string" ? d.content : undefined,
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
  }, [triggerAlert]);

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
        checkDailyChallengeAndGenerateIfNeeded(parsedUser, parsedStats.streak, parsedStats.completedCount, parsedChallenge, parsedDrawn, !!parsedStats.isRestDayActive, parsedStats.restDayDate || "");
      }
    }

    // checkDailyChallengeAndGenerateIfNeeded takes its state as parameters
    // and has no outer closure to go stale -- see the identical note on the
    // onAuthStateChanged effect above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
  const getTrialDaysLeft = () => trialDaysLeftFrom(trialStartDate);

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
  }, [paymentPlan, subscriptionCancelled, subscriptionEndDate, triggerAlert]);

  // Sync premiumPlan state to active trial start date + actual paid sub
  useEffect(() => {
    if (!isRegistered) return;
    // Audit round 17: the RevenueCat webhook stores the store PRODUCT ID in
    // paymentPlan (e.g. "impuls_pro_monthly"), never the literal "monthly",
    // so a paying user fell through to the trial branch and was flipped to
    // "free" locally once their 3 trial days had passed. Any non-"none"
    // paymentPlan is a paid plan (same definition as isPro).
    if (paymentPlan !== "none") {
      setPremiumPlan("premium");
    } else {
      const daysLeft = hasVerifiedEmailOrSocial() ? getTrialDaysLeft() : 0;
      if (daysLeft > 0) {
        setPremiumPlan("premium");
      } else {
        setPremiumPlan("free");
      }
    }
    // getTrialDaysLeft isn't memoized, but its only external input is
    // trialStartDate (already listed below) -- each render's closure reads
    // the same trialStartDate this effect already re-runs on, so adding the
    // function itself would only make this fire on every render (its
    // reference changes every time) without changing what it computes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trialStartDate, paymentPlan, isRegistered, emailVerifiedTick]);

  // Unified automatic badge monitoring and rewarding hook. The unlock-rule
  // evaluation and XP/level math themselves are pure functions in
  // src/domain/{badges,xp}.ts (audit H1) -- this effect just supplies the
  // current snapshot and owns the side effects (state, Firestore, alerts).
  useEffect(() => {
    if (!isRegistered || !user) return;

    const currentBadges = stats.badges || DEFAULT_BADGES;

    const { finalBadges, newlyUnlockedTitles, extraXpEarned, badgeSetChanged } = checkBadgeUnlocks({
      currentBadges,
      defaultBadges: DEFAULT_BADGES,
      // Narrowed field-by-field (not a bare `stats` reference) so this
      // effect's dependency array below can keep listing the individual
      // fields it actually cares about, same as before this extraction
      // (audit H2) -- a bare `stats` here would make eslint's
      // exhaustive-deps ask for the whole object, re-running this effect
      // on every stats field change instead of just these four.
      stats: { streak: stats.streak, completedCount: stats.completedCount, level: stats.level, xp: stats.xp },
      history,
      feedPosts,
      currentUserId: auth.currentUser?.uid,
      userCreatedAt: user?.created_at,
      userName: user?.name
    });

    if (newlyUnlockedTitles.length > 0 || badgeSetChanged) {
      const { xp: totalXp, level: newLevel, leveledUp } = applyMainXp(stats.xp, stats.level, extraXpEarned);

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

      // audit (post-merge review, finding #3): this used to write
      // {xp, level, badges} straight to Firestore via updateDoc --
      // firestore.rules only type-checked xp/level, with no upper bound, so
      // any signed-in user could set them to anything directly. XP for a
      // badge unlock is now computed and bounded server-side in
      // awardBadgeUnlocks (fixed per-badge amounts from its own catalog,
      // never whatever this client-side extraXpEarned/finalBadges computed
      // -- this call's `badges` list is still trusted for which ids/
      // timestamps to store, just not for how much XP that's worth).
      if (auth.currentUser) {
        // Security/perf audit (2026-09-18, round 13): deliberately NOT given
        // CALLABLE_TIMEOUT_MS like every other call site -- this function's
        // own onCall config raises timeoutSeconds to 120s for its worst-case
        // history/posts scan (see awardBadgeUnlocks.ts), so a shorter client
        // timeout would abort a call that's still genuinely working
        // server-side. The SDK's 70s default is the closest safe
        // approximation available without risking that regression.
        const callAwardBadgeUnlocks = httpsCallable(functions, "awardBadgeUnlocks");
        callAwardBadgeUnlocks({ badges: finalBadges })
          .then((response) => {
            const result = response.data as {
              xp: number; level: number; monthlyXp?: number; lastXpUpdateMonth?: string;
              weeklyXp?: number; lastXpUpdateWeek?: string; badges: Badge[];
            };
            setStats(prev => ({
              ...prev,
              xp: result.xp,
              level: result.level,
              monthlyXp: result.monthlyXp ?? prev.monthlyXp,
              lastXpUpdateMonth: result.lastXpUpdateMonth ?? prev.lastXpUpdateMonth,
              weeklyXp: result.weeklyXp ?? prev.weeklyXp,
              lastXpUpdateWeek: result.lastXpUpdateWeek ?? prev.lastXpUpdateWeek,
              badges: result.badges
            }));
            // audit (independent review, 2026-09-07): only stats.weeklyXp
            // was updated here -- handleAwardXp's own optimistic weekly-XP
            // computation prefers user?.weeklyXp/lastXpUpdateWeek over
            // stats' copy (see its isSameWeek/currentWeeklyXp logic below),
            // so a badge unlock's weekly XP change was invisible to the
            // very next XP award until a full reload resynced `user` from
            // Firestore, briefly showing a wrong (too low) weekly total.
            if (result.weeklyXp !== undefined) {
              setUser(prev => prev ? {
                ...prev,
                weeklyXp: result.weeklyXp!,
                lastXpUpdateWeek: result.lastXpUpdateWeek ?? prev.lastXpUpdateWeek
              } : null);
            }
          })
          .catch(err => {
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
    // stats.badges and triggerAlert are the same tradeoff: this effect is
    // what WRITES stats.badges (via setStats above), so depending on it too
    // would re-run the whole unlock check every time it just finished
    // running; triggerAlert is stable but adding it alongside a still-
    // intentionally-excluded `user`/`stats.badges` would only be partial.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    isRegistered,
    user?.nickname,
    user?.name,
    user?.created_at,
    stats.completedCount,
    stats.streak,
    stats.xp,
    stats.level,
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
    // HIGH fix (security/perf audit round 15): the success toast used to
    // sit AFTER the try/catch, so it fired unconditionally regardless of
    // whether updateDoc actually succeeded -- a failed sync (permission-
    // denied after an offline queue replay, a network drop) told the user
    // "successfully updated" anyway, with no rollback of the already-
    // applied local state/localStorage, and the change silently reverted
    // on the next full reload from Firestore.
    const previousUser = user;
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
        triggerAlert("Pomyślnie zaktualizowano zdjęcie profilowe! 📸");
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${auth.currentUser.uid}`);
        setUser(previousUser);
        localStorage.setItem("dc_user", JSON.stringify(previousUser));
        localStorage.setItem("dc_onboarded_user_v2", JSON.stringify(previousUser));
        triggerAlert(describeWriteFailure(err, "❌ Nie udało się zaktualizować zdjęcia profilowego. Spróbuj ponownie."));
      }
    } else {
      triggerAlert("Pomyślnie zaktualizowano zdjęcie profilowe! 📸");
    }
  }, [user, triggerAlert]);

  // Handle challenge difficulty updates during runtime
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

  // audit runda 10 (LOW): fetchFeed() and the /api/feed endpoint it called
  // were removed here -- the endpoint was confirmed dead server-side
  // (audit D12: nothing ever wrote to its backing array, so it always
  // returned `[]`) and this call site's `if (auth.currentUser) return`
  // guard was unreliable anyway (auth.currentUser is often still null this
  // early during Firebase Auth's async session rehydration on app start,
  // for an already-logged-in returning user). Its only effect was a
  // possible `setFeedPosts([])` racing against fetchFeedPage's real
  // Firestore-backed feed load -- removing it changes nothing observable.

  // audit (post-merge review, finding #17): this used to sit ~1500 lines
  // below handleRefreshCommunity, so that handler couldn't safely be
  // wrapped in useCallback and list fetchFeedPage as a dependency --
  // referencing a later-declared const function from an earlier hook's
  // dependency array throws "used before initialization" (temporal dead
  // zone) at render time. Moved above handleRefreshCommunity instead of
  // leaving it unmemoized.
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
      const cursors = isFirstPage ? { public: null, own: null, audience: null } : feedCursorsRef.current;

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
      feedCursorsRef.current = nextCursors;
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
        // audit (independent review, 2026-09-07): keyed on the signed-in
        // uid, not a nickname string -- see the matching fix in
        // functions/src/awardReactionXp.ts for why nickname-keyed reactions
        // let a user re-earn XP by changing their nickname, or collide with
        // another user who also has no nickname set.
        const reactionsMap = d.reactions || {};
        const likedByCurrentUser = !!auth.currentUser && Object.values(reactionsMap).some((arr: any) =>
          Array.isArray(arr) && arr.includes(auth.currentUser!.uid)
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
  }, [user]);

  const handleLoadMoreFeed = useCallback(() => fetchFeedPage(false), [fetchFeedPage]);

  const handleRefreshCommunity = useCallback(async (isManual: boolean = false) => {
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
      // audit (independent review, 5th audit round): same gap as the
      // onSnapshot listener above -- interests/goals/completedCount/badges
      // were never copied into this array either.
      const loadedUsers: { id: string; name: string; nickname: string; level: number; xp: number; streak: number; category: string; friends?: string[]; avatarUrl?: string; isBanned?: boolean; monthlyXp?: number; lastXpUpdateMonth?: string; premiumPlan?: string; isPremium?: boolean; interests?: string[]; goals?: string[]; completedCount?: number; badges?: unknown[] }[] = [];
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
            isPremium: d.premiumPlan === "premium",
            interests: d.interests || [],
            goals: d.goals || [],
            completedCount: d.completedCount || 0,
            badges: d.badges || []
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
  }, [fetchFeedPage, triggerAlert]);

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

    // customUser carries the freshly hydrated consent on the login path,
    // before the effect syncing aiConsentRef from `user` has run.
    if (customUser.aiConsent === true) aiConsentRef.current = true;
    if (auth.currentUser && !aiConsentRef.current) {
      pendingAiGenerationRef.current = () => {
        generateNewChallengeRef.current?.(customUser, currentStreak, completedNum, currentDrawnList, forceIsGolden, forceXpMultiplier);
      };
      setShowAiConsentModal(true);
      return;
    }

    setGeneratingChallenge(true);
    try {
      const historyTitles = history.map(h => h.title);
      const interestsToUse = customUser.interests || [];
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null;

      // Security/perf audit (2026-09-18, round 13): computed before the
      // request now (used to be computed from the response afterward) so it
      // can be sent along and persisted by the server in the SAME
      // transaction that records this draw -- see server.ts's own comment
      // on why the write moved there. Purely cosmetic either way (never
      // trusted for XP -- completeChallenge.ts re-derives Golden Day itself).
      let finalIsGolden = isGoldenDay;
      let finalXpMultiplier = xpMultiplier;
      if (forceIsGolden !== undefined) {
        finalIsGolden = forceIsGolden;
      }
      if (forceXpMultiplier !== undefined) {
        finalXpMultiplier = forceXpMultiplier;
      }

      // Security/perf audit (2026-09-18): fetch() had no timeout at all --
      // a hung /api/challenge/generate request (server.ts now bounds its
      // own Gemini call to 20s, but that budget only starts once the
      // request actually reaches an instance) left "generatingChallenge"
      // spinning forever with no way out but a manual app reload. 25s gives
      // the server's own 20s Gemini timeout room to fire and respond first;
      // this only needs to catch the case where that never happens (a
      // request that never reaches a healthy instance at all).
      const abortController = new AbortController();
      const abortTimer = setTimeout(() => abortController.abort(), 25_000);
      let res: Response;
      try {
        res = await fetch(getApiUrl("/api/challenge/generate"), {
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
            reflections: reflections.map(r => ({ content: r.content, challengeTitle: r.challengeTitle })),
            isGolden: finalIsGolden,
            xpMultiplier: finalXpMultiplier
          }),
          signal: abortController.signal,
        });
      } finally {
        clearTimeout(abortTimer);
      }

      const data = await res.json();
      if (res.status === 403 && data?.code === "AI_CONSENT_REQUIRED") {
        // The server is the source of truth (e.g. consent withdrawn on
        // another device) -- ask again instead of showing a generic error.
        aiConsentRef.current = false;
        pendingAiGenerationRef.current = () => {
          generateNewChallengeRef.current?.(customUser, currentStreak, completedNum, currentDrawnList, forceIsGolden, forceXpMultiplier);
        };
        setShowAiConsentModal(true);
        return;
      }
      if (res.ok && data && data.title) {
        // Security/perf audit (2026-09-18, round 13): the server now writes
        // currentChallenge/drawnChallengesThisDay itself, atomically with
        // its "3 draws/day" check (see server.ts's own comment) -- a
        // separate client-side updateDoc used to happen here, well after
        // that check, which is exactly the TOCTOU window that made the
        // limit bypassable. `data` already carries the same createdAt/
        // isGolden/xpMultiplier this call sent and the server persisted, so
        // local state only needs to mirror the response, never write to
        // Firestore itself.
        const enriched: Challenge = enrichChallengeWithRPG(data)!;

        const updatedDrawnList = [...currentDrawnList, enriched];
        setDrawnChallengesThisDay(updatedDrawnList);
        setCurrentChallenge(enriched);
      } else {
        // Wyzwania generuje wyłącznie AI (Gemini) -- serwer nie ma już
        // lokalnej bazy zastępczej, więc brak internetu/AI musi być
        // czytelnym błędem, a nie cichym brakiem reakcji.
        console.error("Challenge generation failed:", data?.error || "Unknown error");
        triggerAlert(data?.error || "Nie udało się wygenerować wyzwania. Sprawdź połączenie z internetem.");
      }
    } catch (err) {
      console.error("Challenge generation failed:", err);
      triggerAlert("Wystąpił problem sieciowy. Sprawdź połączenie z internetem i spróbuj ponownie.");
    } finally {
      setGeneratingChallenge(false);
    }
  }, [drawnChallengesThisDay, triggerAlert, history, reflections, isGoldenDay, xpMultiplier]);
  const generateNewChallengeRef = useRef<typeof generateNewChallenge | null>(null);
  generateNewChallengeRef.current = generateNewChallenge;

  useEffect(() => {
    aiConsentRef.current = user?.aiConsent === true;
  }, [user?.aiConsent]);

  // Persists (or withdraws) consent in the owner-only private/pii doc --
  // server.ts's requireAiConsent reads the same field.
  const handleSetAiConsent = useCallback(async (granted: boolean): Promise<boolean> => {
    const uid = auth.currentUser?.uid;
    if (!uid) return false;
    try {
      await setDoc(doc(db, "users", uid, "private", "pii"), {
        aiConsent: granted,
        aiConsentAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch (err) {
      console.error("Failed to save AI consent:", err);
      triggerAlert("Nie udało się zapisać wyboru. Sprawdź połączenie i spróbuj ponownie.");
      return false;
    }
    aiConsentRef.current = granted;
    setUser(prev => {
      if (!prev) return prev;
      const updated = { ...prev, aiConsent: granted };
      try { localStorage.setItem("dc_user", JSON.stringify(updated)); } catch { /* storage unavailable */ }
      return updated;
    });
    return true;
  }, [triggerAlert]);

  const handleAcceptAiConsent = useCallback(async () => {
    const saved = await handleSetAiConsent(true);
    if (!saved) return;
    setShowAiConsentModal(false);
    const pending = pendingAiGenerationRef.current;
    pendingAiGenerationRef.current = null;
    pending?.();
  }, [handleSetAiConsent]);

  const handleDeclineAiConsent = useCallback(() => {
    pendingAiGenerationRef.current = null;
    setShowAiConsentModal(false);
    triggerAlert("Funkcje AI pozostają wyłączone. Możesz je włączyć w Profil → Ustawienia.");
  }, [triggerAlert]);

  const handleRequestAiConsent = useCallback((onGranted?: () => void) => {
    pendingAiGenerationRef.current = onGranted ?? null;
    setShowAiConsentModal(true);
  }, []);

  // audit (post-merge review, finding #17): this used to sit before
  // generateNewChallenge's definition, so it couldn't safely be wrapped in
  // useCallback and list generateNewChallenge as a dependency -- referencing
  // a later-declared const function from an earlier hook's dependency array
  // throws "used before initialization" (temporal dead zone) at render time.
  // Moved below generateNewChallenge instead of leaving it unmemoized.
  const handleUpdateDifficulty = useCallback(async (difficulty: "beginner" | "intermediate" | "advanced" | "expert") => {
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
  }, [user, currentChallenge, stats.streak, stats.completedCount, generateNewChallenge, triggerAlert]);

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
    existingDrawn: Challenge[] = [],
    // audit finding #20: required, not read from the `stats` closure below --
    // every call site already has a fresher source for these two (the
    // just-fetched Firestore doc, or localStorage-restored stats), and this
    // function itself is called from effects with deps=[]/[triggerAlert]
    // that can be holding a stale `stats` snapshot from the very first render.
    restDayActiveVal: boolean,
    restDayDateVal: string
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
      // The entry condition itself uses restDayActiveVal/restDayDateVal
      // (audit finding #20), not stats.isRestDayActive/stats.restDayDate --
      // those two are exactly the same closure `stats` risk, just one level up.
      if (restDayActiveVal && restDayDateVal && restDayDateVal !== todayDate) {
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
  // registeredUsers. Used to compute a post's `audience` field (audit C10).
  const resolveFriendUserIds = useCallback((): string[] => {
    return registeredUsers
      .filter(u => u.id && u.id !== auth.currentUser?.uid && (
        friendsList.some(f => f.toLowerCase().trim() === u.name?.toLowerCase().trim() || f.toLowerCase().trim() === u.nickname?.toLowerCase().trim())
      ))
      .map(u => u.id) as string[];
  }, [registeredUsers, friendsList]);

  // audit (post-merge review, finding #13): fanOutPostToTimelines used to
  // live here, batch-writing a copy of every new post into the author's own
  // and every friend's users/{uid}/timeline subcollection. Confirmed dead
  // code -- fetchFeedPage (below) builds the whole feed from three direct
  // queries against the top-level posts collection (visibility==public,
  // authorId==me, audience array-contains me) and nothing anywhere in this
  // codebase ever reads a users/{uid}/timeline document. It was pure wasted
  // writes (up to N+1 docs per post, N = friend count) for a subcollection
  // nothing displays, plus firestore.rules had to leave that subcollection's
  // create rule permissive enough for any signed-in author to write into a
  // friend's timeline (harmless only because nothing reads it). Removed
  // entirely, along with its three call sites.

  // Complete challenge callback
  const handleCompleteChallenge = useCallback(async (
    mediaUrl: string,
    mediaType: "image" | "video",
    visibility: "private" | "friends" | "public" = "public"
  ) => {
    if (!currentChallenge || currentChallenge.completed) return false;
    if (!auth.currentUser) {
      triggerAlert("Musisz być zalogowany, aby ukończyć wyzwanie.");
      return false;
    }
    // Security/perf audit (2026-09-18): fail fast instead of letting the
    // proof-upload modal's spinner spin for ~70s before the SDK's own
    // timeout finally surfaces a generic error -- see isOnline's comment.
    if (!isOnline) {
      triggerAlert("Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.");
      return false;
    }

    try {
      const callCompleteChallenge = httpsCallable(functions, "completeChallenge", { timeout: CALLABLE_TIMEOUT_MS });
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

      // Mark the challenge complete only now, after the server has actually
      // confirmed it (independent audit round 8): this used to happen
      // optimistically before the network call, which made Dashboard.tsx's
      // `currentChallenge` effect (false -> true transition) fire the full
      // celebration screen (confetti + "Gratulacje!" modal) immediately,
      // before the server had any say. On a real rejection (daily
      // completion cap, a stale/already-completed challenge, a network
      // error) the celebration was already on screen, on top of the still-
      // open proof modal, telling the user they'd earned XP/streak they
      // had not -- with nothing to correct it once the catch block below
      // silently reverted `currentChallenge` underneath it. The proof
      // modal's own `isPublishing` state already covers the in-flight UI
      // (a spinner + "Zapisywanie..."), so nothing needs to change
      // optimistically before this point.
      const completedChallenge = { ...currentChallenge, completed: true, completedAt: new Date().toISOString() };
      setCurrentChallenge(completedChallenge);
      const updatedDrawn = drawnChallengesThisDay.map(ch =>
        ch.id === currentChallenge.id ? completedChallenge : ch
      );
      setDrawnChallengesThisDay(updatedDrawn);
      localStorage.setItem("dc_drawn_challenges", JSON.stringify(updatedDrawn));
      setHistory(prev => [completedChallenge, ...prev]);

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
      return true;
    } catch (error: any) {
      console.error("completeChallenge failed:", error);
      // No optimistic local state to roll back (independent audit round 8)
      // -- currentChallenge/drawnChallengesThisDay/history are now only
      // ever updated after a confirmed server success above, so a failure
      // here never touched them in the first place.

      const code = String(error?.code || "");
      if (code.includes("already-exists")) {
        triggerAlert("To wyzwanie zostało już wcześniej ukończone.");
      } else if (code.includes("failed-precondition")) {
        triggerAlert("Twoje wyzwanie zmieniło się w międzyczasie. Odśwież aplikację i spróbuj ponownie.");
      } else {
        triggerAlert("Błąd podczas zapisywania postępu. Spróbuj ponownie. ❌");
      }
      // audit (independent review, 4th audit round): this used to swallow
      // every failure without signaling it to the caller at all -- the
      // promise always resolved, so Dashboard.tsx's proof-upload modal
      // (which awaits this and then unconditionally closes itself and
      // discards the uploaded media) had no way to tell a real failure
      // apart from success, and did exactly that on every error: closed the
      // modal and threw away the user's photo/video with nothing to show
      // for it but this toast. Returning false lets the caller keep the
      // modal open (and the upload intact) so the user can just retry.
      return false;
    }
  }, [currentChallenge, drawnChallengesThisDay, triggerAlert, isOnline]);

  // Award XP helper (e.g. for focus / Pomodoro completion). Functional
  // update throughout (audit F10): this reads `stats`/`user` fresh from the
  // updater's `prev` instead of the render closure, since two independent
  // awards firing in the same tick (e.g. a habit completion and a badge
  // unlock) used to both compute from the same stale `stats.xp` and the
  // second setStats() call would silently clobber the first's result --
  // "zapisują wartość absolutną" from a closure, one reward lost.
  // audit (post-merge review, finding #3): this used to take a raw `amount`
  // and write xp/level/monthlyXp/weeklyXp straight to Firestore via
  // updateDoc -- firestore.rules only type-checked those fields, with no
  // upper bound, so any signed-in user could open devtools and call
  // updateDoc(doc(db,"users",uid), {xp: 999999999}) directly, bypassing this
  // function (and every other XP-awarding Cloud Function) entirely. Now
  // takes a fixed `reason` instead of a client-chosen amount; the actual XP
  // value is looked up server-side in awardRewardXp and this local
  // REWARD_XP table exists only to drive the optimistic UI update, which
  // gets reconciled against the Cloud Function's authoritative result (or
  // rolled back if the call fails).
  const handleAwardXp = useCallback(async (reason: RewardXpReason, proof?: RewardXpProof) => {
    if (!auth.currentUser) return;
    const amount = REWARD_XP[reason];
    const currentMonthStr = getWarsawMonthKey();
    const currentWeekStr = getWeekKey();
    const XP_PER_LEVEL = 200;

    const previousStats = stats;

    // audit (post-merge review finding #1): this used to try to read the
    // result of setStats(prev => {...}) back out of a `let capturedStats`
    // variable assigned INSIDE that updater, immediately after the setStats
    // call -- verified live (with temporary debug logging) that
    // capturedStats was still null at that point, since React does not
    // guarantee the updater runs synchronously here. The `if (!capturedStats)
    // return;` right after it made this silently bail out on every single
    // call, before ever reaching the httpsCallable below: the optimistic
    // setState still went through (React did eventually run the updater),
    // so the UI showed the XP gain, but it was never sent to the server and
    // vanished on the next refresh/Firestore sync -- for all 4 reasons this
    // function serves (habit complete/level-up, daily review, Pomodoro).
    // Computing everything from `stats` (already a dependency of this
    // useCallback) directly, the same way the working handleCompleteChallenge
    // does its own optimistic update, removes the dependency on that timing
    // entirely.
    let totalXP = (stats.xp || 0) + amount;
    let newLevel = stats.level || 1;
    const startingLevel = newLevel;
    while (totalXP >= XP_PER_LEVEL) {
      totalXP -= XP_PER_LEVEL;
      newLevel += 1;
    }
    const levelsGained = newLevel - startingLevel;

    const isSameMonth = stats.lastXpUpdateMonth === currentMonthStr;
    const newMonthlyXp = isSameMonth
      ? Math.max(0, (stats.monthlyXp || 0) + amount)
      : Math.max(0, amount);

    const isSameWeek = (stats.lastXpUpdateWeek || user?.lastXpUpdateWeek) === currentWeekStr;
    const currentWeeklyXp = isSameWeek ? (user?.weeklyXp || stats.weeklyXp || 0) : 0;
    const newWeeklyXp = Math.max(0, currentWeeklyXp + amount);

    const finalStats: UserStats = {
      ...stats,
      level: newLevel,
      xp: totalXP,
      monthlyXp: newMonthlyXp,
      lastXpUpdateMonth: currentMonthStr,
      weeklyXp: newWeeklyXp,
      lastXpUpdateWeek: currentWeekStr
    };
    setStats(finalStats);

    for (let i = 0; i < levelsGained; i++) {
      triggerAlert(`AWANS! Osiągnąłeś poziom ${finalStats.level - levelsGained + i + 1}! Gratulacje! 🎉`);
    }

    if (user) {
      setUser(prev => prev ? { ...prev, weeklyXp: finalStats.weeklyXp, lastXpUpdateWeek: currentWeekStr } : null);
    }

    try {
      const callAwardRewardXp = httpsCallable(functions, "awardRewardXp", { timeout: CALLABLE_TIMEOUT_MS });
      const response = await callAwardRewardXp({ reason, ...proof });
      const result = response.data as {
        xp: number; level: number; monthlyXp: number; lastXpUpdateMonth: string;
        weeklyXp: number; lastXpUpdateWeek: string;
      };
      // Reconcile the optimistic local update with the authoritative
      // server result (e.g. a concurrent award that rolled monthly/weekly
      // counters differently than this optimistic guess assumed).
      setStats(prev => ({
        ...prev,
        xp: result.xp,
        level: result.level,
        monthlyXp: result.monthlyXp,
        lastXpUpdateMonth: result.lastXpUpdateMonth,
        weeklyXp: result.weeklyXp,
        lastXpUpdateWeek: result.lastXpUpdateWeek
      }));
      setUser(prev => prev ? { ...prev, weeklyXp: result.weeklyXp, lastXpUpdateWeek: result.lastXpUpdateWeek } : null);
    } catch (error: any) {
      console.error("Failed to award XP via Cloud Function:", error);
      // audit H9-style rollback: don't leave the optimistic (unpersisted)
      // XP/level showing as if it succeeded.
      setStats(previousStats);
      // audit (independent review, 6th audit round): this always showed the
      // same generic "spróbuj ponownie" (try again) regardless of WHY the
      // award failed -- including awardRewardXp.ts's own daily Pomodoro-
      // session cap ("resource-exhausted"), where "try again" is actively
      // wrong advice: no amount of retrying succeeds again until the next
      // Warsaw calendar day. Combined with PomodoroTimer.tsx's optimistic
      // "+10 XP!" toast firing before this call even resolves, a capped-out
      // user saw a contradictory "+10 XP!" then "please try again" pair for
      // the same action.
      if (String(error?.code || "").includes("resource-exhausted")) {
        triggerAlert(error?.message || "Osiągnięto dzienny limit tej nagrody XP. Wróć jutro.");
      } else {
        triggerAlert("Nie udało się zapisać nagrody XP. Spróbuj ponownie.");
      }
    }
  }, [user, stats, triggerAlert]);

  const handleUpdateUserStats = useCallback(async (updated: Partial<UserStats>) => {
    // Functional update (audit F9/F10): reading `stats` from the render
    // closure and writing an absolute merged object back loses whichever of
    // two concurrent stat updates lands second, if both happen before a
    // re-render -- e.g. a habit completion and a badge unlock in the same
    // tick. The Firestore write below only ever sent the partial `updated`
    // fields already, so only the local state merge needed this.
    //
    // LOW fix (security/perf audit round 15): the catch block below only
    // logged via console.error, with no rollback of this optimistic merge
    // and no alert -- a failed write left local stats out of sync with
    // Firestore (silently reverting on the next reload) with no indication
    // anything went wrong. previousStats is captured as a side effect of
    // the updater itself, matching this file's established pattern (see
    // handleToggleGoalStep), so this handler doesn't need `stats` in its
    // own dependency array.
    let previousStats: UserStats | undefined;
    setStats(prev => {
      previousStats = prev;
      return { ...prev, ...updated };
    });

    if (auth.currentUser) {
      const userId = auth.currentUser.uid;
      // xp/level/monthlyXp/weeklyXp/availableRestDays/isRestDayActive/
      // restDayDate are now Admin-SDK-only (awardRewardXp/activateRestDay
      // Cloud Functions) -- firestore.rules rejects a direct client write
      // to any of them. The only caller that ever included them
      // (StreakCounterWidget's rest-day activation) now calls
      // activateRestDay itself and passes its authoritative result here
      // purely for the local setStats merge above; stripping them before
      // the write below avoids a doomed permission-denied call for a write
      // that already happened server-side.
      const {
        xp: _xp, level: _level, monthlyXp: _monthlyXp, lastXpUpdateMonth: _lastXpUpdateMonth,
        weeklyXp: _weeklyXp, lastXpUpdateWeek: _lastXpUpdateWeek, availableRestDays: _availableRestDays,
        isRestDayActive: _isRestDayActive, restDayDate: _restDayDate,
        // badges are server-only too (awardBadgeUnlocks) since audit round 16.
        badges: _badges,
        ...firestoreSafeUpdate
      } = updated;
      if (Object.keys(firestoreSafeUpdate).length === 0) return;
      try {
        await updateDoc(doc(db, "users", userId), {
          ...firestoreSafeUpdate,
          updatedAt: new Date().toISOString()
        });
      } catch (error) {
        console.error("Failed to sync updated stats to firestore:", error);
        if (previousStats) {
          setStats(previousStats);
        }
        triggerAlert(describeWriteFailure(error, "❌ Nie udało się zapisać zmian statystyk. Spróbuj ponownie."));
      }
    }
  }, [triggerAlert]);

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

  // audit (post-merge review, finding #12): checkNicknameAvailable only ever
  // checked availability, never reserved anything, so two accounts
  // completing onboarding with the same nickname in the same race window
  // could both pass that check and both successfully create a users/{uid}
  // doc with the identical nicknameLowercase. Reserving a
  // nicknames/{nicknameLower} doc (id IS the nickname) makes this atomic at
  // the Firestore storage layer -- see the matching firestore.rules comment.
  // Returns false (and alerts) if the nickname was just taken out from under
  // this registration attempt.
  const reserveNickname = async (nickname: string): Promise<boolean> => {
    const nicknameLower = nickname.trim().toLowerCase();
    if (!auth.currentUser || !nicknameLower) return false;
    try {
      // createdAt as serverTimestamp() (independent audit round 8, was a
      // client ISO string) -- firestore.rules' orphan-takeover rule needs a
      // real Timestamp to compare against request.time for the expiry
      // check; see its comment for why an abandoned reservation can safely
      // become reclaimable after a grace period.
      await setDoc(doc(db, "nicknames", nicknameLower), {
        uid: auth.currentUser.uid,
        createdAt: serverTimestamp()
      });
      return true;
    } catch (err) {
      console.error("Failed to reserve nickname:", err);
      triggerAlert(`❌ Pseudonim @${nicknameLower} został właśnie zajęty przez kogoś innego. Wróć i wybierz inny.`);
      return false;
    }
  };

  // Complete onboarding wizard
  const handleOnboardingComplete = async (preferences: UserPreferences) => {
    if (auth.currentUser) {
      const userId = auth.currentUser.uid;
      try {
        if (!(await reserveNickname(preferences.nickname || ""))) return;
        // Security/perf audit (2026-09-18, round 13): trialStartDate used to
        // be set to `new Date().toISOString()` right here -- immutable once
        // written (round 12), but that only stops reusing the SAME account
        // for another trial. Deleting the account and registering again with
        // the same email got a brand-new uid and a brand-new trial. This
        // call is server-authoritative on the caller's own verified email
        // (never a client-supplied string) and returns the ORIGINAL trial
        // date for that email if one was ever claimed before, surviving
        // account deletion by design -- see claimTrialStartDate.ts.
        const callClaimTrialStartDate = httpsCallable(functions, "claimTrialStartDate", { timeout: CALLABLE_TIMEOUT_MS });
        const trialClaim = (await callClaimTrialStartDate()).data as { trialStartDate: string };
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
          avatarUrl: preferences.avatarUrl || "",
          paymentPlan: "none",
          premiumPlan: "free",
          // Security/perf audit (2026-09-18): set once, here, at account
          // creation -- firestore.rules makes it permanently immutable
          // afterward (absent from the owner-update allowlist), closing the
          // reinstall-for-another-free-trial loophole a purely
          // localStorage-only trial start date left open. See the matching
          // rules comment on users/{userId}'s create rule.
          //
          // audit (round 13): the value itself now comes from
          // claimTrialStartDate above, not a fresh timestamp -- see its own
          // comment for why (surviving account deletion).
          trialStartDate: trialClaim.trialStartDate,
          updatedAt: new Date().toISOString()
        };

        const newPrivatePii = {
          // Audit round 16: the provider-verified account email, not
          // whatever was typed into the onboarding form.
          email: auth.currentUser.email || preferences.email,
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
        // audit runda 10 (HIGH): this used to only console.error -- the user
        // was left on the same onboarding screen with no feedback at all,
        // not knowing whether anything had saved. Unlike
        // registerUserInFirebase's email path (which rolls back the whole
        // Auth account it just created on any failure here), that option
        // doesn't apply on this branch: the Auth account already existed
        // before onboarding started (created by handleGoogleSignIn), so
        // deleting it here would destroy a real, pre-existing Google/Apple
        // identity, not an orphan created moments ago. The nickname
        // reservation already made by reserveNickname() above also can't be
        // rolled back client-side (firestore.rules: `allow delete: if
        // false` on nicknames/{nicknameLower}, by design) -- it self-heals
        // through the same 1h orphan-takeover grace period already relied
        // on by the email path, so no client-side cleanup is possible or
        // needed here. The only gap to close is telling the user what
        // happened so they can retry instead of being stuck on a silent
        // screen.
        console.error("Failed sharing onboarding user doc:", err);
        triggerAlert("❌ Nie udało się zapisać profilu. Sprawdź połączenie z internetem i spróbuj ponownie za chwilę.");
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

    // Decision after audit round 16: the OTP code this address just passed
    // is turned into Firebase Auth's own emailVerified flag server-side
    // (rules/functions require it for posts, comments, reactions, trial).
    // Non-fatal: if it fails, the in-app "confirm your email" banner lets the
    // user verify later instead of losing the fresh account.
    try {
      const idToken = await authResult.user.getIdToken();
      const confirmRes = await fetch(getApiUrl("/api/confirm-email-verified"), {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
      });
      if (confirmRes.ok) {
        await authResult.user.reload();
        await authResult.user.getIdToken(true);
      } else {
        console.warn("confirm-email-verified failed:", confirmRes.status);
      }
    } catch (e) {
      console.warn("confirm-email-verified failed:", e);
    }

    // FIX (independent review, 2026-09-10 -- real production bug report:
    // users who hit a transient failure here got "e-mail już zajęty" on
    // every later registration attempt with that address, even though no
    // account with real data was ever created): everything from here down
    // used to live in the SAME try block as createUserWithEmailAndPassword
    // above, with reserveNickname's own failure handled by a bare `return`
    // (no throw at all -- EmailConfirmation.tsx's caller then showed
    // "Konto zostało pomyślnie aktywowane!" for a registration that had
    // just silently stopped). Either way, ANY failure after the Auth
    // account was created left it behind as an orphan: a real Firebase Auth
    // user with no matching users/{uid} Firestore profile. Firebase Auth
    // enforces email uniqueness at the Auth layer regardless of Firestore
    // state, so createUserWithEmailAndPassword on every subsequent attempt
    // with that same address failed immediately with
    // auth/email-already-in-use -- indistinguishable, to the person hitting
    // it, from having actually registered before. Wrapping the rest of this
    // function lets any failure roll back the orphaned Auth account instead
    // of leaving the email permanently stuck.
    try {
      if (!(await reserveNickname(tempUser.nickname || ""))) {
        // reserveNickname already reported the specific reason via
        // triggerAlert (nickname taken) -- this sentinel just gets the
        // rollback below to run and tells EmailConfirmation.tsx's catch not
        // to also show a second, generic error on top of that alert.
        throw new Error("NICKNAME_UNAVAILABLE");
      }

      // Security/perf audit (2026-09-18, round 13) -- see the matching
      // comment in handleOnboardingComplete above.
      const callClaimTrialStartDate = httpsCallable(functions, "claimTrialStartDate", { timeout: CALLABLE_TIMEOUT_MS });
      const trialClaim = (await callClaimTrialStartDate()).data as { trialStartDate: string };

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
        avatarUrl: tempUser.avatarUrl || "",
        paymentPlan: "none",
        premiumPlan: "free",
        // Security/perf audit (2026-09-18) -- see the matching comment in
        // handleOnboardingComplete above.
        //
        // audit (round 13): value now comes from claimTrialStartDate above.
        trialStartDate: trialClaim.trialStartDate,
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
    } catch (error: any) {
      // Everything up to this point (nickname reservation + both profile
      // docs) either fully succeeded or fully didn't -- on any failure, the
      // Auth account is still just an empty shell with no real profile
      // behind it, so it's safe and correct to delete it here, freeing the
      // email address for a genuine retry instead of leaving it
      // permanently stuck on auth/email-already-in-use.
      console.error("Registration failed after creating Firebase Auth account -- rolling back orphaned account:", error);
      try {
        await authResult.user.delete();
      } catch (deleteError) {
        // If even the rollback fails (e.g. the client's ID token already
        // expired), the account genuinely is stuck as an orphan and needs
        // manual cleanup (Firebase Console -> Authentication) -- surfacing
        // both errors here is the only way an operator investigating a
        // support report would find out why.
        console.error("Failed to roll back orphaned Firebase Auth account:", deleteError);
      }
      throw error;
    }

    // From here on, the Auth account AND its Firestore profile both exist
    // and are committed -- this is no longer an all-or-nothing registration,
    // just best-effort completion of a real, already-valid account. A
    // failure below must never delete the account (see the rollback comment
    // above for why that would be actively harmful once the profile write
    // has already succeeded: RevenueCat's own already-defensive logIn()
    // never throws under normal conditions, but even if it somehow did, the
    // person now has a real account -- telling them registration failed, or
    // deleting it out from under their freshly-written profile, would be
    // wrong).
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

    try {
      // Check RevenueCat subscription status silently on registration
      const loginRes = await revenueCatService.logIn(userId);
      const rcProActive = loginRes.hasActiveEntitlement;

      const finalPaymentPlan = rcProActive ? "lifetime" : "none";
      const finalPremiumPlan = rcProActive ? "premium" : "free";
      setPaymentPlan(finalPaymentPlan);
      setPremiumPlan(finalPremiumPlan);
      localStorage.setItem("dc_payment_plan", finalPaymentPlan);
      localStorage.setItem("dc_premium", finalPremiumPlan);
    } catch (rcError) {
      // Non-fatal: the account and profile are already real. The normal
      // premium-status sync on next login/app-open will pick this up later.
      console.error("RevenueCat login check failed after registration (account was still created successfully):", rcError);
    }

    setIsEmailConfirmed(true);
    setShowEmailVerify(false);
    setIsRegistered(true);
    triggerAlert("Konto zostało pomyślnie utworzone i połączone z Firebase!");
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
        const result = await withAuthTimeout(FirebaseAuthentication.signInWithGoogle({}), "FirebaseAuthentication.signInWithGoogle()");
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
        if (await rejectIfBanned(userData)) return;
        const piiData = await fetchPrivatePii(userId);
        // audit H4/H1: monthly/weekly rollover-reset isn't duplicated here
        // (only onAuthStateChanged does that check) since it self-corrects
        // moments later regardless -- see src/domain/session.ts.
        const { loggedUser, stats: hydratedStats } = buildSessionFromUserData({
          userData,
          piiData,
          name: userData.name || firebaseUser.displayName || "Użytkownik",
          nickname: userData.nickname || "",
          email: firebaseUser.email || "",
          avatarUrl: userData.avatarUrl || firebaseUser.photoURL || "",
          createdAtFallback: "",
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          defaultBadges: DEFAULT_BADGES
        });
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats(hydratedStats);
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
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn, !!userData.isRestDayActive, userData.restDayDate || "");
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
        const result = await withAuthTimeout(FirebaseAuthentication.signInWithApple({}), "FirebaseAuthentication.signInWithApple()");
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
        if (await rejectIfBanned(userData)) return;
        const piiData = await fetchPrivatePii(userId);
        // audit H4/H1: see the same fix (and its rationale) on the Google
        // sign-in handler above -- src/domain/session.ts.
        const { loggedUser, stats: hydratedStats } = buildSessionFromUserData({
          userData,
          piiData,
          name: userData.name || firebaseUser.displayName || "Użytkownik Apple",
          nickname: userData.nickname || "",
          email: firebaseUser.email || "",
          avatarUrl: userData.avatarUrl || firebaseUser.photoURL || "",
          createdAtFallback: "",
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          defaultBadges: DEFAULT_BADGES
        });
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats(hydratedStats);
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
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn, !!userData.isRestDayActive, userData.restDayDate || "");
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
        if (await rejectIfBanned(userData)) return;
        const piiData = await fetchPrivatePii(mockUserId);
        // audit H4/H1: see the same fix (and its rationale) on the Google
        // sign-in handler above -- src/domain/session.ts.
        const { loggedUser, stats: hydratedStats } = buildSessionFromUserData({
          userData,
          piiData,
          name: userData.name || name,
          nickname: userData.nickname || email.split("@")[0],
          email: email,
          avatarUrl: userData.avatarUrl || avatarUrl,
          createdAtFallback: new Date().toISOString(),
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          defaultBadges: DEFAULT_BADGES
        });
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats(hydratedStats);
        setIsEmailConfirmed(true);
        setIsRegistered(true);
        setShowLogin(false);
        const firestoreDrawn = userData.drawnChallengesThisDay || [];
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn, !!userData.isRestDayActive, userData.restDayDate || "");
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

    // Check if target is a registered database user. Used to search
    // registeredUsers (App.tsx's capped-at-50, arbitrarily-ordered
    // whole-collection sample -- audit I1) instead of querying for this
    // one specific nickname, so sending a friend request silently failed
    // ("nie znaleziono użytkownika") for anyone not among that random 50,
    // which in practice meant most accounts once the user base grew past
    // it (independent review, 2026-09-07). nicknameLowercase is the same
    // canonical, unique search key the nickname-reservation system
    // already relies on.
    let foundUser: { id: string; name: string; nickname: string } | undefined;
    try {
      const snap = await getDocs(query(collection(db, "users"), where("nicknameLowercase", "==", cleanNick), limit(1)));
      if (!snap.empty) {
        const d = snap.docs[0];
        foundUser = { id: d.id, name: d.data().name, nickname: d.data().nickname };
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, "users");
    }

    if (foundUser && auth.currentUser) {
      // App Store release readiness review: firestore.rules' isBlocked()
      // check is the real enforcement (below the create would just be
      // rejected with permission-denied), this is only for a clean,
      // specific error message instead of a raw Firestore error. Checked
      // both directions -- deliberately doesn't reveal WHICH direction, to
      // avoid confirming "you've been blocked" to the blocked party.
      const [iBlockedThem, theyBlockedMe] = await Promise.all([
        isUserBlocked(auth.currentUser.uid, foundUser.id),
        isUserBlocked(foundUser.id, auth.currentUser.uid)
      ]);
      if (iBlockedThem || theyBlockedMe) {
        triggerAlert(`❌ Nie można wysłać zaproszenia do @${foundUser.nickname}.`);
        return;
      }

      const reqId = `req_${auth.currentUser.uid}_to_${foundUser.id}`;
      try {
        // Batches with a rate_limits/{uid}.lastFriendRequestAt write (audit
        // #18): this reaches another person's account exactly like
        // notifications do, but previously had no rate limit at all.
        const friendReqBatch = writeBatch(db);
        friendReqBatch.set(doc(db, "friend_requests", reqId), {
          senderId: auth.currentUser.uid,
          senderNickname: user?.nickname || auth.currentUser?.email?.split("@")[0] || "uzytkownik",
          senderName: user?.name || "Użytkownik",
          receiverId: foundUser.id,
          receiverNickname: foundUser.nickname || foundUser.name.toLowerCase().replace(/\s+/g, ""),
          receiverName: foundUser.name,
          status: "pending",
          createdAt: new Date().toISOString()
        });
        friendReqBatch.set(doc(db, "rate_limits", auth.currentUser.uid), { lastFriendRequestAt: serverTimestamp() }, { merge: true });
        await friendReqBatch.commit();

        // Add real-time in-app notification for the recipient
        await createNotification({
          recipientId: foundUser.id,
          senderId: auth.currentUser.uid,
          senderName: user?.nickname || user?.name || auth.currentUser?.email?.split("@")[0] || "Użytkownik",
          type: "friend_request",
          postId: "",
          // No commentText (audit round 17): firestore.rules only accept
          // free text on comment notifications; the list already renders
          // "wysłał Ci zaproszenie do znajomych" from the type.
          postContentSnippet: "",
          read: false,
          createdAt: new Date().toISOString()
        });

        triggerAlert(`Wysłano zaproszenie do znajomych do @${foundUser.nickname}! ✨`);
      } catch (error) {
        // Security/perf audit (2026-09-18, round 13): this used to only log
        // via handleFirestoreError, with no user-facing message at all on
        // failure -- the sender saw the same silence whether the invite
        // went through or was rejected (offline-queue rate-limit replay
        // included).
        handleFirestoreError(error, OperationType.WRITE, `friend_requests/${reqId}`);
        triggerAlert(describeWriteFailure(error, "❌ Nie udało się wysłać zaproszenia. Spróbuj ponownie."));
      }
    } else {
      // No real user was found under that nickname -- this used to silently
      // "accept" a friendship with them anyway after 2.5s, adding a name to
      // the local friends list with no Firestore record behind it at all
      // (audit F19). Report it honestly instead.
      triggerAlert(`❌ Nie znaleziono użytkownika o pseudonimie @${cleanNick}.`);
    }
  }, [user, triggerAlert, createNotification]);

  const handleAcceptFriendRequest = useCallback(async (nickname: string) => {
    const cleanNick = nickname.trim().toLowerCase();
    const cleanName = nickname.trim();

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
        
        for (const docSnap of snap.docs) {
          const d = docSnap.data();
          const sNick = (d.senderNickname || "").trim().toLowerCase();
          const rId = d.receiverId;

          if (sNick === cleanNick && rId === auth.currentUser.uid) {
            await updateDoc(doc(db, "friend_requests", docSnap.id), {
              status: "accepted"
            });

            // audit (post-merge review, finding #6): if both users had
            // invited each other before either side's onSnapshot delivered
            // the other's pending request, accepting only ever resolved
            // THIS direction's doc -- the reverse one (me as sender, them as
            // receiver, still "pending") was never touched. Both accounts
            // did become friends (recomputeFriendState unions "accepted
            // either direction"), but the reverse doc kept showing up as a
            // stale, unactionable pending request on both sides. Doc ids are
            // deterministic (req_{senderId}_to_{receiverId}), so the reverse
            // doc's id can be built directly -- no extra query needed.
            //
            // Deletes rather than accepts it now (independent review,
            // 2026-09-07): firestore.rules only lets a request's RECEIVER
            // move it to "accepted" (closing a one-sided fake-friendship
            // hole -- see that rule's own comment), and on the reverse doc
            // I'm the SENDER, not the receiver. The friendship is already
            // real via the doc just accepted above (recomputeFriendState
            // unions either direction), so the reverse doc is now genuinely
            // redundant -- deleting it (allowed to either party) achieves
            // the same "stale pending request disappears" outcome as the
            // old accept did, without needing a permission this account
            // doesn't have.
            if (d.senderId) {
              const reverseReqRef = doc(db, "friend_requests", `req_${auth.currentUser.uid}_to_${d.senderId}`);
              try {
                const reverseSnap = await getDoc(reverseReqRef);
                if (reverseSnap.exists() && reverseSnap.data().status === "pending") {
                  await deleteDoc(reverseReqRef);
                }
              } catch (reverseErr) {
                console.error("Failed to resolve reverse friend request:", reverseErr);
              }
            }

            // Notify the sender that we accepted their request
            if (d.senderId) {
              await createNotification({
                recipientId: d.senderId,
                senderId: auth.currentUser.uid,
                senderName: user?.nickname || user?.name || auth.currentUser?.email?.split("@")[0] || "Użytkownik",
                type: "friend_accept",
                postId: "",
                postContentSnippet: "",
                read: false,
                createdAt: new Date().toISOString()
              });
            }
          }
        }

        // Also add them to the local friends list representation. The
        // dedup check used to compare against the outer `friendsList`
        // closure instead of the updater's own `prev` -- harmless the vast
        // majority of the time, but if this handler ever ran twice for the
        // same request (StrictMode's dev-only double-invoke of state
        // updaters, a double-tap on the accept button, etc.) both calls saw
        // the same stale closure and both appended, leaving the account
        // with a duplicate entry in its own friends list.
        setReceivedRequests(prev => prev.filter(r => r !== cleanNick));
        setFriendsList(prev => prev.includes(cleanName) ? prev : [...prev, cleanName]);
        feedback.success();
        feedback.playSuccess();
        triggerAlert(`Zaakceptowano zaproszenie! Teraz ty i @${cleanNick} jesteście znajomymi. 🎉`);
      } catch (error) {
        // MEDIUM fix (security/perf audit round 15): the success haptic/sound
        // used to fire unconditionally at the top of this handler, before any
        // write was even attempted, and this catch block only logged via
        // handleFirestoreError -- so a failed accept (e.g. the request was
        // withdrawn/expired, or a rate-limit rejection after coming back
        // online) still played a success cue and left the user with no
        // explanation for why the request never actually disappeared.
        handleFirestoreError(error, OperationType.UPDATE, `friend_requests`);
        triggerAlert(describeWriteFailure(error, "❌ Nie udało się zaakceptować zaproszenia. Spróbuj ponownie."));
      }
    } else {
      // Standard local fallback for non-authenticated sessions
      setReceivedRequests(prev => prev.filter(r => r !== cleanNick));
      setFriendsList(prev => prev.includes(cleanName) ? prev : [...prev, cleanName]);
      feedback.success();
      feedback.playSuccess();
      triggerAlert(`Zaakceptowano zaproszenie! Teraz ty i @${cleanNick} jesteście znajomymi. 🎉`);
    }
  }, [triggerAlert, user, createNotification]);

  const handleRemoveFriend = useCallback(async (nickname: string) => {
    const cleanNick = nickname.trim().toLowerCase();
    const cleanName = nickname.trim();

    feedback.warning();
    feedback.playWarning();

    // Clean any corresponding active friend requests on both sides (accepted
    // or pending). audit C12: two scoped queries (as sender, as receiver)
    // instead of one unfiltered fetch of the whole collection.
    if (auth.currentUser) {
      // Captured off the friend_requests docs fetched below (independent
      // review, 2026-09-07) -- used to come from registeredUsers (App.tsx's
      // capped-at-50, arbitrarily-ordered whole-collection sample -- audit
      // I1) further down instead, which meant removing a friend not among
      // that random 50 silently skipped revoking their post access
      // entirely (see the comment on that step below): they'd believe
      // they'd cut someone off while that person kept reading every
      // "friends"-tier post indefinitely. No extra query needed -- the
      // matching request doc already carries both parties' real uids.
      let exFriendUid: string | undefined;
      try {
        const [sentSnap, receivedSnap] = await Promise.all([
          getDocs(query(collection(db, "friend_requests"), where("senderId", "==", auth.currentUser.uid), limit(500))),
          getDocs(query(collection(db, "friend_requests"), where("receiverId", "==", auth.currentUser.uid), limit(500)))
        ]);
        // audit I5: matching docs used to be updated one sequential await per
        // doc -- a batch commits them all in a single round-trip instead.
        const batch = writeBatch(db);
        let hasMatches = false;
        for (const docSnap of [...sentSnap.docs, ...receivedSnap.docs]) {
          const d = docSnap.data();
          const sNick = (d.senderNickname || "").trim().toLowerCase();
          const rNick = (d.receiverNickname || "").trim().toLowerCase();
          const sId = d.senderId;
          const rId = d.receiverId;

          if (sId === auth.currentUser.uid && rNick === cleanNick) {
            batch.update(doc(db, "friend_requests", docSnap.id), { status: "rejected" }); // Soft remove
            hasMatches = true;
            exFriendUid = rId;
          } else if (rId === auth.currentUser.uid && sNick === cleanNick) {
            batch.update(doc(db, "friend_requests", docSnap.id), { status: "rejected" }); // Soft remove
            hasMatches = true;
            exFriendUid = sId;
          }
        }
        if (hasMatches) {
          await batch.commit();
        }
      } catch (error) {
        console.error("Failed removing friend record from DB:", error);
      }

      // audit (post-merge review, finding #7): audience was only ever
      // computed at post-creation/visibility-toggle time, never
      // retroactively -- an ex-friend kept read access (firestore.rules:
      // audience.hasAny([uid])) to every "friends"-tier post they were on
      // the audience of at the time, indefinitely, even after being
      // removed. Strips their uid from every one of my own posts' audience
      // array now. A single equality query (authorId == me) avoids needing
      // a new composite index for authorId+audience-array-contains; the
      // audience-membership check happens client-side over the (bounded)
      // result instead.
      if (exFriendUid) {
        await scrubUserFromMyPostsAudience(exFriendUid);
      }
    }

    setFriendsList(prev => prev.filter(f => f.toLowerCase() !== cleanNick && f !== cleanName));
    triggerAlert(`Usunięto @${cleanNick} ze znajomych.`);
  }, [triggerAlert]);

  // App Store release readiness review: Apple's guideline 1.2 (User
  // Generated Content) requires a way to block another user. userId here
  // is the target's real Firestore uid (UserProfileModal only offers the
  // button once it has resolved one via allRegisteredUsers) -- nickname is
  // only needed for the local friend-list cleanup below and the toast.
  const handleBlockUser = useCallback(async (userId: string, nickname: string) => {
    if (!auth.currentUser) return;
    const myUid = auth.currentUser.uid;
    try {
      await blockUser(myUid, userId);

      // Blocking implies unfriending -- best-effort cleanup of any
      // existing friend_requests doc between the two accounts in either
      // direction, so the blocked user disappears from the friends list
      // immediately instead of lingering until something else happens to
      // touch that doc (nothing else ever will, once it's "accepted").
      // Each delete is wrapped separately -- one direction's doc routinely
      // doesn't exist (audit pattern already established for friend_requests
      // elsewhere in this file), and firestore.rules' delete rule requires
      // resource.data to exist, so deleting a nonexistent doc throws.
      await Promise.all([
        deleteDoc(doc(db, "friend_requests", `req_${myUid}_to_${userId}`)).catch(() => {}),
        deleteDoc(doc(db, "friend_requests", `req_${userId}_to_${myUid}`)).catch(() => {})
      ]);

      // App Store release readiness review (independent audit round 7):
      // without this, a block left the target with indefinite read/comment
      // access to every "friends"-tier post they were already on the
      // audience of -- the exact gap handleRemoveFriend was already fixed
      // for (post-merge review finding #7), just never carried over here.
      // The UI's own promise at block time ("Nie zobaczysz już jego
      // treści, a on nie może się z Tobą kontaktować") was false without it.
      await scrubUserFromMyPostsAudience(userId);

      const cleanNick = nickname.trim().toLowerCase();
      setFriendsList(prev => prev.filter(f => f.toLowerCase() !== cleanNick));
      setSentRequests(prev => prev.filter(r => r.toLowerCase() !== cleanNick));
      setReceivedRequests(prev => prev.filter(r => r.toLowerCase() !== cleanNick));
      triggerAlert(`🚫 Zablokowano @${nickname}. Nie zobaczysz już jego treści, a on nie może się z Tobą kontaktować.`);
    } catch (error) {
      // MEDIUM fix (security/perf audit round 15): this catch block used to
      // only log via handleFirestoreError -- with no success toast fired
      // either (that only happens after the try block's awaits succeed), a
      // failed block silently did nothing from the user's point of view: no
      // confirmation, no error, the target simply stayed unblocked with no
      // explanation why.
      handleFirestoreError(error, OperationType.WRITE, "blocked_users");
      triggerAlert(describeWriteFailure(error, `❌ Nie udało się zablokować @${nickname}. Spróbuj ponownie.`));
    }
  }, [triggerAlert]);

  const handleUnblockUser = useCallback(async (userId: string, nickname: string) => {
    if (!auth.currentUser) return;
    try {
      await unblockUser(auth.currentUser.uid, userId);
      triggerAlert(`Odblokowano @${nickname}.`);
    } catch (error) {
      // MEDIUM fix (security/perf audit round 15): same silent-failure gap
      // as handleBlockUser above -- see that catch block's own comment.
      handleFirestoreError(error, OperationType.WRITE, "blocked_users");
      triggerAlert(describeWriteFailure(error, `❌ Nie udało się odblokować @${nickname}. Spróbuj ponownie.`));
    }
  }, [triggerAlert]);

  const handleToggleSaveQuote = useCallback(async (text: string, author: string) => {
    if (!user) {
      triggerAlert("Zaloguj się, aby zapisać cytat!");
      return;
    }
    const currentSaved = user.savedQuotes || [];
    const exists = currentSaved.some(q => q.text === text);
    let newSaved;
    const successMessage = exists ? "Usunięto cytat z profilu." : "Zapisano cytat w Twoim profilu! ❤️";
    if (exists) {
      feedback.light();
      feedback.playTap();
      newSaved = currentSaved.filter(q => q.text !== text);
    } else {
      feedback.success();
      feedback.playSuccess();
      newSaved = [...currentSaved, { text, author, savedAt: new Date().toISOString() }];
    }

    // HIGH fix (security/perf audit round 15): the success toast used to
    // fire synchronously above, before the Firestore write was even
    // attempted, with the catch block only console.error-ing -- the exact
    // "false success + no rollback" pattern already fixed elsewhere in this
    // file (e.g. handleDeleteGoal). A failed sync silently reverted on the
    // next reload with no explanation ever shown.
    const previousUser = user;
    const updatedUser = { ...user, savedQuotes: newSaved };
    setUser(updatedUser);

    if (auth.currentUser) {
      try {
        await updateDoc(doc(db, "users", auth.currentUser.uid), {
          savedQuotes: newSaved,
          updatedAt: new Date().toISOString()
        });
        triggerAlert(successMessage);
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${auth.currentUser.uid}`);
        setUser(previousUser);
        triggerAlert(describeWriteFailure(err, "❌ Nie udało się zapisać cytatu. Spróbuj ponownie."));
      }
    } else {
      triggerAlert(successMessage);
    }
  }, [user, triggerAlert]);

  // Community Feed events
  const handleReactToPost = useCallback(async (postId: string, reactionType: string, _authorId?: string) => {
    const currentUser = auth.currentUser;
    if (!currentUser) return;
    // Decision after audit round 16: firestore.rules/awardReactionXp
    // require a verified email -- say why up front instead of a generic
    // permission error.
    if (!hasVerifiedEmailOrSocial()) {
      triggerAlert("Potwierdź adres e-mail (pasek u góry ekranu), aby reagować na wpisy.");
      return;
    }

    // Security/perf audit (2026-09-18, round 13): no guard existed against
    // a rapid repeated tap on the same post firing overlapping calls --
    // each call optimistically toggles local state AND independently calls
    // awardReactionXp, which itself toggles based on server state at call
    // time. Two in-flight calls for the same post race both the optimistic
    // UI and the server's own toggle order, desyncing which reaction
    // actually ends up applied. Ignoring a new tap on a post that already
    // has a call in flight is simpler and safer than trying to coalesce or
    // queue overlapping toggles.
    if (pendingReactionPostIdsRef.current.has(postId)) return;
    pendingReactionPostIdsRef.current.add(postId);

    // audit (independent review, 2026-09-07): reactions are keyed on uid,
    // not nickname -- see functions/src/awardReactionXp.ts for why (a
    // mutable nickname let a user re-earn XP by renaming themselves, or
    // collide with another user who also had no nickname set). This
    // optimistic local echo has to use the same key the server will end up
    // storing, or it desyncs the instant the real onSnapshot update lands.
    const uid = currentUser.uid;

    // Capture the post's pre-reaction state for rollback (audit H9-style,
    // post-merge review finding #14) -- read directly from `feedPosts`
    // (a dependency of this callback) rather than trying to extract it from
    // inside the setFeedPosts updater below, for the same reason finding #1
    // moved handleAwardXp off that pattern: React doesn't guarantee a
    // setState updater runs synchronously, so a value assigned inside one
    // and read right after can still be stale/unset.
    const previousPost = feedPosts.find(p => p.id === postId);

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
        if (Array.isArray(arr) && arr.includes(uid)) {
          existingReactionType = type;
        }
      });

      if (existingReactionType === reactionType) {
        newReactions[reactionType] = (newReactions[reactionType] || []).filter((n: string) => n !== uid);
      } else {
        if (existingReactionType) {
          newReactions[existingReactionType] = (newReactions[existingReactionType] || []).filter((n: string) => n !== uid);
        }
        newReactions[reactionType] = [...(newReactions[reactionType] || []).filter((n: string) => n !== uid), uid];
      }

      const totalLikes = Object.values(newReactions).reduce((acc: number, curr: any) => {
        return acc + (Array.isArray(curr) ? curr.length : 0);
      }, 0);

      return {
        ...post,
        reactions: newReactions,
        likes: totalLikes,
        likedByCurrentUser: Object.values(newReactions).some((arr: any) =>
          Array.isArray(arr) && arr.includes(uid)
        )
      };
    }));

    // If it's a local/temporary post during offline sync, stop here
    if (postId.startsWith("local_post_")) {
      pendingReactionPostIdsRef.current.delete(postId);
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
      const callAwardReactionXp = httpsCallable(functions, "awardReactionXp", { timeout: CALLABLE_TIMEOUT_MS });
      await callAwardReactionXp({ postId, reactionType });
    } catch (error) {
      // audit H9-style rollback (post-merge review finding #14): this used
      // to only log the error, leaving the optimistic reaction showing in
      // the UI as if it had succeeded -- nothing was actually saved
      // server-side, and the reaction silently reverted on the next
      // refresh/Firestore sync with no explanation.
      console.error("Failed to process reaction and XP:", error);
      if (previousPost) {
        setFeedPosts(prev => prev.map(post => (post.id === postId ? previousPost : post)));
      }
      triggerAlert("❌ Nie udało się zapisać reakcji. Spróbuj ponownie.");
    } finally {
      pendingReactionPostIdsRef.current.delete(postId);
    }
  }, [user, feedPosts, triggerAlert]);

  // MEDIUM fix (security/perf audit round 15): returns whether the comment
  // was actually persisted (Promise<boolean> instead of void) so
  // Community.tsx's CommentSection can guard its submit button against a
  // double submit -- see that component's own comment.
  const handleAddComment = useCallback(async (postId: string, commentText: string): Promise<boolean> => {
    // Decision after audit round 16: firestore.rules/awardReactionXp
    // require a verified email -- say why up front instead of a generic
    // permission error.
    if (!hasVerifiedEmailOrSocial()) {
      triggerAlert("Potwierdź adres e-mail (pasek u góry ekranu), aby komentować.");
      return false;
    }
    // 1. Generate local comment object for instantaneous responsive feedback
    const timestampStr = new Date().toISOString();
    const newCommentLocal = {
      id: `comment-${Date.now()}`,
      authorId: auth.currentUser?.uid,
      authorName: user?.name || "Użytkownik",
      content: commentText,
      timeString: "przed chwilą",
      createdAt: timestampStr
    };

    // Capture pre-comment state for rollback (audit H9-style, post-merge
    // review finding #15), the same shape as finding #14's fix above --
    // read directly from `feedPosts`, not extracted from inside a setState
    // updater.
    const previousPost = feedPosts.find(p => p.id === postId);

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
      return true;
    }

    const postRef = doc(db, "posts", postId);
    try {
      // audit (post-merge review finding #15): this used to getDoc() the
      // post, manually splice a new element onto its `comments` array in
      // memory, and updateDoc() the whole reconstructed array back --a
      // classic read-modify-write race. Two users commenting on the same
      // post at nearly the same moment could both read the same snapshot,
      // and firestore.rules' own comments.size()==old+1 check (needed to
      // stop a client from also rewriting/dropping existing comments, audit
      // C8) meant the SECOND write was rejected outright rather than merely
      // overwriting the first -- but silently, with the second commenter's
      // UI still showing their comment as posted. arrayUnion()/increment()
      // are resolved server-side against whatever the document's current
      // value actually is at commit time, not a client-side snapshot, so
      // two concurrent comments now both succeed and both end up in the
      // array, with no race window at all.
      // Batched with the rate_limits/{uid}.lastCommentAt stamp (independent
      // audit round 8): firestore.rules' Tier 2 comment-append branch now
      // requires passesRateLimit('lastCommentAt', ...), the same pattern
      // createPost/createNotification already use -- the client proves it
      // isn't spamming by writing that timestamp in the SAME atomic write as
      // the comment itself.
      const commentBatch = writeBatch(db);
      commentBatch.update(postRef, {
        commentsCount: increment(1),
        // authorId is required by firestore.rules (audit C8) so a comment
        // can't be appended under someone else's name -- the rule checks
        // the appended entry's authorId against request.auth.uid.
        comments: arrayUnion({
          id: newCommentLocal.id,
          authorId: auth.currentUser.uid,
          authorName: newCommentLocal.authorName,
          content: newCommentLocal.content,
          timeString: "przed chwilą",
          createdAt: timestampStr
        }),
        // RODO fix (independent audit round 8): tracks every distinct uid
        // that has ever commented on this post, so deleteUserAccount.ts/
        // exportUserData.ts can find (and scrub, or export) this user's own
        // comments left on someone ELSE's post -- see firestore.rules'
        // isValidCommentAuthorIds for why it can only ever grow.
        commentAuthorIds: arrayUnion(auth.currentUser.uid)
      });
      commentBatch.set(doc(db, "rate_limits", auth.currentUser.uid), { lastCommentAt: serverTimestamp() }, { merge: true });
      await commentBatch.commit();
    } catch (err) {
      // audit H9-style rollback (post-merge review finding #15): this used
      // to only log the error, leaving the optimistic comment showing in
      // the UI as if it had posted even though nothing was saved.
      console.error("Failed persisting comment to Firestore:", err);
      handleFirestoreError(err, OperationType.CREATE, `posts/${postId}/comments`);
      if (previousPost) {
        setFeedPosts(prev => prev.map(post => (post.id === postId ? previousPost : post)));
      }
      triggerAlert(describeWriteFailure(err, "❌ Nie udało się zapisać komentarza. Spróbuj ponownie."));
      return false;
    }

    // MEDIUM fix (independent audit round 8): this used to run inside the
    // SAME try block as the comment write above -- if createNotification's
    // own rate_limits/{uid}.lastNotificationAt cooldown collided (e.g.
    // commenting on two different posts within 3s of each other), its
    // thrown error was caught by the comment's own catch block, which
    // rolled the ALREADY-PERSISTED comment back out of local state with a
    // false "nie udało się zapisać komentarza" toast -- and retrying then
    // created a genuine duplicate comment, since the original write had, in
    // fact, succeeded. A separate try/catch here means a notification
    // failure only drops the notification (logged, silently), never
    // touches the comment that's already safely saved.
    try {
      // Trigger in-app notification. This read doesn't need to be the same
      // one used to build the write above (there isn't one anymore) --
      // authorId/content practically never change after a post is created,
      // so a fresh read here is both simpler and no less accurate.
      const postSnap = await getDoc(postRef);
      if (postSnap.exists()) {
        const postData = postSnap.data();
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
    } catch (notifErr) {
      console.error("Failed to send comment notification (comment itself was already saved):", notifErr);
    }
    return true;
  }, [user, feedPosts, createNotification, triggerAlert]);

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
  const handleAddPost = useCallback(async (content: string, category: string, visibility: "private" | "friends" | "public") => {
    if (!auth.currentUser) {
      triggerAlert("Musisz być zalogowany, aby dodać wpis! ❌");
      return;
    }
    // Decision after audit round 16: firestore.rules/awardReactionXp
    // require a verified email -- say why up front instead of a generic
    // permission error.
    if (!hasVerifiedEmailOrSocial()) {
      triggerAlert("Potwierdź adres e-mail (pasek u góry ekranu), aby publikować wpisy.");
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
      authorName: user?.name || "Użytkownik",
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
        await createPost(newPost);
      }
      triggerAlert("Wpis dodany pomyślnie! 🚀");
    } catch (err) {
      // audit H9: this used to show the same success message on failure --
      // "it already succeeded locally", except it hadn't, and the post
      // vanished on the next refresh with the user none the wiser. Roll
      // back the optimistic insert and say so.
      console.error("Failed storing custom post to DB:", err);
      setFeedPosts(prev => prev.filter(p => p.id !== localPostId));
      triggerAlert(describeWriteFailure(err, "❌ Nie udało się zapisać wpisu. Spróbuj ponownie."));
    }
  }, [user, stats.level, resolveFriendUserIds, createPost, triggerAlert]);

  const handleTogglePostVisibility = useCallback(async (postId: string, nextVisibility: "private" | "friends" | "public") => {
    // Captured before the optimistic update below so a failed write can put
    // it back (independent round-9 audit) -- this used to update local
    // state optimistically and, on failure, only show an error toast
    // without ever reverting it: the post kept showing its NEW (intended)
    // visibility in the UI while the actual Firestore document silently
    // kept its OLD one, the same H9 "fake success" class of bug already
    // fixed for handleAddComment/handleReportPost elsewhere in this file.
    const previousPost = feedPosts.find(p => p.id === postId);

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
      if (previousPost) {
        setFeedPosts(prev => prev.map(post => (post.id === postId ? previousPost : post)));
      }
      triggerAlert(describeWriteFailure(err, "Wystąpił błąd podczas zapisywania widoczności w bazie danych."));
    }
  }, [feedPosts, resolveFriendUserIds, triggerAlert]);

  // audit (independent review, 6th audit round): this already avoided the
  // H9 "fake success" anti-pattern internally, but its caller
  // (Community.tsx's report-modal submit handler) didn't know that --  it
  // fired this off without awaiting it, showed its OWN "thank you, sent
  // for review" toast unconditionally, and hid the reported post from the
  // reporter's own view immediately, all before this function's real
  // outcome was known. Every successful report showed the identical toast
  // TWICE (this function's own success toast, byte-for-byte the same
  // string, on top of the caller's), and on failure the caller had
  // ALREADY told the user it worked and ALREADY hidden the post -- with
  // nothing ever actually recorded, and no way to report it again since
  // it stayed hidden for the rest of the session. Now returns whether the
  // report actually succeeded so the caller can react correctly instead
  // of assuming.
  const handleReportPost = useCallback(async (postId: string, reason: string, explanation: string): Promise<boolean> => {
    // audit (independent review, 2026-09-07): this used to show the
    // "thank you, submitted" success message for local/not-yet-synced posts
    // and signed-out sessions, then return WITHOUT ever writing a `reports`
    // doc -- moderation never saw the report, and the reporter had no way
    // to know it never actually went through (the H9 anti-pattern the rest
    // of this file's mutation handlers already avoid).
    if (postId.startsWith("local_post_") || !auth.currentUser) {
      triggerAlert("❌ Ten wpis jeszcze się nie zsynchronizował z serwerem. Odczekaj chwilę i spróbuj zgłosić ponownie.");
      return false;
    }
    try {
      const postRef = doc(db, "posts", postId);
      const postSnap = await getDoc(postRef);
      if (!postSnap.exists()) {
        triggerAlert("❌ Nie udało się znaleźć tego wpisu -- mógł zostać już usunięty.");
        return false;
      }
      const postData = postSnap.data();
      // Batches with a rate_limits/{uid}.lastReportAt write (audit #18):
      // this collection reaches the admin moderation queue like
      // notifications/deletions_feedback do, but previously had no rate
      // limit at all, unlike either of those.
      const reportRef = doc(collection(db, "reports"));
      const batch = writeBatch(db);
      batch.set(reportRef, {
        reportedPostId: postId,
        reporterId: auth.currentUser.uid,
        reportedBy: auth.currentUser.uid,
        reporterName: user?.name || "Użytkownik",
        reason,
        explanation: explanation || "",
        status: "pending",
        postContent: postData.content || "",
        postAuthor: postData.authorName || "",
        authorOfPostId: postData.authorId || "",
        createdAt: serverTimestamp()
      });
      batch.set(doc(db, "rate_limits", auth.currentUser.uid), { lastReportAt: serverTimestamp() }, { merge: true });
      await batch.commit();
      triggerAlert("Dziękujemy, zgłoszenie zostało przesłane do weryfikacji.");
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, "reports");
      triggerAlert(describeWriteFailure(err, "❌ Nie udało się przesłać zgłoszenia. Spróbuj ponownie."));
      return false;
    }
  }, [user, triggerAlert]);

  // Audit round 20 (Google Play AI-generated content policy): users must be
  // able to flag offensive AI output in-app. Reuses the reports queue (same
  // schema/rules as post reports); postId is a synthetic "ai-challenge-..."
  // id, postAuthor marks the source as AI, so AdminPanel shows it as-is.
  const handleReportAiContent = useCallback(async (challenge: Challenge): Promise<boolean> => {
    if (!auth.currentUser) return false;
    try {
      const reportRef = doc(collection(db, "reports"));
      const batch = writeBatch(db);
      batch.set(reportRef, {
        postId: `ai-challenge-${String(challenge.id || "unknown").slice(0, 100)}`,
        reporterId: auth.currentUser.uid,
        reportedBy: auth.currentUser.uid,
        reporterName: (user?.name || "Użytkownik").slice(0, 100),
        reason: "Nieodpowiednia treść AI",
        explanation: "",
        status: "pending",
        postContent: `${challenge.title || ""}\n\n${challenge.description || ""}`.slice(0, 5000),
        postAuthor: "AI (Google Gemini)",
        createdAt: serverTimestamp()
      });
      batch.set(doc(db, "rate_limits", auth.currentUser.uid), { lastReportAt: serverTimestamp() }, { merge: true });
      await batch.commit();
      triggerAlert("Dziękujemy! Zgłoszenie treści AI trafiło do weryfikacji. Możesz też wylosować inne wyzwanie.");
      return true;
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, "reports");
      triggerAlert(describeWriteFailure(err, "❌ Nie udało się przesłać zgłoszenia. Spróbuj ponownie."));
      return false;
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

  // Goal Setting and Tracking Management.
  // audit (independent review, 4th audit round): this used to `setDoc`
  // straight to Firestore -- firestore.rules' goals `create` rule could only
  // ever type-check the document, with no way to see the caller's
  // premiumPlan or count their existing active goals, so GoalsView.tsx's
  // "free plan = 1 active goal" limit was enforced ONLY by disabling the
  // "add goal" button client-side; a direct write bypassed it entirely.
  // createSmartGoal (Cloud Function, Admin SDK) is the real gate now --
  // firestore.rules' `goals` create rule is `if false`, so this is the only
  // path left for a signed-in user to create one.
  const handleAddGoal = useCallback(async (newGoal: SmartGoal) => {
    if (!auth.currentUser) {
      setGoals(prev => {
        if (prev.some(g => g.id === newGoal.id)) return prev;
        const updated = [...prev, newGoal];
        localStorage.setItem("dc_goals", JSON.stringify(updated));
        return updated;
      });
      triggerAlert("Zapisano nowy cel SMART lokalnie! Trzymamy kciuki! 🎯");
      return;
    }

    // Optimistic local echo for instant feedback -- the goals onSnapshot
    // listener elsewhere in this file reconciles it against the real,
    // server-created doc shortly after a successful call; a rejection
    // (e.g. the free-tier limit) rolls this specific entry back below
    // instead of leaving a goal in the UI that was never actually created.
    setGoals(prev => (prev.some(g => g.id === newGoal.id) ? prev : [...prev, newGoal]));

    try {
      const callCreateSmartGoal = httpsCallable(functions, "createSmartGoal", { timeout: CALLABLE_TIMEOUT_MS });
      await callCreateSmartGoal({
        title: newGoal.title,
        measurable: newGoal.measurable,
        achievable: newGoal.achievable,
        relevance: newGoal.relevance,
        category: newGoal.category,
        targetDate: newGoal.targetDate,
        steps: newGoal.steps.map(s => ({ title: s.title }))
      });
      triggerAlert("Dodano nowy cel SMART! Trzymamy kciuki! 🎯");
    } catch (err: any) {
      setGoals(prev => prev.filter(g => g.id !== newGoal.id));
      handleFirestoreError(err, OperationType.CREATE, "goals");
      const code = String(err?.code || "");
      if (code.includes("resource-exhausted")) {
        triggerAlert(err?.message || "Osiągnąłeś limit darmowych celów SMART. Przejdź na Premium, by dodać ich więcej. 🔒");
      } else {
        triggerAlert("Nie udało się dodać celu SMART. Spróbuj ponownie. ❌");
      }
    }
  }, [triggerAlert]);

  const handleToggleGoalStep = useCallback(async (goalId: string, stepId: string) => {
    // MEDIUM fix (security/perf audit round 15): the "Krok zaliczony!" toast
    // used to fire synchronously inside this optimistic update, before the
    // Firestore transaction below even started, and the catch block only
    // logged via handleFirestoreError -- neither rolling the toggle back nor
    // telling the user anything. A failed write (offline, a rate-limit
    // rejection after coming back online) left the step showing completed
    // in the UI, with a "success" toast already shown, while the server's
    // copy silently stayed unchanged until the next full reload reverted it
    // with no explanation. previousGoals/nextVal are captured as a side
    // effect of the updater below (rather than reading the `goals` state
    // directly) so this handler doesn't need `goals` in its own dependency
    // array, matching this function's existing closure-avoidance style.
    let previousGoals: SmartGoal[] = [];
    let nextVal = false;
    let stepFound = false;
    setGoals(prev => {
      previousGoals = prev;
      const updated = prev.map(g => {
        if (g.id === goalId) {
          const updatedSteps = g.steps.map(s => {
            if (s.id === stepId) {
              nextVal = !s.completed;
              stepFound = true;
              if (nextVal) {
                feedback.success();
                feedback.playSuccess();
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
        // audit (independent review, 2026-09-07): used to be a plain
        // getDoc() + updateDoc() -- a classic read-modify-write race. Two
        // quick actions on the same goal (toggling two steps back to back,
        // or a toggle racing handleAddStepToGoal's own read-modify-write
        // below) could both read the same pre-change snapshot, and the
        // second updateDoc() would silently overwrite the first's change
        // instead of building on it. runTransaction retries automatically
        // against whatever the document's current value actually is at
        // commit time, closing that window (same fix class as
        // handleAddComment's arrayUnion/increment migration, just via a
        // transaction here since toggling one element's field inside the
        // array -- not adding/removing a whole element -- isn't expressible
        // with arrayUnion alone).
        const goalRef = doc(db, "goals", goalId);
        await runTransaction(db, async (tx) => {
          const goalSnap = await tx.get(goalRef);
          if (!goalSnap.exists()) return;
          const steps = goalSnap.data().steps || [];
          const updatedSteps = steps.map((s: any) => {
            if (s.id === stepId) {
              return { ...s, completed: !s.completed };
            }
            return s;
          });
          const completedCount = updatedSteps.filter((s: any) => s.completed).length;
          const progress = updatedSteps.length > 0 ? (completedCount / updatedSteps.length) * 100 : 100;
          tx.update(goalRef, {
            steps: updatedSteps,
            progress: Math.min(Math.round(progress), 100)
          });
        });
        if (stepFound && nextVal) {
          triggerAlert("Krok zaliczony! Małe kroczki tworzą potężne nawyki. 🐾✨");
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `goals/${goalId}`);
        setGoals(previousGoals);
        localStorage.setItem("dc_goals", JSON.stringify(previousGoals));
        triggerAlert(describeWriteFailure(err, "❌ Nie udało się zaktualizować kroku. Spróbuj ponownie."));
      }
    } else if (stepFound && nextVal) {
      triggerAlert("Krok zaliczony! Małe kroczki tworzą potężne nawyki. 🐾✨");
    }
  }, [triggerAlert]);

  // Security/perf audit round 14 (MEDIUM): this used to only call
  // handleFirestoreError on a failed delete -- that helper only
  // console.error's (see its own comment in firebase.ts), never rolls back
  // the optimistic removal above or tells the user anything. A failed
  // delete (offline, permission-denied/rate-limit, flaky network) silently
  // vanished the goal from the UI while it still existed server-side (and
  // still counted toward the free-tier goal quota), with the user none the
  // wiser until the next full reload. Mirrors handleDeleteHabit's own
  // already-correct pattern right below: capture previous state, roll it
  // back + alert on failure.
  const handleDeleteGoal = useCallback(async (goalId: string) => {
    feedback.warning();
    feedback.playWarning();
    const previousGoals = goals;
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
        setGoals(previousGoals);
        localStorage.setItem("dc_goals", JSON.stringify(previousGoals));
        triggerAlert(describeWriteFailure(err, "❌ Nie udało się usunąć celu. Spróbuj ponownie."));
      }
    } else {
      triggerAlert("Usunięto cel.");
    }
  }, [goals, triggerAlert]);

  const handleAddStepToGoal = useCallback(async (goalId: string, stepTitle: string) => {
    if (!stepTitle.trim()) return;
    const newStep: GoalStep = {
      id: `step-${Date.now()}`,
      title: stepTitle.trim(),
      completed: false
    };

    // MEDIUM fix (security/perf audit round 15): this optimistic update had
    // no rollback path at all -- a failed transaction (or one that found the
    // goal already deleted, `added === false`) only logged via
    // handleFirestoreError, leaving the new step permanently visible in the
    // UI even though it was never persisted, with local state diverged from
    // Firestore until the next full reload silently dropped it with no
    // explanation.
    let previousGoals: SmartGoal[] = [];
    setGoals(prev => {
      previousGoals = prev;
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
        // Same read-modify-write race as handleToggleGoalStep above, same
        // runTransaction fix (independent review, 2026-09-07).
        const goalRef = doc(db, "goals", goalId);
        const added = await runTransaction(db, async (tx) => {
          const goalSnap = await tx.get(goalRef);
          if (!goalSnap.exists()) return false;
          const steps = goalSnap.data().steps || [];
          const updatedSteps = [...steps, newStep];
          const completedCount = updatedSteps.filter((s: any) => s.completed).length;
          const progress = updatedSteps.length > 0 ? (completedCount / updatedSteps.length) * 100 : 100;
          tx.update(goalRef, {
            steps: updatedSteps,
            progress: Math.min(Math.round(progress), 100)
          });
          return true;
        });
        if (added) {
          triggerAlert("Dodano nowy krok do celu SMART!");
        } else {
          setGoals(previousGoals);
          localStorage.setItem("dc_goals", JSON.stringify(previousGoals));
          triggerAlert("❌ Nie udało się dodać kroku -- ten cel już nie istnieje.");
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `goals/${goalId}`);
        setGoals(previousGoals);
        localStorage.setItem("dc_goals", JSON.stringify(previousGoals));
        triggerAlert(describeWriteFailure(err, "❌ Nie udało się dodać kroku. Spróbuj ponownie."));
      }
    } else {
      triggerAlert("Dodano nowy krok do celu SMART!");
    }
  }, [triggerAlert]);

  // Habit Tracking and Progressive Overload Management. currentStreak/
  // lastCompletedAt/level/targetValue are no longer client-writable
  // (firestore.rules, independent review 2026-09-07) -- they used to be
  // direct updateDoc() writes here, "proven" to awardRewardXp only by
  // reading those same client-writable fields back, which meant the proof
  // could be fabricated (write any currentStreak/lastCompletedAt directly,
  // then claim XP for it repeatedly). All three actions below now call
  // functions/src/completeHabitAction.ts, the only path that can advance
  // those fields, and reconcile local state with its authoritative result
  // instead of writing a client-guessed value directly.
  const handleCompleteHabit = useCallback(async (habitId: string) => {
    if (!auth.currentUser) return;
    if (!isOnline) {
      triggerAlert("Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.");
      return;
    }
    const completedHabitTitle = habits.find(h => h.id === habitId)?.title ?? "";

    // Security/perf audit (2026-09-18): this used to update local state
    // (advanced streak) AND persist it to localStorage AND show the "+15 XP"
    // success toast all BEFORE the network call -- the exact false-success-
    // offline bug already fixed for handleCompleteChallenge (see that
    // function's own comment, independent audit round 8): a user completing
    // a habit while offline saw an immediate, persisted "success" that the
    // server never confirmed, and if the app closed before the catch block
    // below ran (a real possibility offline -- httpsCallable has no local
    // queue the way a direct Firestore write would), that false state simply
    // stuck. No optimistic update happens now; completeHabitAction.ts is the
    // only source of truth for the new streak/level.
    try {
      const callCompleteHabitAction = httpsCallable(functions, "completeHabitAction", { timeout: CALLABLE_TIMEOUT_MS });
      const response = await callCompleteHabitAction({ habitId, action: "complete" });
      const result = response.data as CompleteHabitActionResult;
      setHabits(prev => {
        const updated = prev.map(h => h.id === habitId ? { ...h, ...result.habit } : h);
        localStorage.setItem("dc_habits", JSON.stringify(updated));
        return updated;
      });
      if (result.user) {
        setStats(prev => ({ ...prev, ...result.user }));
        setUser(prev => prev ? { ...prev, weeklyXp: result.user!.weeklyXp, lastXpUpdateWeek: result.user!.lastXpUpdateWeek } : null);
      }
      triggerAlert(result.xpAwarded > 0
        ? `Nawyk "${completedHabitTitle}" zaliczony na dziś! +${result.xpAwarded} XP ⚡`
        : `Nawyk "${completedHabitTitle}" zaliczony na dziś! (dzienny limit XP za nawyki osiągnięty)`);
    } catch (err) {
      console.error("Error completing habit:", err);
      const code = (err as { code?: string })?.code;
      triggerAlert(code === "functions/failed-precondition" || code === "functions/already-exists"
        ? (err as Error).message
        : "Nie udało się zaliczyć nawyku. Spróbuj ponownie.");
    }
  }, [habits, triggerAlert, isOnline]);

  const handleLevelUpHabit = useCallback(async (habitId: string) => {
    if (!auth.currentUser) return;
    if (!isOnline) {
      triggerAlert("Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.");
      return;
    }
    const currentHabit = habits.find(h => h.id === habitId);
    const habitTitle = currentHabit?.title ?? "";
    const nextLevel = (currentHabit?.level ?? 1) + 1;

    // Security/perf audit (2026-09-18): no optimistic local update before
    // the network call -- same false-success-offline fix as
    // handleCompleteHabit above.
    try {
      const callCompleteHabitAction = httpsCallable(functions, "completeHabitAction", { timeout: CALLABLE_TIMEOUT_MS });
      const response = await callCompleteHabitAction({ habitId, action: "levelup" });
      const result = response.data as CompleteHabitActionResult;
      setHabits(prev => {
        const updated = prev.map(h => h.id === habitId ? { ...h, ...result.habit } : h);
        localStorage.setItem("dc_habits", JSON.stringify(updated));
        return updated;
      });
      if (result.user) {
        setStats(prev => ({ ...prev, ...result.user }));
        setUser(prev => prev ? { ...prev, weeklyXp: result.user!.weeklyXp, lastXpUpdateWeek: result.user!.lastXpUpdateWeek } : null);
      }
      triggerAlert(`Gratulacje! Nawyk "${habitTitle}" wszedł na Poziom ${nextLevel}! Cel wzrósł o 10%. +50 XP bonusu! 🚀🎯`);
    } catch (err) {
      console.error("Error leveling up habit:", err);
      triggerAlert("Nie udało się przeprowadzić awansu poziomu. Spróbuj ponownie.");
    }
  }, [habits, triggerAlert, isOnline]);

  const handleKeepCurrentHabit = useCallback(async (habitId: string) => {
    if (!auth.currentUser) return;
    if (!isOnline) {
      triggerAlert("Brak połączenia z internetem. Sprawdź sieć i spróbuj ponownie.");
      return;
    }
    const habitTitle = habits.find(h => h.id === habitId)?.title ?? "";

    // Security/perf audit (2026-09-18): no optimistic local update before
    // the network call -- same false-success-offline fix as
    // handleCompleteHabit above.
    try {
      const callCompleteHabitAction = httpsCallable(functions, "completeHabitAction", { timeout: CALLABLE_TIMEOUT_MS });
      const response = await callCompleteHabitAction({ habitId, action: "keep" });
      const result = response.data as CompleteHabitActionResult;
      setHabits(prev => {
        const updated = prev.map(h => h.id === habitId ? { ...h, ...result.habit } : h);
        localStorage.setItem("dc_habits", JSON.stringify(updated));
        return updated;
      });
      triggerAlert(`Wybrałeś pozostanie przy obecnej trudności dla "${habitTitle}". Kontynuuj wspaniałą serię! 💪`);
    } catch (err) {
      console.error("Error keeping current habit:", err);
      triggerAlert("Nie udało się zapisać wyboru. Spróbuj ponownie.");
    }
  }, [habits, triggerAlert, isOnline]);

  // Custom-habits feature: createHabit (Cloud Function, Admin SDK) is the
  // only writer for new habits -- firestore.rules' `habits` create rule is
  // `if false`, the same free/premium-limit-enforcement pattern already
  // used for handleAddGoal/createSmartGoal. Habits are realtime via the
  // onSnapshot listener above, so a successful call needs no optimistic
  // local insert -- the new habit appears as soon as the listener's next
  // snapshot arrives. Rethrows on failure so the caller (the add/edit
  // modal) can decide whether to stay open instead of closing on an error.
  const handleAddHabit = useCallback(async (title: string, targetValue: number, unit: string) => {
    if (!auth.currentUser) {
      triggerAlert("Musisz być zalogowany, aby dodać nawyk.");
      return;
    }
    try {
      const callCreateHabit = httpsCallable(functions, "createHabit", { timeout: CALLABLE_TIMEOUT_MS });
      await callCreateHabit({ title, targetValue, unit });
      triggerAlert(`Dodano nowy nawyk: "${title}"! 🎯`);
    } catch (err: any) {
      console.error("Error creating habit:", err);
      const code = String(err?.code || "");
      triggerAlert(
        code.includes("resource-exhausted")
          ? (err?.message || "Osiągnąłeś limit nawyków. Przejdź na Premium, aby dodać więcej. 🔒")
          : (err?.message || "Nie udało się dodać nawyku. Spróbuj ponownie. ❌")
      );
      throw err;
    }
  }, [triggerAlert]);

  // title/targetValue/unit are directly client-editable (firestore.rules'
  // `habits` update rule), unlike currentStreak/level/active, which stay
  // Cloud-Function-only. Blocked server-side (and by the rule itself) on a
  // frozen habit -- the modal that calls this never offers editing one.
  const handleEditHabit = useCallback(async (habitId: string, title: string, targetValue: number, unit: string) => {
    if (!auth.currentUser) return;
    try {
      await updateDoc(doc(db, "habits", habitId), { title, targetValue, unit });
      triggerAlert("Zaktualizowano nawyk. ✏️");
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `habits/${habitId}`);
      triggerAlert("Nie udało się zaktualizować nawyku. Spróbuj ponownie. ❌");
      throw err;
    }
  }, [triggerAlert]);

  // Mirrors handleDeleteGoal's exact pattern: optimistic local removal
  // (habits state is realtime via onSnapshot, but that only re-syncs on
  // the NEXT snapshot -- a failed delete leaves stale local state without
  // an explicit rollback) with a rollback on failure. Deleting is always
  // allowed regardless of active state -- the documented way for a
  // downgraded user to get back under the free limit.
  const handleDeleteHabit = useCallback(async (habitId: string) => {
    if (!auth.currentUser) return;
    feedback.warning();
    feedback.playWarning();
    const previousHabits = habits;
    setHabits(prev => prev.filter(h => h.id !== habitId));
    try {
      await deleteDoc(doc(db, "habits", habitId));
      triggerAlert("Usunięto nawyk.");
    } catch (err) {
      console.error("Error deleting habit:", err);
      setHabits(previousHabits);
      triggerAlert("Nie udało się usunąć nawyku. Spróbuj ponownie. ❌");
    }
  }, [habits, triggerAlert]);

  // audit (post-merge review, finding #8): this used to swallow a failed
  // createPost/fanOutPostToTimelines call with only a console.error -- no
  // rollback of the optimistic setFeedPosts insert, and no way for its
  // caller (handleSubmitReflection) to know it had failed, so that caller
  // unconditionally showed "Pomyślnie zapisano dzisiejszą refleksję!" even
  // when the share-to-feed half had silently failed (e.g. the 10s
  // lastPostAt rate-limit cooldown, if the user had just manually posted).
  // Now mirrors handleAddPost's audit H9 pattern: roll back the optimistic
  // insert on failure and report the actual outcome to the caller instead
  // of hiding it.
  const handlePublishAutomaticReflectionPost = useCallback(async (title: string, content: string): Promise<boolean> => {
    if (!auth.currentUser) {
      console.warn("No authenticated user found for automatic reflection post.");
      return false;
    }
    const localPostId = `local_post_reflection_${Date.now()}`;
    try {
      const activePseudonim = user?.nickname || user?.name?.toLowerCase().replace(/\s+/g, "") || auth.currentUser?.email?.split("@")[0] || "uzytkownik";
      const newPost = {
        authorId: auth.currentUser.uid, // STRICT ENFORCEMENT: auth.currentUser.uid only, no fallbacks
        authorName: user?.name || "Użytkownik",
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
          id: localPostId,
          ...newPost
        } as unknown as FeedPost,
        ...prev
      ]);

      await createPost(newPost);
      return true;
    } catch (err) {
      console.error(err);
      setFeedPosts(prev => prev.filter(p => p.id !== localPostId));
      return false;
    }
  }, [user, stats.level, resolveFriendUserIds, createPost]);

  // MEDIUM fix (security/perf audit round 15): this optimistic setReflections
  // update had no rollback path -- a failed setDoc only logged via
  // handleFirestoreError, leaving the reflection permanently visible in the
  // UI (ReflectionPanel swaps to its read-only "already submitted" view as
  // soon as local state includes it) even though it was never persisted,
  // with no way to retry since that view has no submit button. Now returns
  // whether the reflection was actually persisted so ReflectionPanel
  // (Dashboard.tsx) can guard against a double submit firing two separate
  // setDoc calls with two different refIds before its own re-render swaps
  // the form away -- see that component's own comment.
  const handleSubmitReflection = useCallback(async (content: string, sharedWithPartner: boolean, sharedWithCoach: boolean): Promise<boolean> => {
    if (!currentChallenge) return false;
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
    let previousReflections: DailyReflection[] = [];
    let wasAdded = false;
    setReflections(prev => {
      previousReflections = prev;
      // Prevent duplicates
      if (prev.some(r => r.id === refId || r.challengeId === currentChallenge.id)) return prev;
      wasAdded = true;
      return [...prev, newReflection];
    });

    if (auth.currentUser) {
      try {
        await setDoc(doc(db, "reflections", refId), {
          ...newReflection,
          userId: auth.currentUser.uid
        });

        // If shared with partner, post it to the community feed too! The
        // reflection document itself (above) already persisted successfully
        // by this point regardless -- only the optional feed-share half can
        // fail here, so a failure gets its own, separate message rather
        // than silently claiming full success (audit H9-style, finding #8).
        let feedShareFailed = false;
        if (sharedWithPartner) {
          const publishedToFeed = await handlePublishAutomaticReflectionPost(currentChallenge.title, content);
          feedShareFailed = !publishedToFeed;
        }
        if (feedShareFailed) {
          triggerAlert("Zapisano refleksję, ale nie udało się udostępnić jej na tablicy. Spróbuj udostępnić ponownie później.");
        } else {
          triggerAlert("Pomyślnie zapisano dzisiejszą refleksję! 💭");
        }
        return true;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, `reflections/${refId}`);
        if (wasAdded) {
          setReflections(previousReflections);
        }
        triggerAlert(describeWriteFailure(err, "❌ Nie udało się zapisać refleksji. Spróbuj ponownie."));
        return false;
      }
    } else {
      // Save locally only for fallback/guest status
      const savedReflections = localStorage.getItem("dc_reflections");
      const localRefs = savedReflections ? JSON.parse(savedReflections) : [];
      if (!localRefs.some((r: any) => r.challengeId === currentChallenge.id)) {
        localStorage.setItem("dc_reflections", JSON.stringify([...localRefs, newReflection]));
      }
      triggerAlert("Zapisano refleksję lokalnie w pamięci urządzenia! 💭");
      return true;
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
    // audit (post-merge review, finding #14): this endpoint now requires
    // auth (server.ts) and reads email/userId from the verified token
    // itself, not the request body -- send the caller's own ID token.
    //
    // MEDIUM fix (security/perf audit round 15): this fetch() had no
    // timeout -- same fix class already applied to /api/challenge/generate
    // above (see that call's own comment). Unlike that endpoint,
    // /api/subscription/cancel does no slow work of its own (a synchronous
    // in-memory append, server.ts), so a hung request here can only mean the
    // request never reached a healthy instance at all -- 10s is generous
    // for that case without leaving presentCustomerCenter() below blocked
    // indefinitely by a dead connection.
    try {
      const idToken = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      const abortController = new AbortController();
      const abortTimer = setTimeout(() => abortController.abort(), 10_000);
      try {
        await fetch(getApiUrl("/api/subscription/cancel"), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(idToken ? { Authorization: `Bearer ${idToken}` } : {})
          },
          body: JSON.stringify({
            reason: reason,
            cancelledAt: new Date().toISOString()
          }),
          signal: abortController.signal,
        });
      } finally {
        clearTimeout(abortTimer);
      }
    } catch (e) {
      console.error("Failed sending cancellation feedback to server:", e);
    }

    if (isNativeApp()) {
      await revenueCatService.presentCustomerCenter();
      triggerAlert("Zarządzaj lub anuluj subskrypcję w panelu, który się właśnie otworzył. Zmiana będzie widoczna w aplikacji po chwili.");
    } else {
      triggerAlert("Zarządzanie subskrypcją jest dostępne w aplikacji mobilnej (iOS/Android).");
    }
  }, [triggerAlert]);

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

  // Audit round 20 (App Store 3.1.1): restore outside the paywall.
  const handleRestorePurchases = useCallback(async () => {
    if (!isNativeApp()) {
      triggerAlert("Przywracanie zakupów jest dostępne w aplikacji mobilnej (iOS/Android).");
      return;
    }
    try {
      const restored = await revenueCatService.restorePurchases(auth.currentUser?.uid);
      if (restored) {
        await handleSetIsPro(true);
        triggerAlert("Przywrócono Twój pakiet Premium! 🎉");
      } else {
        triggerAlert("Nie znaleziono aktywnych zakupów powiązanych z Twoim kontem sklepu.");
      }
    } catch (error) {
      console.error("[RevenueCat] Restore failed:", error);
      triggerAlert("Nie udało się przywrócić zakupów. Spróbuj ponownie za chwilę.");
    }
  }, [triggerAlert, handleSetIsPro]);

  const handleLogout = useCallback(async () => {
    try {
      // Best-effort, bounded: never let a slow/offline write block logout.
      const loggingOutUid = auth.currentUser?.uid;
      if (loggingOutUid) {
        await Promise.race([
          clearPushTokenForLogout(loggingOutUid).catch((e) => console.warn("Failed to clear push token on logout:", e)),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      }
      await signOut(auth);
      // audit finding #40: clearAvatarCache() existed but nothing ever
      // called it -- a device switching between accounts kept the previous
      // account's cached avatar blob URLs alive in memory for the rest of
      // the session.
      void clearAvatarCache();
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
      // App Store release readiness review (independent audit round 7): the
      // sibling arrays above were all reset here, but blockedUserIds wasn't
      // -- on a shared device, a second account signing in within the same
      // tab session (before its own subscribeToBlockedUserIds snapshot
      // resolves) would briefly apply the PREVIOUS account's block list to
      // the new one's feed/comment filtering.
      setBlockedUserIds([]);
      // audit runda 10 (MEDIUM): same class of gap as blockedUserIds above,
      // just missed by that fix -- feedPosts held the previous account's
      // visible posts (including friends-only/private content that account
      // could see), and handleDeleteAccount below already clears it on its
      // own reset path. A second account signing in on the same device,
      // before its own fetchFeedPage() call resolves, could briefly see the
      // previous account's feed rendered under its own session.
      setFeedPosts([]);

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
      const exportFn = httpsCallable(functions, "exportUserData", { timeout: CALLABLE_TIMEOUT_MS_LONG });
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
      const isAppleUser = currentUser.providerData.some(p => p.providerId === "apple.com");
      try {
        if (isAppleUser && !isGoogleUser) {
          // Audit round 16 follow-up: Apple accounts have no password, so
          // they used to fall into the password branch below and could
          // never delete their account.
          triggerAlert("Wymagana bezpieczna re-autentykacja Apple.");
          const { OAuthProvider } = await import("firebase/auth");
          if (isNativeApp()) {
            const { FirebaseAuthentication } = await import("@capacitor-firebase/authentication");
            const result = await withAuthTimeout(FirebaseAuthentication.signInWithApple({}), "FirebaseAuthentication.signInWithApple()");
            if (!result.credential?.idToken) {
              throw new Error("Nie udało się pobrać tokenu autoryzacji Apple w trybie natywnym.");
            }
            const credential = new OAuthProvider("apple.com").credential({
              idToken: result.credential.idToken,
              rawNonce: result.credential.nonce,
            });
            await reauthenticateWithCredential(currentUser, credential);
          } else {
            const result = await signInWithPopup(auth, appleProvider);
            const credential = OAuthProvider.credentialFromResult(result);
            if (credential) await reauthenticateWithCredential(currentUser, credential);
          }
        } else if (isGoogleUser) {
          triggerAlert("Wymagana bezpieczna re-autentykacja Google. Autoryzuj działanie w otwartym oknie.");
          let credential;
          if (isNativeApp()) {
            const { FirebaseAuthentication } = await import("@capacitor-firebase/authentication");
            const result = await withAuthTimeout(FirebaseAuthentication.signInWithGoogle({}), "FirebaseAuthentication.signInWithGoogle()");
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
      // deleteUserAccount requires a sign-in from the last 5 minutes
      // (auth_time); make sure the callable carries the token minted by the
      // re-authentication above, not an older cached one.
      await currentUser.getIdToken(true);
      const deleteAccountFn = httpsCallable(functions, "deleteUserAccount", { timeout: CALLABLE_TIMEOUT_MS_LONG });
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
      // App Store release readiness review (independent audit round 7): same
      // gap as handleLogout above -- the sibling arrays were reset here but
      // blockedUserIds wasn't.
      setBlockedUserIds([]);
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
      const code = (err as { code?: string })?.code;
      triggerAlert(code === "functions/failed-precondition"
        ? (err as Error).message
        : "Wystąpił nieoczekiwany błąd podczas usuwania Twojego konta. Spróbuj powtórzyć operację lub zaloguj się ponownie.");
    }
  }, [triggerAlert]);

  const handleLoginMock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoggingIn) return;
    setLoginError(null);
    setUnconfirmedEmailToVerify(null);
    setIsLoggingIn(true);
    try {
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

      const credentials = await signInWithEmailAndPassword(auth, loginEmail, loginPassword);
      const userId = credentials.user.uid;
      const userDoc = await getDoc(doc(db, "users", userId));
      
      if (userDoc.exists()) {
        const userData = userDoc.data();
        if (await rejectIfBanned(userData)) return;
        const piiData = await fetchPrivatePii(userId);
        // audit H4/H1: see the same fix (and its rationale) on the Google
        // sign-in handler above -- src/domain/session.ts.
        const { loggedUser, stats: hydratedStats } = buildSessionFromUserData({
          userData,
          piiData,
          name: userData.name || credentials.user.displayName || "Użytkownik",
          nickname: userData.nickname || "",
          email: credentials.user.email || "",
          avatarUrl: userData.avatarUrl || "",
          createdAtFallback: "",
          monthlyXp: userData.monthlyXp || 0,
          lastXpUpdateMonth: userData.lastXpUpdateMonth || "",
          weeklyXp: userData.weeklyXp || 0,
          lastXpUpdateWeek: userData.lastXpUpdateWeek || "",
          defaultBadges: DEFAULT_BADGES
        });
        setUser(loggedUser);
        if (userData.friends && Array.isArray(userData.friends)) {
          setFriendsList(userData.friends);
        }
        isInitialFriendsLoaded.current = true;
        setStats(hydratedStats);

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
        await checkDailyChallengeAndGenerateIfNeeded(loggedUser, userData.streak || 0, userData.completedCount || 0, userData.currentChallenge || null, firestoreDrawn, !!userData.isRestDayActive, userData.restDayDate || "");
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
        // audit (independent review, 6th audit round -- caught live via a
        // runtime smoke test, not just static reading): every OTHER Firebase
        // Auth error code fell through to the raw, untranslated English SDK
        // string (e.g. "Firebase: Error (auth/network-request-failed).") in
        // an app that's otherwise fully localized to Polish end-to-end. A
        // real user hitting a flaky connection, a disabled account, or a
        // too-many-requests lockout during login saw English SDK internals
        // instead of a translated message.
        const code = String(error?.code || "");
        if (code === "auth/network-request-failed") {
          setLoginError("Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.");
        } else if (code === "auth/too-many-requests") {
          setLoginError("Zbyt wiele prób logowania. Odczekaj chwilę i spróbuj ponownie.");
        } else if (code === "auth/user-disabled") {
          setLoginError("To konto zostało zablokowane. Skontaktuj się z pomocą techniczną.");
        } else {
          setLoginError("Wystąpił błąd podczas logowania. Spróbuj ponownie za chwilę.");
        }
      }
    } finally {
      setIsLoggingIn(false);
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
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col md:flex-row items-center justify-center font-sans">
      
      {/* Side marketing text panel for wide desktop screens */}
      <div className="hidden lg:flex flex-col max-w-sm p-8 mr-8 space-y-4 font-sans">
        <div className="inline-flex items-center gap-2 bg-yellow-500/10 border border-yellow-500/20 px-3.5 py-1.5 rounded-full w-max">
          <Zap className="w-4 h-4 text-yellow-500 fill-yellow-500" />
          <span className="text-xs font-bold text-yellow-500 uppercase tracking-wider">Aplikacja Impuls</span>
        </div>
        <h1 className="text-4xl font-extrabold tracking-tight text-white leading-tight">
          Rozwijaj się z wyzwaniami <span className="bg-clip-text text-transparent bg-gradient-to-r from-indigo-400 via-purple-400 to-cyan-400 font-black uppercase tracking-wide">Impuls</span>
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

        {/* Security/perf audit (2026-09-18): persistent offline indicator --
            see isOnline's own comment for why this exists.
            audit (round 13): this used to share the alertText toast's exact
            `top-6` position (differing only by z-index) -- whenever both
            were visible at once, which happens exactly when an offline
            guard's triggerAlert fires while this banner is also showing,
            the toast completely covered the banner instead of the two being
            visible together as the original comment intended. Moved below
            the toast's approximate height so both stack visibly. */}
        {!isOnline && (
          <div className="fixed top-24 left-4 right-4 mx-auto z-[9998] bg-amber-950/95 backdrop-blur-md border border-amber-500/50 text-amber-100 font-medium text-xs rounded-xl px-4 py-3 shadow-2xl flex items-center gap-3 select-none max-w-sm transition-all font-sans">
            <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="flex-1 leading-snug text-left">Brak połączenia z internetem. Niektóre funkcje mogą być niedostępne.</span>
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
            <LoginScreen
              loginEmail={loginEmail}
              onChangeLoginEmail={(value) => {
                setLoginEmail(value);
                setLoginError(null);
                setUnconfirmedEmailToVerify(null);
              }}
              loginPassword={loginPassword}
              onChangeLoginPassword={(value) => {
                setLoginPassword(value);
                setLoginError(null);
              }}
              loginError={loginError}
              unconfirmedEmailToVerify={unconfirmedEmailToVerify}
              isSubmitting={isLoggingIn}
              onSubmit={handleLoginMock}
              onGoBack={() => setShowLogin(false)}
              onForgotPassword={() => setShowForgotPassword(true)}
              onGoogleSignIn={handleGoogleSignIn}
              onAppleSignIn={handleAppleSignIn}
              onRedirectToVerification={handleRedirectToVerification}
            />
          ) : (
            <WelcomeScreen
              currentSlide={currentSlide}
              onSelectSlide={setCurrentSlide}
              onCreateAccount={() => setShowOnboarding(true)}
              onGoToLogin={() => {
                setShowLogin(true);
                setShowOnboarding(false);
              }}
              onGoogleSignIn={handleGoogleSignIn}
              onAppleSignIn={handleAppleSignIn}
            />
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
                {emailVerifiedTick >= 0 && auth.currentUser && !auth.currentUser.emailVerified &&
                  auth.currentUser.providerData.some(p => p.providerId === "password") && auth.currentUser.email && (
                  <button
                    type="button"
                    onClick={() => setShowVerifyExistingEmail(true)}
                    className="w-full shrink-0 px-4 py-2 bg-amber-500/15 border-b border-amber-500/30 text-amber-200 text-xs font-semibold text-left"
                  >
                    ✉️ Potwierdź adres e-mail, aby publikować wpisy, komentować, reagować i korzystać z okresu próbnego. Dotknij, aby wysłać kod.
                  </button>
                )}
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
                      onAddHabit={handleAddHabit}
                      onEditHabit={handleEditHabit}
                      onDeleteHabit={handleDeleteHabit}
                      isPremiumForHabits={isPro}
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
                      // Audit round 16: the server now honours the 3-day
                      // trial too (functions/src/premium.ts reads the
                      // server-owned trial_starts record), so the
                      // trial-inclusive isPro is again exactly what
                      // completeChallenge.ts/createHabit.ts enforce.
                      hasServerPremiumBonus={isPro}
                      onReportAiContent={handleReportAiContent}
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
                      blockedUserIds={blockedUserIds}
                      onBlockUser={handleBlockUser}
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
                          blockedUserIds={blockedUserIds}
                          isPremium={premiumPlan === "premium"}
                        />
                      ) : (
                        <Leaderboard
                          allRegisteredUsers={registeredUsers}
                          onViewUserProfile={handleViewUserProfile}
                          onOpenNotifications={triggerAlert}
                          blockedUserIds={blockedUserIds}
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
                      subscriptionEndDate={subscriptionEndDate}
                      onResubscribe={handleResubscribe}
                      onDeleteAccount={handleDeleteAccount}
                      onExportData={handleExportData}
                      notificationsEnabled={user?.notifications_enabled}
                      onToggleNotifications={handleToggleNotifications}
                      aiConsent={user?.aiConsent === true}
                      onSetAiConsent={handleSetAiConsent}
                      onRequestAiConsent={handleRequestAiConsent}
                      onRestorePurchases={handleRestorePurchases}
                      notificationTime={user?.notification_time}
                      onUpdateNotificationTime={handleUpdateNotificationTime}
                      onStartTutorial={handleStartTutorial}
                      initialSubTab={profileInitialSubTab}
                      blockedUserIds={blockedUserIds}
                      onUnblockUser={handleUnblockUser}
                    />
                  )}
                  {activeTab === "admin" && isAdminUser(auth.currentUser?.email, auth.currentUser?.uid) && (
                    <AdminPanel onOpenNotifications={triggerAlert} />
                  )}
                </Suspense>
                </div>

                {/* Glowing Phone bottom navigation taskbar tabs */}
                <div className={`absolute bottom-0 inset-x-0 bg-slate-950/95 border-t border-slate-900 px-6 backdrop-blur-md ${isNativeApp() ? "pb-7 pt-4" : "py-2.5"} ${isWalkthroughActive ? "z-[60]" : "z-30"}`}>
                  {/* audit runda 10 (MEDIUM): justify-between alone never
                    guaranteed a minimum gap between labels -- at 360px-wide
                    screens (a common Android width, and this row can hold 7
                    buttons for admins) the labels touched with 0px between
                    them, measured precisely via getBoundingClientRect(). The
                    added gap-1 is a CSS-guaranteed minimum on top of
                    justify-between's own distribution, not dependent on
                    exact label widths. */}
                <div className="flex justify-between items-center gap-1 text-slate-500">

                    {/* Home Widget tab */}
                    <button
                      id="tab-home"
                      onClick={() => handleTabClick("home")}
                      className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                        activeTab === "home" ? "text-indigo-400" : "hover:text-slate-200"
                       } ${getWalkthroughTabClasses("tab-home")}`}
                    >
                      <Flame className={`w-5 h-5 ${activeTab === "home" ? "fill-indigo-400 text-indigo-400" : ""}`} />
                      <span className="text-[10px] font-bold whitespace-nowrap">Wyzwanie</span>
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
                      <span className="text-[10px] font-bold whitespace-nowrap">Społeczność</span>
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
                      <span className="text-[10px] font-bold whitespace-nowrap">Ranking</span>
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
                      <span className="text-[10px] font-bold whitespace-nowrap">Pojedynki</span>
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
                      {/* audit runda 10 (MEDIUM): shortened from "Cele SMART" --
                          it alone was wide enough to wrap onto 3 lines at
                          360px while its 5-6 siblings stayed on one, making
                          this one button visibly taller than the rest. The
                          full name "Cele SMART" is still used everywhere
                          else in the app (WalkthroughContext tooltip,
                          AnalyticsDashboard, PomodoroTimer) -- only this
                          space-constrained tab-bar label is abbreviated,
                          same as every other tab here already uses a short
                          single word instead of its full feature name. */}
                      <span className="text-[10px] font-bold whitespace-nowrap">Cele</span>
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
                      <span className="text-[10px] font-bold whitespace-nowrap">Profil</span>
                    </button>

                    {/* Admin Panel Tab */}
                    {isAdminUser(auth.currentUser?.email, auth.currentUser?.uid) && (
                      <button
                        id="tab-admin"
                        onClick={() => setActiveTab("admin")}
                        className={`flex flex-col items-center justify-center gap-1 cursor-pointer transition-all ${
                          activeTab === "admin" ? "text-red-400" : "hover:text-slate-200"
                        }`}
                      >
                        <Shield className={`w-5 h-5 ${activeTab === "admin" ? "text-red-400 fill-red-400/20" : ""}`} />
                        <span className="text-[10px] font-bold whitespace-nowrap">Admin</span>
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
                     typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && user?.notification_token
                       ? "bg-slate-900/95 border-emerald-500/50 text-emerald-400 shadow-lg shadow-emerald-500/10"
                       : "bg-slate-900/90 border-slate-800 text-slate-300 hover:text-white"
                   }`}
                   title="Powiadomienia"
                 >
                   <Bell className={`w-5 h-5 ${
                     typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted" && user?.notification_token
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
                                if (notif.type === "league_announcement") {
                                  // Audit round 18: league results used to open the
                                  // community feed as if they were a comment.
                                  setActiveTab("leaderboard");
                                  setRankingSubTab("leagues");
                                  setShowNotificationsModal(false);
                                  return;
                                }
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
                                  ) : notif.type === "league_announcement" ? (
                                    <span className="text-amber-400 text-xs">🏆</span>
                                  ) : (
                                    <span className="text-indigo-400 text-xs">💬</span>
                                  )}
                                </div>
                                <div className="flex-1 min-w-0">
                                  {notif.type === "league_announcement" ? (
                                    <>
                                      <p className="text-xs font-bold leading-snug text-amber-300">{notif.title || "Liga"}</p>
                                      {notif.content && (
                                        <p className="text-[11px] text-slate-400 mt-1 leading-snug">{notif.content}</p>
                                      )}
                                    </>
                                  ) : (
                                    <>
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
                                    </>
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
                {showAiConsentModal && (
                  <AiConsentModal onAccept={handleAcceptAiConsent} onDecline={handleDeclineAiConsent} />
                )}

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
                          className="w-full py-3 rounded-full bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-xs tracking-wider uppercase cursor-pointer transition-all shadow-md text-center"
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
              socialEmail={auth.currentUser?.email ?? null}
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

        {showVerifyExistingEmail && auth.currentUser?.email && (
          <div className="absolute inset-0 z-40 bg-slate-950 flex flex-col justify-between overflow-y-auto">
            <EmailConfirmation
              email={auth.currentUser.email}
              getAuthToken={async () => (auth.currentUser ? auth.currentUser.getIdToken() : null)}
              onConfirmSuccess={async () => {
                if (auth.currentUser) {
                  await auth.currentUser.reload();
                  await auth.currentUser.getIdToken(true);
                }
                setShowVerifyExistingEmail(false);
                setEmailVerifiedTick(t => t + 1);
              }}
              onBackToRegister={() => setShowVerifyExistingEmail(false)}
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
          <GoogleAuthErrorModal
            errorDetail={googleAuthErrorDetail}
            onClose={() => setGoogleAuthErrorDetail(null)}
          />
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
          blockedUserIds={blockedUserIds}
          onBlockUser={handleBlockUser}
          onUnblockUser={handleUnblockUser}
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

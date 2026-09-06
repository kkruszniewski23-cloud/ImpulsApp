import { Purchases, LOG_LEVEL } from "@revenuecat/purchases-capacitor";
import { RevenueCatUI } from "@revenuecat/purchases-capacitor-ui";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { isNativeApp } from "./api";

// Trims an identifier for log lines -- enough to correlate log entries
// during debugging without putting the full Firebase UID into device
// console output / adb logcat (audit E6).
function truncateId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id;
}

const FALLBACK_TEST_API_KEY = "test_lOMjkymnjoYSuQLUapdlxDlpbLw";

// audit finding #41: this used to fall back to the test key unconditionally
// and silently in every build, dev or production -- a production build
// missing VITE_REVENUECAT_API_KEY (a misconfigured CI pipeline, a missing
// secret) would ship wired to a throwaway test RevenueCat project instead
// of surfacing a fixable configuration error anywhere. Only dev builds get
// the quiet fallback now (matching firebase.ts's initAppCheck: warn and
// keep working locally); a production build without the real key logs
// loudly instead, since that's the only signal available client-side (no
// Sentry wired up here) short of hard-crashing the whole app over a
// monetization misconfiguration.
function resolveRevenueCatApiKey(): string {
  const envKey = import.meta.env.VITE_REVENUECAT_API_KEY as string | undefined;
  if (envKey) return envKey;
  if (import.meta.env.DEV) {
    console.warn("[RevenueCat] VITE_REVENUECAT_API_KEY not set -- using a test API key for local development only. See .env.example.");
  } else {
    console.error("[RevenueCat] VITE_REVENUECAT_API_KEY is not set in a production build -- falling back to a TEST API key. Purchases will not work correctly. Fix the build configuration before shipping.");
  }
  return FALLBACK_TEST_API_KEY;
}

// Configuration for RevenueCat
export const REVENUECAT_CONFIG = {
  apiKey: resolveRevenueCatApiKey(),
  entitlementId: "Impuls App Pro",
  products: {
    monthly: "monthly",
    threeMonths: "3Months",
    sixMonths: "6Months"
  }
};

/**
 * Impuls ships as an iOS/Android app only -- the web build is a development
 * preview, not a real purchase surface. There is no RevenueCat web checkout
 * here on purpose. Premium status on web is still read from Firestore's
 * `premiumPlan` field (kept current by the RevenueCat webhook) purely so a
 * browser preview reflects an account's real, mobile-purchased status.
 */
async function checkWebPremiumStatusFromFirestore(uid: string): Promise<boolean> {
  try {
    const userDoc = await getDoc(doc(db, "users", uid));
    return userDoc.exists() && userDoc.data()?.premiumPlan === "premium";
  } catch (error) {
    console.error("[RevenueCat] Failed to read premium status from Firestore (web):", error);
    return false;
  }
}

class RevenueCatService {
  private isInitialized = false;
  private initPromise: Promise<void> | null = null;

  /**
   * Initializes the RevenueCat SDK if running natively.
   *
   * audit finding #29: `isInitialized` used to only flip to true AFTER
   * Purchases.configure() finished, with just that boolean guarding
   * against re-entry -- two near-simultaneous callers (e.g. logIn() and
   * checkPremiumStatus() both firing at app startup) could each pass the
   * `if (this.isInitialized) return` check before either had a chance to
   * set the flag, so Purchases.configure() (and setLogLevel) ran twice.
   * Caching the in-flight Promise closes that window: the second caller
   * awaits the SAME promise the first one kicked off, instead of starting
   * its own. JS's single-threaded execution means this is race-free -- the
   * synchronous part of the first call (including assigning
   * `this.initPromise`) always finishes before a second call's code can run,
   * even if both were triggered "at the same time".
   */
  async initialize(appUserID?: string): Promise<void> {
    if (this.isInitialized) return;
    if (!this.initPromise) {
      this.initPromise = this.performInitialize(appUserID).finally(() => {
        // Cleared once this attempt settles, success or failure -- if it
        // failed, isInitialized stays false, so a future call should start
        // a fresh attempt rather than being stuck behind this one forever.
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  private async performInitialize(appUserID?: string): Promise<void> {
    const isNative = isNativeApp();
    console.log(`[RevenueCat] Initializing SDK... Native: ${isNative}, App User ID: ${appUserID ? truncateId(appUserID) : "Anonymous"}`);

    if (!isNative) {
      console.log("[RevenueCat] Web environment detected. Native initialization bypassed. Enabling web simulation.");
      this.isInitialized = true;
      return;
    }

    try {
      // DEBUG-level RevenueCat SDK logging includes subscriber/customer
      // info in its own log lines -- fine for local development, but
      // shouldn't be permanently on in a shipped build (audit E6). Only
      // import.meta.env.DEV enables it; everything else gets ERROR only.
      await Purchases.setLogLevel({ level: import.meta.env.DEV ? LOG_LEVEL.DEBUG : LOG_LEVEL.ERROR });

      // Configure the SDK with API key and optional appUserID
      await Purchases.configure({
        apiKey: REVENUECAT_CONFIG.apiKey,
        appUserID: appUserID || null,
      });

      this.isInitialized = true;
      console.log("[RevenueCat] Native SDK configured successfully!");
    } catch (error) {
      console.error("[RevenueCat] Error during native SDK configuration:", error);
    }
  }

  /**
   * Logs in the current user with their identified appUserID in RevenueCat.
   */
  async logIn(appUserID: string): Promise<{ hasActiveEntitlement: boolean }> {
    await this.initialize(appUserID);

    console.log(`[RevenueCat] User logging in: ${truncateId(appUserID)}`);

    if (!isNativeApp()) {
      const hasActive = await checkWebPremiumStatusFromFirestore(appUserID);
      return { hasActiveEntitlement: hasActive };
    }

    try {
      const result = await Purchases.logIn({ appUserID });

      const customerInfo = (result as any).customerInfo || result;
      const entitlements = customerInfo.entitlements?.active || {};
      const hasActive = REVENUECAT_CONFIG.entitlementId in entitlements;
      // Log the outcome, not the full result -- it carries the RevenueCat
      // subscriber ID and purchase/entitlement history (audit E6).
      console.log(`[RevenueCat] Logged in successfully. Active entitlement: ${hasActive}`);

      return { hasActiveEntitlement: hasActive };
    } catch (error) {
      console.error("[RevenueCat] Error logging in user:", error);
      return { hasActiveEntitlement: false };
    }
  }

  /**
   * Logs out the current user, reverting to an anonymous user ID.
   */
  async logOut(): Promise<void> {
    if (!this.isInitialized) return;

    console.log("[RevenueCat] User logging out");

    if (!isNativeApp()) {
      return;
    }

    try {
      await Purchases.logOut();
      console.log("[RevenueCat] Logged out successfully");
    } catch (error) {
      console.error("[RevenueCat] Error logging out:", error);
    }
  }

  /**
   * Check premium/entitlement status dynamically.
   */
  async checkPremiumStatus(appUserID?: string): Promise<boolean> {
    if (appUserID) {
      await this.initialize(appUserID);
    }

    if (!isNativeApp()) {
      if (!appUserID) return false;
      return checkWebPremiumStatusFromFirestore(appUserID);
    }

    try {
      const customerInfo = await Purchases.getCustomerInfo();
      const activeEntitlements = (customerInfo as any).entitlements?.active || {};
      const hasActive = REVENUECAT_CONFIG.entitlementId in activeEntitlements;
      console.log(`[RevenueCat] Entitlement check for "${REVENUECAT_CONFIG.entitlementId}": ${hasActive}`);
      return hasActive;
    } catch (error) {
      console.error("[RevenueCat] Failed to retrieve customer info:", error);
      return false;
    }
  }
/**
   * Retrieves detail info of offerings and packages configured in RevenueCat.
   */
  async getOfferings(): Promise<any> {
    if (!isNativeApp()) {
      // Zwracamy pusty obiekt na Web, aby wyłączyć testowy Paywall w przeglądarce
      console.log("[RevenueCat] Web environment detected. Paywall disabled - returning empty offerings.");
      return {
        current: null,
        all: {}
      };
    }

    try {
      const offerings = await Purchases.getOfferings();
      console.log(`[RevenueCat] Fetched offerings: ${Object.keys(offerings?.all || {}).length} available.`);
      return offerings;
    } catch (error) {
      console.error("[RevenueCat] Failed to fetch offerings:", error);
      throw error;
    }
  }

  /**
   * Initiate a purchase for a specific RevenueCat Package.
   */
  async purchasePackage(pkg: any, _appUserID?: string): Promise<boolean> {
    if (!isNativeApp()) {
      console.warn("[RevenueCat] Purchases are only available in the iOS/Android app, not on web.");
      return false;
    }

    console.log(`[RevenueCat] Initiating purchase for package: ${pkg?.identifier || pkg}`);

    try {
      const result = await Purchases.purchasePackage({ aPackage: pkg });

      const customerInfo = (result as any).customerInfo || result;
      const entitlements = customerInfo.entitlements?.active || {};
      const hasActive = REVENUECAT_CONFIG.entitlementId in entitlements;
      // Same reasoning as logIn() above -- log the outcome, not the full
      // result (transaction/purchase details, subscriber id) (audit E6).
      console.log(`[RevenueCat] Purchase completed successfully. Active entitlement: ${hasActive}`);
      return hasActive;
    } catch (error: any) {
      if (error.userCancelled) {
        console.log("[RevenueCat] Purchase was cancelled by the user.");
        return false;
      }
      console.error("[RevenueCat] Error during purchase flow:", error);
      throw error;
    }
  }

  /**
   * Restore purchases for returning users.
   */
  async restorePurchases(appUserID?: string): Promise<boolean> {
    console.log("[RevenueCat] Initiating restore purchases");

    if (!isNativeApp()) {
      // Web has no local purchase state to "restore" -- Firestore's
      // premiumPlan is already kept current by the RevenueCat webhook, so
      // restoring on web just means re-reading it.
      if (!appUserID) return false;
      return checkWebPremiumStatusFromFirestore(appUserID);
    }

    try {
      const customerInfo = await Purchases.restorePurchases();
      const entitlements = (customerInfo as any).entitlements?.active || {};
      const hasActive = REVENUECAT_CONFIG.entitlementId in entitlements;
      console.log(`[RevenueCat] Restore completed. Active:`, hasActive);
      return hasActive;
    } catch (error) {
      console.error("[RevenueCat] Error restoring purchases:", error);
      throw error;
    }
  }

  /**
   * Runs the complete auth gating flow for RevenueCat:
   * 1. Initializes the SDK with the userId.
   * 2. Logs in the user.
   * 3. Checks if they have an active entitlement.
   * 4. If they DO NOT have an active entitlement, presents the paywall and waits for it to close.
   * 5. Performs a final check after the paywall closes to verify if they purchased or restored.
   * 
   * Returns a boolean indicating if the user has active entitlement after the flow completes.
   */
  async runAuthFlow(userId: string): Promise<boolean> {
    if (!isNativeApp()) {
      return checkWebPremiumStatusFromFirestore(userId);
    }

    try {
      console.log(`[RevenueCat] Starting auth flow for user: ${truncateId(userId)}`);
      await this.initialize(userId);
      const loginResult = await this.logIn(userId);
      
      if (loginResult.hasActiveEntitlement) {
        console.log("[RevenueCat] User already has active entitlement. Bypassing paywall.");
        return true;
      }
      
      console.log("[RevenueCat] User does not have active entitlement. Presenting native paywall...");
      await this.presentPaywall();
      
      // Post-paywall check: verify status dynamically after modal is dismissed
      const hasActiveNow = await this.checkPremiumStatus(userId);
      console.log(`[RevenueCat] Paywall closed. Premium status now: ${hasActiveNow}`);
      return hasActiveNow;
    } catch (error) {
      console.error("[RevenueCat] Error during runAuthFlow:", error);
      // Graceful degradation: let user in even if RC fails or is cancelled
      return false;
    }
  }

  /**
   * Present the official native RevenueCat Paywall.
   */
  async presentPaywall(): Promise<any> {
    if (!isNativeApp()) {
      console.warn("[RevenueCat] Cannot present native paywall on Web. Please use our custom web paywall.");
      return null;
    }

    try {
      const paywallResult = await RevenueCatUI.presentPaywall({
        displayCloseButton: true
      });
      // paywallResult can carry a customerInfo payload -- log just the
      // outcome enum, not the full object (audit E6).
      console.log(`[RevenueCat] Paywall presentation result: ${(paywallResult as any)?.result ?? paywallResult}`);
      return paywallResult;
    } catch (error) {
      console.error("[RevenueCat] Error presenting native paywall:", error);
      throw error;
    }
  }

  /**
   * Present the official RevenueCat Paywall only if the user does not have the specified entitlement.
   */
  async presentPaywallIfNeeded(): Promise<any> {
    if (!isNativeApp()) {
      console.warn("[RevenueCat] Cannot check native paywall on Web.");
      return null;
    }

    try {
      const paywallResult = await RevenueCatUI.presentPaywallIfNeeded({
        requiredEntitlementIdentifier: REVENUECAT_CONFIG.entitlementId,
        displayCloseButton: true
      });
      console.log(`[RevenueCat] Paywall presentation if needed result: ${(paywallResult as any)?.result ?? paywallResult}`);
      return paywallResult;
    } catch (error) {
      console.error("[RevenueCat] Error presenting native paywall if needed:", error);
      throw error;
    }
  }

  /**
   * Presents the RevenueCat Customer Center for subscription management natively.
   */
  async presentCustomerCenter(): Promise<void> {
    if (!isNativeApp()) {
      console.warn("[RevenueCat] Customer Center is only available on native platforms.");
      return;
    }

    try {
      await RevenueCatUI.presentCustomerCenter();
      console.log("[RevenueCat] Customer Center presented.");
    } catch (error) {
      console.error("[RevenueCat] Error presenting Customer Center:", error);
    }
  }
}

export const revenueCatService = new RevenueCatService();

import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Unit tests for audit finding #29: RevenueCatService.initialize() only set
 * `isInitialized = true` AFTER Purchases.configure() finished, with just
 * that boolean guarding re-entry -- two near-simultaneous callers (e.g.
 * logIn() and checkPremiumStatus() both firing at app startup, a real
 * pattern in this codebase) could each pass the `if (this.isInitialized)
 * return` check before either had set the flag, so the native SDK's
 * setLogLevel/configure calls could run twice. The fix caches the in-flight
 * Promise so a second concurrent caller awaits the first attempt instead of
 * starting its own.
 *
 * @revenuecat/purchases-capacitor(-ui), ./api, ../firebase, and
 * firebase/firestore are all mocked -- this is a plain unit test of the
 * class's own concurrency handling, not an integration test of the real
 * native SDK or Firestore.
 */

vi.mock("@revenuecat/purchases-capacitor", () => ({
  Purchases: {
    setLogLevel: vi.fn().mockResolvedValue(undefined),
    configure: vi.fn().mockResolvedValue(undefined),
  },
  LOG_LEVEL: { DEBUG: "DEBUG", ERROR: "ERROR" },
}));

vi.mock("@revenuecat/purchases-capacitor-ui", () => ({
  RevenueCatUI: {
    presentPaywall: vi.fn(),
    presentPaywallIfNeeded: vi.fn(),
    presentCustomerCenter: vi.fn(),
  },
}));

vi.mock("./api", () => ({
  isNativeApp: () => true,
}));

vi.mock("../firebase", () => ({
  db: {},
}));

vi.mock("firebase/firestore", () => ({
  doc: vi.fn(),
  getDoc: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
});

describe("RevenueCatService.initialize (audit finding #29)", () => {
  it("configures the native SDK exactly once when two callers race", async () => {
    const { Purchases } = await import("@revenuecat/purchases-capacitor");
    // Make configure() resolve on a later microtask/timer tick, widening the
    // window a second concurrent initialize() call would race into.
    (Purchases.configure as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise((resolve) => setTimeout(resolve, 5))
    );

    const { revenueCatService } = await import("./revenueCatService");

    // Two callers firing "at the same time" -- the real-world shape is
    // logIn() and checkPremiumStatus() both calling initialize() at app
    // startup, neither awaiting the other first.
    await Promise.all([
      revenueCatService.initialize("uid-1"),
      revenueCatService.initialize("uid-1"),
    ]);

    expect(Purchases.setLogLevel).toHaveBeenCalledTimes(1);
    expect(Purchases.configure).toHaveBeenCalledTimes(1);
  });

  it("still only configures once when a third caller arrives after the first two settle", async () => {
    const { Purchases } = await import("@revenuecat/purchases-capacitor");
    const { revenueCatService } = await import("./revenueCatService");

    await revenueCatService.initialize("uid-1");
    await revenueCatService.initialize("uid-1");
    await revenueCatService.initialize("uid-1");

    expect(Purchases.configure).toHaveBeenCalledTimes(1);
  });

  it("allows a fresh attempt after a failed configure(), instead of getting stuck", async () => {
    const { Purchases } = await import("@revenuecat/purchases-capacitor");
    (Purchases.configure as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(undefined);

    const { revenueCatService } = await import("./revenueCatService");

    await revenueCatService.initialize("uid-1"); // fails internally, swallowed (matches existing catch-and-log behavior)
    await revenueCatService.initialize("uid-1"); // should retry, not silently no-op forever

    expect(Purchases.configure).toHaveBeenCalledTimes(2);
  });
});

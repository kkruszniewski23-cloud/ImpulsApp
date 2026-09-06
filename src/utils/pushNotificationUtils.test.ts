import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Unit test for audit finding #42: requestNativePushPermission's Promise
 * used to have no timeout while waiting for the native plugin's
 * "registration"/"registrationError" event -- if neither ever fired (a hung
 * native call, a platform quirk that swallows the event), the Promise never
 * resolved and both listeners stayed registered forever. This confirms the
 * added timeout actually resolves the call (with an error, not a hang) and
 * removes both listeners instead of leaking them -- and that a normal,
 * timely registration still works and doesn't trip the timeout.
 *
 * @capacitor/push-notifications, ../firebase, and firebase/firestore are
 * all mocked -- this is a unit test of the timeout/cleanup logic itself,
 * not an integration test of the real native plugin or Firestore.
 */

const registrationRemoveMock = vi.fn();
const errorRemoveMock = vi.fn();
const registerMock = vi.fn().mockResolvedValue(undefined);
const checkPermissionsMock = vi.fn().mockResolvedValue({ receive: "granted" });
const requestPermissionsMock = vi.fn().mockResolvedValue({ receive: "granted" });

let registrationCallback: ((token: { value: string }) => void) | undefined;
let registrationErrorCallback: ((error: unknown) => void) | undefined;

const addListenerMock = vi.fn().mockImplementation((eventName: string, callback: any) => {
  if (eventName === "registration") {
    registrationCallback = callback;
    return Promise.resolve({ remove: registrationRemoveMock });
  }
  registrationErrorCallback = callback;
  return Promise.resolve({ remove: errorRemoveMock });
});

vi.mock("@capacitor/push-notifications", () => ({
  PushNotifications: {
    checkPermissions: checkPermissionsMock,
    requestPermissions: requestPermissionsMock,
    addListener: addListenerMock,
    register: registerMock,
  },
}));

vi.mock("../firebase", () => ({
  app: {},
  db: {},
  auth: { currentUser: { uid: "test-uid" } },
}));

vi.mock("firebase/firestore", () => ({
  doc: vi.fn(),
  updateDoc: vi.fn().mockResolvedValue(undefined),
  setDoc: vi.fn().mockResolvedValue(undefined),
  deleteField: vi.fn(),
}));

vi.mock("firebase/messaging", () => ({
  getMessaging: vi.fn(),
  getToken: vi.fn(),
}));

vi.mock("./api", () => ({
  isNativeApp: () => true,
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  registrationCallback = undefined;
  registrationErrorCallback = undefined;
  // persistToken() (a real, unmocked function inside the module under test)
  // calls window.dispatchEvent -- this file's default vitest environment is
  // plain Node, with no `window` at all, so without this stub every
  // successful persistToken() call throws (caught by the module's own
  // try/catch and silently turned into a status:"error" result instead of
  // "granted", which is not what these tests are checking).
  (globalThis as any).window = { dispatchEvent: vi.fn() };
});

// Waits for addListener("registration", ...) to actually have been called --
// the module under test does an internal `await import("@capacitor/push-
// notifications")` plus `await PushNotifications.checkPermissions()` before
// reaching that point, each worth an unpredictable number of microtask
// ticks, so poll instead of guessing a fixed tick count.
async function waitForRegistrationCallback(): Promise<void> {
  await vi.waitFor(() => {
    if (!registrationCallback) throw new Error("registrationCallback not captured yet");
  }, { timeout: 2000, interval: 5 });
}

describe("requestPushPermission -- native registration timeout (audit finding #42)", () => {
  // Real timers, not fake -- vi.useFakeTimers() replaces the GLOBAL
  // setTimeout for the whole worker, and this suite's other test files run
  // concurrently in the same worker; a fake-timer window here starved a
  // completely unrelated file's real setTimeout-based test, observed
  // directly as this specific test hanging until vitest's own external
  // testTimeout killed it when the full suite ran together (passed reliably
  // in isolation). The module's internal timeout is a real 15s, so this
  // test genuinely waits that long -- given its own generous per-test
  // timeout below.
  it(
    "resolves with an error and removes both listeners when the native plugin never responds",
    async () => {
      const { requestPushPermission } = await import("./pushNotificationUtils");

      const resultPromise = requestPushPermission();
      await waitForRegistrationCallback();
      // Deliberately do NOT invoke registrationCallback/registrationErrorCallback
      // -- simulates the native plugin never responding at all.

      const result = await resultPromise;
      expect(result.status).toBe("error");
      expect(registrationRemoveMock).toHaveBeenCalledTimes(1);
      expect(errorRemoveMock).toHaveBeenCalledTimes(1);
    },
    25000
  );

  it("does not fire the timeout if registration succeeds first", async () => {
    const { requestPushPermission } = await import("./pushNotificationUtils");
    const resultPromise = requestPushPermission();

    // Let addListener's promises resolve so the callbacks are captured, then
    // fire "registration" -- real timers here, but nothing in this path
    // involves an actual setTimeout, so it settles quickly.
    await waitForRegistrationCallback();
    registrationCallback?.({ value: "fake-token" });

    const result = await resultPromise;
    expect(result.status).toBe("granted");
    if (result.status === "granted") {
      expect(result.token).toBe("fake-token");
    }
  });

  it("resolves with an error when registrationError fires, without waiting for the timeout", async () => {
    const { requestPushPermission } = await import("./pushNotificationUtils");
    const resultPromise = requestPushPermission();

    await vi.waitFor(() => {
      if (!registrationErrorCallback) throw new Error("registrationErrorCallback not captured yet");
    }, { timeout: 2000, interval: 5 });
    registrationErrorCallback?.(new Error("native registration failed"));

    const result = await resultPromise;
    expect(result.status).toBe("error");
  });
});

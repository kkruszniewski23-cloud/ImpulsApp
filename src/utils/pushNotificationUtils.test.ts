import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Unit tests for the native push path (audit finding #42, reworked in audit
 * round 20 when native registration moved from @capacitor/push-notifications
 * -- raw APNs token on iOS -- to @capacitor-firebase/messaging, which returns
 * an FCM token on both platforms). Checks that a token is persisted when
 * permission is granted, that a hung native getToken() call resolves with an
 * error instead of hanging forever, and that a denial is persisted.
 *
 * @capacitor-firebase/messaging, ../firebase and firebase/firestore are all
 * mocked -- this tests the module's own flow, not the native plugin.
 */

const checkPermissionsMock = vi.fn();
const requestPermissionsMock = vi.fn();
const getTokenMock = vi.fn();
const setDocMock = vi.fn().mockResolvedValue(undefined);
const updateDocMock = vi.fn().mockResolvedValue(undefined);

vi.mock("@capacitor-firebase/messaging", () => ({
  FirebaseMessaging: {
    checkPermissions: checkPermissionsMock,
    requestPermissions: requestPermissionsMock,
    getToken: getTokenMock,
  },
}));

vi.mock("../firebase", () => ({
  app: {},
  db: {},
  auth: { currentUser: { uid: "test-uid" } },
}));

vi.mock("firebase/firestore", () => ({
  doc: vi.fn(),
  updateDoc: updateDocMock,
  setDoc: setDocMock,
  deleteField: vi.fn(() => "DELETE"),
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
  checkPermissionsMock.mockResolvedValue({ receive: "granted" });
  requestPermissionsMock.mockResolvedValue({ receive: "granted" });
  // persistToken() calls window.dispatchEvent -- this file runs in plain
  // Node, with no `window`.
  (globalThis as any).window = { dispatchEvent: vi.fn() };
});

describe("requestPushPermission -- native (Firebase Messaging)", () => {
  it("stores the FCM token when permission is granted", async () => {
    getTokenMock.mockResolvedValue({ token: "fcm-token-123" });
    const { requestPushPermission } = await import("./pushNotificationUtils");
    const result = await requestPushPermission();
    expect(result).toEqual({ status: "granted", token: "fcm-token-123" });
    expect(setDocMock).toHaveBeenCalledWith(undefined, expect.objectContaining({ notification_token: "fcm-token-123" }), { merge: true });
  });

  it("asks for permission when the status is still 'prompt'", async () => {
    checkPermissionsMock.mockResolvedValue({ receive: "prompt" });
    getTokenMock.mockResolvedValue({ token: "fcm-token-456" });
    const { requestPushPermission } = await import("./pushNotificationUtils");
    const result = await requestPushPermission();
    expect(requestPermissionsMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe("granted");
  });

  it("persists a denial and clears the token", async () => {
    checkPermissionsMock.mockResolvedValue({ receive: "denied" });
    const { requestPushPermission } = await import("./pushNotificationUtils");
    const result = await requestPushPermission();
    expect(result.status).toBe("denied");
    expect(getTokenMock).not.toHaveBeenCalled();
    expect(updateDocMock).toHaveBeenCalledWith(undefined, expect.objectContaining({ notifications_enabled: false }));
  });

  it(
    "resolves with an error instead of hanging when getToken() never answers",
    async () => {
      getTokenMock.mockReturnValue(new Promise(() => {}));
      const { requestPushPermission } = await import("./pushNotificationUtils");
      const result = await requestPushPermission();
      expect(result.status).toBe("error");
      expect(setDocMock).not.toHaveBeenCalled();
    },
    25000
  );
});

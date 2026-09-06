import { describe, it, expect } from "vitest";
import { isAdminUser } from "./adminAccess";

/**
 * Unit test for audit finding #31: this list used to be duplicated ad-hoc
 * at three client call sites, one of which (AdminPanel.tsx) had drifted --
 * missing "piotreksowul@gmail.com" and the ADMIN_UID fallback entirely, so
 * that admin could see the "Admin" tab but then get locked out of the panel
 * itself. This just pins the one shared helper's behavior against every
 * email/uid that must be recognized as admin, matching
 * functions/src/admin.ts and firestore.rules exactly.
 */
describe("isAdminUser (audit finding #31)", () => {
  it("recognizes all three admin emails", () => {
    expect(isAdminUser("krzychuproplay@gmail.com", "some-other-uid")).toBe(true);
    expect(isAdminUser("k.kruszniewski23@gmail.com", "some-other-uid")).toBe(true);
    expect(isAdminUser("piotreksowul@gmail.com", "some-other-uid")).toBe(true);
  });

  it("recognizes the admin UID fallback even with an unrecognized email", () => {
    expect(isAdminUser("someone-else@example.com", "GuPt0JwGrvVRntj5gVAVDcKQZgP2")).toBe(true);
  });

  it("rejects a non-admin email and uid", () => {
    expect(isAdminUser("someone-else@example.com", "some-other-uid")).toBe(false);
  });

  it("rejects undefined/null email and uid", () => {
    expect(isAdminUser(undefined, undefined)).toBe(false);
    expect(isAdminUser(null, null)).toBe(false);
  });
});

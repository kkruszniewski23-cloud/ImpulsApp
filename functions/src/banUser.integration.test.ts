import { describe, it, expect, beforeAll, vi } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";

/**
 * Integration tests for banUser (independent round-9 audit, closing a HIGH
 * finding from the previous round's own review): AdminPanel.tsx's
 * handleBanAndDelete used to only ever write users/{uid}.isBanned = true via
 * a client batch -- nothing server-side (firestore.rules, any Cloud
 * Function) ever checked it, so a banned account's still-valid token kept
 * working everywhere except its own client UI. This function actually
 * disables the Firebase Auth account and revokes its refresh tokens.
 *
 * authAdmin.updateUser/revokeRefreshTokens are mocked -- this repo's
 * emulator harness (`npm run test:functions`) only starts the Firestore
 * emulator (see deleteUserAccount.integration.test.ts's own header for why),
 * so exercising real Auth here would either fail outright or hit the real
 * production project. db (Firestore) and isAdminUser are left real.
 */
const updateUserMock = vi.fn().mockResolvedValue(undefined);
const revokeRefreshTokensMock = vi.fn().mockResolvedValue(undefined);

vi.mock("./admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./admin")>();
  return {
    ...actual,
    authAdmin: { updateUser: updateUserMock, revokeRefreshTokens: revokeRefreshTokensMock },
  };
});

const { banUser } = await import("./banUser");
const { db } = await import("./admin");

const ADMIN_UID = "GuPt0JwGrvVRntj5gVAVDcKQZgP2";

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `banuser-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

function callableRequest(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: {} as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<unknown>;
}

beforeAll(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST is not set -- these tests talk to a real Firestore instance and must only " +
      "ever run against the local emulator. Use `npm run test:integration` (from functions/) or " +
      "`npm run test:functions` (from the repo root), not `vitest run` directly."
    );
  }
});

describe("banUser -- admin gate", () => {
  it("rejects a caller who isn't an admin", async () => {
    const target = await seedTargetUser();
    updateUserMock.mockClear();
    await expect(
      banUser.run(callableRequest({ targetUid: target }, freshId("not-admin")))
    ).rejects.toThrow(/uprawnień administratora/);
    expect(updateUserMock).not.toHaveBeenCalled();
  });

  it("rejects a missing targetUid", async () => {
    await expect(
      banUser.run(callableRequest({}, ADMIN_UID))
    ).rejects.toThrow(/targetUid/);
  });

  it("rejects an admin trying to ban themselves", async () => {
    await expect(
      banUser.run(callableRequest({ targetUid: ADMIN_UID }, ADMIN_UID))
    ).rejects.toThrow(/samego siebie/);
  });
});

async function seedTargetUser(): Promise<string> {
  const uid = freshId("target");
  await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
  return uid;
}

describe("banUser -- actually disables the Auth account (independent round-9 audit)", () => {
  it("calls authAdmin.updateUser with disabled:true and revokeRefreshTokens, then sets isBanned", async () => {
    const target = await seedTargetUser();
    updateUserMock.mockClear();
    revokeRefreshTokensMock.mockClear();

    const result = await banUser.run(callableRequest({ targetUid: target }, ADMIN_UID));

    expect(result.success).toBe(true);
    expect(updateUserMock).toHaveBeenCalledWith(target, { disabled: true });
    expect(revokeRefreshTokensMock).toHaveBeenCalledWith(target);

    const snap = await db.collection("users").doc(target).get();
    expect(snap.data()?.isBanned).toBe(true);
  });

  it("still sets isBanned even if revokeRefreshTokens fails (disabling the account is the real lockout)", async () => {
    const target = await seedTargetUser();
    updateUserMock.mockClear();
    revokeRefreshTokensMock.mockClear();
    revokeRefreshTokensMock.mockRejectedValueOnce(new Error("transient"));

    const result = await banUser.run(callableRequest({ targetUid: target }, ADMIN_UID));

    expect(result.success).toBe(true);
    const snap = await db.collection("users").doc(target).get();
    expect(snap.data()?.isBanned).toBe(true);

    revokeRefreshTokensMock.mockResolvedValue(undefined);
  });

  it("surfaces auth/user-not-found as a clear not-found error", async () => {
    updateUserMock.mockClear();
    updateUserMock.mockRejectedValueOnce(Object.assign(new Error("no user"), { code: "auth/user-not-found" }));

    await expect(
      banUser.run(callableRequest({ targetUid: freshId("ghost") }, ADMIN_UID))
    ).rejects.toThrow(/Nie znaleziono konta/);
  });

  it("also works when the target has no existing users/{uid} doc yet (merge:true)", async () => {
    const target = freshId("no-profile-yet");
    updateUserMock.mockClear();

    const result = await banUser.run(callableRequest({ targetUid: target }, ADMIN_UID));

    expect(result.success).toBe(true);
    const snap = await db.collection("users").doc(target).get();
    expect(snap.exists).toBe(true);
    expect(snap.data()?.isBanned).toBe(true);
  });
});

// MEDIUM fix, security/perf audit round 15: a ban is the same permanent
// "can never authenticate again" state as account deletion (there is no
// unbanUser anywhere in this codebase) -- resolveDuelsForUnavailableUser is
// already exhaustively tested for its refund/edge-case logic from
// deleteUserAccount.integration.test.ts's own describe block; these only
// confirm banUser is actually WIRED to call it, and uses the correct
// "banned" (not "deleted") wording.
describe("banUser -- resolves in-progress duels instead of leaving the survivor stuck (security/perf audit round 15)", () => {
  it("refunds the survivor's own bet, closes out an active duel, and labels it as a ban (not a deletion)", async () => {
    const target = await seedTargetUser(); // being banned
    const survivor = freshId("survivor");
    await db.collection("users").doc(survivor).set({ name: "Survivor", level: 1, xp: 0 });
    const duelRef = await db.collection("duels").add({
      player1Id: survivor,
      player2Id: target,
      status: "active",
      player1XpBet: 150,
      player2XpBet: 150,
    });

    const result = await banUser.run(callableRequest({ targetUid: target }, ADMIN_UID));
    expect(result.success).toBe(true);

    const survivorAfter = (await db.collection("users").doc(survivor).get()).data()!;
    expect(survivorAfter.xp).toBe(150); // their own bet back

    const duelAfter = (await duelRef.get()).data()!;
    expect(duelAfter.status).toBe("completed");
    expect(duelAfter.winnerId).toBe("cancelled");
    expect(duelAfter.winnerName).toContain("zbanowany");
    expect(duelAfter.winnerName).not.toContain("usunię");
  });

  it("leaves an already-completed duel untouched", async () => {
    const target = await seedTargetUser();
    const survivor = freshId("survivor");
    await db.collection("users").doc(survivor).set({ name: "Survivor", level: 1, xp: 0 });
    const duelRef = await db.collection("duels").add({
      player1Id: survivor,
      player2Id: target,
      status: "completed",
      winnerId: survivor,
    });

    await banUser.run(callableRequest({ targetUid: target }, ADMIN_UID));

    const duelAfter = (await duelRef.get()).data()!;
    expect(duelAfter.winnerId).toBe(survivor); // untouched, not overwritten to "cancelled"
  });
});

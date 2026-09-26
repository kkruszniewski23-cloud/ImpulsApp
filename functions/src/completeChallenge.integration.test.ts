import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { completeChallenge } from "./completeChallenge";
import { db } from "./admin";

/**
 * Integration tests for audit finding #22's fix: completeChallenge used to
 * accept mediaUrl/mediaType with only a presence check -- any string of any
 * length/format landed straight into the created post document. These verify
 * the new format/length validation against the Firestore emulator.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `completechallenge-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    level: 1,
    xp: 0,
    ...overrides,
  });
  // Audit round 16: completeChallenge pays out from the server-only
  // challenge_issuance record server.ts writes when it issues a challenge;
  // mirror that for whatever challenge this test assigns.
  const ch = overrides.currentChallenge as Record<string, unknown> | undefined;
  if (ch && typeof ch.id === "string") {
    await db.collection("challenge_issuance").doc(id).set({
      day: "seeded",
      drawCount: 1,
      issued: {
        [ch.id]: {
          xp: ch.xp ?? 50,
          requiredFocusMinutes: ch.requiredFocusMinutes ?? 0,
          category: ch.category ?? "Ogólne",
          title: ch.title ?? "Test",
          createdAt: new Date().toISOString(),
          completed: false,
        },
      },
    });
  }
  return id;
}

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: { email_verified: true } as any, rawToken: "" },
    rawRequest: {} as any,
    acceptsStreaming: false,
  } as CallableRequest<T>;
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

describe("completeChallenge -- mediaUrl/mediaType validation (audit finding #22)", () => {
  it("rejects a mediaUrl that isn't a data: or https: URL", async () => {
    const uid = await seedUser();
    await expect(
      completeChallenge.run(
        callableRequest({ challengeId: "some-challenge", mediaUrl: "javascript:alert(1)" }, uid)
      )
    ).rejects.toThrow(/Nieprawidłowy format/);
  });

  it("rejects a mediaUrl over the length cap", async () => {
    const uid = await seedUser();
    const huge = "data:image/jpeg;base64," + "a".repeat(1_000_000);
    await expect(
      completeChallenge.run(callableRequest({ challengeId: "some-challenge", mediaUrl: huge }, uid))
    ).rejects.toThrow(/Nieprawidłowy format/);
  });

  it("rejects a mediaType that isn't image or video", async () => {
    const uid = await seedUser();
    await expect(
      completeChallenge.run(
        callableRequest(
          { challengeId: "some-challenge", mediaUrl: "data:image/jpeg;base64,abcd", mediaType: "exe" as any },
          uid
        )
      )
    ).rejects.toThrow(/Nieprawidłowy typ/);
  });

  it("accepts a well-formed base64 mediaUrl and completes the challenge", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    const result = await completeChallenge.run(
      callableRequest({ challengeId: "ch-1", mediaUrl: "data:image/jpeg;base64,abcd", mediaType: "image" }, uid)
    );
    expect(result.post.mediaUrl).toBe("data:image/jpeg;base64,abcd");
    expect(result.post.mediaType).toBe("image");
  });
});

describe("completeChallenge -- rest day is only cleared when actually used (independent review, 2026-09-07)", () => {
  it("does not clear an active rest day when the streak didn't need it (completed on a normal consecutive day)", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const uid = await seedUser({
      streak: 5,
      lastCompletedAt: yesterday, // a normal, consecutive-day completion
      isRestDayActive: true, // pre-emptively activated, but never actually needed
      restDayDate: new Date().toISOString(),
      availableRestDays: 1,
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });

    await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));

    const after = (await db.collection("users").doc(uid).get()).data()!;
    expect(after.streak).toBe(6);
    // The rest day was never consumed to bridge a gap -- it must survive.
    expect(after.isRestDayActive).toBe(true);
    expect(after.availableRestDays).toBe(1);
  });

  it("clears the rest day when it genuinely bridged a missed day", async () => {
    // Audit round 16: one rest day covers exactly ONE missed day (it used to
    // bridge a gap of any length), so the gap here is a single day.
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const uid = await seedUser({
      streak: 5,
      lastCompletedAt: twoDaysAgo, // a real gap -- would normally reset the streak
      isRestDayActive: true,
      restDayDate: new Date().toISOString(),
      availableRestDays: 1,
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });

    await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));

    const after = (await db.collection("users").doc(uid).get()).data()!;
    expect(after.streak).toBe(6); // preserved by the rest day, not reset to 1
    expect(after.isRestDayActive).toBe(false); // genuinely consumed this time
  });

  it("audit round 16: does NOT let one rest day bridge a multi-day gap", async () => {
    const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    const uid = await seedUser({
      streak: 5,
      lastCompletedAt: fourDaysAgo,
      isRestDayActive: true,
      restDayDate: new Date().toISOString(),
      availableRestDays: 1,
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));
    const after = (await db.collection("users").doc(uid).get()).data()!;
    expect(after.streak).toBe(1);
  });
});

describe("completeChallenge -- audit round 16: payout comes from the server-only issuance record", () => {
  it("ignores a client-zeroed requiredFocusMinutes and forged xp/category", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false, requiredFocusMinutes: 30 },
    });
    // The client rewrites its own currentChallenge after the draw.
    await db.collection("users").doc(uid).update({
      currentChallenge: { id: "ch-1", title: "x".repeat(5000), xp: 150, category: "Ciało", completed: false, requiredFocusMinutes: 0 },
    });
    await expect(completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid))).rejects.toMatchObject({
      code: "failed-precondition",
    });
  });

  it("rejects a fabricated challenge id that was never issued", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    await db.collection("users").doc(uid).update({
      currentChallenge: { id: "forged", title: "Forged", xp: 150, category: "Ogólne", completed: false },
    });
    await expect(completeChallenge.run(callableRequest({ challengeId: "forged" }, uid))).rejects.toMatchObject({
      code: "failed-precondition",
    });
  });

  it("cannot re-complete the same issued challenge by flipping currentChallenge.completed back", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));
    await db.collection("users").doc(uid).update({ "currentChallenge.completed": false });
    await expect(completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid))).rejects.toMatchObject({
      code: "already-exists",
    });
  });

  it("rejects external (non-Firebase-Storage) media URLs", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    await expect(
      completeChallenge.run(callableRequest({ challengeId: "ch-1", mediaUrl: "https://evil.example/pixel.png" }, uid))
    ).rejects.toMatchObject({ code: "invalid-argument" });
  });
});

describe("completeChallenge -- availableRestDays capped by plan (free/premium monetization)", () => {
  it("caps a free user's newly earned rest day at MAX_REST_DAYS_FREE (1)", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const uid = await seedUser({
      streak: 29,
      lastCompletedAt: yesterday,
      availableRestDays: 1, // already at the free cap from an earlier milestone
      premiumPlan: "free",
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });

    await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));

    const after = (await db.collection("users").doc(uid).get()).data()!;
    expect(after.streak).toBe(30); // milestone genuinely hit
    expect(after.availableRestDays).toBe(1); // but the extra reward is capped away
  });

  it("lets a premium user's newly earned rest day grow past the free cap, up to MAX_REST_DAYS_PREMIUM (4)", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const uid = await seedUser({
      streak: 29,
      lastCompletedAt: yesterday,
      availableRestDays: 1,
      premiumPlan: "premium",
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });

    await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));

    const after = (await db.collection("users").doc(uid).get()).data()!;
    expect(after.streak).toBe(30);
    expect(after.availableRestDays).toBe(2); // grew by the earned +1, well under the premium cap
  });

  it("never claws back a stockpile already above the free cap (e.g. after a premium lapse)", async () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const uid = await seedUser({
      streak: 29,
      lastCompletedAt: yesterday,
      availableRestDays: 4, // leftover from when this account was premium
      premiumPlan: "free", // lapsed since
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });

    await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));

    const after = (await db.collection("users").doc(uid).get()).data()!;
    expect(after.streak).toBe(30);
    // Still capped from growing further, but the existing balance survives.
    expect(after.availableRestDays).toBe(4);
  });
});

describe("completeChallenge -- posts now carry `audience` (runda 10 audytu, HIGH: friends-tier posts were invisible to actual friends)", () => {
  it("sets audience to an empty array for a public post (matches App.tsx's handleAddPost)", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    const result = await completeChallenge.run(
      callableRequest({ challengeId: "ch-1", visibility: "public" }, uid)
    );
    expect(result.post.audience).toEqual([]);
  });

  it("sets audience to just the author for a private post", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    const result = await completeChallenge.run(
      callableRequest({ challengeId: "ch-1", visibility: "private" }, uid)
    );
    expect(result.post.audience).toEqual([uid]);
  });

  it("resolves real friends (via accepted friend_requests, both directions) into audience for a friends-tier post", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    const friendAsSender = await seedUser(); // uid sent them a request, they accepted
    const friendAsReceiver = await seedUser(); // they sent uid a request, uid accepted
    const notAFriend = await seedUser(); // pending request only -- must NOT appear
    await db.collection("friend_requests").add({ senderId: uid, receiverId: friendAsSender, status: "accepted" });
    await db.collection("friend_requests").add({ senderId: friendAsReceiver, receiverId: uid, status: "accepted" });
    await db.collection("friend_requests").add({ senderId: uid, receiverId: notAFriend, status: "pending" });

    const result = await completeChallenge.run(
      callableRequest({ challengeId: "ch-1", visibility: "friends" }, uid)
    );

    expect(result.post.audience).toHaveLength(3);
    expect(result.post.audience).toEqual(expect.arrayContaining([uid, friendAsSender, friendAsReceiver]));
    expect(result.post.audience).not.toContain(notAFriend);
  });

  it("a friends-tier post from a user with no accepted friends still has audience == [author] (visible only to self, not invisible to everyone)", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    const result = await completeChallenge.run(
      callableRequest({ challengeId: "ch-1", visibility: "friends" }, uid)
    );
    expect(result.post.audience).toEqual([uid]);
  });
});

// Security/perf audit round 15 (audit B13's own focus-time gate had zero
// test coverage until now): server.ts used to write the Gemini-generated
// focus-time requirement as 'requiredMinutes', while this gate has always
// read 'requiredFocusMinutes' -- a field-name mismatch that silently
// disabled the gate for every AI-drawn challenge (see server.ts's own fix
// comment). These prove the READ side actually enforces it once the field
// is present under its real name, closing the loop on that fix.
describe("completeChallenge -- focus-time-gated challenges (audit B13, regression-tested in round 15)", () => {
  it("rejects completion when requiredFocusMinutes is set but focusMinutesSpent falls short", async () => {
    const uid = await seedUser({
      currentChallenge: {
        id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false,
        requiredFocusMinutes: 25, focusMinutesSpent: 10,
      },
    });
    await expect(
      completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid))
    ).rejects.toThrow(/wymaga co najmniej 25 minut/);

    const after = (await db.collection("users").doc(uid).get()).data()!;
    expect(after.currentChallenge.completed).toBe(false); // never completed
  });

  it("allows completion once real focus sessions for this challenge reach requiredFocusMinutes", async () => {
    const uid = await seedUser({
      currentChallenge: {
        id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false,
        requiredFocusMinutes: 25, focusMinutesSpent: 25,
      },
    });
    // Audit round 17: the payout counts endFocusSession's server records,
    // not the client-writable focusMinutesSpent field.
    await db.collection("users").doc(uid).collection("focusSessions").add({ challengeId: "ch-1", status: "completed", elapsedMinutes: 15 });
    await db.collection("users").doc(uid).collection("focusSessions").add({ challengeId: "ch-1", status: "completed", elapsedMinutes: 10 });
    await db.collection("users").doc(uid).collection("focusSessions").add({ challengeId: "other", status: "completed", elapsedMinutes: 100 });
    const result = await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));
    expect(result.post).toBeTruthy();
  });

  it("audit round 17: rejects a forged focusMinutesSpent with no real focus session behind it", async () => {
    const uid = await seedUser({
      currentChallenge: {
        id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false,
        requiredFocusMinutes: 25, focusMinutesSpent: 999,
      },
    });
    await db.collection("users").doc(uid).collection("focusSessions").add({ challengeId: "ch-1", status: "active" });
    await expect(completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid))).rejects.toThrow(/wymaga co najmniej 25 minut/);
  });

  it("allows completion with no focus time at all when requiredFocusMinutes is absent (a normal, non-focus-gated challenge)", async () => {
    const uid = await seedUser({
      currentChallenge: { id: "ch-1", title: "Test", xp: 50, category: "Ogólne", completed: false },
    });
    const result = await completeChallenge.run(callableRequest({ challengeId: "ch-1" }, uid));
    expect(result.post).toBeTruthy();
  });
});

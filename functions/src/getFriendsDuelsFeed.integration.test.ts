import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getFriendsDuelsFeed } from "./getFriendsDuelsFeed";
import { db } from "./admin";

/**
 * Integration tests for the friends' duels feed (independent review,
 * 2026-09-07). Replaces DuelsScreen.tsx's old client-side query
 * (orderBy("updatedAt","desc"), limit(50), no player filter) -- despite
 * its "Pojedynki Twoich Znajomych" label, that returned the 50 most
 * recently updated duels app-wide, not actual friends. This does the real
 * friend_requests join server-side, so these tests exist to prove the join
 * itself is correct: only accepted friendships (either direction) count,
 * pending/rejected don't, and the caller's own duels are excluded (already
 * covered by the separate "my duels" listener).
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `getfriendsduels-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({ name: "Test User", level: 1, xp: 0, ...overrides });
  return id;
}

async function seedFriendRequest(senderId: string, receiverId: string, status: string) {
  await db.collection("friend_requests").doc(freshId("req")).set({
    senderId,
    receiverId,
    senderNickname: "sender",
    receiverNickname: "receiver",
    status,
    createdAt: new Date().toISOString(),
  });
}

async function seedDuel(player1Id: string, player2Id: string, overrides: Record<string, unknown> = {}) {
  const ref = db.collection("duels").doc();
  await ref.set({
    player1Id,
    player2Id,
    challengeTitle: "Test duel",
    xpPool: 100,
    player1XpBet: 50,
    player2XpBet: 50,
    status: "active",
    updatedAt: new Date().toISOString(),
    ...overrides,
  });
  return ref.id;
}

function callableRequest(uid: string): CallableRequest<unknown> {
  return {
    data: {},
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

describe("getFriendsDuelsFeed", () => {
  it("rejects an unauthenticated call", async () => {
    const req = { data: {}, auth: undefined, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<unknown>;
    await expect(getFriendsDuelsFeed.run(req)).rejects.toThrow();
  });

  it("returns an empty list when the caller has no accepted friends", async () => {
    const me = await seedUser();
    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels).toEqual([]);
  });

  it("includes a duel between two friends, resolved as receiver of the accepted request", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    const stranger = await seedUser();
    // me sent the request, friend (receiver) accepted it -- friendship
    // resolved via the "as sender" query branch.
    await seedFriendRequest(me, friend, "accepted");
    const duelId = await seedDuel(friend, stranger);

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels.map((d: any) => d.id)).toEqual([duelId]);
  });

  it("includes a duel where the friendship was resolved via the 'as receiver' branch", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    const stranger = await seedUser();
    // friend sent the request, me (receiver) accepted it.
    await seedFriendRequest(friend, me, "accepted");
    const duelId = await seedDuel(stranger, friend);

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels.map((d: any) => d.id)).toEqual([duelId]);
  });

  it("ignores a pending (not yet accepted) friend request -- the exact hole the sender-side accept fix closes", async () => {
    const me = await seedUser();
    const notYetFriend = await seedUser();
    const stranger = await seedUser();
    await seedFriendRequest(me, notYetFriend, "pending");
    await seedDuel(notYetFriend, stranger);

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels).toEqual([]);
  });

  it("ignores a rejected friend request", async () => {
    const me = await seedUser();
    const notFriend = await seedUser();
    const stranger = await seedUser();
    await seedFriendRequest(me, notFriend, "rejected");
    await seedDuel(notFriend, stranger);

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels).toEqual([]);
  });

  it("excludes a duel the caller is themselves a participant in (already covered by the 'my duels' list)", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    await seedFriendRequest(me, friend, "accepted");
    await seedDuel(me, friend);

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels).toEqual([]);
  });

  it("does not double-count a duel between two of the caller's own friends", async () => {
    const me = await seedUser();
    const friendA = await seedUser();
    const friendB = await seedUser();
    await seedFriendRequest(me, friendA, "accepted");
    await seedFriendRequest(friendB, me, "accepted");
    const duelId = await seedDuel(friendA, friendB);

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels.map((d: any) => d.id)).toEqual([duelId]);
  });

  it("HIGH fix, independent audit round 8 -- never leaks player1DailyLogs/player2DailyLogs (proof photos/text) to a friend of a participant", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    const stranger = await seedUser();
    await seedFriendRequest(me, friend, "accepted");
    const duelId = await seedDuel(friend, stranger, {
      player1DailyLogs: [{ dayNumber: 1, status: "approved", proofUrl: "https://example.com/secret-photo.jpg", proofText: "private note" }],
      player2DailyLogs: [{ dayNumber: 1, status: "rejected", rejectReason: "not convincing" }],
    });

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    const duel = result.duels.find((d: any) => d.id === duelId) as any;
    expect(duel).toBeTruthy();
    expect(duel.player1DailyLogs).toBeUndefined();
    expect(duel.player2DailyLogs).toBeUndefined();
    // Sanity check the fields the UI actually needs are still present.
    expect(duel.challengeTitle).toBe("Test duel");
    expect(duel.xpPool).toBe(100);
  });

  it("independent audit round 7 -- excludes a duel involving a user the caller blocked, even if the other side is a friend", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    const blockedStranger = await seedUser();
    await seedFriendRequest(me, friend, "accepted");
    await seedDuel(friend, blockedStranger);
    await db.collection("blocked_users").doc(`block_${me}_${blockedStranger}`).set({
      blockerId: me, blockedId: blockedStranger, createdAt: new Date().toISOString(),
    });

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels).toEqual([]);
  });

  it("independent audit round 7 -- excludes a duel involving a user who blocked the caller", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    const blocker = await seedUser();
    await seedFriendRequest(me, friend, "accepted");
    await seedDuel(friend, blocker);
    await db.collection("blocked_users").doc(`block_${blocker}_${me}`).set({
      blockerId: blocker, blockedId: me, createdAt: new Date().toISOString(),
    });

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels).toEqual([]);
  });

  it("sorts by updatedAt (falling back to createdAt) descending", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    const stranger = await seedUser();
    await seedFriendRequest(me, friend, "accepted");
    const older = await seedDuel(friend, stranger, { updatedAt: "2026-01-01T00:00:00.000Z" });
    const newer = await seedDuel(friend, stranger, { updatedAt: "2026-06-01T00:00:00.000Z" });

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels.map((d: any) => d.id)).toEqual([newer, older]);
  });

  it("security/perf audit round 14 (task #242) -- caps the result at FEED_LIMIT (50) and still returns the most recent ones first, even with more matching duels than that", async () => {
    const me = await seedUser();
    const friend = await seedUser();
    const stranger = await seedUser();
    await seedFriendRequest(me, friend, "accepted");

    const TOTAL_DUELS = 55;
    const ids: string[] = [];
    for (let i = 0; i < TOTAL_DUELS; i++) {
      // Spaced a minute apart so ordering is unambiguous; index i => newer.
      const updatedAt = new Date(2026, 0, 1, 0, i).toISOString();
      ids.push(await seedDuel(friend, stranger, { updatedAt }));
    }

    const result = await getFriendsDuelsFeed.run(callableRequest(me));
    expect(result.duels.length).toBe(50);
    // The 50 most recent are the last 50 seeded (highest i => latest updatedAt).
    const expectedNewestFirst = ids.slice(TOTAL_DUELS - 50).reverse();
    expect(result.duels.map((d: any) => d.id)).toEqual(expectedNewestFirst);
  });
});

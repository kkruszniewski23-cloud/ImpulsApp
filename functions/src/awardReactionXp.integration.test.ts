import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardReactionXp } from "./awardReactionXp";
import { db } from "./admin";

/**
 * Integration tests for the users/{uid}/private/badgeProgress tracking added
 * to awardReactionXp (independent review, 4th audit round): awardBadgeUnlocks
 * had no server-side signal at all for "reactions given" (g_hojny_darczynca,
 * d_serce_spolecznosci) or "distinct authors reacted to" (s_lodolamacz) --
 * these tests verify the counters this function now maintains actually
 * reflect genuine, distinct-post reactions and can't be farmed by toggling a
 * single reaction on/off against the same post repeatedly. See
 * duelActions.integration.test.ts's header for why .run() and the emulator
 * requirement.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    level: 1,
    xp: 0,
    ...overrides,
  });
  return id;
}

async function seedPost(authorId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const ref = db.collection("posts").doc();
  // visibility/audience default to "public"/[] here to match how every real
  // post is actually written (App.tsx's handleAddPost defaults visibility to
  // "public" too) -- the tests above this file's visibility-check describe
  // block predate awardReactionXp.ts's canSeePost check (independent audit
  // round 8) and never set visibility at all, which would otherwise now be
  // read as undefined and rejected as neither public nor in-audience.
  await ref.set({ authorId, content: "test post", reactions: {}, likes: 0, visibility: "public", audience: [], ...overrides });
  return ref.id;
}

async function getBadgeProgress(uid: string) {
  const snap = await db.collection("users").doc(uid).collection("private").doc("badgeProgress").get();
  return snap.data() || {};
}

async function hasReactedPostMarker(uid: string, postId: string): Promise<boolean> {
  const snap = await db
    .collection("users")
    .doc(uid)
    .collection("private")
    .doc("badgeProgress")
    .collection("reactedPosts")
    .doc(postId)
    .get();
  return snap.exists;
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

describe("awardReactionXp -- badgeProgress tracking (independent review, 4th audit round)", () => {
  it("records the first-ever reaction to a post: increments reactionsGivenCount and tracks the author", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);

    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));

    const progress = await getBadgeProgress(reactor);
    expect(progress.reactionsGivenCount).toBe(1);
    expect(progress.reactedAuthorIds).toEqual([author]);
    expect(await hasReactedPostMarker(reactor, postId)).toBe(true);
  });

  it("does not double-count toggling the same reaction off and back on against the same post", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);

    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor)); // add
    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor)); // remove
    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor)); // add again

    const progress = await getBadgeProgress(reactor);
    expect(progress.reactionsGivenCount).toBe(1); // still just one distinct post ever reacted to
  });

  it("does not double-count switching reaction type on a post already reacted to", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);

    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    await awardReactionXp.run(callableRequest({ postId, reactionType: "great" }, reactor)); // switch type, same post

    const progress = await getBadgeProgress(reactor);
    expect(progress.reactionsGivenCount).toBe(1);
  });

  it("counts reactions to distinct posts by the same author only once toward reactedAuthorIds", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const post1 = await seedPost(author);
    const post2 = await seedPost(author);

    await awardReactionXp.run(callableRequest({ postId: post1, reactionType: "like" }, reactor));
    await awardReactionXp.run(callableRequest({ postId: post2, reactionType: "like" }, reactor));

    const progress = await getBadgeProgress(reactor);
    expect(progress.reactionsGivenCount).toBe(2); // two distinct posts
    expect(progress.reactedAuthorIds).toEqual([author]); // but one distinct author
  });

  it("does not credit reacting to one's own post toward reactionsGivenCount", async () => {
    const uid = await seedUser();
    const postId = await seedPost(uid);

    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, uid));

    const progress = await getBadgeProgress(uid);
    expect(progress.reactionsGivenCount ?? 0).toBe(0);
  });
});

describe("awardReactionXp -- block check (independent audit round 7)", () => {
  it("rejects a new reaction when the reactor has blocked the post's author", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);
    await db.collection("blocked_users").doc(`block_${reactor}_${author}`).set({
      blockerId: reactor, blockedId: author, createdAt: new Date().toISOString(),
    });

    await expect(
      awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor))
    ).rejects.toThrow(/Nie możesz zareagować/);
  });

  it("rejects a new reaction when the post's author has blocked the reactor", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);
    await db.collection("blocked_users").doc(`block_${author}_${reactor}`).set({
      blockerId: author, blockedId: reactor, createdAt: new Date().toISOString(),
    });

    await expect(
      awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor))
    ).rejects.toThrow(/Nie możesz zareagować/);
  });

  it("still allows withdrawing an existing reaction after a block, just not adding a new one", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);

    // React first, while unblocked.
    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));

    await db.collection("blocked_users").doc(`block_${author}_${reactor}`).set({
      blockerId: author, blockedId: reactor, createdAt: new Date().toISOString(),
    });

    // Same call again toggles the existing reaction off -- should succeed.
    const result = await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    expect(result.hasReacted).toBe(false);
  });
});

describe("awardReactionXp -- visibility check (independent audit round 8)", () => {
  it("rejects a new reaction on a private post the reactor isn't the author of or in the audience of", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author, { visibility: "private", audience: [author] });

    await expect(
      awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor))
    ).rejects.toThrow(/Nie możesz zareagować/);
  });

  it("rejects a new reaction on a friends-only post after the reactor was removed from its audience", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author, { visibility: "friends", audience: [author] });

    await expect(
      awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor))
    ).rejects.toThrow(/Nie możesz zareagować/);
  });

  it("still allows a new reaction on a public post regardless of audience", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author, { visibility: "public", audience: [] });

    const result = await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    expect(result.hasReacted).toBe(true);
  });

  it("still allows a new reaction on a friends-only post while the reactor is in the audience", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author, { visibility: "friends", audience: [author, reactor] });

    const result = await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    expect(result.hasReacted).toBe(true);
  });
});

describe("awardReactionXp -- per-caller rate limit (security/perf audit round 14, task #241)", () => {
  it("allows a call when just under the per-window cap, and stamps the incremented counter on rate_limits/{uid}", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);
    await db.collection("rate_limits").doc(reactor).set({ reactionWindowStartedAt: Date.now(), reactionWindowCount: 29 });

    const result = await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    expect(result.hasReacted).toBe(true);

    const limitSnap = await db.collection("rate_limits").doc(reactor).get();
    expect(limitSnap.data()?.reactionWindowCount).toBe(30);
  });

  it("rejects a call once the per-window cap (30) is already reached", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);
    await db.collection("rate_limits").doc(reactor).set({ reactionWindowStartedAt: Date.now(), reactionWindowCount: 30 });

    await expect(
      awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor))
    ).rejects.toThrow(/Zbyt wiele reakcji/);

    // The rejected call must not have touched the post at all.
    const postSnap = await db.collection("posts").doc(postId).get();
    expect(postSnap.data()?.reactorIds ?? []).toEqual([]);
  });

  it("resets the counter once the window has expired, even if the previous window was at the cap", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);
    // 61s old, one second past the 60s window used in awardReactionXp.ts.
    await db.collection("rate_limits").doc(reactor).set({
      reactionWindowStartedAt: Date.now() - 61 * 1000,
      reactionWindowCount: 30,
    });

    const result = await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    expect(result.hasReacted).toBe(true);

    const limitSnap = await db.collection("rate_limits").doc(reactor).get();
    expect(limitSnap.data()?.reactionWindowCount).toBe(1);
  });

  it("does not rate-limit different callers independently of each other", async () => {
    const author = await seedUser();
    const reactorA = await seedUser();
    const reactorB = await seedUser();
    const postId = await seedPost(author);
    await db.collection("rate_limits").doc(reactorA).set({ reactionWindowStartedAt: Date.now(), reactionWindowCount: 30 });

    await expect(
      awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactorA))
    ).rejects.toThrow(/Zbyt wiele reakcji/);

    const result = await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactorB));
    expect(result.hasReacted).toBe(true);
  });
});

describe("awardReactionXp -- reactorIds tracking (RODO fix, independent audit round 8)", () => {
  it("adds the reactor's uid to reactorIds on a new reaction, and removes it once withdrawn", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);

    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    let postSnap = await db.collection("posts").doc(postId).get();
    expect(postSnap.data()?.reactorIds).toEqual([reactor]);

    // Same call again toggles the reaction off.
    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    postSnap = await db.collection("posts").doc(postId).get();
    expect(postSnap.data()?.reactorIds).toEqual([]);
  });

  it("keeps a distinct reactorIds entry per reactor, not duplicated when switching reaction type", async () => {
    const author = await seedUser();
    const reactor = await seedUser();
    const postId = await seedPost(author);

    await awardReactionXp.run(callableRequest({ postId, reactionType: "like" }, reactor));
    await awardReactionXp.run(callableRequest({ postId, reactionType: "great" }, reactor));

    const postSnap = await db.collection("posts").doc(postId).get();
    expect(postSnap.data()?.reactorIds).toEqual([reactor]);
  });
});

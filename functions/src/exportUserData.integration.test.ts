import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import * as crypto from "crypto";
import { exportUserData } from "./exportUserData";
import { db } from "./admin";

function emailKey(email: string): string {
  return crypto.createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/**
 * Integration test for audit finding #24: exportUserData's own doc comment
 * claims it returns "every piece of data Impuls holds about the calling
 * user" (RODO Art. 20 data portability), but it never queried `duels`
 * (where the user is player1Id/player2Id -- contains proofUrl/proofText, the
 * same kind of personal data notifications/friend_requests were already
 * fixed to include for the identical reason under finding #15) or the
 * users/{uid}/focusSessions subcollection. These verify both are now
 * present in the export.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `exportuser-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

function callableRequest(uid: string, email?: string): CallableRequest<unknown> {
  return {
    data: {},
    auth: { uid, token: (email ? { email } : {}) as any, rawToken: "" },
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

describe("exportUserData -- duels and focusSessions (audit finding #24)", () => {
  it("includes duels where the caller is player1Id or player2Id, and their focusSessions", async () => {
    const uid = freshId("user");
    const other = freshId("other-user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });

    const duelAsP1 = db.collection("duels").doc();
    await duelAsP1.set({ status: "active", player1Id: uid, player2Id: other, proofText: "did 20 pushups" });
    const duelAsP2 = db.collection("duels").doc();
    await duelAsP2.set({ status: "active", player1Id: other, player2Id: uid, proofUrl: "https://example.com/p.jpg" });
    const someoneElsesDuel = db.collection("duels").doc();
    await someoneElsesDuel.set({ status: "active", player1Id: other, player2Id: freshId("third-party") });

    await db.collection("users").doc(uid).collection("focusSessions").doc("s1").set({ durationMinutes: 25 });
    await db.collection("users").doc(uid).collection("focusSessions").doc("s2").set({ durationMinutes: 50 });

    const result = await exportUserData.run(callableRequest(uid));

    const duelIds = (result.duels as Array<{ id: string }>).map((d) => d.id);
    expect(duelIds.sort()).toEqual([duelAsP1.id, duelAsP2.id].sort());
    expect(duelIds).not.toContain(someoneElsesDuel.id);

    expect(result.focusSessions).toHaveLength(2);
    const sessionDurations = (result.focusSessions as Array<{ durationMinutes: number }>)
      .map((s) => s.durationMinutes)
      .sort();
    expect(sessionDurations).toEqual([25, 50]);
  });

  it("returns empty arrays when the user has no duels or focus sessions", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.duels).toEqual([]);
    expect(result.focusSessions).toEqual([]);
  });
});

describe("exportUserData -- reactedPosts and rate_limits (independent review, 6th audit round)", () => {
  it("includes the reactedPosts marker docs and the rate_limits doc", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db
      .collection("users")
      .doc(uid)
      .collection("private")
      .doc("badgeProgress")
      .collection("reactedPosts")
      .doc("post-1")
      .set({ reactedAt: new Date().toISOString() });
    await db.collection("rate_limits").doc(uid).set({ lastPostAt: new Date().toISOString() });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.reactedPosts).toHaveLength(1);
    expect((result.reactedPosts as Array<{ id: string }>)[0].id).toBe("post-1");
    expect(result.rateLimits).not.toBeNull();
  });

  it("returns an empty array and null when the user has neither", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.reactedPosts).toEqual([]);
    expect(result.rateLimits).toBeNull();
  });
});

describe("exportUserData -- blockedUsers (independent audit round 7)", () => {
  it("includes the caller's own outgoing blocks", async () => {
    const uid = freshId("user");
    const blocked = freshId("blocked-user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("blocked_users").doc(`block_${uid}_${blocked}`).set({
      blockerId: uid, blockedId: blocked, createdAt: new Date().toISOString(),
    });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.blockedUsers).toHaveLength(1);
    expect((result.blockedUsers as Array<{ blockedId: string }>)[0].blockedId).toBe(blocked);
  });

  it("does not include a block someone else placed on the caller", async () => {
    const uid = freshId("user");
    const blocker = freshId("blocker-user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("blocked_users").doc(`block_${blocker}_${uid}`).set({
      blockerId: blocker, blockedId: uid, createdAt: new Date().toISOString(),
    });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.blockedUsers).toEqual([]);
  });
});

describe("RODO fix, independent audit round 8 -- comments/reactions left on OTHER users' posts", () => {
  it("includes only the caller's own comment (not other people's) from someone else's post", async () => {
    const uid = freshId("user");
    const authorId = freshId("author");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    const postRef = await db.collection("posts").add({
      authorId,
      content: "post",
      comments: [
        { id: "c1", authorId, authorName: "Post Author", content: "not mine" },
        { id: "c2", authorId: uid, authorName: "Test User", content: "my own comment" },
      ],
      commentAuthorIds: [authorId, uid],
      reactions: {},
    });

    const result = await exportUserData.run(callableRequest(uid));

    const comments = result.commentsOnOtherPosts as Array<{ postId: string; id: string; authorId: string }>;
    expect(comments).toHaveLength(1);
    expect(comments[0].postId).toBe(postRef.id);
    expect(comments[0].id).toBe("c2");
  });

  it("includes which posts/reaction types the caller reacted to on someone else's post", async () => {
    const uid = freshId("user");
    const authorId = freshId("author");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    const postRef = await db.collection("posts").add({
      authorId,
      content: "post",
      comments: [],
      reactions: { like: [uid], great: ["someone-else"] },
      reactorIds: [uid, "someone-else"],
    });

    const result = await exportUserData.run(callableRequest(uid));

    const reactions = result.reactionsOnOtherPosts as Array<{ postId: string; reactionType: string }>;
    expect(reactions).toEqual([{ postId: postRef.id, reactionType: "like" }]);
  });

  it("excludes the caller's own authored posts (already covered by `posts`) and unrelated posts", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    // Own post the caller also "commented"/"reacted" on -- must not be
    // duplicated into commentsOnOtherPosts/reactionsOnOtherPosts.
    await db.collection("posts").add({
      authorId: uid,
      content: "my post",
      comments: [{ id: "c1", authorId: uid, authorName: "Test User", content: "self comment" }],
      commentAuthorIds: [uid],
      reactions: { like: [uid] },
      reactorIds: [uid],
    });
    // Unrelated post the caller never touched.
    await db.collection("posts").add({
      authorId: freshId("other-author"),
      content: "unrelated",
      comments: [],
      reactions: {},
    });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.commentsOnOtherPosts).toEqual([]);
    expect(result.reactionsOnOtherPosts).toEqual([]);
  });
});

describe("exportUserData -- caps on unbounded-growth sources (security/perf audit, 2026-09-18, round 13)", () => {
  it("a normal account well under every cap gets no `truncated` flag at all", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(uid).collection("history").doc().set({ completedAt: new Date().toISOString() });
    await db.collection("posts").add({ authorId: uid, content: "post", comments: [], reactions: {} });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.truncated).toBeUndefined();
    expect(result.history).toHaveLength(1);
    expect(result.posts).toHaveLength(1);
  });
});

describe("exportUserData -- reportsFiled (security/perf audit round 14)", () => {
  it("includes a report the caller filed", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("reports").add({
      reportedBy: uid,
      reporterId: uid,
      reporterName: "Test User",
      reason: "spam",
      postContent: "post",
      postAuthor: "Someone",
      authorOfPostId: freshId("author"),
      createdAt: new Date().toISOString(),
    });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.reportsFiled).toHaveLength(1);
    expect((result.reportsFiled as Array<{ reason: string }>)[0].reason).toBe("spam");
  });

  it("does not include a report filed by someone else, even one about the caller's own post", async () => {
    const uid = freshId("user");
    const otherReporter = freshId("other-reporter");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("reports").add({
      reportedBy: otherReporter,
      reporterId: otherReporter,
      reporterName: "Other Reporter",
      reason: "spam",
      postContent: "post",
      postAuthor: "Test User",
      authorOfPostId: uid,
      createdAt: new Date().toISOString(),
    });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.reportsFiled).toEqual([]);
  });
});

// LOW fix, security/perf audit round 15: trial_starts/{sha256(email)}
// (claimTrialStartDate.ts's durable anti-reset marker) is deliberately NOT
// keyed by uid and deliberately survives account deletion -- see that
// function's own comment -- which is exactly why it was easy to miss from
// this export's uid-scoped queries above. These confirm it's now included
// when the caller's token carries an email, and that a token with no email
// (the same rare case claimTrialStartDate.ts itself falls back for) doesn't
// error, just omits it.
describe("exportUserData -- trialStart (security/perf audit round 15)", () => {
  it("includes the trial_starts doc keyed by the caller's own verified email", async () => {
    const uid = freshId("user");
    const email = `${freshId("email")}@example.com`;
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    const trialStartDate = new Date("2026-01-01T00:00:00.000Z").toISOString();
    await db.collection("trial_starts").doc(emailKey(email)).set({ trialStartDate });

    const result = await exportUserData.run(callableRequest(uid, email));

    expect(result.trialStart).toEqual({ trialStartDate });
  });

  it("returns null (not an error) when the caller's token carries no email", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });

    const result = await exportUserData.run(callableRequest(uid));

    expect(result.trialStart).toBeNull();
  });

  it("returns null when no trial_starts doc exists yet for the caller's email", async () => {
    const uid = freshId("user");
    const email = `${freshId("email")}@example.com`;
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });

    const result = await exportUserData.run(callableRequest(uid, email));

    expect(result.trialStart).toBeNull();
  });
});

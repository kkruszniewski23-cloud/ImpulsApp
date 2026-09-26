import { describe, it, expect, beforeAll, vi } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";

/**
 * Integration test for audit finding #17: deleteUserAccount deleted the
 * users/{uid} document but never touched its users/{uid}/focusSessions
 * subcollection -- Firestore does not cascade-delete subcollections, so
 * every focus session a deleted user ever logged stayed in the database
 * forever, orphaned (no owner, no isOwner(userId) rule can ever match it
 * again). This verifies the new explicit cleanup actually empties it.
 *
 * authAdmin.deleteUser / storageBucket.getFiles are mocked -- this repo's
 * emulator harness (`npm run test:functions`) only starts the Firestore
 * emulator (see vitest.integration.config.ts's header and firebase.json),
 * so exercising real Auth/Storage here would either fail outright or, far
 * worse, hit the real production project. db (Firestore) is left real,
 * pointed at the emulator via FIRESTORE_EMULATOR_HOST.
 */
const deleteUserMock = vi.fn().mockResolvedValue(undefined);
const getFilesMock = vi.fn().mockResolvedValue([[]]);

vi.mock("./admin", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./admin")>();
  return {
    ...actual,
    authAdmin: { deleteUser: deleteUserMock },
    storageBucket: { getFiles: getFilesMock },
  };
});

const { deleteUserAccount } = await import("./deleteUserAccount");
const { db } = await import("./admin");

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  // Includes a random component (not just Date.now()+seq, which other
  // integration test files also use starting from seq=1) -- test files run
  // in parallel against the same emulator, so two files' first seedUser()
  // calls landing in the same millisecond can otherwise collide on the
  // exact same doc id and silently overwrite each other's seeded data.
  return `delacct-${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

function callableRequest(uid: string): CallableRequest<unknown> {
  return {
    data: {},
    auth: { uid, token: { auth_time: Math.floor(Date.now() / 1000) } as any, rawToken: "" },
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

describe("audit finding #17 -- deleteUserAccount cascades users/{uid}/focusSessions", () => {
  it("removes every focusSessions doc when the account is deleted", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    const sessionsRef = db.collection("users").doc(uid).collection("focusSessions");
    await sessionsRef.doc("s1").set({ startedAt: Date.now(), durationMinutes: 25 });
    await sessionsRef.doc("s2").set({ startedAt: Date.now(), durationMinutes: 50 });

    await deleteUserAccount.run(callableRequest(uid));

    const remaining = await sessionsRef.get();
    expect(remaining.empty).toBe(true);

    const userDoc = await db.collection("users").doc(uid).get();
    expect(userDoc.exists).toBe(false);

    expect(deleteUserMock).toHaveBeenCalledWith(uid);
  });

  it("leaves other users' focusSessions untouched", async () => {
    const uid = freshId("user");
    const otherUid = freshId("other-user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(otherUid).set({ name: "Other User", level: 1, xp: 0 });
    await db.collection("users").doc(uid).collection("focusSessions").doc("s1").set({ durationMinutes: 25 });
    await db.collection("users").doc(otherUid).collection("focusSessions").doc("s1").set({ durationMinutes: 25 });

    await deleteUserAccount.run(callableRequest(uid));

    const otherRemaining = await db.collection("users").doc(otherUid).collection("focusSessions").get();
    expect(otherRemaining.empty).toBe(false);
    expect(otherRemaining.docs).toHaveLength(1);
  });
});

describe("audit finding #23 -- deleteUserAccount releases the nicknames/{nicknameLower} reservation", () => {
  it("deletes the nickname reservation doc when the account is deleted", async () => {
    const uid = freshId("user");
    const nicknameLower = freshId("nick").toLowerCase();
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0, nicknameLowercase: nicknameLower });
    await db.collection("nicknames").doc(nicknameLower).set({ uid, createdAt: new Date().toISOString() });

    await deleteUserAccount.run(callableRequest(uid));

    const nicknameSnap = await db.collection("nicknames").doc(nicknameLower).get();
    expect(nicknameSnap.exists).toBe(false);
  });

  it("does not delete someone else's nickname reservation if nicknameLowercase points at it", async () => {
    const uid = freshId("user");
    const otherUid = freshId("other-user");
    const nicknameLower = freshId("nick").toLowerCase();
    // Deliberately inconsistent data: this user's nicknameLowercase names a
    // reservation actually owned by someone else -- the uid mismatch check
    // must stop the delete rather than trusting the field blindly.
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0, nicknameLowercase: nicknameLower });
    await db.collection("nicknames").doc(nicknameLower).set({ uid: otherUid, createdAt: new Date().toISOString() });

    await deleteUserAccount.run(callableRequest(uid));

    const nicknameSnap = await db.collection("nicknames").doc(nicknameLower).get();
    expect(nicknameSnap.exists).toBe(true);
    expect(nicknameSnap.data()?.uid).toBe(otherUid);
  });

  it("does nothing when the user has no nicknameLowercase set", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });

    await expect(deleteUserAccount.run(callableRequest(uid))).resolves.toEqual({ success: true });
  });

  it("independent audit round 8 -- releases an orphaned reservation (no users/{uid} doc ever existed) by querying nicknames directly by uid", async () => {
    const uid = freshId("user");
    const nicknameLower = freshId("nick").toLowerCase();
    // This is the actual squatting-DoS scenario: a nickname was reserved
    // (App.tsx's reserveNickname, the first step of registration) but
    // registration was abandoned before users/{uid} was ever created --
    // the old lookup (users/{uid}.nicknameLowercase) had nothing to read,
    // so it never found this reservation at all.
    await db.collection("nicknames").doc(nicknameLower).set({ uid, createdAt: new Date().toISOString() });

    await deleteUserAccount.run(callableRequest(uid));

    const nicknameSnap = await db.collection("nicknames").doc(nicknameLower).get();
    expect(nicknameSnap.exists).toBe(false);
  });
});

describe("independent review, 2026-09-07 -- deleteUserAccount resolves in-progress duels instead of leaving the survivor stuck", () => {
  it("refunds the survivor's own bet and closes out an active duel", async () => {
    const uid = freshId("user"); // being deleted
    const survivor = freshId("survivor");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(survivor).set({ name: "Survivor", level: 1, xp: 0 });
    const duelRef = await db.collection("duels").add({
      player1Id: survivor,
      player2Id: uid,
      status: "active",
      player1XpBet: 150,
      player2XpBet: 150,
    });

    await deleteUserAccount.run(callableRequest(uid));

    const survivorAfter = (await db.collection("users").doc(survivor).get()).data()!;
    expect(survivorAfter.xp).toBe(150); // their own bet back
    const duelAfter = (await duelRef.get()).data()!;
    expect(duelAfter.status).toBe("completed");
    expect(duelAfter.winnerId).toBe("cancelled");
  });

  it("does not refund the survivor for a still-pending invite they never actually paid into", async () => {
    const uid = freshId("user"); // being deleted -- the challenger (player1)
    const survivor = freshId("survivor"); // the challenged party, never accepted
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(survivor).set({ name: "Survivor", level: 1, xp: 0 });
    await db.collection("duels").add({
      player1Id: uid,
      player2Id: survivor,
      status: "pending",
      player1XpBet: 100,
      player2XpBet: 100, // set at creation time, but never actually debited from survivor
    });

    await deleteUserAccount.run(callableRequest(uid));

    const survivorAfter = (await db.collection("users").doc(survivor).get()).data()!;
    expect(survivorAfter.xp).toBe(0); // no windfall for a bet they never paid
  });

  it("refunds the survivor's own unmatched raise on top of their bet", async () => {
    const uid = freshId("user"); // being deleted
    const survivor = freshId("survivor");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(survivor).set({ name: "Survivor", level: 1, xp: 0 });
    await db.collection("duels").add({
      player1Id: survivor,
      player2Id: uid,
      status: "pending_ultimatum",
      player1XpBet: 100,
      player2XpBet: 100,
      lastActionBy: survivor,
      proposedAddedXp: 40,
    });

    await deleteUserAccount.run(callableRequest(uid));

    const survivorAfter = (await db.collection("users").doc(survivor).get()).data()!;
    expect(survivorAfter.xp).toBe(140); // bet + their own unmatched raise
  });

  it("leaves an already-completed duel untouched", async () => {
    const uid = freshId("user");
    const survivor = freshId("survivor");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(survivor).set({ name: "Survivor", level: 1, xp: 0 });
    const duelRef = await db.collection("duels").add({
      player1Id: survivor,
      player2Id: uid,
      status: "completed",
      winnerId: survivor,
    });

    await deleteUserAccount.run(callableRequest(uid));

    const duelAfter = (await duelRef.get()).data()!;
    expect(duelAfter.winnerId).toBe(survivor); // untouched, not overwritten to "cancelled"
  });
});

describe("audit (independent review, 2026-09-07) -- Storage cleanup sweeps avatars/ and duel-proofs/, not just users/", () => {
  it("sweeps all three owner-scoped Storage prefixes for the deleted uid", async () => {
    getFilesMock.mockClear();
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });

    await deleteUserAccount.run(callableRequest(uid));

    // Previously only `users/${uid}/` was swept -- avatars/{uid}/... and
    // duel-proofs/{uid}/... (separate top-level storage.rules prefixes,
    // both owner-write-scoped) were left orphaned forever after account
    // deletion. This just verifies all three are actually requested; the
    // real getFiles/delete behavior is exercised by storage.rules itself
    // uploading to these paths, not re-tested here (getFiles is mocked --
    // see this file's header for why).
    const requestedPrefixes = getFilesMock.mock.calls.map((call) => call[0].prefix).sort();
    expect(requestedPrefixes).toEqual([`avatars/${uid}/`, `duel-proofs/${uid}/`, `users/${uid}/`].sort());
  });
});

describe("independent audit round 7 -- deleteUserAccount cleans up blocked_users on both sides", () => {
  it("deletes docs where the deleted user was the blocker", async () => {
    const uid = freshId("user");
    const other = freshId("other-user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(other).set({ name: "Other User", level: 1, xp: 0 });
    await db.collection("blocked_users").doc(`block_${uid}_${other}`).set({
      blockerId: uid, blockedId: other, createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await db.collection("blocked_users").doc(`block_${uid}_${other}`).get();
    expect(snap.exists).toBe(false);
  });

  it("deletes docs where the deleted user was the blocked party", async () => {
    const uid = freshId("user");
    const other = freshId("other-user");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("users").doc(other).set({ name: "Other User", level: 1, xp: 0 });
    await db.collection("blocked_users").doc(`block_${other}_${uid}`).set({
      blockerId: other, blockedId: uid, createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await db.collection("blocked_users").doc(`block_${other}_${uid}`).get();
    expect(snap.exists).toBe(false);
  });

  it("leaves an unrelated block between two other accounts untouched", async () => {
    const uid = freshId("user");
    const a = freshId("a");
    const b = freshId("b");
    await db.collection("users").doc(uid).set({ name: "Test User", level: 1, xp: 0 });
    await db.collection("blocked_users").doc(`block_${a}_${b}`).set({
      blockerId: a, blockedId: b, createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await db.collection("blocked_users").doc(`block_${a}_${b}`).get();
    expect(snap.exists).toBe(true);
  });
});

describe("RODO fix, independent audit round 8 -- deleteUserAccount scrubs comments/reactions left on OTHER users' posts", () => {
  it("removes the deleted user's own comment from someone else's post, keeping others' comments intact", async () => {
    const uid = freshId("user");
    const authorId = freshId("author");
    await db.collection("users").doc(uid).set({ name: "Deleted User", level: 1, xp: 0 });
    await db.collection("users").doc(authorId).set({ name: "Post Author", level: 1, xp: 0 });
    const postRef = await db.collection("posts").add({
      authorId,
      content: "post",
      comments: [
        { id: "c1", authorId, authorName: "Post Author", content: "own comment" },
        { id: "c2", authorId: uid, authorName: "Deleted User", content: "this should be scrubbed" },
      ],
      commentsCount: 2,
      commentAuthorIds: [authorId, uid],
      reactions: {},
      likes: 0,
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await postRef.get();
    const data = snap.data()!;
    expect(data.comments).toHaveLength(1);
    expect(data.comments[0].id).toBe("c1");
    expect(data.commentsCount).toBe(1);
    expect(data.commentAuthorIds).not.toContain(uid);
  });

  it("removes the deleted user's uid from every reaction-type array on someone else's post", async () => {
    const uid = freshId("user");
    const authorId = freshId("author");
    const otherReactor = freshId("other-reactor");
    await db.collection("users").doc(uid).set({ name: "Deleted User", level: 1, xp: 0 });
    await db.collection("users").doc(authorId).set({ name: "Post Author", level: 1, xp: 0 });
    const postRef = await db.collection("posts").add({
      authorId,
      content: "post",
      comments: [],
      commentsCount: 0,
      reactions: { like: [uid, otherReactor], great: [uid] },
      likes: 3,
      reactorIds: [uid, otherReactor],
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await postRef.get();
    const data = snap.data()!;
    expect(data.reactions.like).toEqual([otherReactor]);
    expect(data.reactions.great).toEqual([]);
    expect(data.likes).toBe(1);
    expect(data.reactorIds).not.toContain(uid);
  });

  it("does not touch a post the deleted user themselves authored (deleted wholesale separately)", async () => {
    const uid = freshId("user");
    await db.collection("users").doc(uid).set({ name: "Deleted User", level: 1, xp: 0 });
    const postRef = await db.collection("posts").add({
      authorId: uid,
      content: "my own post",
      comments: [{ id: "c1", authorId: uid, authorName: "Deleted User", content: "self comment" }],
      commentsCount: 1,
      commentAuthorIds: [uid],
      reactions: {},
      likes: 0,
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await postRef.get();
    expect(snap.exists).toBe(false);
  });

  it("leaves an unrelated post the deleted user never touched completely untouched", async () => {
    const uid = freshId("user");
    const authorId = freshId("author");
    const otherCommenter = freshId("other-commenter");
    await db.collection("users").doc(uid).set({ name: "Deleted User", level: 1, xp: 0 });
    await db.collection("users").doc(authorId).set({ name: "Post Author", level: 1, xp: 0 });
    const postRef = await db.collection("posts").add({
      authorId,
      content: "post",
      comments: [{ id: "c1", authorId: otherCommenter, authorName: "Other", content: "hi" }],
      commentsCount: 1,
      commentAuthorIds: [otherCommenter],
      reactions: { like: [otherCommenter] },
      likes: 1,
      reactorIds: [otherCommenter],
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await postRef.get();
    const data = snap.data()!;
    expect(data.comments).toHaveLength(1);
    expect(data.reactions.like).toEqual([otherCommenter]);
  });
});

describe("RODO fix, security/perf audit round 14 -- deleteUserAccount scrubs reporterName off reports the deleted user filed", () => {
  it("replaces reporterName with a placeholder on a report filed by the deleted user, keeping the rest of the report intact", async () => {
    const uid = freshId("user");
    const authorOfPostId = freshId("author");
    const reportRef = await db.collection("reports").add({
      reportedBy: uid,
      reporterId: uid,
      reporterName: "Real Name",
      reason: "spam",
      explanation: "looks like spam",
      status: "pending",
      postContent: "some post",
      postAuthor: "Post Author",
      authorOfPostId,
      reportedPostId: "post-1",
      createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await reportRef.get();
    expect(snap.exists).toBe(true);
    const data = snap.data()!;
    expect(data.reporterName).toBe("Użytkownik usunięty");
    // Everything else -- including the reporter's now-orphaned uid, and the
    // report itself -- stays: this is ongoing moderation evidence about a
    // DIFFERENT (potentially still-active) account, not the deleted user's
    // own contribution the way a comment/reaction is (see
    // scrubReportsFiledByDeletedUser's own comment).
    expect(data.reportedBy).toBe(uid);
    expect(data.reason).toBe("spam");
    expect(data.authorOfPostId).toBe(authorOfPostId);
  });

  it("leaves reporterName on a report filed by someone else, about the deleted user's post, untouched (only postAuthor is this user's own data)", async () => {
    const uid = freshId("user");
    const otherReporter = freshId("other-reporter");
    const reportRef = await db.collection("reports").add({
      reportedBy: otherReporter,
      reporterId: otherReporter,
      reporterName: "Other Reporter",
      reason: "spam",
      postContent: "some post",
      postAuthor: "Deleted User",
      authorOfPostId: uid,
      reportedPostId: "post-1",
      createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await reportRef.get();
    expect(snap.data()?.reporterName).toBe("Other Reporter");
  });
});

// MEDIUM fix, security/perf audit round 15: the mirror image of the
// describe block above -- that one scrubs reporterName off reports the
// deleted user FILED; this scrubs postAuthor off reports filed AGAINST the
// deleted user's own posts (authorOfPostId == uid), which was previously
// left completely untouched (see the test right above this block, from
// round 14, which never asserted on postAuthor at all).
describe("MEDIUM fix, security/perf audit round 15 -- deleteUserAccount scrubs postAuthor off reports filed against the deleted user's posts", () => {
  it("replaces postAuthor with a placeholder on a report about the deleted user's post, keeping the rest of the report intact", async () => {
    const uid = freshId("user");
    const otherReporter = freshId("other-reporter");
    const reportRef = await db.collection("reports").add({
      reportedBy: otherReporter,
      reporterId: otherReporter,
      reporterName: "Other Reporter",
      reason: "spam",
      explanation: "looks like spam",
      status: "pending",
      postContent: "some post",
      postAuthor: "Deleted User",
      authorOfPostId: uid,
      reportedPostId: "post-1",
      createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await reportRef.get();
    expect(snap.exists).toBe(true);
    const data = snap.data()!;
    expect(data.postAuthor).toBe("Użytkownik usunięty");
    // Everything else -- including the deleted user's now-orphaned uid under
    // authorOfPostId, and the report itself -- stays: this is still ongoing
    // moderation evidence, not the deleted user's own contribution.
    expect(data.reporterName).toBe("Other Reporter");
    expect(data.reason).toBe("spam");
    expect(data.authorOfPostId).toBe(uid);
  });

  it("leaves postAuthor on a report about someone else's post completely untouched", async () => {
    const uid = freshId("user");
    const someoneElse = freshId("someone-else");
    const reportRef = await db.collection("reports").add({
      reportedBy: uid,
      reporterId: uid,
      reporterName: "Real Name",
      reason: "spam",
      postContent: "some post",
      postAuthor: "Someone Else",
      authorOfPostId: someoneElse,
      reportedPostId: "post-1",
      createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await reportRef.get();
    expect(snap.data()?.postAuthor).toBe("Someone Else");
  });
});

describe("RODO fix, security/perf audit round 14 (task #246) -- deleteUserAccount scrubs senderName off notifications the deleted user sent", () => {
  it("replaces senderName with a placeholder on a notification sent by the deleted user, keeping the notification and the recipient's copy intact", async () => {
    const uid = freshId("user");
    const recipient = freshId("recipient");
    const notifRef = await db.collection("notifications").add({
      recipientId: recipient,
      senderId: uid,
      senderName: "Real Sender",
      type: "like",
      postId: "post-1",
      postContentSnippet: "hi",
      read: false,
      createdAt: new Date().toISOString(),
      commentText: "Reakcja: Polubienie (❤️) (+1 XP)",
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await notifRef.get();
    expect(snap.exists).toBe(true);
    const data = snap.data()!;
    expect(data.senderName).toBe("Użytkownik usunięty");
    // Everything else -- including the sender's now-orphaned uid, and the
    // notification itself -- stays: this belongs to the RECIPIENT's own
    // inbox/history, a different (often still-active) account (see
    // scrubNotificationsSentByDeletedUser's own comment).
    expect(data.senderId).toBe(uid);
    expect(data.recipientId).toBe(recipient);
    expect(data.type).toBe("like");
  });

  it("still deletes a notification the deleted user RECEIVED (their own inbox), unlike one they sent", async () => {
    const uid = freshId("user");
    const sender = freshId("sender");
    const receivedRef = await db.collection("notifications").add({
      recipientId: uid,
      senderId: sender,
      senderName: "Some Sender",
      type: "like",
      read: false,
      createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await receivedRef.get();
    expect(snap.exists).toBe(false);
  });

  it("leaves a notification sent by someone else, to a different recipient, completely untouched", async () => {
    const uid = freshId("user");
    const otherSender = freshId("other-sender");
    const otherRecipient = freshId("other-recipient");
    const notifRef = await db.collection("notifications").add({
      recipientId: otherRecipient,
      senderId: otherSender,
      senderName: "Other Sender",
      type: "like",
      read: false,
      createdAt: new Date().toISOString(),
    });

    await deleteUserAccount.run(callableRequest(uid));

    const snap = await notifRef.get();
    expect(snap.data()?.senderName).toBe("Other Sender");
  });
});

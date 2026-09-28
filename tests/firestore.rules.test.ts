import { readFileSync } from "fs";
import { beforeAll, afterAll, beforeEach, describe, it, expect } from "vitest";
import { arrayUnion, increment, serverTimestamp } from "firebase/firestore";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  RulesTestEnvironment,
} from "@firebase/rules-unit-testing";

/**
 * Regression tests for the exact holes the 2026-08-28 audit found and this
 * remediation project closed. Each test names the audit finding it guards
 * so a future change that accidentally re-opens one fails loudly instead of
 * shipping quietly -- this is the whole point of Milestone E: nothing above
 * (the Cloud Functions) matters if these rules can be loosened back by a
 * future "just add this field to hasOnly" edit without anyone noticing.
 *
 * Run with `npm run test:rules` (wraps this in `firebase emulators:exec`,
 * which needs Java -- see Milestone E notes).
 */

let testEnv: RulesTestEnvironment;

const PROJECT_ID = "impuls-rules-test";
const USER_A = "user-a";
const USER_B = "user-b";

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules: readFileSync("firestore.rules", "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

// A normal registered user: verified email (OTP-confirmed or Google/Apple).
function asUser(uid: string) {
  return testEnv.authenticatedContext(uid, { email_verified: true }).firestore();
}
function asUnverified(uid: string) {
  return testEnv.authenticatedContext(uid, { email_verified: false }).firestore();
}
// Audit round 16: rate-limited creates/updates now REQUIRE the same batch to
// stamp rate_limits/{uid}.<field> with request.time (getAfter() in
// passesRateLimit), exactly like every real client path does. This mirrors
// asUser(uid).collection(c).doc(d).set/update and .collection(c).add, but
// commits the write in one batch together with that stamp.
function stamped(uid: string, field: string) {
  const db = asUser(uid);
  const commit = (write: (batch: ReturnType<typeof db.batch>) => void) => {
    const batch = db.batch();
    write(batch);
    batch.set(db.collection("rate_limits").doc(uid), { [field]: serverTimestamp() }, { merge: true });
    return batch.commit();
  };
  return {
    collection: (c: string) => ({
      add: (data: Record<string, unknown>) => commit((b) => b.set(db.collection(c).doc(), data)),
      doc: (d: string) => ({
        set: (data: Record<string, unknown>) => commit((b) => b.set(db.collection(c).doc(d), data)),
        update: (data: Record<string, unknown>) => commit((b) => b.update(db.collection(c).doc(d), data)),
      }),
    }),
  };
}
function asAnon() {
  return testEnv.unauthenticatedContext().firestore();
}
function asEmail(uid: string, email: string, emailVerified: boolean) {
  return testEnv.authenticatedContext(uid, { email, email_verified: emailVerified }).firestore();
}

async function seedUser(uid: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("users")
      .doc(uid)
      .set({
        name: "Test User",
        level: 1,
        xp: 0,
        streak: 0,
        premiumPlan: "free",
        paymentPlan: "none",
        ...data,
      });
  });
}

async function seedPost(id: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("posts")
      .doc(id)
      .set({
        authorId: USER_A,
        authorName: "Test User",
        content: "Test post",
        visibility: "public",
        createdAt: new Date().toISOString(),
        ...data,
      });
  });
}

async function seedDuel(id: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("duels")
      .doc(id)
      .set({
        player1Id: USER_A,
        player2Id: USER_B,
        challengeTitle: "Test duel",
        xpPool: 100,
        player1XpBet: 50,
        player2XpBet: 50,
        status: "active",
        player1Progress: 0,
        player2Progress: 0,
        ...data,
      });
  });
}

describe("audit C1 -- /users was `allow read: if true`", () => {
  it("blocks an anonymous get", async () => {
    await seedUser(USER_A);
    await assertFails(asAnon().collection("users").doc(USER_A).get());
  });

  it("blocks an anonymous list", async () => {
    await seedUser(USER_A);
    await assertFails(asAnon().collection("users").get());
  });

  it("allows a signed-in get", async () => {
    await seedUser(USER_A);
    await assertSucceeds(asUser(USER_B).collection("users").doc(USER_A).get());
  });

  it("blocks a signed-in list with no limit", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_B).collection("users").get());
  });

  it("allows a signed-in list capped at 50", async () => {
    await seedUser(USER_A);
    const { query, limit, collection, getDocs } = await import("firebase/firestore");
    await assertSucceeds(getDocs(query(collection(asUser(USER_B), "users"), limit(50))));
  });
});

describe("audit C1 (PII split) -- email/phone/notification_token/fcmToken/aiInsight must never land on the public doc", () => {
  it("blocks creating an account with email on the public doc", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .set({ name: "x", level: 1, xp: 0, streak: 0, email: "leak@example.com" })
    );
  });

  it("blocks creating an account with notification_token on the public doc", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .set({ name: "x", level: 1, xp: 0, streak: 0, notification_token: "fcm-abc" })
    );
  });

  it("blocks creating an account with aiInsight on the public doc", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .set({ name: "x", level: 1, xp: 0, streak: 0, aiInsight: "a psychological profile" })
    );
  });

  it("blocks the owner from writing email onto their own public doc via update", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ email: "leak@example.com" }));
  });

  it("blocks the owner from writing phone onto their own public doc via update", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ phone: "+48123456789" }));
  });

  it("blocks the owner from writing notification_token onto their own public doc via update", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ notification_token: "fcm-abc" }));
  });

  it("blocks the owner from writing fcmToken onto their own public doc via update", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ fcmToken: "fcm-abc" }));
  });

  it("blocks the owner from writing aiInsight onto their own public doc via update", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ aiInsight: "a psychological profile" }));
  });

  it("allows the owner to store notification_token/aiInsight in private/pii", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("private").doc("pii").set({
        email: "a@example.com",
        isEmailConfirmed: true,
      });
    });
    await assertSucceeds(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .collection("private")
        .doc("pii")
        .update({ notification_token: "fcm-abc", aiInsight: "a psychological profile" })
    );
  });

  it("blocks a non-owner from reading another user's private/pii", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("private").doc("pii").set({
        email: "a@example.com",
        isEmailConfirmed: true,
        notification_token: "fcm-abc",
        aiInsight: "a psychological profile",
      });
    });
    await assertFails(asUser(USER_B).collection("users").doc(USER_A).collection("private").doc("pii").get());
  });
});

describe("audit round 20 -- AI consent lives in owner-only private/pii", () => {
  async function seedPii() {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("private").doc("pii").set({
        email: "a@example.com",
        isEmailConfirmed: true,
      });
    });
  }
  const piiOf = (as: string) => asUser(as).collection("users").doc(USER_A).collection("private").doc("pii");

  it("lets the owner grant and withdraw consent", async () => {
    await seedPii();
    await assertSucceeds(piiOf(USER_A).set({ aiConsent: true, aiConsentAt: new Date().toISOString() }, { merge: true }));
    await assertSucceeds(piiOf(USER_A).set({ aiConsent: false, aiConsentAt: new Date().toISOString() }, { merge: true }));
  });

  it("rejects a non-boolean consent value or an oversized timestamp", async () => {
    await seedPii();
    await assertFails(piiOf(USER_A).set({ aiConsent: "yes" }, { merge: true }));
    await assertFails(piiOf(USER_A).set({ aiConsent: true, aiConsentAt: "x".repeat(41) }, { merge: true }));
  });

  it("does not let another user set someone's consent", async () => {
    await seedPii();
    await assertFails(piiOf(USER_B).set({ aiConsent: true }, { merge: true }));
  });
});

describe("audit E5 -- private/pii create must record policy acceptance", () => {
  it("allows creating private/pii with email/isEmailConfirmed/policyAcceptedAt/policyVersion", async () => {
    await assertSucceeds(
      asUser(USER_A).collection("users").doc(USER_A).collection("private").doc("pii").set({
        email: "a@example.com",
        isEmailConfirmed: true,
        policyAcceptedAt: new Date().toISOString(),
        policyVersion: "2026-07-08",
      })
    );
  });

  it("blocks creating private/pii without policyAcceptedAt/policyVersion", async () => {
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).collection("private").doc("pii").set({
        email: "a@example.com",
        isEmailConfirmed: true,
      })
    );
  });

  it("blocks changing policyAcceptedAt/policyVersion after creation", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("private").doc("pii").set({
        email: "a@example.com",
        isEmailConfirmed: true,
        policyAcceptedAt: "2026-07-08T00:00:00.000Z",
        policyVersion: "2026-07-08",
      });
    });
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .collection("private")
        .doc("pii")
        .update({ policyAcceptedAt: new Date().toISOString() })
    );
  });
});

describe("audit C2 -- any signed-in user could delete any post", () => {
  it("blocks a non-author, non-admin from deleting another user's post", async () => {
    await seedPost("post-1", { authorId: USER_A });
    await assertFails(asUser(USER_B).collection("posts").doc("post-1").delete());
  });

  it("allows the author to delete their own post", async () => {
    await seedPost("post-1", { authorId: USER_A });
    await assertSucceeds(asUser(USER_A).collection("posts").doc("post-1").delete());
  });
});

describe("audit C8 -- Tier 2 post update (likes/comments/reactions) had no validation", () => {
  it("blocks a non-author from writing likes directly (awardReactionXp Cloud Function-only now)", async () => {
    await seedPost("post-1", { authorId: USER_A, likes: 0 });
    await assertFails(asUser(USER_B).collection("posts").doc("post-1").update({ likes: 999999 }));
  });

  it("blocks a non-author from writing reactions directly", async () => {
    await seedPost("post-1", { authorId: USER_A, reactions: {} });
    await assertFails(
      asUser(USER_B).collection("posts").doc("post-1").update({ reactions: { like: ["user-b"] } })
    );
  });

  it("blocks appending a comment that forges someone else as the author", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_A, authorName: "Administrator Impuls", content: "phish" }],
        })
    );
  });

  it("blocks rewriting/deleting existing comments while appending a valid one", async () => {
    await seedPost("post-1", {
      authorId: USER_A,
      comments: [{ id: "c0", authorId: USER_A, authorName: "User A", content: "original" }],
      commentsCount: 1,
    });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "replaced everything" }],
        })
    );
  });

  it("blocks a commentsCount that doesn't match the appended comment", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 5,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });

  it("allows appending exactly one comment with the caller's own authorId", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });

  it("independent audit round 8 -- rejects a comment on a private post the caller isn't the author of or in the audience of", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A], comments: [], commentsCount: 0 });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });

  it("independent audit round 8 -- rejects a comment on a friends-only post after the caller was removed from its audience", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "friends", audience: [USER_A], comments: [], commentsCount: 0 });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });

  it("independent audit round 8 -- still allows a comment on a friends-only post while the caller is in the audience", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "friends", audience: [USER_A, USER_B], comments: [], commentsCount: 0 });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });

  // audit (post-merge review finding #15): App.tsx's handleAddComment used
  // to build this update by reading the post, splicing a new element onto
  // its `comments` array client-side, then writing the whole reconstructed
  // array back -- a read-modify-write race between two commenters. Now
  // uses arrayUnion()/increment(), which Firestore resolves against the
  // document's actual current value at commit time, not a client-side
  // snapshot. This rule was never rejecting these transforms (it evaluates
  // the RESULTING document either way) -- these tests exist to prove that
  // directly, and specifically that two such writes issued back-to-back
  // (simulating two near-simultaneous commenters) BOTH succeed and BOTH
  // end up in the final array, unlike the old plain-array-literal approach
  // where the second would have been rejected by the checks above.
  it("succeeds using arrayUnion()/increment() (the mechanism the client now uses)", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: increment(1),
          comments: arrayUnion({ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }),
        })
    );
  });

  it("two concurrent-style arrayUnion()/increment() comments both land, unlike the old race-prone approach", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await assertSucceeds(
      stamped(USER_A, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: increment(1),
          comments: arrayUnion({ id: "c1", authorId: USER_A, authorName: "User A", content: "first" }),
        })
    );
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: increment(1),
          comments: arrayUnion({ id: "c2", authorId: USER_B, authorName: "User B", content: "second" }),
        })
    );

    let finalDoc: Record<string, unknown> | undefined;
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const snap = await ctx.firestore().collection("posts").doc("post-1").get();
      finalDoc = snap.data();
    });
    const finalComments = finalDoc?.comments as { id: string }[] | undefined;
    expect(finalDoc?.commentsCount).toBe(2);
    expect(finalComments).toHaveLength(2);
    expect(finalComments?.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  // independent audit round 8: this branch had no passesRateLimit() call at
  // all, unlike every other create/append path in this file -- see this
  // block's own comment on the rule for why commenting on one's OWN post
  // specifically was the one path with zero throttling (createNotification
  // never runs for a self-comment, so its own lastNotificationAt cooldown
  // never kicked in either).
  it("blocks a second comment-append within the 3s lastCommentAt cooldown", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_B).set({ lastCommentAt: new Date() });
    });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });

  it("allows a comment-append once the lastCommentAt cooldown has passed", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_B).set({ lastCommentAt: new Date(Date.now() - 10000) });
    });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });

  it("blocks commenting on one's OWN post within the cooldown too (the specific gap this round closed)", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastCommentAt: new Date() });
    });
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_A, authorName: "User A", content: "hi" }],
        })
    );
  });

  // RODO fix (independent audit round 8): commentAuthorIds indexes which
  // posts to scrub/export a deleted/exporting user's own comments from --
  // see firestore.rules' isValidCommentAuthorIds and this describe block's
  // own comment on the rule.
  it("allows appending a comment together with a commentAuthorIds arrayUnion of the caller", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0, commentAuthorIds: [] });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: increment(1),
          comments: arrayUnion({ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }),
          commentAuthorIds: arrayUnion(USER_B),
        })
    );
  });

  it("blocks writing commentAuthorIds without including the caller's own uid", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0, commentAuthorIds: [] });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
          commentAuthorIds: [USER_A],
        })
    );
  });

  it("blocks dropping an existing entry from commentAuthorIds while commenting", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0, commentAuthorIds: [USER_A] });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
          commentAuthorIds: [USER_B],
        })
    );
  });

  it("still allows commenting when the caller omits commentAuthorIds entirely (optional field)", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });
});

async function seedNotification(id: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("notifications")
      .doc(id)
      .set({
        recipientId: USER_B,
        senderId: USER_A,
        senderName: "User A",
        type: "comment",
        postId: "post-1",
        postContentSnippet: "hi",
        read: false,
        createdAt: new Date().toISOString(),
        ...data,
      });
  });
}

describe("audit C9 -- notification get/list/update/delete are recipient-scoped", () => {
  it("allows the recipient to read their own notification", async () => {
    await seedNotification("notif-1");
    await assertSucceeds(asUser(USER_B).collection("notifications").doc("notif-1").get());
  });

  it("blocks a non-recipient from reading someone else's notification", async () => {
    await seedNotification("notif-1");
    await assertFails(asUser(USER_A).collection("notifications").doc("notif-1").get());
  });

  it("allows the recipient to mark their notification as read", async () => {
    await seedNotification("notif-1");
    await assertSucceeds(
      asUser(USER_B).collection("notifications").doc("notif-1").update({ read: true })
    );
  });

  it("blocks the recipient from rewriting fields other than read", async () => {
    await seedNotification("notif-1");
    await assertFails(
      asUser(USER_B).collection("notifications").doc("notif-1").update({ senderId: USER_B })
    );
  });

  it("blocks a non-recipient from updating someone else's notification", async () => {
    await seedNotification("notif-1");
    await assertFails(
      asUser(USER_A).collection("notifications").doc("notif-1").update({ read: true })
    );
  });

  it("allows the recipient to delete their own notification", async () => {
    await seedNotification("notif-1");
    await assertSucceeds(asUser(USER_B).collection("notifications").doc("notif-1").delete());
  });

  it("blocks a non-recipient from deleting someone else's notification", async () => {
    await seedNotification("notif-1");
    await assertFails(asUser(USER_A).collection("notifications").doc("notif-1").delete());
  });
});

describe("audit C9 -- notifications create had no sender binding", () => {
  it("blocks creating a notification with a forged senderId", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("notifications")
        .add({
          recipientId: USER_B,
          senderId: USER_B,
          senderName: "Zespol Impuls",
          type: "comment",
          postId: "post-1",
          postContentSnippet: "hi",
          read: false,
          createdAt: new Date().toISOString(),
        })
    );
  });

  it("blocks creating a notification with no senderId at all", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("notifications")
        .add({
          recipientId: USER_B,
          senderName: "Zespol Impuls",
          type: "comment",
          postId: "post-1",
          postContentSnippet: "hi",
          read: false,
          createdAt: new Date().toISOString(),
        })
    );
  });

  it("allows creating a notification whose senderId matches the caller", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("posts").doc("post-1").set({ authorId: USER_B, content: "x", visibility: "public", createdAt: new Date().toISOString() });
    });
    await assertSucceeds(
      stamped(USER_A, "lastNotificationAt")
        .collection("notifications")
        .add({
          recipientId: USER_B,
          senderId: USER_A,
          senderName: "User A",
          type: "comment",
          postId: "post-1",
          postContentSnippet: "hi",
          read: false,
          createdAt: new Date().toISOString(),
        })
    );
  });
});

function notificationPayload(overrides: Record<string, unknown> = {}) {
  return {
    recipientId: USER_B,
    senderId: USER_A,
    senderName: "User A",
    type: "comment",
    postId: "post-1",
    postContentSnippet: "hi",
    read: false,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("audit C16 -- write-rate-limiting for notifications/posts/deletions_feedback", () => {
  it("rejects a rate_limits write with a backdated (not request.time) timestamp", async () => {
    const { Timestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A)
        .collection("rate_limits")
        .doc(USER_A)
        .set({ lastNotificationAt: Timestamp.fromDate(new Date(0)) })
    );
  });

  it("rejects a rate_limits write to an unknown field", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A).collection("rate_limits").doc(USER_A).set({ somethingElse: serverTimestamp() })
    );
  });

  it("allows the first notification create with no rate_limits doc yet", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("posts").doc("post-1").set({ authorId: USER_B, content: "x", visibility: "public", createdAt: new Date().toISOString() });
    });
    const { writeBatch, doc: docRef, collection: coll, serverTimestamp } = await import("firebase/firestore");
    const db = asUser(USER_A);
    const batch = writeBatch(db);
    batch.set(docRef(coll(db, "notifications"), "n1"), notificationPayload());
    batch.set(docRef(db, "rate_limits", USER_A), { lastNotificationAt: serverTimestamp() }, { merge: true });
    await assertSucceeds(batch.commit());
  });

  it("blocks a second notification create within the 3s cooldown", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastNotificationAt: new Date() });
    });
    await assertFails(asUser(USER_A).collection("notifications").add(notificationPayload()));
  });

  it("allows a notification create once the cooldown has passed", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("posts").doc("post-1").set({ authorId: USER_B, content: "x", visibility: "public", createdAt: new Date().toISOString() });
    });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastNotificationAt: new Date(Date.now() - 10000) });
    });
    await assertSucceeds(stamped(USER_A, "lastNotificationAt").collection("notifications").add(notificationPayload()));
  });

  it("blocks a second post create within the 10s cooldown", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastPostAt: new Date() });
    });
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .add({ authorId: USER_A, authorName: "User A", content: "hi", visibility: "public", audience: [], createdAt: new Date().toISOString() })
    );
  });

  it("blocks a second deletions_feedback create within the 30s cooldown", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastDeletionFeedbackAt: new Date() });
    });
    await assertFails(
      asUser(USER_A).collection("deletions_feedback").add({ reason: "too hard", createdAt: new Date().toISOString() })
    );
  });
});

describe("security/perf audit round 14 -- deletions_feedback: real client shape (comments/userId) now succeeds", () => {
  it("allows the real 4-field App.tsx payload {reason, comments, userId, createdAt}", async () => {
    await assertSucceeds(
      stamped(USER_A, "lastDeletionFeedbackAt").collection("deletions_feedback").add({
        reason: "too hard",
        comments: "brakuje mi motywacji",
        userId: USER_A,
        createdAt: new Date().toISOString(),
      })
    );
  });

  it("allows an empty comments string (App.tsx sends details || \"\")", async () => {
    await assertSucceeds(
      stamped(USER_A, "lastDeletionFeedbackAt").collection("deletions_feedback").add({
        reason: "too hard",
        comments: "",
        userId: USER_A,
        createdAt: new Date().toISOString(),
      })
    );
  });

  it("rejects a userId that doesn't match the caller (anti-spoofing)", async () => {
    await assertFails(
      asUser(USER_A).collection("deletions_feedback").add({
        reason: "too hard",
        comments: "",
        userId: USER_B,
        createdAt: new Date().toISOString(),
      })
    );
  });

  it("rejects an unexpected extra field", async () => {
    await assertFails(
      asUser(USER_A).collection("deletions_feedback").add({
        reason: "too hard",
        comments: "",
        userId: USER_A,
        createdAt: new Date().toISOString(),
        extra: "nope",
      })
    );
  });
});

describe("CRITICAL fix, independent audit round 8 -- rate_limits' Admin-SDK-only economy fields can no longer be set or reset by the client", () => {
  it("rejects a client create seeding challengeCompletionsAwardedCount/Day on a fresh doc", async () => {
    await assertFails(
      asUser(USER_A).collection("rate_limits").doc(USER_A).set({
        challengeCompletionsAwardedDay: "2026-01-01",
        challengeCompletionsAwardedCount: 0,
      })
    );
  });

  it("rejects a client resetting challengeCompletionsAwardedCount on a doc that already has it (the actual XP-farming exploit)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({
        challengeCompletionsAwardedDay: "2026-01-01",
        challengeCompletionsAwardedCount: 10,
      });
    });
    await assertFails(
      asUser(USER_A).collection("rate_limits").doc(USER_A).set(
        { challengeCompletionsAwardedDay: "2026-01-01", challengeCompletionsAwardedCount: 0 },
        { merge: true }
      )
    );
  });

  it("rejects a client resetting pomodoroSessionsAwardedCount on a doc that already has it", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({
        pomodoroSessionsAwardedDay: "2026-01-01",
        pomodoroSessionsAwardedCount: 20,
      });
    });
    await assertFails(
      asUser(USER_A).collection("rate_limits").doc(USER_A).set(
        { pomodoroSessionsAwardedCount: 0 },
        { merge: true }
      )
    );
  });

  it("rejects a client backdating lastDuelCreatedAt to defeat the duel-creation cooldown", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({
        lastDuelCreatedAt: new Date().toISOString(),
      });
    });
    await assertFails(
      asUser(USER_A).collection("rate_limits").doc(USER_A).set(
        { lastDuelCreatedAt: new Date(0).toISOString() },
        { merge: true }
      )
    );
  });

  it("still allows a normal client write (lastPostAt) to merge cleanly on a doc that already carries Admin-SDK economy fields (the regression this fix must not reintroduce)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({
        challengeCompletionsAwardedDay: "2026-01-01",
        challengeCompletionsAwardedCount: 3,
        pomodoroSessionsAwardedDay: "2026-01-01",
        pomodoroSessionsAwardedCount: 5,
        lastDuelCreatedAt: new Date().toISOString(),
      });
    });
    const { serverTimestamp } = await import("firebase/firestore");
    await assertSucceeds(
      asUser(USER_A).collection("rate_limits").doc(USER_A).set({ lastPostAt: serverTimestamp() }, { merge: true })
    );
  });
});

function reportPayload(overrides: Record<string, unknown> = {}) {
  return {
    reportedBy: USER_A,
    reporterId: USER_A,
    reporterName: "User A",
    reason: "spam",
    explanation: "",
    status: "pending",
    postContent: "hi",
    postAuthor: "User B",
    reportedPostId: "post-1",
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function friendRequestPayload(overrides: Record<string, unknown> = {}) {
  return {
    senderId: USER_A,
    senderNickname: "usera",
    senderName: "User A",
    receiverId: USER_B,
    receiverNickname: "userb",
    receiverName: "User B",
    status: "pending",
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("independent review, 2026-09-07 -- rate limiting for reports/friend_requests, and other create-rule gaps", () => {
  it("blocks a second report create within the 5s cooldown", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastReportAt: new Date() });
    });
    await assertFails(asUser(USER_A).collection("reports").add(reportPayload()));
  });

  it("allows a report create once the cooldown has passed", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastReportAt: new Date(Date.now() - 10000) });
    });
    await assertSucceeds(stamped(USER_A, "lastReportAt").collection("reports").add(reportPayload()));
  });

  it("rejects a report create padded with an unexpected extra field", async () => {
    await assertFails(asUser(USER_A).collection("reports").add(reportPayload({ extraJunk: "x".repeat(100) })));
  });

  it("blocks a second friend_requests create within the 5s cooldown", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastFriendRequestAt: new Date() });
    });
    await assertFails(
      asUser(USER_A).collection("friend_requests").doc("req_a_to_b").set(friendRequestPayload())
    );
  });

  it("allows a friend_requests create once the cooldown has passed", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastFriendRequestAt: new Date(Date.now() - 10000) });
    });
    await assertSucceeds(
      stamped(USER_A, "lastFriendRequestAt").collection("friend_requests").doc("req_a_to_b").set(friendRequestPayload())
    );
  });

  it("blocks sending a friend request to yourself", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("friend_requests")
        .doc("req_a_to_a")
        .set(friendRequestPayload({ receiverId: USER_A }))
    );
  });

  it("rejects a friend_requests create padded with an unexpected extra field", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("friend_requests")
        .doc("req_a_to_b")
        .set(friendRequestPayload({ extraJunk: "x".repeat(100) }))
    );
  });
});

// Security/perf audit round 14 (HIGH): isValidReport()/the reports match
// block had test coverage for its rate limit and hasOnly() (see the describe
// block above), but nothing exercised the rest of what makes this rule safe
// for a collection that reaches the admin moderation queue with another
// user's data attached -- the caller-binding check, the required-field/
// postId-or-reportedPostId shape, and the get/list/update/delete surface
// (admin-only for everything but create).
describe("security/perf audit round 14 -- reports: caller binding, required shape, admin-only read/write surface", () => {
  it("rejects a create where reportedBy doesn't match the caller (forging a report under someone else's identity)", async () => {
    await assertFails(asUser(USER_A).collection("reports").add(reportPayload({ reportedBy: USER_B })));
  });

  it("rejects a create missing a required field (postContent)", async () => {
    const payload = reportPayload();
    delete (payload as Record<string, unknown>).postContent;
    await assertFails(asUser(USER_A).collection("reports").add(payload));
  });

  it("rejects a create with neither postId nor reportedPostId", async () => {
    const payload = reportPayload();
    delete (payload as Record<string, unknown>).reportedPostId;
    await assertFails(asUser(USER_A).collection("reports").add(payload));
  });

  it("still allows a create using postId instead of reportedPostId", async () => {
    const payload = reportPayload();
    delete (payload as Record<string, unknown>).reportedPostId;
    await assertSucceeds(stamped(USER_A, "lastReportAt").collection("reports").add({ ...payload, postId: "post-1" }));
  });

  it("rejects a reason over 100 chars", async () => {
    await assertFails(asUser(USER_A).collection("reports").add(reportPayload({ reason: "x".repeat(101) })));
  });

  it("blocks a non-admin from reading a report, even their own", async () => {
    let reportId = "";
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await ctx.firestore().collection("reports").add(reportPayload());
      reportId = ref.id;
    });
    await assertFails(asUser(USER_A).collection("reports").doc(reportId).get());
  });

  it("allows an admin to read a report", async () => {
    let reportId = "";
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await ctx.firestore().collection("reports").add(reportPayload());
      reportId = ref.id;
    });
    await assertSucceeds(
      asEmail("admin-uid", "k.kruszniewski23@gmail.com", true).collection("reports").doc(reportId).get()
    );
  });

  it("allows an admin's moderation-queue list query (AdminPanel.tsx: orderBy createdAt desc, limit 200)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("reports").add(reportPayload());
    });
    const { query, collection: coll, orderBy, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(
      getDocs(
        query(
          coll(asEmail("admin-uid", "k.kruszniewski23@gmail.com", true), "reports"),
          orderBy("createdAt", "desc"),
          limit(200)
        )
      )
    );
  });

  it("blocks a non-admin's list query over reports", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("reports").add(reportPayload());
    });
    const { query, collection: coll, orderBy, limit, getDocs } = await import("firebase/firestore");
    await assertFails(
      getDocs(query(coll(asUser(USER_A), "reports"), orderBy("createdAt", "desc"), limit(200)))
    );
  });

  it("blocks even an admin's list query over the 200 cap", async () => {
    const { query, collection: coll, orderBy, limit, getDocs } = await import("firebase/firestore");
    await assertFails(
      getDocs(
        query(
          coll(asEmail("admin-uid", "k.kruszniewski23@gmail.com", true), "reports"),
          orderBy("createdAt", "desc"),
          limit(201)
        )
      )
    );
  });

  it("blocks any update -- not even the reporter can edit their own report after filing it", async () => {
    let reportId = "";
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await ctx.firestore().collection("reports").add(reportPayload());
      reportId = ref.id;
    });
    await assertFails(asUser(USER_A).collection("reports").doc(reportId).update({ status: "resolved" }));
    await assertFails(
      asEmail("admin-uid", "k.kruszniewski23@gmail.com", true)
        .collection("reports")
        .doc(reportId)
        .update({ status: "resolved" })
    );
  });

  it("blocks a non-admin from deleting a report", async () => {
    let reportId = "";
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await ctx.firestore().collection("reports").add(reportPayload());
      reportId = ref.id;
    });
    await assertFails(asUser(USER_A).collection("reports").doc(reportId).delete());
  });

  it("allows an admin to delete a report", async () => {
    let reportId = "";
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const ref = await ctx.firestore().collection("reports").add(reportPayload());
      reportId = ref.id;
    });
    await assertSucceeds(
      asEmail("admin-uid", "k.kruszniewski23@gmail.com", true).collection("reports").doc(reportId).delete()
    );
  });
});

describe("App Store release readiness review -- blocked_users", () => {
  it("allows a user to block another with a correctly-shaped doc", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertSucceeds(
      asUser(USER_A)
        .collection("blocked_users")
        .doc(`block_${USER_A}_${USER_B}`)
        .set({ blockerId: USER_A, blockedId: USER_B, createdAt: serverTimestamp() })
    );
  });

  it("rejects a create whose doc id doesn't match blockerId_blockedId", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A)
        .collection("blocked_users")
        .doc("not-the-right-id")
        .set({ blockerId: USER_A, blockedId: USER_B, createdAt: serverTimestamp() })
    );
  });

  it("rejects a create where blockerId isn't the caller (spoofing a block on someone else's behalf)", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A)
        .collection("blocked_users")
        .doc(`block_${USER_B}_${USER_A}`)
        .set({ blockerId: USER_B, blockedId: USER_A, createdAt: serverTimestamp() })
    );
  });

  it("rejects blocking yourself", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A)
        .collection("blocked_users")
        .doc(`block_${USER_A}_${USER_A}`)
        .set({ blockerId: USER_A, blockedId: USER_A, createdAt: serverTimestamp() })
    );
  });

  it("rejects a create padded with an unexpected extra field", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A)
        .collection("blocked_users")
        .doc(`block_${USER_A}_${USER_B}`)
        .set({ blockerId: USER_A, blockedId: USER_B, createdAt: serverTimestamp(), note: "why" })
    );
  });

  it("rejects a create with a backdated (not request.time) createdAt", async () => {
    const { Timestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A)
        .collection("blocked_users")
        .doc(`block_${USER_A}_${USER_B}`)
        .set({ blockerId: USER_A, blockedId: USER_B, createdAt: Timestamp.fromDate(new Date(0)) })
    );
  });

  it("lets the blocked party (not just the blocker) read the specific block doc", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    await assertSucceeds(asUser(USER_B).collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).get());
  });

  it("blocks an unrelated third party from reading someone else's block doc", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    await assertFails(asUser("user-c").collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).get());
  });

  it("lets a user list their own outgoing blocks", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(
      getDocs(query(coll(asUser(USER_A), "blocked_users"), where("blockerId", "==", USER_A), limit(200)))
    );
  });

  it("blocks listing blocks filtered by someone else's blockerId", async () => {
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertFails(
      getDocs(query(coll(asUser(USER_A), "blocked_users"), where("blockerId", "==", USER_B), limit(200)))
    );
  });

  it("lets the blocker delete (unblock)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    await assertSucceeds(asUser(USER_A).collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).delete());
  });

  it("blocks the blocked party from deleting someone else's block of them", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    await assertFails(asUser(USER_B).collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).delete());
  });

  it("blocks a friend_requests create from the blocker to the party they blocked", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    await assertFails(
      asUser(USER_A).collection("friend_requests").doc("req_a_to_b").set(friendRequestPayload())
    );
  });

  it("blocks a friend_requests create from someone who was themselves blocked by the receiver", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_B}_${USER_A}`).set({
        blockerId: USER_B, blockedId: USER_A, createdAt: new Date(),
      });
    });
    await assertFails(
      asUser(USER_A).collection("friend_requests").doc("req_a_to_b").set(friendRequestPayload())
    );
  });
});

describe("independent audit round 7 -- blocked users can no longer comment on or notify each other", () => {
  it("blocks a comment from someone the post author has blocked", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    await assertFails(
      asUser(USER_B).collection("posts").doc("post-1").update({
        commentsCount: 1,
        comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
      })
    );
  });

  it("blocks a comment from the post author onto a post by someone who blocked them", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_B}_${USER_A}`).set({
        blockerId: USER_B, blockedId: USER_A, createdAt: new Date(),
      });
    });
    await assertFails(
      asUser(USER_B).collection("posts").doc("post-1").update({
        commentsCount: 1,
        comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
      })
    );
  });

  it("still allows a comment when no block exists between the two", async () => {
    await seedPost("post-1", { authorId: USER_A, comments: [], commentsCount: 0 });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt").collection("posts").doc("post-1").update({
        commentsCount: 1,
        comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
      })
    );
  });

  it("blocks a notification create when the recipient has blocked the sender", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_B}_${USER_A}`).set({
        blockerId: USER_B, blockedId: USER_A, createdAt: new Date(),
      });
    });
    await assertFails(asUser(USER_A).collection("notifications").add(notificationPayload()));
  });

  it("blocks a notification create when the sender has blocked the recipient", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).set({
        blockerId: USER_A, blockedId: USER_B, createdAt: new Date(),
      });
    });
    await assertFails(asUser(USER_A).collection("notifications").add(notificationPayload()));
  });

  it("lets blocked_users' get() on a nonexistent doc succeed instead of throwing an eval error (isUserBlocked's common case)", async () => {
    await assertSucceeds(asUser("user-c").collection("blocked_users").doc(`block_${USER_A}_${USER_B}`).get());
  });

  it("rejects a blocked_users create whose blockedId fails isValidId()'s charset check", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A).collection("blocked_users").doc(`block_${USER_A}_weird id!`).set({
        blockerId: USER_A, blockedId: "weird id!", createdAt: serverTimestamp(),
      })
    );
  });
});

describe("audit C10 -- post visibility (private/friends) was never enforced server-side", () => {
  it("blocks a non-friend from reading another user's private post", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A] });
    await assertFails(asUser(USER_B).collection("posts").doc("post-1").get());
  });

  it("allows the author to read their own private post", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A] });
    await assertSucceeds(asUser(USER_A).collection("posts").doc("post-1").get());
  });

  it("allows anyone signed in to read a public post", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [] });
    await assertSucceeds(asUser(USER_B).collection("posts").doc("post-1").get());
  });

  it("blocks a non-friend from reading a friends-only post not in its audience", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "friends", audience: [USER_A] });
    await assertFails(asUser(USER_B).collection("posts").doc("post-1").get());
  });

  it("allows a listed friend to read a friends-only post", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "friends", audience: [USER_A, USER_B] });
    await assertSucceeds(asUser(USER_B).collection("posts").doc("post-1").get());
  });

  it("still allows reading an old post with no audience field at all (backward compat)", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public" });
    await assertSucceeds(asUser(USER_B).collection("posts").doc("post-1").get());
  });

  it("allows admin to read a private post for moderation", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A] });
    await assertSucceeds(asUser("GuPt0JwGrvVRntj5gVAVDcKQZgP2").collection("posts").doc("post-1").get());
  });

  // audit finding #32: isAdmin()'s email-match branch now also requires
  // token.email_verified -- defense-in-depth against a token whose `email`
  // claim happens to match an admin address but was never actually
  // confirmed as belonging to that inbox. The uid fallback (tested above)
  // is unaffected, since it isn't based on the email claim at all.
  it("allows admin access via a verified admin email, even with a non-admin uid", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A] });
    await assertSucceeds(
      asEmail("some-other-uid", "k.kruszniewski23@gmail.com", true).collection("posts").doc("post-1").get()
    );
  });

  it("blocks admin access via an admin email that isn't verified", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A] });
    await assertFails(
      asEmail("some-other-uid", "k.kruszniewski23@gmail.com", false).collection("posts").doc("post-1").get()
    );
  });

  it("blocks an unconstrained list query (the old loophole)", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A] });
    const { query, collection: coll, getDocs } = await import("firebase/firestore");
    await assertFails(getDocs(query(coll(asUser(USER_B), "posts"))));
  });

  it("allows the public-scoped list query", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [] });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(getDocs(query(coll(asUser(USER_B), "posts"), where("visibility", "==", "public"), limit(50))));
  });

  it("allows the own-posts-scoped list query", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "private", audience: [USER_A] });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(getDocs(query(coll(asUser(USER_A), "posts"), where("authorId", "==", USER_A), limit(50))));
  });

  it("allows the audience-array-contains-scoped list query", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "friends", audience: [USER_A, USER_B] });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(getDocs(query(coll(asUser(USER_B), "posts"), where("audience", "array-contains", USER_B), limit(50))));
  });

  it("blocks a well-scoped list query with no limit() at all (audit C16)", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [] });
    const { query, collection: coll, where, getDocs } = await import("firebase/firestore");
    await assertFails(getDocs(query(coll(asUser(USER_B), "posts"), where("visibility", "==", "public"))));
  });

  it("blocks a well-scoped list query asking for more than 100", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [] });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertFails(getDocs(query(coll(asUser(USER_B), "posts"), where("visibility", "==", "public"), limit(101))));
  });
});

// CRITICAL regression fix (independent round-9 audit): isValidFeedPost
// validates the FULL resulting document and gates Tier 1 (author-edit)
// updates -- round 8 added commentAuthorIds/reactorIds to posts but never
// added them to isValidFeedPost's hasOnly(), so any post that had ever
// received a single comment or reaction became permanently un-editable by
// its own author (toggling visibility, editing content, changing category
// -- anything routed through Tier 1). Confirmed with a throwaway test
// before the fix: the "no tracking fields" case below passed while the
// other two failed with the exact same update.
describe("independent round-9 audit -- Tier 1 author edits still work once a post carries round-8 tracking fields", () => {
  it("author can edit a post with neither commentAuthorIds nor reactorIds (baseline)", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [] });
    await assertSucceeds(
      asUser(USER_A).collection("posts").doc("post-1").update({ visibility: "friends", audience: [USER_A] })
    );
  });

  it("author can still edit a post that has commentAuthorIds set", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [], commentAuthorIds: [USER_B] });
    await assertSucceeds(
      asUser(USER_A).collection("posts").doc("post-1").update({ visibility: "friends", audience: [USER_A] })
    );
  });

  it("author can still edit a post that has reactorIds set", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [], reactorIds: [USER_B] });
    await assertSucceeds(
      asUser(USER_A).collection("posts").doc("post-1").update({ visibility: "friends", audience: [USER_A] })
    );
  });

  it("author can still edit a post that has both commentAuthorIds and reactorIds set", async () => {
    await seedPost("post-1", {
      authorId: USER_A, visibility: "public", audience: [], commentAuthorIds: [USER_B], reactorIds: [USER_B],
    });
    await assertSucceeds(
      asUser(USER_A).collection("posts").doc("post-1").update({ content: "edited content", category: "Ogólne" })
    );
  });

  it("Tier 1 still cannot use its own edit to alter commentAuthorIds or reactorIds directly", async () => {
    await seedPost("post-1", { authorId: USER_A, visibility: "public", audience: [], commentAuthorIds: [USER_B] });
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-1").update({ commentAuthorIds: [USER_A, USER_B] })
    );
  });

  it("rejects a create padding commentAuthorIds/reactorIds beyond the size cap", async () => {
    const overSized = Array.from({ length: 2001 }, (_, i) => `uid-${i}`);
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-oversized")
        .set({
          authorId: USER_A, authorName: "User A", content: "hi", visibility: "public",
          createdAt: new Date().toISOString(), commentAuthorIds: overSized,
        })
    );
  });
});

// HIGH fix (independent round-9 audit): isValidFeedPost had no size/type
// check at all on mediaUrl/mediaType/authorNickname/authorAvatar/category/
// targetGroup/authorLevel/xpGained, and comments/commentAuthorIds/
// reactorIds could grow large enough (combined with a max-length mediaUrl)
// to approach Firestore's real 1 MiB document ceiling -- see this file's
// own comment on the matching rule for the empirically-measured numbers.
describe("independent round-9 audit -- posts document-size caps", () => {
  it("rejects a create with mediaUrl over 900,000 chars", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-huge-media")
        .set({
          authorId: USER_A, authorName: "User A", content: "hi", visibility: "public",
          createdAt: new Date().toISOString(), mediaUrl: "a".repeat(900001), mediaType: "image",
        })
    );
  });

  // Audit round 17: client posts can't carry media at all any more (only
  // completeChallenge.ts, Admin SDK, attaches it) -- see the posts create rule.
  it("rejects a client post create that carries mediaUrl (only completeChallenge may attach media)", async () => {
    await assertFails(
      stamped(USER_A, "lastPostAt")
        .collection("posts")
        .doc("post-max-media")
        .set({
          authorId: USER_A, authorName: "User A", content: "hi", visibility: "public",
          createdAt: new Date().toISOString(), mediaUrl: "a".repeat(900000), mediaType: "image",
        })
    );
  });

  it("rejects a mediaType over 20 chars", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-bad-mediatype")
        .set({
          authorId: USER_A, authorName: "User A", content: "hi", visibility: "public",
          createdAt: new Date().toISOString(), mediaUrl: "https://example.com/x.jpg", mediaType: "x".repeat(21),
        })
    );
  });

  it("a Tier 1 author edit still works on a post shaped exactly like a real completeChallenge post (max mediaUrl + all its own fields)", async () => {
    await seedPost("post-challenge-shaped", {
      authorId: USER_A,
      visibility: "public",
      audience: [],
      mediaUrl: "a".repeat(900000),
      mediaType: "image",
      xpGained: 51,
      authorNickname: "usera",
      authorLevel: 3,
      authorAvatar: "https://firebasestorage.googleapis.com/v0/b/x/o/avatars%2Fu1%2Fa.jpg",
      category: "Ciało",
    });
    await assertSucceeds(
      asUser(USER_A).collection("posts").doc("post-challenge-shaped").update({ visibility: "friends", audience: [USER_A] })
    );
  });

  it("rejects appending a comment that would push comments.size() past 40", async () => {
    const fortyComments = Array.from({ length: 40 }, (_, i) => ({
      id: `c${i}`, authorId: USER_A, authorName: "User A", content: "x",
    }));
    await seedPost("post-full-comments", {
      authorId: USER_A, comments: fortyComments, commentsCount: 40, commentAuthorIds: [USER_A],
    });
    await assertFails(
      asUser(USER_B)
        .collection("posts")
        .doc("post-full-comments")
        .update({
          commentsCount: 41,
          comments: [...fortyComments, { id: "c40", authorId: USER_B, authorName: "User B", content: "one too many" }],
          commentAuthorIds: [USER_A, USER_B],
        })
    );
  });

  it("still allows appending the 40th comment (at the cap, not past it)", async () => {
    const thirtyNineComments = Array.from({ length: 39 }, (_, i) => ({
      id: `c${i}`, authorId: USER_A, authorName: "User A", content: "x",
    }));
    await seedPost("post-almost-full", {
      authorId: USER_A, comments: thirtyNineComments, commentsCount: 39, commentAuthorIds: [USER_A],
    });
    await assertSucceeds(
      stamped(USER_B, "lastCommentAt")
        .collection("posts")
        .doc("post-almost-full")
        .update({
          commentsCount: 40,
          comments: [...thirtyNineComments, { id: "c39", authorId: USER_B, authorName: "User B", content: "the 40th" }],
          commentAuthorIds: [USER_A, USER_B],
        })
    );
  });

  it("rejects a create with reactorIds over the 300-entry cap", async () => {
    const overSized = Array.from({ length: 301 }, (_, i) => `uid-${i}`);
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-oversized-reactors")
        .set({
          authorId: USER_A, authorName: "User A", content: "hi", visibility: "public",
          createdAt: new Date().toISOString(), reactorIds: overSized,
        })
    );
  });
});

// CRITICAL fix (security/perf audit round 14): isValidFeedPost only ever
// type/size-checked comments/reactions/likes/commentsCount/commentAuthorIds/
// reactorIds WHEN PRESENT -- it never required them to start empty, so a
// client could create a brand-new post already carrying forged comments
// (impersonating an arbitrary authorId, entirely bypassing
// isValidAppendedComment's authorId == caller check, which only ever runs on
// the Tier 2 append path) or a fabricated likes/commentsCount/reactions. The
// create rule now requires each of these to start at its real empty/zero
// default -- exactly what both real client creation paths (App.tsx's
// handleAddPost / handlePublishAutomaticReflectionPost) already always send.
describe("security/perf audit round 14 (CRITICAL) -- posts create can no longer start pre-loaded with fake engagement", () => {
  const basePost = {
    authorId: USER_A, authorName: "User A", content: "hi", visibility: "public",
    createdAt: new Date().toISOString(),
  };

  it("rejects a create with a comment already attached, impersonating another user's authorId", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-forged-comment")
        .set({
          ...basePost,
          comments: [{ id: "c1", authorId: USER_B, authorName: "Administrator Impuls", content: "phish" }],
          commentsCount: 1,
        })
    );
  });

  it("rejects a create with an inflated likes count", async () => {
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-fake-likes").set({ ...basePost, likes: 999999 })
    );
  });

  it("rejects a create with an inflated commentsCount not backed by any real comment", async () => {
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-fake-count").set({ ...basePost, commentsCount: 50 })
    );
  });

  it("rejects a create with a pre-populated reactions map", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-fake-reactions")
        .set({ ...basePost, reactions: { like: [USER_A, USER_B], great: [], how: [], exaggeration: [] } })
    );
  });

  it("rejects a create with a pre-populated commentAuthorIds/reactorIds", async () => {
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-fake-authorids").set({ ...basePost, commentAuthorIds: [USER_B] })
    );
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-fake-reactorids").set({ ...basePost, reactorIds: [USER_B] })
    );
  });

  it("still allows a normal create matching what the real client always sends (empty/zero defaults)", async () => {
    await assertSucceeds(
      stamped(USER_A, "lastPostAt")
        .collection("posts")
        .doc("post-normal-create")
        .set({
          ...basePost,
          likes: 0,
          commentsCount: 0,
          comments: [],
          reactions: { like: [], great: [], how: [], exaggeration: [] },
        })
    );
  });

  it("still allows a create that omits the optional engagement fields entirely", async () => {
    await assertSucceeds(
      stamped(USER_A, "lastPostAt").collection("posts").doc("post-minimal-create").set(basePost)
    );
  });

  it("rejects a create with a non-string createdAt", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-bad-createdat")
        .set({ authorId: USER_A, authorName: "User A", content: "hi", visibility: "public", createdAt: 12345 })
    );
  });

  it("a Tier 1 author edit on an existing post with real comments/reactions still works (create-only restriction doesn't leak into update)", async () => {
    await seedPost("post-real-engagement", {
      authorId: USER_A,
      visibility: "public",
      audience: [],
      comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
      commentsCount: 1,
      commentAuthorIds: [USER_B],
      likes: 3,
      reactions: { like: [USER_B], great: [], how: [], exaggeration: [] },
      reactorIds: [USER_B],
    });
    await assertSucceeds(
      asUser(USER_A).collection("posts").doc("post-real-engagement").update({ content: "edited content" })
    );
  });
});

async function seedHabit(id: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("habits")
      .doc(id)
      .set({
        userId: USER_A,
        title: "Test habit",
        currentStreak: 0,
        targetValue: 10,
        unit: "minut",
        level: 1,
        lastCompletedAt: null,
        active: true,
        createdAt: new Date().toISOString(),
        ...data,
      });
  });
}

describe("audit C11 -- habits collection had no rules match block at all (always permission-denied)", () => {
  it("blocks a non-owner from reading another user's habit", async () => {
    await seedHabit("habit-1");
    await assertFails(asUser(USER_B).collection("habits").doc("habit-1").get());
  });

  // currentStreak/level were only type-checked at create (isValidHabit),
  // not bounded to their actual starting values -- a client could `create`
  // a habit with e.g. currentStreak: 700 directly, then immediately call
  // completeHabitAction's "levelup" action (which trusts this same field)
  // to claim XP without ever completing anything (independent review,
  // 2026-09-07). Fixed at the time by capping currentStreak==0/level==1 at
  // create; superseded by the custom-habits feature below, which closes it
  // completely instead by moving create server-side.
  it("blocks a non-owner from updating another user's habit", async () => {
    await seedHabit("habit-1");
    await assertFails(asUser(USER_B).collection("habits").doc("habit-1").update({ title: "Hijacked" }));
  });
});

describe("custom-habits feature -- create is Cloud-Function-only (createHabit enforces the 1 free / 10 premium limit, which rules can't count)", () => {
  it("blocks a direct client create, even a well-formed one", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("habits")
        .doc("habit-1")
        .set({
          userId: USER_A, title: "Poranna medytacja", currentStreak: 0, targetValue: 15, unit: "minut",
          level: 1, lastCompletedAt: null, active: true, createdAt: new Date().toISOString(),
        })
    );
  });

  it("blocks creating a habit for someone else", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("habits")
        .doc("habit-1")
        .set({
          userId: USER_B, title: "x", currentStreak: 0, targetValue: 15, unit: "minut",
          level: 1, active: true, createdAt: new Date().toISOString(),
        })
    );
  });
});

describe("custom-habits feature -- title/targetValue/unit are directly client-editable while active", () => {
  it("allows the owner to edit the title while the habit is active", async () => {
    await seedHabit("habit-1");
    await assertSucceeds(asUser(USER_A).collection("habits").doc("habit-1").update({ title: "Nowy tytuł" }));
  });

  it("allows the owner to edit targetValue and unit together while active", async () => {
    await seedHabit("habit-1");
    await assertSucceeds(asUser(USER_A).collection("habits").doc("habit-1").update({ targetValue: 30, unit: "stron" }));
  });

  it("blocks editing a habit whose currentStreak/level reflect real progress with an out-of-range edit (title empty)", async () => {
    await seedHabit("habit-1", { currentStreak: 40, level: 3 });
    await assertFails(asUser(USER_A).collection("habits").doc("habit-1").update({ title: "" }));
  });

  it("blocks editing while the habit is frozen (active: false) -- read-only until premium returns or it's deleted", async () => {
    await seedHabit("habit-1", { active: false });
    await assertFails(asUser(USER_A).collection("habits").doc("habit-1").update({ title: "Trying to edit a frozen habit" }));
  });

  // currentStreak/lastCompletedAt/level used to be client-writable here
  // (audit C11) -- but they were also the only "proof" awardRewardXp
  // checked before crediting habit-completion XP, so a client could
  // fabricate either value directly and claim unlimited XP for it
  // (independent review, 2026-09-07). Habit progression is Cloud-Function-
  // only (functions/src/completeHabitAction.ts, Admin SDK, bypasses these
  // rules) -- update only ever allows title/targetValue/unit, never these.
  it("blocks updating currentStreak/lastCompletedAt directly, even alongside a legitimate title edit", async () => {
    await seedHabit("habit-1");
    await assertFails(
      asUser(USER_A).collection("habits").doc("habit-1").update({
        title: "Renamed", currentStreak: 999, lastCompletedAt: new Date().toISOString(),
      })
    );
  });

  it("blocks the owner from setting active directly (only createHabit/revenueCatWebhook, both Admin SDK, may)", async () => {
    await seedHabit("habit-1", { active: false });
    await assertFails(asUser(USER_A).collection("habits").doc("habit-1").update({ active: true }));
  });

  it("blocks the owner from changing level directly", async () => {
    await seedHabit("habit-1");
    await assertFails(asUser(USER_A).collection("habits").doc("habit-1").update({ level: 5 }));
  });

  it("blocks a non-owner from editing another user's habit title", async () => {
    await seedHabit("habit-1");
    await assertFails(asUser(USER_B).collection("habits").doc("habit-1").update({ title: "Hijacked" }));
  });
});

describe("custom-habits feature -- delete stays owner-only, regardless of active state (the documented way to get back under the free limit)", () => {
  it("allows the owner to delete their own active habit", async () => {
    await seedHabit("habit-1");
    await assertSucceeds(asUser(USER_A).collection("habits").doc("habit-1").delete());
  });

  it("allows the owner to delete a frozen habit", async () => {
    await seedHabit("habit-1", { active: false });
    await assertSucceeds(asUser(USER_A).collection("habits").doc("habit-1").delete());
  });

  it("blocks a non-owner from deleting another user's habit", async () => {
    await seedHabit("habit-1");
    await assertFails(asUser(USER_B).collection("habits").doc("habit-1").delete());
  });
});

async function seedFriendRequest(id: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("friend_requests")
      .doc(id)
      .set({
        senderId: USER_A,
        senderNickname: "usera",
        receiverId: USER_B,
        receiverNickname: "userb",
        status: "pending",
        createdAt: new Date().toISOString(),
        ...data,
      });
  });
}

describe("audit C12 -- friend_requests get/list/update had no filter or allowlist", () => {
  it("blocks an uninvolved user from reading someone else's friend request", async () => {
    await seedFriendRequest("req-1");
    const OUTSIDER = "user-c";
    await assertFails(asUser(OUTSIDER).collection("friend_requests").doc("req-1").get());
  });

  it("allows the sender to read their own request", async () => {
    await seedFriendRequest("req-1");
    await assertSucceeds(asUser(USER_A).collection("friend_requests").doc("req-1").get());
  });

  it("allows the receiver to read their own request", async () => {
    await seedFriendRequest("req-1");
    await assertSucceeds(asUser(USER_B).collection("friend_requests").doc("req-1").get());
  });

  // Found via live QA (independent review, 2026-09-07): App.tsx's
  // accept-request flow getDoc()s a deterministic id to check whether a
  // reverse-direction request needs cleaning up, using .exists() -- but a
  // rule that dereferences resource.data.senderId without first checking
  // existence fails the whole get() (Firestore evaluates resource as null
  // for a nonexistent doc) instead of returning a snapshot with
  // exists()===false, on every such check where no reverse request exists
  // (the common case). Caught by the caller's own try/catch so it was
  // functionally silent, but real, routine log noise.
  it("allows a signed-in user to get() a friend request id that doesn't exist at all (no false 'permission-denied')", async () => {
    await assertSucceeds(asUser(USER_A).collection("friend_requests").doc("does-not-exist").get());
  });

  it("blocks an unconstrained list query (the old loophole -- full friend graph listable)", async () => {
    await seedFriendRequest("req-1");
    const { query, collection: coll, getDocs } = await import("firebase/firestore");
    await assertFails(getDocs(query(coll(asUser("user-c"), "friend_requests"))));
  });

  it("allows a receiver-scoped list query", async () => {
    await seedFriendRequest("req-1");
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(getDocs(query(coll(asUser(USER_B), "friend_requests"), where("receiverId", "==", USER_B), limit(500))));
  });

  it("blocks changing senderId/receiverId on update", async () => {
    await seedFriendRequest("req-1");
    await assertFails(
      asUser(USER_B).collection("friend_requests").doc("req-1").update({ status: "accepted", receiverId: USER_B, senderId: "user-c" })
    );
  });

  it("allows the receiver to accept (status only)", async () => {
    await seedFriendRequest("req-1");
    await assertSucceeds(asUser(USER_B).collection("friend_requests").doc("req-1").update({ status: "accepted" }));
  });

  it("blocks setting status to an arbitrary value", async () => {
    await seedFriendRequest("req-1");
    await assertFails(asUser(USER_B).collection("friend_requests").doc("req-1").update({ status: "hacked" }));
  });
});

describe("audit (independent review, 2026-09-07) -- friend_requests can no longer be self-accepted by the sender", () => {
  // App.tsx's recomputeFriendState treats any status=="accepted" doc as a
  // real friendship regardless of who set it -- before this fix, the
  // sender of a request could flip it to "accepted" themselves with no
  // action from the receiver at all, forcing a non-consensual "friendship"
  // (and everything downstream that trusts it, e.g. getFriendsDuelsFeed)
  // with any registered user.
  it("blocks the sender from unilaterally accepting their own outgoing request", async () => {
    await seedFriendRequest("req-1");
    await assertFails(asUser(USER_A).collection("friend_requests").doc("req-1").update({ status: "accepted" }));
  });

  it("still allows the receiver to accept", async () => {
    await seedFriendRequest("req-1");
    await assertSucceeds(asUser(USER_B).collection("friend_requests").doc("req-1").update({ status: "accepted" }));
  });

  it("still allows the sender to cancel their own outgoing request (reject)", async () => {
    await seedFriendRequest("req-1");
    await assertSucceeds(asUser(USER_A).collection("friend_requests").doc("req-1").update({ status: "rejected" }));
  });

  it("still allows the receiver to decline an incoming request (reject)", async () => {
    await seedFriendRequest("req-1");
    await assertSucceeds(asUser(USER_B).collection("friend_requests").doc("req-1").update({ status: "rejected" }));
  });
});

describe("audit (post-merge review finding #13) -- users/{userId}/timeline removed entirely (confirmed dead code, nothing ever read it)", () => {
  it("blocks a non-owner from reading another user's timeline", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("timeline").doc("post-1").set({
        postId: "post-1",
        createdAt: new Date().toISOString(),
        authorId: USER_B,
        authorName: "User B",
      });
    });
    await assertFails(asUser(USER_B).collection("users").doc(USER_A).collection("timeline").get());
  });

  it("blocks even the owner from reading their own timeline now -- the feature is gone, not just non-owner access", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("timeline").doc("post-1").set({
        postId: "post-1",
        createdAt: new Date().toISOString(),
        authorId: USER_B,
        authorName: "User B",
      });
    });
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).collection("timeline").get());
  });

  it("blocks writing a timeline entry at all, even a well-formed one authored by self", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_B)
        .collection("timeline")
        .doc("post-1")
        .set({ postId: "post-1", createdAt: new Date().toISOString(), authorId: USER_A, authorName: "User A" })
    );
  });
});

describe("audit B4/B7/C7 -- client could self-grant premium", () => {
  it("blocks creating an account with premiumPlan already 'premium'", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .set({ name: "x", level: 1, xp: 0, streak: 0, premiumPlan: "premium" })
    );
  });

  it("allows creating an account with premiumPlan 'free'", async () => {
    await assertSucceeds(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .set({ name: "x", level: 1, xp: 0, streak: 0, completedCount: 0, premiumPlan: "free" })
    );
  });

  it("blocks updating an existing account to premiumPlan 'premium'", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ premiumPlan: "premium" }));
  });

  it("blocks updating subscriptionCancelled directly", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ subscriptionCancelled: true }));
  });
});

describe("audit C7 -- create had no key allowlist or enforced initial values", () => {
  const base = { name: "x", level: 1, xp: 0, streak: 0, completedCount: 0 };

  it("allows a well-formed create with only the known fields and correct initial values", async () => {
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).set(base));
  });

  it("blocks creating with an unknown extra field (e.g. isAdmin)", async () => {
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, isAdmin: true })
    );
  });

  it("blocks creating with an inflated level", async () => {
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, level: 9999 })
    );
  });

  it("blocks creating with inflated xp", async () => {
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, xp: 1e12 })
    );
  });

  it("blocks creating with a non-zero streak", async () => {
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, streak: 5 })
    );
  });

  it("blocks creating with a non-zero completedCount", async () => {
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, completedCount: 10 })
    );
  });
});

// Security/perf audit round 14 (HIGH): isValidUserPublic had NO type/size
// check at all for these fields, despite both create's and update's own
// hasOnly() already listing them as writable -- see isValidUserPublic's own
// comment on the fix.
describe("security/perf audit round 14 -- users/{uid} public doc: previously-unvalidated fields", () => {
  it("rejects an update setting difficulty to a non-string", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ difficulty: 123 }));
  });

  it("rejects an update setting difficulty over 20 chars", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ difficulty: "x".repeat(21) }));
  });

  it("still allows a normal difficulty update", async () => {
    await seedUser(USER_A);
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).update({ difficulty: "advanced" }));
  });

  it("rejects an update setting ageRange to a non-string", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ ageRange: 2534 }));
  });

  it("still allows a normal ageRange update", async () => {
    await seedUser(USER_A);
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).update({ ageRange: "25-34" }));
  });

  it("rejects an update setting notifications_enabled to a non-bool", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ notifications_enabled: "yes" }));
  });

  it("still allows a normal notifications_enabled update", async () => {
    await seedUser(USER_A);
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).update({ notifications_enabled: true }));
  });

  it("rejects an update setting last_app_open_date to a non-string, non-null value", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ last_app_open_date: 20260101 }));
  });

  it("still allows last_app_open_date to be set to null", async () => {
    await seedUser(USER_A);
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).update({ last_app_open_date: null }));
  });

  it("rejects an update setting created_at to a non-string", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ created_at: 123 }));
  });

  it("rejects an update setting updatedAt to a non-string", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ updatedAt: 123 }));
  });

  it("still allows a normal updatedAt update", async () => {
    await seedUser(USER_A);
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).update({ updatedAt: new Date().toISOString() }));
  });

  it("rejects an update touching the now-removed contactsShared field", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ contactsShared: true }));
  });
});

describe("audit F1 -- completeChallenge-owned fields are no longer client-writable", () => {
  it("blocks a direct client write to completedCount", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ completedCount: 999 }));
  });

  it("blocks a direct client write to streak", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ streak: 999 }));
  });

  it("blocks a direct client write to bodyXp", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ bodyXp: 999999 }));
  });
});

describe("audit (post-merge review finding #4) -- isBanned is no longer client-writable", () => {
  it("blocks a banned user from un-banning themselves", async () => {
    await seedUser(USER_A, { isBanned: true });
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ isBanned: false }));
  });

  it("blocks setting isBanned on your own doc even to true", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ isBanned: true }));
  });
});

describe("audit (post-merge review finding #5) -- leagueTier/leagueGroupId are no longer client-writable", () => {
  it("blocks a direct client write to leagueTier", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ leagueTier: "DIAMOND" }));
  });

  it("blocks a direct client write to leagueGroupId", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ leagueGroupId: "some_other_group" }));
  });
});

describe("audit B14/G4 -- Golden Day fields are no longer client-writable", () => {
  // completeChallenge recomputes isGoldenDayForUser(uid, dayKey) itself and
  // never trusted these fields; the client used to roll Math.random() and
  // persist the result here, which also meant nothing stopped a console
  // updateDoc({xpMultiplier: 100}). The fields are display-only now, computed
  // on the fly, never written to Firestore at all.
  it("blocks a direct client write to isGoldenDay", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ isGoldenDay: true }));
  });

  it("blocks a direct client write to xpMultiplier", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ xpMultiplier: 100 }));
  });

  it("blocks a direct client write to goldenDayDate", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ goldenDayDate: "2026-01-01" }));
  });
});

describe("audit B8/F3 -- any signed-in user could grant themselves/others arbitrary xp/level", () => {
  it("blocks user A from setting user B's xp directly", async () => {
    await seedUser(USER_B);
    await assertFails(asUser(USER_A).collection("users").doc(USER_B).update({ xp: 999999 }));
  });

  it("blocks user A from setting user B's level directly", async () => {
    await seedUser(USER_B);
    await assertFails(asUser(USER_A).collection("users").doc(USER_B).update({ level: 999 }));
  });
});

describe("audit I3/I4 -- a list query with no limit() is rejected, not just expensive", () => {
  // These exist because tightening a rule's `request.query.limit` cap and
  // separately writing the matching client query are easy to do in two
  // different files without ever proving they actually agree -- this
  // engagement found three call sites (I4) that had silently been doing
  // exactly that mismatch for a while. Testing the literal query shapes the
  // client sends (or()-combined where + limit, not just a bare `.get()`)
  // catches that class of regression instead of only asserting the rule
  // reads correctly in isolation.
  it("blocks a /duels list with no limit at all", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_A).collection("duels").get());
  });

  it("allows the or()-combined 'my duels' query shape (DuelsScreen.tsx) with limit(100)", async () => {
    await seedDuel("duel-1");
    const { query, collection, or, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(
      getDocs(
        query(
          collection(asUser(USER_A), "duels"),
          or(where("player1Id", "==", USER_A), where("player2Id", "==", USER_A)),
          limit(100)
        )
      )
    );
  });

  it("allows a /users lookup map query (DuelsScreen/CreateDuelModal/AdminPanel) with limit(50)", async () => {
    await seedUser(USER_A);
    const { query, collection, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(getDocs(query(collection(asUser(USER_B), "users"), limit(50))));
  });
});

describe("audit B9/B10 -- duel status/winner/pool/logs were direct client writes", () => {
  it("blocks a participant from setting status/winnerId directly", async () => {
    await seedDuel("duel-1");
    await assertFails(
      asUser(USER_A).collection("duels").doc("duel-1").update({ status: "completed", winnerId: USER_A })
    );
  });

  it("blocks a participant from inflating xpPool directly", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_A).collection("duels").doc("duel-1").update({ xpPool: 999999999 }));
  });

  it("blocks a participant from writing their own daily logs directly", async () => {
    await seedDuel("duel-1");
    await assertFails(
      asUser(USER_A)
        .collection("duels")
        .doc("duel-1")
        .update({ player1DailyLogs: [{ dayNumber: 1, status: "approved" }] })
    );
  });

  it("still allows a participant to update the legacy progress sliders", async () => {
    await seedDuel("duel-1");
    await assertSucceeds(stamped(USER_A, "lastDuelProgressAt").collection("duels").doc("duel-1").update({ player1Progress: 40 }));
  });

  // Security/perf audit (2026-09-18, round 13): player1Progress/
  // player2Progress used to have no type/range check and no rate limit at
  // all, unlike every other client-writable field in this schema.
  it("blocks a progress value above 100", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_A).collection("duels").doc("duel-1").update({ player1Progress: 150 }));
  });

  it("blocks a negative progress value", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_A).collection("duels").doc("duel-1").update({ player1Progress: -5 }));
  });

  it("blocks a non-numeric progress value", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_A).collection("duels").doc("duel-1").update({ player1Progress: "40" }));
  });

  it("blocks a second progress update within the 3s lastDuelProgressAt cooldown", async () => {
    await seedDuel("duel-1");
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastDuelProgressAt: new Date() });
    });
    await assertFails(asUser(USER_A).collection("duels").doc("duel-1").update({ player1Progress: 40 }));
  });

  it("allows a progress update once the lastDuelProgressAt cooldown has passed", async () => {
    await seedDuel("duel-1");
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastDuelProgressAt: new Date(Date.now() - 10000) });
    });
    await assertSucceeds(stamped(USER_A, "lastDuelProgressAt").collection("duels").doc("duel-1").update({ player1Progress: 40 }));
  });

  // independent review, 2026-09-07: DuelsScreen.tsx's progress slider used
  // to write `updatedAt` alongside player1Progress/player2Progress, which
  // this rule's hasOnly() doesn't allow -- every single slider update was
  // silently rejected in production. Fixed client-side (the timestamp isn't
  // needed for this cosmetic field); this test documents the exact failure
  // mode so a future write path doesn't reintroduce it.
  it("blocks a progress-slider update that also touches updatedAt", async () => {
    await seedDuel("duel-1");
    await assertFails(
      asUser(USER_A)
        .collection("duels")
        .doc("duel-1")
        .update({ player1Progress: 40, updatedAt: new Date().toISOString() })
    );
  });

  // Security/perf audit round 14 (MEDIUM): the checks above only ever
  // proved the caller is A participant, never that they're touching their
  // OWN progress field -- either player could set the OTHER's progress
  // directly.
  it("blocks player1 from setting player2's progress", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_A).collection("duels").doc("duel-1").update({ player2Progress: 40 }));
  });

  it("blocks player2 from setting player1's progress", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_B).collection("duels").doc("duel-1").update({ player1Progress: 40 }));
  });

  it("still allows player2 to update their own progress", async () => {
    await seedDuel("duel-1");
    await assertSucceeds(stamped(USER_B, "lastDuelProgressAt").collection("duels").doc("duel-1").update({ player2Progress: 40 }));
  });

  it("blocks a participant from deleting an active duel to dodge a loss", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser(USER_A).collection("duels").doc("duel-1").delete());
  });

  it("blocks creating a duel with an inconsistent xpPool vs. bets", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("duels")
        .doc("duel-2")
        .set({
          player1Id: USER_A,
          player2Id: USER_B,
          challengeTitle: "x",
          xpPool: 999999999,
          player1XpBet: 50,
          player2XpBet: 50,
          status: "pending",
        })
    );
  });

  it("blocks creating a duel outright, even a well-formed one -- creation is createDuel Cloud Function-only now (audit B11/B12)", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("duels")
        .doc("duel-3")
        .set({
          player1Id: USER_A,
          player2Id: USER_B,
          challengeTitle: "Well-formed duel",
          xpPool: 100,
          player1XpBet: 50,
          player2XpBet: 50,
          status: "pending",
        })
    );
  });
});

describe("audit (independent review, 2026-09-07) -- duels get() is scoped to participants", () => {
  it("allows player1 to get their own duel", async () => {
    await seedDuel("duel-1");
    await assertSucceeds(asUser(USER_A).collection("duels").doc("duel-1").get());
  });

  it("allows player2 to get their own duel", async () => {
    await seedDuel("duel-1");
    await assertSucceeds(asUser(USER_B).collection("duels").doc("duel-1").get());
  });

  it("blocks a non-participant from getting an arbitrary duel by id (stakes/proof exposure)", async () => {
    await seedDuel("duel-1");
    await assertFails(asUser("user-c").collection("duels").doc("duel-1").get());
  });

  it("still allows an admin to get any duel (AdminPanel dispute resolution)", async () => {
    await seedDuel("duel-1");
    await assertSucceeds(
      asEmail("admin-uid", "k.kruszniewski23@gmail.com", true).collection("duels").doc("duel-1").get()
    );
  });
});

describe("audit (independent review, 2026-09-07) -- duels list() is now scoped like get(), not just capped", () => {
  // Previously `allow list: if isSignedIn() && request.query.limit <= 100`
  // -- any signed-in caller could issue ANY duels query up to that limit,
  // participant or not. DuelsScreen.tsx's old "friends' duels" feed
  // (orderBy("updatedAt","desc"), limit(50), no player filter) exploited
  // exactly this, despite its "Pojedynki Twoich Znajomych" label -- it was
  // never actually friend-scoped. That feed now goes through
  // functions/src/getFriendsDuelsFeed.ts (Admin SDK) instead of a client
  // query, so this rule can finally require what `get` already does.
  it("still allows the or()-combined 'my duels' query shape (DuelsScreen.tsx)", async () => {
    await seedDuel("duel-1");
    const { query, collection: coll, or: orFilter, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(
      getDocs(
        query(coll(asUser(USER_A), "duels"), orFilter(where("player1Id", "==", USER_A), where("player2Id", "==", USER_A)), limit(100))
      )
    );
  });

  it("still allows an admin's dispute queue query (AdminPanel.tsx)", async () => {
    await seedDuel("duel-1", { status: "disputed" });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(
      getDocs(query(coll(asEmail("admin-uid", "k.kruszniewski23@gmail.com", true), "duels"), where("status", "==", "disputed"), limit(100)))
    );
  });

  it("blocks a non-admin's dispute queue query -- same query, no admin claim", async () => {
    await seedDuel("duel-1", { status: "disputed" });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertFails(getDocs(query(coll(asUser("user-c"), "duels"), where("status", "==", "disputed"), limit(100))));
  });

  it("blocks the old unscoped 'friends' duels' feed query shape -- no longer allowed at all", async () => {
    await seedDuel("duel-1");
    const { query, collection: coll, orderBy, limit, getDocs } = await import("firebase/firestore");
    await assertFails(getDocs(query(coll(asUser("user-c"), "duels"), orderBy("updatedAt", "desc"), limit(50))));
  });

  it("still allows ProfileView.tsx's completed-duels-as-player1 query (an extra AND'd where on top of the OR branch)", async () => {
    await seedDuel("duel-1", { status: "completed" });
    const { query, collection: coll, where, limit, getDocs } = await import("firebase/firestore");
    await assertSucceeds(
      getDocs(query(coll(asUser(USER_A), "duels"), where("player1Id", "==", USER_A), where("status", "==", "completed"), limit(100)))
    );
  });
});

async function seedReflection(id: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("reflections")
      .doc(id)
      .set({
        // 'id' added (security/perf audit round 15): matches the real
        // client write shape (App.tsx's handleSubmitReflection always
        // includes it) -- isValidDailyReflection's update rule validates
        // the FULL resulting document, so a seeded doc missing this field
        // made every subsequent client `update()` in these tests fail
        // against the now-correct rule, even though a genuine production
        // document always has it.
        id,
        userId: USER_A,
        challengeId: "challenge-1",
        challengeTitle: "Test challenge",
        content: "Private reflection content",
        createdAt: new Date().toISOString(),
        sharedWithPartner: true,
        sharedWithCoach: true,
        ...data,
      });
  });
}

describe("audit C6 -- reflections were readable via unverifiable sharedWithPartner/sharedWithCoach flags", () => {
  it("blocks a non-owner get even when sharedWithPartner is true", async () => {
    await seedReflection("refl-1");
    await assertFails(asUser(USER_B).collection("reflections").doc("refl-1").get());
  });

  it("blocks a non-owner list even when sharedWithCoach is true", async () => {
    await seedReflection("refl-1");
    await assertFails(asUser(USER_B).collection("reflections").get());
  });

  it("still allows the owner to read their own reflection", async () => {
    await seedReflection("refl-1");
    await assertSucceeds(asUser(USER_A).collection("reflections").doc("refl-1").get());
  });
});

describe("audit C5 -- hashed_phones was listable by any signed-in user", () => {
  it("blocks a signed-in get", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("hashed_phones").doc("hash-1").set({ userId: USER_A });
    });
    await assertFails(asUser(USER_B).collection("hashed_phones").doc("hash-1").get());
  });

  it("blocks a signed-in list", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("hashed_phones").doc("hash-1").set({ userId: USER_A });
    });
    await assertFails(asUser(USER_B).collection("hashed_phones").get());
  });

  it("blocks creating a new hashed phone entry", async () => {
    await assertFails(
      asUser(USER_A).collection("hashed_phones").doc("hash-2").set({ userId: USER_A })
    );
  });
});

describe("audit B13 -- focus_minutes_spent used to live in localStorage, spoofable via one setItem call", () => {
  it("blocks a client from reading their own focusSessions subcollection (Admin-SDK-only, no matching rule)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("focusSessions").doc("s1").set({
        challengeId: "challenge-1",
        status: "active",
      });
    });
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).collection("focusSessions").doc("s1").get());
  });

  it("blocks a client from writing focusMinutesSpent onto their own currentChallenge directly", async () => {
    await seedUser(USER_A, { currentChallenge: { id: "challenge-1", requiredFocusMinutes: 25, focusMinutesSpent: 0 } });
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .update({ currentChallenge: { id: "challenge-1", requiredFocusMinutes: 25, focusMinutesSpent: 9999 } })
    );
  });

  it("still allows drawing a new challenge (different id) even though focusMinutesSpent resets", async () => {
    await seedUser(USER_A, { currentChallenge: { id: "challenge-1", requiredFocusMinutes: 25, focusMinutesSpent: 20 } });
    await assertSucceeds(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .update({ currentChallenge: { id: "challenge-2", requiredFocusMinutes: 0, focusMinutesSpent: 0 } })
    );
  });

  it("still allows updating other currentChallenge fields on the same challenge as long as focusMinutesSpent is unchanged", async () => {
    await seedUser(USER_A, { currentChallenge: { id: "challenge-1", title: "Old title", requiredFocusMinutes: 25, focusMinutesSpent: 10 } });
    await assertSucceeds(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .update({ currentChallenge: { id: "challenge-1", title: "New title", requiredFocusMinutes: 25, focusMinutesSpent: 10 } })
    );
  });

  // Regression test (found in a post-merge code review): the "different id"
  // branch above used to return true unconditionally, with no check that the
  // NEW challenge's focusMinutesSpent actually started at 0. That let a
  // client draw a fresh focus-gated challenge and set an arbitrary
  // focusMinutesSpent on it directly, then call completeChallenge (which
  // trusts this field) to instantly pass the focus-time gate with no real
  // Pomodoro session ever run.
  it("blocks drawing a new challenge with a nonzero focusMinutesSpent already set", async () => {
    await seedUser(USER_A, { currentChallenge: { id: "challenge-1", requiredFocusMinutes: 25, focusMinutesSpent: 0 } });
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .update({ currentChallenge: { id: "challenge-2", requiredFocusMinutes: 30, focusMinutesSpent: 999 } })
    );
  });
});

// Investigates the "maximum of 1000 expressions" warning seen on the
// /users/{userId} update rule during the #3/#12/#13 remediation (spawn_task
// task_066fe1ac). Confirmed root cause: the warning only ever appears on
// DENIED writes where isOwner(userId) is true, because proving the whole
// `isAdmin() || (owner-conjunction)` false requires fully evaluating every
// conjunct in the owner branch (isValidUserPublic, preservesFocusMinutes,
// onlyExpiresRestDay, diff().affectedKeys().hasOnly) -- denials where
// isOwner is false short-circuit on the very first conjunct and never get
// near the cap (see the B8/F3 tests above, same rule, no warning ever).
// This test answers the practical question that matters: does a LEGITIMATE
// update on the largest realistic document (every isValidUserPublic list
// field at its allowed cap) also approach the limit, which would mean real
// user traffic -- not just rejected writes -- is at risk. It uses the exact
// per-field maximums isValidUserPublic enforces (friends<=1000,
// savedQuotes<=500, badges<=200, interests/goals<=50,
// currentChallenge.keys()<=30) to build the worst case, and it passes
// cleanly with no warning at all -- so the cap is a cost-accounting quirk
// of explaining a denial, not a risk to real traffic. Kept as a permanent
// regression guard: if a future change to this rule chain ever pushes a
// legitimate max-size write over the cap, this is what would catch it.
describe("investigation (task_066fe1ac) -- the 1000-expression cap only ever hits denied writes, never legitimate ones", () => {
  it("still succeeds updating avatarUrl on a user doc with every list field at its allowed maximum", async () => {
    await seedUser(USER_A, {
      friends: Array.from({ length: 1000 }, (_, i) => `friend-${i}`),
      savedQuotes: Array.from({ length: 500 }, (_, i) => `quote-${i}`),
      badges: Array.from({ length: 200 }, (_, i) => `badge-${i}`),
      interests: Array.from({ length: 50 }, (_, i) => `interest-${i}`),
      goals: Array.from({ length: 50 }, (_, i) => `goal-${i}`),
      drawnChallengesThisDay: Array.from({ length: 50 }, (_, i) => `challenge-${i}`),
      currentChallenge: Object.fromEntries([
        ...Array.from({ length: 28 }, (_, i) => [`field${i}`, `value${i}`] as [string, string | number]),
        ["id", "challenge-1"],
        ["focusMinutesSpent", 0],
      ] as [string, string | number][]),
      isRestDayActive: true,
      restDayDate: "2026-06-01",
    });
    await assertSucceeds(
      asUser(USER_A).collection("users").doc(USER_A).update({ avatarUrl: "https://firebasestorage.googleapis.com/v0/b/x/o/avatars%2Fuser-a%2F1.jpg?alt=media" })
    );
  });
});

describe("audit (post-merge review finding #12) -- nickname reservations are atomic, not just best-effort-checked", () => {
  it("allows a signed-in user to reserve a nickname for themselves", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertSucceeds(
      asUser(USER_A).collection("nicknames").doc("kowalski").set({ uid: USER_A, createdAt: serverTimestamp() })
    );
  });

  it("blocks reserving a nickname on someone else's behalf", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A).collection("nicknames").doc("kowalski").set({ uid: USER_B, createdAt: serverTimestamp() })
    );
  });

  it("blocks a second user from reserving an already-taken (not yet expired) nickname -- the race #12 was about", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("nicknames").doc("kowalski").set({ uid: USER_A, createdAt: new Date() });
    });
    await assertFails(
      asUser(USER_B).collection("nicknames").doc("kowalski").set({ uid: USER_B, createdAt: serverTimestamp() })
    );
  });

  it("blocks updating an existing reservation, even by its own owner", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("nicknames").doc("kowalski").set({ uid: USER_A, createdAt: new Date() });
    });
    await assertFails(
      asUser(USER_A).collection("nicknames").doc("kowalski").update({ uid: USER_A, createdAt: "tampered" })
    );
  });

  it("blocks a reservation with extra fields beyond uid/createdAt", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertFails(
      asUser(USER_A).collection("nicknames").doc("kowalski").set({
        uid: USER_A,
        createdAt: serverTimestamp(),
        note: "trying to sneak in an extra field",
      })
    );
  });
});

describe("independent audit round 8 -- an abandoned nickname reservation (no matching users/{uid} doc) becomes reclaimable after a grace period", () => {
  it("blocks a takeover before the 1h grace period has elapsed, even with no matching users/{uid} doc", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("nicknames").doc("kowalski").set({ uid: USER_A, createdAt: new Date() });
    });
    await assertFails(
      asUser(USER_B).collection("nicknames").doc("kowalski").set({ uid: USER_B, createdAt: serverTimestamp() })
    );
  });

  it("blocks a takeover after the grace period if the original reserver DID complete registration", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("nicknames").doc("kowalski").set({ uid: USER_A, createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) });
      await ctx.firestore().collection("users").doc(USER_A).set({ name: "User A", level: 1, xp: 0, streak: 0, completedCount: 0, nicknameLowercase: "kowalski" });
    });
    await assertFails(
      asUser(USER_B).collection("nicknames").doc("kowalski").set({ uid: USER_B, createdAt: serverTimestamp() })
    );
  });

  it("allows a takeover once the grace period has elapsed AND no matching users/{uid} doc was ever created (the actual squatting fix)", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("nicknames").doc("kowalski").set({ uid: USER_A, createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000) });
    });
    await assertSucceeds(
      asUser(USER_B).collection("nicknames").doc("kowalski").set({ uid: USER_B, createdAt: serverTimestamp() })
    );
  });
});

describe("audit (independent review, 2026-09-07) -- users/{uid} create now cross-checks the nickname reservation", () => {
  const base = { name: "x", level: 1, xp: 0, streak: 0, completedCount: 0 };

  it("allows creating an account with a nicknameLowercase the caller actually reserved first", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertSucceeds(
      asUser(USER_A).collection("nicknames").doc("kowalski").set({ uid: USER_A, createdAt: serverTimestamp() })
    );
    await assertSucceeds(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, nickname: "Kowalski", nicknameLowercase: "kowalski" })
    );
  });

  it("blocks setting nicknameLowercase directly, skipping the reservation entirely (the finding #12 fix only protected the nicknames collection, not this doc)", async () => {
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, nickname: "Kowalski", nicknameLowercase: "kowalski" })
    );
  });

  it("blocks setting a nicknameLowercase someone else already reserved", async () => {
    const { serverTimestamp } = await import("firebase/firestore");
    await assertSucceeds(
      asUser(USER_B).collection("nicknames").doc("kowalski").set({ uid: USER_B, createdAt: serverTimestamp() })
    );
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, nickname: "Kowalski", nicknameLowercase: "kowalski" })
    );
  });

  it("still allows creating an account with no nickname at all", async () => {
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).set(base));
  });
});

describe("security/perf audit (2026-09-18) -- trialStartDate is set-once at account creation, then permanently immutable", () => {
  const base = { name: "x", level: 1, xp: 0, streak: 0, completedCount: 0 };

  it("allows setting trialStartDate at account creation", async () => {
    await assertSucceeds(
      asUser(USER_A).collection("users").doc(USER_A).set({ ...base, trialStartDate: new Date().toISOString() })
    );
  });

  it("rejects a non-string trialStartDate at account creation", async () => {
    await assertFails(
      asUser(USER_B).collection("users").doc(USER_B).set({ ...base, trialStartDate: 12345 })
    );
  });

  it("blocks any later update from touching trialStartDate, even to a plausible-looking value", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).set({ ...base, trialStartDate: "2020-01-01T00:00:00.000Z" });
    });
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).update({ trialStartDate: new Date().toISOString() })
    );
  });
});

describe("security/perf audit (2026-09-18) -- dead posts/{postId}/comments/{commentId} subcollection rule removed", () => {
  it("denies writing to the now-unruled comments subcollection (falls through to default deny)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("posts").doc("post-1").set({
        authorId: USER_A, content: "hi", visibility: "public", createdAt: new Date().toISOString(),
      });
    });
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-1").collection("comments").doc("c1").set({ authorId: USER_A, text: "hi" })
    );
  });

  it("denies reading the now-unruled comments subcollection too", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("posts").doc("post-2").set({
        authorId: USER_A, content: "hi", visibility: "public", createdAt: new Date().toISOString(),
      });
      await ctx.firestore().collection("posts").doc("post-2").collection("comments").doc("c1").set({ authorId: USER_A, text: "hi" });
    });
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-2").collection("comments").doc("c1").get()
    );
  });
});

describe("independent review, 2026-09-07 (4th audit round) -- hasOnly() regressions from the 3rd round's fix", () => {
  it("still allows a client update on a dailyReviews doc after awardRewardXp (Admin SDK) has set xpAwarded on it", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("dailyReviews").doc("review-1").set({
        userId: USER_A,
        energyLevel: 7,
        submittedAt: new Date().toISOString(),
        date: "2026-09-07",
        xpAwarded: true,
      });
    });
    // A same-day resubmission (Dashboard.tsx's setDoc(..., {merge:true}))
    // must not be rejected just because the doc already carries the
    // Admin-SDK-only xpAwarded flag isValidDailyReview validates against.
    await assertSucceeds(
      asUser(USER_A)
        .collection("dailyReviews")
        .doc("review-1")
        .set({ userId: USER_A, energyLevel: 8, submittedAt: new Date().toISOString(), date: "2026-09-07" }, { merge: true })
    );
  });

  it("still allows a client update on a notification_logs doc after a Cloud Function has set fcm_message_id on it", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("notification_logs").doc("log-1").set({
        id: "log-1",
        user_id: USER_A,
        notification_type: "streak_reminder",
        title: "Nie zapomnij o passie!",
        body: "Twoja seria czeka.",
        sent_at: new Date().toISOString(),
        opened: false,
        fcm_message_id: "projects/x/messages/abc123",
      });
    });
    await assertSucceeds(
      asUser(USER_A).collection("notification_logs").doc("log-1").update({ opened: true })
    );
  });

  it("returns exists()===false instead of throwing when get()-ing a post id that doesn't exist", async () => {
    await assertSucceeds(asUser(USER_A).collection("posts").doc("does-not-exist").get());
  });
});

describe("independent review, 5th audit round -- isValidUserPrivate regression from migratePii's emailLowercase field", () => {
  it("still allows a client update on private/pii after migratePublicUserPii (Admin SDK) has set emailLowercase on it", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx
        .firestore()
        .collection("users")
        .doc(USER_A)
        .collection("private")
        .doc("pii")
        .set({
          email: "user@example.com",
          emailLowercase: "user@example.com",
          isEmailConfirmed: true,
          policyAcceptedAt: new Date().toISOString(),
          policyVersion: "1",
        });
    });
    // A legitimate, unrelated later update (e.g. push-token registration)
    // must not be rejected just because emailLowercase already sits on the
    // full document this validator checks.
    await assertSucceeds(
      asUser(USER_A)
        .collection("users")
        .doc(USER_A)
        .collection("private")
        .doc("pii")
        .update({ notification_token: "fcm-token-abc", updatedAt: new Date().toISOString() })
    );
  });
});

describe("independent review, 5th audit round -- goals.progress is now type/range-checked", () => {
  it("rejects an update that sets progress to a non-numeric value", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("goals").doc("goal-progress-1").set({
        userId: USER_A,
        title: "Test goal",
        createdAt: new Date().toISOString(),
        progress: 0,
      });
    });
    await assertFails(
      asUser(USER_A).collection("goals").doc("goal-progress-1").update({ progress: "done" })
    );
  });

  it("rejects an update that sets progress above 100 or below 0", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("goals").doc("goal-progress-2").set({
        userId: USER_A,
        title: "Test goal",
        createdAt: new Date().toISOString(),
        progress: 0,
      });
    });
    await assertFails(asUser(USER_A).collection("goals").doc("goal-progress-2").update({ progress: 150 }));
    await assertFails(asUser(USER_A).collection("goals").doc("goal-progress-2").update({ progress: -10 }));
  });

  it("still allows a legitimate progress update within range", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("goals").doc("goal-progress-3").set({
        userId: USER_A,
        title: "Test goal",
        createdAt: new Date().toISOString(),
        progress: 0,
      });
    });
    await assertSucceeds(asUser(USER_A).collection("goals").doc("goal-progress-3").update({ progress: 50 }));
  });
});

// Security/perf audit round 14 (HIGH): isValidSmartGoal/isValidDailyReflection
// had several writable fields with zero type/size check -- see both
// functions' own comments on the fix.
describe("security/perf audit round 14 -- goals/reflections: previously-unvalidated fields", () => {
  it("rejects a goal update setting measurable to a non-string", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("goals").doc("goal-fields-1").set({
        userId: USER_A, title: "Test goal", createdAt: new Date().toISOString(), progress: 0,
      });
    });
    await assertFails(asUser(USER_A).collection("goals").doc("goal-fields-1").update({ measurable: 123 }));
  });

  it("rejects a goal update setting category over 100 chars", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("goals").doc("goal-fields-2").set({
        userId: USER_A, title: "Test goal", createdAt: new Date().toISOString(), progress: 0,
      });
    });
    await assertFails(
      asUser(USER_A).collection("goals").doc("goal-fields-2").update({ category: "x".repeat(101) })
    );
  });

  it("still allows a legitimate goal field update (measurable/achievable/relevance/category/targetDate)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("goals").doc("goal-fields-3").set({
        userId: USER_A, title: "Test goal", createdAt: new Date().toISOString(), progress: 0,
      });
    });
    await assertSucceeds(
      asUser(USER_A)
        .collection("goals")
        .doc("goal-fields-3")
        .update({
          measurable: "Run 5km",
          achievable: "Yes",
          relevance: "Health",
          category: "Fitness",
          targetDate: "2026-12-31",
        })
    );
  });

  it("rejects a reflection update setting sharedWithPartner to a non-bool", async () => {
    await seedReflection("refl-fields-1");
    await assertFails(
      asUser(USER_A).collection("reflections").doc("refl-fields-1").update({ sharedWithPartner: "yes" })
    );
  });

  it("still allows a legitimate reflection sharing-flag update", async () => {
    await seedReflection("refl-fields-2");
    await assertSucceeds(
      asUser(USER_A)
        .collection("reflections")
        .doc("refl-fields-2")
        .update({ sharedWithPartner: false, sharedWithCoach: false })
    );
  });
});

// KRYTYCZNY fix (security/perf audit round 15): isValidDailyReflection's
// hasOnly() was missing 'id' even though App.tsx's handleSubmitReflection
// (the only real client write path) has always sent it -- every single
// reflection save failed permission-denied since this validator shipped.
// Every reflection test above this point seeded via
// withSecurityRulesDisabled(), which bypasses create/update rules entirely,
// so nothing ever exercised the REAL client create shape against the real
// rules -- this is the regression test that would have caught it.
describe("KRYTYCZNY fix, security/perf audit round 15 -- reflections create now matches the real client write shape (id field)", () => {
  it("allows the real 8-field App.tsx payload {id, userId, challengeId, challengeTitle, content, createdAt, sharedWithPartner, sharedWithCoach}", async () => {
    await assertSucceeds(
      asUser(USER_A)
        .collection("reflections")
        .doc("refl-real-shape-1")
        .set({
          id: "refl-real-shape-1",
          userId: USER_A,
          challengeId: "challenge-1",
          challengeTitle: "Test challenge",
          content: "My reflection",
          createdAt: new Date().toISOString(),
          sharedWithPartner: false,
          sharedWithCoach: false,
        })
    );
  });

  it("rejects a create missing the required id field", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("reflections")
        .doc("refl-real-shape-2")
        .set({
          userId: USER_A,
          challengeId: "challenge-1",
          challengeTitle: "Test challenge",
          content: "My reflection",
          createdAt: new Date().toISOString(),
        })
    );
  });

  it("rejects a create with an unexpected extra field", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("reflections")
        .doc("refl-real-shape-3")
        .set({
          id: "refl-real-shape-3",
          userId: USER_A,
          challengeId: "challenge-1",
          challengeTitle: "Test challenge",
          content: "My reflection",
          createdAt: new Date().toISOString(),
          extra: "nope",
        })
    );
  });
});

describe("independent review, 4th audit round -- goals create is server-only now (createSmartGoal Cloud Function)", () => {
  it("denies a direct client create even with an otherwise perfectly valid payload", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("goals")
        .doc("goal-1")
        .set({
          userId: USER_A,
          title: "Czytać 20 minut dziennie",
          measurable: "Codziennie przez miesiąc",
          achievable: "Mam czas wieczorem",
          relevance: "Rozwój osobisty",
          category: "Ogólne",
          targetDate: "2026-12-31",
          steps: [],
          progress: 0,
          createdAt: new Date().toISOString(),
        })
    );
  });

  it("denies a direct client create attempting to fake premiumPlan-gated unlimited goals", async () => {
    // Even a payload that looks identical to what createSmartGoal itself
    // would write is rejected -- there is no premium/active-count check a
    // rules-only allow could express, so create is unconditionally denied.
    await assertFails(
      asUser(USER_A)
        .collection("goals")
        .doc("goal-2")
        .set({ userId: USER_A, title: "Drugi aktywny cel", measurable: "x", targetDate: "2026-12-31", steps: [], progress: 0, createdAt: new Date().toISOString() })
    );
  });

  it("still allows the owner to update/delete a goal that already exists (server-created)", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("goals").doc("goal-3").set({
        userId: USER_A,
        title: "Serwerowy cel",
        measurable: "x",
        achievable: "y",
        relevance: "z",
        category: "Ogólne",
        targetDate: "2026-12-31",
        steps: [],
        progress: 0,
        createdAt: new Date().toISOString(),
      });
    });
    await assertSucceeds(
      asUser(USER_A).collection("goals").doc("goal-3").update({ progress: 50 })
    );
    await assertSucceeds(asUser(USER_A).collection("goals").doc("goal-3").delete());
  });
});

describe("security/perf audit (2026-09-18, round 13) -- trial_starts is Admin-SDK-only (claimTrialStartDate.ts)", () => {
  it("blocks a signed-in get", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("trial_starts").doc("hash-1").set({ trialStartDate: new Date().toISOString() });
    });
    await assertFails(asUser(USER_A).collection("trial_starts").doc("hash-1").get());
  });

  it("blocks a signed-in list", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("trial_starts").doc("hash-1").set({ trialStartDate: new Date().toISOString() });
    });
    await assertFails(asUser(USER_A).collection("trial_starts").get());
  });

  it("blocks a client from writing (or resetting) its own trial marker directly", async () => {
    await assertFails(
      asUser(USER_A).collection("trial_starts").doc("hash-2").set({ trialStartDate: new Date().toISOString() })
    );
  });
});

describe("audit round 16 -- rate limits must be stamped in the same write; dailyReviews id binding; dead likes rule", () => {
  it("rejects a post create that simply skips the rate_limits stamp (the old bypass)", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("posts")
        .doc("post-unstamped")
        .set({ authorId: USER_A, authorName: "User A", content: "hi", visibility: "public", createdAt: new Date().toISOString() })
    );
  });

  it("rejects an unstamped notification create even when a stale stamp exists", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("rate_limits").doc(USER_A).set({ lastNotificationAt: new Date(Date.now() - 60000) });
    });
    await assertFails(asUser(USER_A).collection("notifications").add(notificationPayload()));
  });

  it("rejects stamping a DIFFERENT field than the one the rule checks", async () => {
    await assertFails(
      stamped(USER_A, "lastNotificationAt")
        .collection("posts")
        .doc("post-wrong-stamp")
        .set({ authorId: USER_A, authorName: "User A", content: "hi", visibility: "public", createdAt: new Date().toISOString() })
    );
  });

  it("allows a dailyReviews create whose id is bound to the caller and the date", async () => {
    await assertSucceeds(
      asUser(USER_A)
        .collection("dailyReviews")
        .doc(`review-${USER_A}-2026-09-26`)
        .set({ userId: USER_A, energyLevel: 7, submittedAt: new Date().toISOString(), date: "2026-09-26" })
    );
  });

  it("rejects a dailyReviews create under an arbitrary id or a fake date", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("dailyReviews")
        .doc("farm-1")
        .set({ userId: USER_A, energyLevel: 7, submittedAt: new Date().toISOString(), date: "2026-09-26" })
    );
    await assertFails(
      asUser(USER_A)
        .collection("dailyReviews")
        .doc(`review-${USER_A}-farm`)
        .set({ userId: USER_A, energyLevel: 7, submittedAt: new Date().toISOString(), date: "farm" })
    );
  });

  it("rejects changing a dailyReviews doc's date after create", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("dailyReviews").doc(`review-${USER_A}-2026-09-26`).set({
        userId: USER_A, energyLevel: 7, submittedAt: new Date().toISOString(), date: "2026-09-26",
      });
    });
    await assertFails(
      asUser(USER_A).collection("dailyReviews").doc(`review-${USER_A}-2026-09-26`).update({ date: "2026-09-25" })
    );
  });

  it("denies writes to the removed posts/{id}/likes/{uid} subcollection", async () => {
    await assertFails(
      asUser(USER_A).collection("posts").doc("post-1").collection("likes").doc(USER_A).set({ junk: "x".repeat(1000) })
    );
  });
});

describe("audit round 16 -- challenge_issuance is server-only", () => {
  it("denies the owner reading or writing their own issuance record", async () => {
    await assertFails(asUser(USER_A).collection("challenge_issuance").doc(USER_A).get());
    await assertFails(
      asUser(USER_A).collection("challenge_issuance").doc(USER_A).set({ issued: { x: { xp: 150, requiredFocusMinutes: 0 } } })
    );
  });
});

describe("decision after audit round 16 -- posting and commenting require a verified email", () => {
  it("rejects a post from an account whose email isn't verified", async () => {
    const { writeBatch, doc: docRef, serverTimestamp: ts } = await import("firebase/firestore");
    const db = asUnverified(USER_A);
    const batch = writeBatch(db);
    batch.set(docRef(db, "posts", "p-unverified"), {
      authorId: USER_A, authorName: "User A", content: "hi", visibility: "public", createdAt: new Date().toISOString(),
    });
    batch.set(docRef(db, "rate_limits", USER_A), { lastPostAt: ts() }, { merge: true });
    await assertFails(batch.commit());
  });

  it("rejects a comment from an unverified account", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("posts").doc("p1").set({
        authorId: USER_B, authorName: "B", content: "x", visibility: "public", audience: [],
        createdAt: new Date().toISOString(), comments: [], commentsCount: 0,
      });
    });
    const { writeBatch, doc: docRef, serverTimestamp: ts } = await import("firebase/firestore");
    const db = asUnverified(USER_A);
    const batch = writeBatch(db);
    batch.update(docRef(db, "posts", "p1"), {
      commentsCount: 1,
      comments: [{ id: "c1", authorId: USER_A, authorName: "User A", content: "hi" }],
    });
    batch.set(docRef(db, "rate_limits", USER_A), { lastCommentAt: ts() }, { merge: true });
    await assertFails(batch.commit());
  });

  it("denies client access to email_verifications", async () => {
    await assertFails(asUser(USER_A).collection("email_verifications").doc("a@b.pl").set({ verifiedAt: 1, expiresAt: 9e15 }));
  });
});

describe("decision after audit round 16 -- badges and created_at are server-only", () => {
  it("rejects a client update adding a fake unlocked badge", async () => {
    await seedUser(USER_A);
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).update({
        badges: [{ id: "d_panteon_impulsu", unlockedAt: "2020-01-01T00:00:00Z" }],
      })
    );
  });

  it("rejects a client update moving created_at", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ created_at: "2020-01-01T00:00:00Z" }));
  });

  it("rejects creating a profile that already carries badges", async () => {
    await assertFails(
      asUser(USER_B).collection("users").doc(USER_B).set({
        name: "B", level: 1, xp: 0, streak: 0, completedCount: 0, paymentPlan: "none", premiumPlan: "free",
        badges: [{ id: "d_panteon_impulsu", unlockedAt: "2020-01-01T00:00:00Z" }],
      })
    );
  });
});

describe("audit round 17 -- image URLs, client post media and notification binding", () => {
  it("rejects an external avatar URL but accepts Storage and Google photo URLs", async () => {
    await seedUser(USER_A);
    await assertFails(asUser(USER_A).collection("users").doc(USER_A).update({ avatarUrl: "https://tracker.example/pixel.gif" }));
    await assertSucceeds(
      asUser(USER_A).collection("users").doc(USER_A).update({ avatarUrl: "https://firebasestorage.googleapis.com/v0/b/x/o/avatars%2Fuser-a%2F1.jpg" })
    );
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).update({ photoURL: "https://lh3.googleusercontent.com/a/abc" }));
  });

  it("rejects a client post with a fake xpGained badge", async () => {
    await assertFails(
      stamped(USER_A, "lastPostAt").collection("posts").doc("p-xp").set({
        authorId: USER_A, authorName: "A", content: "hi", visibility: "public", createdAt: new Date().toISOString(), xpGained: 99999,
      })
    );
  });

  it("rejects a free-form notification not backed by any real event", async () => {
    await assertFails(
      stamped(USER_A, "lastNotificationAt").collection("notifications").add(
        notificationPayload({ type: "system", postId: "", commentText: "Twoje konto zostanie usunięte, wejdź na evil.example" })
      )
    );
    // comment notification about a post the recipient doesn't own
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("posts").doc("post-x").set({ authorId: USER_A, content: "x", visibility: "public", createdAt: new Date().toISOString() });
    });
    await assertFails(stamped(USER_A, "lastNotificationAt").collection("notifications").add(notificationPayload({ postId: "post-x" })));
  });

  it("allows a friend_request notification only when the sender really sent a request, and without free text", async () => {
    const payload = notificationPayload({ type: "friend_request", postId: "", postContentSnippet: "" });
    await assertFails(stamped(USER_A, "lastNotificationAt").collection("notifications").add(payload));
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("friend_requests").doc(`req_${USER_A}_to_${USER_B}`).set({ senderId: USER_A, receiverId: USER_B, status: "pending" });
    });
    await assertSucceeds(stamped(USER_A, "lastNotificationAt").collection("notifications").add(payload));
  });
});

describe("audit round 17 -- new-day rollover write", () => {
  it("allows the client to clear currentChallenge (new day) while a challenge with focus minutes is set", async () => {
    await seedUser(USER_A, { currentChallenge: { id: "ch-1", focusMinutesSpent: 12 } });
    await assertSucceeds(
      asUser(USER_A).collection("users").doc(USER_A).update({ currentChallenge: null, drawnChallengesThisDay: [], isRestDayActive: false })
    );
  });
});

describe("audit round 17 -- focusMinutesSpent can't be conjured via delete/null or carried to another challenge", () => {
  it("rejects writing a challenge back with focus minutes after deleting it", async () => {
    const { deleteField } = await import("firebase/firestore");
    await seedUser(USER_A, { currentChallenge: { id: "ch-1", focusMinutesSpent: 0 } });
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).update({ currentChallenge: deleteField() }));
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).update({ currentChallenge: { id: "ch-2", focusMinutesSpent: 999 } })
    );
  });

  it("rejects moving earned minutes to a different challenge id", async () => {
    await seedUser(USER_A, { currentChallenge: { id: "ch-1", focusMinutesSpent: 30 } });
    await assertFails(
      asUser(USER_A).collection("users").doc(USER_A).update({ currentChallenge: { id: "ch-2", focusMinutesSpent: 30 } })
    );
  });
});

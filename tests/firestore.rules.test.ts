import { readFileSync } from "fs";
import { beforeAll, afterAll, beforeEach, describe, it } from "vitest";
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

function asUser(uid: string) {
  return testEnv.authenticatedContext(uid).firestore();
}
function asAnon() {
  return testEnv.unauthenticatedContext().firestore();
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
      asUser(USER_B)
        .collection("posts")
        .doc("post-1")
        .update({
          commentsCount: 1,
          comments: [{ id: "c1", authorId: USER_B, authorName: "User B", content: "hi" }],
        })
    );
  });
});

describe("audit C3 -- users/{userId}/timeline was `read, write: if isSignedIn()` for anyone", () => {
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

  it("still allows the owner to read their own timeline", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_A).collection("timeline").doc("post-1").set({
        postId: "post-1",
        createdAt: new Date().toISOString(),
        authorId: USER_B,
        authorName: "User B",
      });
    });
    await assertSucceeds(asUser(USER_A).collection("users").doc(USER_A).collection("timeline").get());
  });

  it("blocks writing a timeline entry that forges someone else as the author", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_B)
        .collection("timeline")
        .doc("post-1")
        .set({ postId: "post-1", createdAt: new Date().toISOString(), authorId: USER_B, authorName: "User B" })
    );
  });

  it("blocks a timeline entry with extra fields beyond the validated four", async () => {
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_B)
        .collection("timeline")
        .doc("post-1")
        .set({
          postId: "post-1",
          createdAt: new Date().toISOString(),
          authorId: USER_A,
          authorName: "User A",
          content: "<script>alert(1)</script>",
        })
    );
  });

  it("allows fanning a real post out to a friend's timeline (self as authorId, exactly the 4 validated fields)", async () => {
    await assertSucceeds(
      asUser(USER_A)
        .collection("users")
        .doc(USER_B)
        .collection("timeline")
        .doc("post-1")
        .set({ postId: "post-1", createdAt: new Date().toISOString(), authorId: USER_A, authorName: "User A" })
    );
  });

  it("blocks updating an existing timeline entry", async () => {
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      await ctx.firestore().collection("users").doc(USER_B).collection("timeline").doc("post-1").set({
        postId: "post-1",
        createdAt: new Date().toISOString(),
        authorId: USER_A,
        authorName: "User A",
      });
    });
    await assertFails(
      asUser(USER_A)
        .collection("users")
        .doc(USER_B)
        .collection("timeline")
        .doc("post-1")
        .update({ authorName: "Tampered" })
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
    await assertSucceeds(asUser(USER_A).collection("duels").doc("duel-1").update({ player1Progress: 40 }));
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

async function seedReflection(id: string, data: Record<string, unknown> = {}) {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx
      .firestore()
      .collection("reflections")
      .doc(id)
      .set({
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
});

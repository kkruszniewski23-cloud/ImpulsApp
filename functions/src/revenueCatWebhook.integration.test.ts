import { describe, it, expect, beforeAll } from "vitest";
import { db } from "./admin";

/**
 * Integration tests for the custom-habits feature's freeze/unfreeze
 * behavior wired into revenueCatWebhook.ts: a tier change (premium <->
 * free) must freeze habits beyond the new tier's limit, or reactivate them,
 * in the SAME transaction as the premiumPlan write. This is the first
 * integration test file for revenueCatWebhook.ts, so it also exercises the
 * minimum needed to reach that code (signature auth, a real users/{uid}
 * doc) -- not a full re-test of the webhook's already-reviewed signature/
 * idempotency/staleness logic, which this doesn't touch.
 *
 * revenueCatWebhook is an onRequest (not onCall) function -- it has no
 * .run() helper, but the v2 SDK's exported CloudFunction is directly
 * callable as (req, res), same as a plain Express handler. A tiny req/res
 * mock is enough; no HTTP server needed.
 */

const TEST_SECRET = "test-revenuecat-webhook-secret";
process.env.REVENUECAT_WEBHOOK_SECRET = TEST_SECRET;

// Dynamic import (not a static one, which would be hoisted above the
// process.env assignment above) so defineSecret's .value() -- which reads
// from process.env of the same name outside a deployed/emulated Functions
// environment -- resolves to it.
const { revenueCatWebhook } = await import("./revenueCatWebhook");

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  return `${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({ name: "Test User", level: 1, xp: 0, premiumPlan: "free", ...overrides });
  return id;
}

async function seedHabit(userId: string, createdAt: string, active = true): Promise<string> {
  const ref = db.collection("habits").doc();
  await ref.set({
    userId,
    title: "Test habit",
    currentStreak: 0,
    targetValue: 10,
    unit: "minut",
    level: 1,
    lastCompletedAt: null,
    active,
    createdAt,
  });
  return ref.id;
}

async function getHabitsOrderedByCreatedAt(userId: string) {
  const snap = await db.collection("habits").where("userId", "==", userId).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
}

function mockRequest(body: unknown): any {
  return { method: "POST", headers: { authorization: `Bearer ${TEST_SECRET}` }, body };
}

function mockResponse(): { res: any; done: Promise<{ status: number; body: string }> } {
  let resolveDone!: (v: { status: number; body: string }) => void;
  const done = new Promise<{ status: number; body: string }>((resolve) => {
    resolveDone = resolve;
  });
  let statusCode = 200;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    send(body: string) {
      resolveDone({ status: statusCode, body });
    },
  };
  return { res, done };
}

async function fireWebhook(body: unknown): Promise<{ status: number; body: string }> {
  const { res, done } = mockResponse();
  await revenueCatWebhook(mockRequest(body), res);
  return done;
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

describe("revenueCatWebhook -- custom-habits freeze on downgrade (EXPIRATION)", () => {
  it("freezes all but the oldest habit when a premium user with 3 habits loses access", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    const oldest = await seedHabit(uid, "2026-01-01T00:00:00.000Z");
    const middle = await seedHabit(uid, "2026-01-02T00:00:00.000Z");
    const newest = await seedHabit(uid, "2026-01-03T00:00:00.000Z");

    const result = await fireWebhook({
      event: { id: freshId("evt"), type: "EXPIRATION", app_user_id: uid, entitlement_ids: ["Impuls App Pro"] },
    });
    expect(result.status).toBe(200);

    const habits = await getHabitsOrderedByCreatedAt(uid);
    expect(habits.find((h) => h.id === oldest)!.active).toBe(true);
    expect(habits.find((h) => h.id === middle)!.active).toBe(false);
    expect(habits.find((h) => h.id === newest)!.active).toBe(false);

    const user = (await db.collection("users").doc(uid).get()).data()!;
    expect(user.premiumPlan).toBe("free");
  });

  it("leaves a free user's single habit untouched on EXPIRATION (already within the free limit)", async () => {
    const uid = await seedUser({ premiumPlan: "premium" }); // was premium, now expiring
    const onlyHabit = await seedHabit(uid, "2026-01-01T00:00:00.000Z");

    await fireWebhook({
      event: { id: freshId("evt"), type: "EXPIRATION", app_user_id: uid, entitlement_ids: ["Impuls App Pro"] },
    });

    const habit = (await db.collection("habits").doc(onlyHabit).get()).data()!;
    expect(habit.active).toBe(true);
  });
});

describe("revenueCatWebhook -- custom-habits unfreeze on upgrade (INITIAL_PURCHASE/RENEWAL)", () => {
  it("reactivates every previously-frozen habit when a lapsed user regains premium", async () => {
    const uid = await seedUser({ premiumPlan: "free" });
    const active = await seedHabit(uid, "2026-01-01T00:00:00.000Z", true);
    const frozen1 = await seedHabit(uid, "2026-01-02T00:00:00.000Z", false);
    const frozen2 = await seedHabit(uid, "2026-01-03T00:00:00.000Z", false);

    const result = await fireWebhook({
      event: {
        id: freshId("evt"),
        type: "INITIAL_PURCHASE",
        app_user_id: uid,
        entitlement_ids: ["Impuls App Pro"],
        product_id: "premium_monthly",
      },
    });
    expect(result.status).toBe(200);

    const habits = await getHabitsOrderedByCreatedAt(uid);
    expect(habits.find((h) => h.id === active)!.active).toBe(true);
    expect(habits.find((h) => h.id === frozen1)!.active).toBe(true);
    expect(habits.find((h) => h.id === frozen2)!.active).toBe(true);

    const user = (await db.collection("users").doc(uid).get()).data()!;
    expect(user.premiumPlan).toBe("premium");
  });

  it("does not touch habits on a CANCELLATION event (entitlement stays active until period end)", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    const h1 = await seedHabit(uid, "2026-01-01T00:00:00.000Z", true);
    const h2 = await seedHabit(uid, "2026-01-02T00:00:00.000Z", true);

    await fireWebhook({
      event: { id: freshId("evt"), type: "CANCELLATION", app_user_id: uid, entitlement_ids: ["Impuls App Pro"] },
    });

    const habits = await getHabitsOrderedByCreatedAt(uid);
    expect(habits.find((h) => h.id === h1)!.active).toBe(true);
    expect(habits.find((h) => h.id === h2)!.active).toBe(true);
    const user = (await db.collection("users").doc(uid).get()).data()!;
    expect(user.premiumPlan).toBe("premium"); // unchanged -- only subscriptionCancelled flips
    expect(user.subscriptionCancelled).toBe(true);
  });
});

describe("revenueCatWebhook -- unknown-user outcome must be retryable, not silently accepted", () => {
  // Security/perf audit (2026-09-18): a purchase whose webhook event lands
  // before this user's Firestore profile finishes being created must NOT be
  // answered with 2xx -- that tells RevenueCat "delivered, don't retry",
  // permanently losing the GRANTING event (the only place premiumPlan is
  // ever written). This exact regression was fixed as a comment-only change
  // once already (the response code itself was left untouched) and caught
  // again by an independent audit before landing for real -- this test
  // exists so a third regression fails CI instead of shipping silently.
  it("answers a non-2xx status for an event whose users/{uid} document doesn't exist yet", async () => {
    const uid = freshId("nonexistent-user");
    const result = await fireWebhook({
      event: { id: freshId("evt"), type: "INITIAL_PURCHASE", app_user_id: uid, entitlement_ids: ["Impuls App Pro"], product_id: "premium_monthly" },
    });
    expect(result.status).toBeGreaterThanOrEqual(500);
  });
});

describe("audit round 16 -- TRANSFER (restore purchases onto another account)", () => {
  it("grants premium to transferred_to and revokes it from transferred_from", async () => {
    const oldUid = await seedUser({ premiumPlan: "premium", paymentPlan: "monthly" });
    const newUid = await seedUser();
    const result = await fireWebhook({
      event: {
        id: freshId("evt-transfer"),
        type: "TRANSFER",
        event_timestamp_ms: Date.now(),
        transferred_from: [oldUid],
        transferred_to: [newUid],
      },
    });
    expect(result.status).toBe(200);
    expect((await db.collection("users").doc(newUid).get()).data()?.premiumPlan).toBe("premium");
    expect((await db.collection("users").doc(oldUid).get()).data()?.premiumPlan).toBe("free");
  });

  it("ignores RevenueCat anonymous ids and asks for a retry when no receiving profile exists yet", async () => {
    const result = await fireWebhook({
      event: {
        id: freshId("evt-transfer"),
        type: "TRANSFER",
        event_timestamp_ms: Date.now(),
        transferred_from: ["$RCAnonymousID:abc"],
        transferred_to: [freshId("not-created-yet")],
      },
    });
    expect(result.status).toBe(503);
  });
});

describe("revenueCatWebhook -- refunds revoke premium (audit round 20)", () => {
  it("a refund CANCELLATION (CUSTOMER_SUPPORT, negative price) revokes premium immediately", async () => {
    const uid = await seedUser({ premiumPlan: "premium", paymentPlan: "monthly" });
    const result = await fireWebhook({
      event: {
        id: freshId("evt-refund"),
        type: "CANCELLATION",
        cancel_reason: "CUSTOMER_SUPPORT",
        price: -19.99,
        app_user_id: uid,
        entitlement_ids: ["Impuls App Pro"],
        event_timestamp_ms: Date.now(),
        expiration_at_ms: Date.now() + 20 * 24 * 60 * 60 * 1000,
      },
    });
    expect(result.status).toBe(200);
    const u = (await db.collection("users").doc(uid).get()).data()!;
    expect(u.premiumPlan).toBe("free");
    expect(u.paymentPlan).toBe("none");
  });

  it("a CANCELLATION whose access already ended revokes premium", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    await fireWebhook({
      event: {
        id: freshId("evt-cancel-expired"),
        type: "CANCELLATION",
        cancel_reason: "UNSUBSCRIBE",
        app_user_id: uid,
        entitlement_ids: ["Impuls App Pro"],
        event_timestamp_ms: Date.now(),
        expiration_at_ms: Date.now() - 1000,
      },
    });
    expect((await db.collection("users").doc(uid).get()).data()?.premiumPlan).toBe("free");
  });

  it("a normal unsubscribe keeps premium until the period ends", async () => {
    const uid = await seedUser({ premiumPlan: "premium" });
    await fireWebhook({
      event: {
        id: freshId("evt-cancel"),
        type: "CANCELLATION",
        cancel_reason: "UNSUBSCRIBE",
        price: 19.99,
        app_user_id: uid,
        entitlement_ids: ["Impuls App Pro"],
        event_timestamp_ms: Date.now(),
        expiration_at_ms: Date.now() + 5 * 24 * 60 * 60 * 1000,
      },
    });
    const u = (await db.collection("users").doc(uid).get()).data()!;
    expect(u.premiumPlan).toBe("premium");
    expect(u.subscriptionCancelled).toBe(true);
  });
});

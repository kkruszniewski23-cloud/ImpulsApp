import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardBadgeUnlocks } from "./awardBadgeUnlocks";
import { db } from "./admin";
import { toTotalXp } from "./domain/xp";
import { BADGE_XP_BONUS } from "./domain/badgeCatalog";

/**
 * Integration tests for audit finding #6's original fix (duplicate-id and
 * replay exploits, still enforced by the xpAwardedBadgeIds ledger) AND for
 * the independent review's 4th-round finding: this function used to trust
 * the client's own `badge.unlockedAt` claim entirely, with no server-side
 * re-verification of *why* a badge unlocked. Any signed-in user could call
 * this directly with all ~25 catalog ids and unlockedAt set, and free-ride
 * the app's entire badge XP pool (~18,500 XP) with zero corresponding
 * activity. The tests below exercise both the pre-existing ledger
 * protections and the new server-side verification against real seeded
 * Firestore data (stats, history subcollection, own posts, badgeProgress
 * counters). See duelActions.integration.test.ts's header for why .run()
 * and the emulator requirement.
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
    streak: 0,
    completedCount: 0,
    monthlyXp: 0,
    lastXpUpdateMonth: "",
    weeklyXp: 0,
    lastXpUpdateWeek: "",
    badges: [],
    ...overrides,
  });
  return id;
}

async function getUser(id: string) {
  const snap = await db.collection("users").doc(id).get();
  return snap.data()!;
}

async function seedHistoryEntry(uid: string, completedAt: string) {
  await db.collection("users").doc(uid).collection("history").add({ completedAt });
}

async function seedOwnPost(uid: string, overrides: Record<string, unknown> = {}) {
  await db.collection("posts").add({
    authorId: uid,
    content: "test post",
    reactions: {},
    commentsCount: 0,
    comments: [],
    ...overrides,
  });
}

async function seedBadgeProgress(uid: string, data: Record<string, unknown>) {
  await db.collection("users").doc(uid).collection("private").doc("badgeProgress").set(data, { merge: true });
}

function callableRequest<T>(data: T, uid: string): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: {} as any, rawToken: "" },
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

describe("awardBadgeUnlocks -- happy path (server-verified)", () => {
  it("credits the catalog's fixed XP for a genuinely (server-verifiable) new unlock", async () => {
    const uid = await seedUser({ streak: 3 }); // b_odkrywca: streak >= 3
    const result = await awardBadgeUnlocks.run(
      callableRequest(
        { badges: [{ id: "b_odkrywca", title: "Odkrywca", unlockedAt: "2020-01-01T00:00:00.000Z" }] },
        uid
      )
    );
    expect(result.extraXpEarned).toBe(50);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(50);
    expect(user.xpAwardedBadgeIds).toEqual(["b_odkrywca"]);
    const stored = user.badges.find((b: any) => b.id === "b_odkrywca");
    expect(stored.unlockedAt).not.toBe("2020-01-01T00:00:00.000Z"); // server-forced, not the client's claimed date
  });

  it("accepts a locked (not yet unlocked) placeholder with no XP", async () => {
    const uid = await seedUser();
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "b_odkrywca", title: "Odkrywca" }] }, uid)
    );
    expect(result.extraXpEarned).toBe(0);
    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(0);
    expect(user.badges.find((b: any) => b.id === "b_odkrywca").unlockedAt).toBeUndefined();
  });
});

describe("awardBadgeUnlocks -- audit finding #6 (duplicate-id and replay exploits)", () => {
  it("counts a duplicate id within one request only once", async () => {
    const uid = await seedUser({ completedCount: 500 }); // d_panteon_impulsu: completedCount >= 500
    const badge = { id: "d_panteon_impulsu", title: "Panteon Impulsu", unlockedAt: new Date().toISOString() };
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: Array.from({ length: 50 }, () => ({ ...badge })) }, uid)
    );
    expect(result.extraXpEarned).toBe(3000); // BADGE_XP_BONUS.d_panteon_impulsu, exactly once
    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(3000);
  });

  it("cannot be replayed across separate calls even if the client omits the badge from its own array", async () => {
    const uid = await seedUser({ streak: 60 }); // g_sila_nawykow: streak >= 60
    await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "g_sila_nawykow", title: "Siła Nawyków", unlockedAt: new Date().toISOString() }] }, uid)
    );
    let user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(300);

    // Second call's `badges` payload doesn't even mention the already-awarded
    // id (simulating a client that "forgot" or a stale local badges array) --
    // must not matter, since the ledger (not this array) decides.
    const result2 = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "b_punktualny", title: "Punktualny" }] }, uid)
    );
    expect(result2.extraXpEarned).toBe(0);

    // A THIRD call that proposes the already-awarded badge again, as if
    // freshly unlocked, must also be rejected by the ledger.
    const result3 = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "g_sila_nawykow", title: "Siła Nawyków", unlockedAt: new Date().toISOString() }] }, uid)
    );
    expect(result3.extraXpEarned).toBe(0);

    user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(300); // unchanged since the first award
    expect(user.xpAwardedBadgeIds).toEqual(["g_sila_nawykow"]);
    // The badge doc itself survives in the final array even though the
    // client's own payload stopped mentioning it.
    expect(user.badges.some((b: any) => b.id === "g_sila_nawykow")).toBe(true);
  });

  it("ignores an unrecognized badge id entirely -- no XP, not persisted", async () => {
    const uid = await seedUser();
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "totally_made_up_badge", title: "Fake", unlockedAt: new Date().toISOString(), xpBonus: 999999 }] }, uid)
    );
    expect(result.extraXpEarned).toBe(0);
    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(0);
    expect(user.badges.some((b: any) => b.id === "totally_made_up_badge")).toBe(false);
  });

  it("ignores a client's attempt to alter an already-recorded unlock's cosmetic fields", async () => {
    const uid = await seedUser();
    await seedOwnPost(uid, { mediaUrl: "https://example.com/photo.jpg", mediaType: "image" }); // s_fotoreporter
    await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "s_fotoreporter", title: "Fotoreporter", unlockedAt: new Date().toISOString() }] }, uid)
    );
    await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "s_fotoreporter", title: "HACKED TITLE", icon: "Skull" }] }, uid)
    );
    const user = await getUser(uid);
    const stored = user.badges.find((b: any) => b.id === "s_fotoreporter");
    expect(stored.title).toBe("Fotoreporter"); // untouched by the second call's proposal
  });

  it("rejects an oversized badges array outright", async () => {
    const uid = await seedUser();
    const huge = Array.from({ length: 200 }, (_, i) => ({ id: `x${i}` }));
    await expect(awardBadgeUnlocks.run(callableRequest({ badges: huge }, uid))).rejects.toThrow(/Zbyt wiele odznak/);
  });
});

describe("awardBadgeUnlocks -- independent review, 4th audit round (server-side unlock re-verification)", () => {
  it("the original exploit repro: claiming every catalog badge unlocked on a fresh account grants zero XP", async () => {
    const uid = await seedUser(); // streak 0, completedCount 0, xp 0 -- nothing genuinely earned
    const allIds = Object.keys(BADGE_XP_BONUS);
    const result = await awardBadgeUnlocks.run(
      callableRequest(
        { badges: allIds.map((id) => ({ id, title: id, unlockedAt: new Date().toISOString() })) },
        uid
      )
    );
    expect(result.extraXpEarned).toBe(0);
    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(0);
    expect(user.xpAwardedBadgeIds ?? []).toEqual([]);
    // None of the fabricated claims left a fake "achieved" entry either.
    for (const id of allIds) {
      const stored = user.badges.find((b: any) => b.id === id);
      expect(stored?.unlockedAt).toBeFalsy();
    }
  });

  it("rejects a claimed unlock for a stats-based badge when the server's own streak doesn't back it up", async () => {
    const uid = await seedUser({ streak: 2 }); // b_odkrywca needs streak >= 3
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "b_odkrywca", title: "Odkrywca", unlockedAt: new Date().toISOString() }] }, uid)
    );
    expect(result.extraXpEarned).toBe(0);
  });

  it("verifies a time-of-day badge against the server-recorded history subcollection, not the client's claim", async () => {
    const uidNoHistory = await seedUser();
    const rejected = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "b_punktualny", title: "Punktualny", unlockedAt: new Date().toISOString() }] }, uidNoHistory)
    );
    expect(rejected.extraXpEarned).toBe(0);

    const uidWithHistory = await seedUser();
    // 2026-01-07T11:00:00Z -> Warsaw noon (UTC+1 in January).
    await seedHistoryEntry(uidWithHistory, "2026-01-07T11:00:00.000Z");
    const accepted = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "b_punktualny", title: "Punktualny", unlockedAt: new Date().toISOString() }] }, uidWithHistory)
    );
    expect(accepted.extraXpEarned).toBe(50);
  });

  it("verifies an own-post badge by querying the posts collection, not the client's claim", async () => {
    const uidNoPost = await seedUser();
    const rejected = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "p_ulubieniec_tlumow", title: "Ulubieniec Tłumów", unlockedAt: new Date().toISOString() }] }, uidNoPost)
    );
    expect(rejected.extraXpEarned).toBe(0);

    const uidWithPost = await seedUser();
    await seedOwnPost(uidWithPost, { reactions: { like: Array.from({ length: 100 }, (_, i) => `u${i}`) } });
    const accepted = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "p_ulubieniec_tlumow", title: "Ulubieniec Tłumów", unlockedAt: new Date().toISOString() }] }, uidWithPost)
    );
    expect(accepted.extraXpEarned).toBe(600);
  });

  it("verifies reactions-given badges against the server-maintained badgeProgress counters", async () => {
    const uidNoProgress = await seedUser();
    const rejected = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "g_hojny_darczynca", title: "Hojny Darczyńca", unlockedAt: new Date().toISOString() }] }, uidNoProgress)
    );
    expect(rejected.extraXpEarned).toBe(0);

    const uidWithProgress = await seedUser();
    await seedBadgeProgress(uidWithProgress, { reactionsGivenCount: 100 });
    const accepted = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "g_hojny_darczynca", title: "Hojny Darczyńca", unlockedAt: new Date().toISOString() }] }, uidWithProgress)
    );
    expect(accepted.extraXpEarned).toBe(300);
  });

  it("verifies s_lodolamacz against the distinct reactedAuthorIds count, not just a truthy claim", async () => {
    const uid = await seedUser();
    await seedBadgeProgress(uid, { reactedAuthorIds: ["a1", "a2", "a3", "a4", "a5"] });
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "s_lodolamacz", title: "Lodołamacz", unlockedAt: new Date().toISOString() }] }, uid)
    );
    expect(result.extraXpEarned).toBe(150);
  });

  it("never awards b_pierwsze_slowo via this endpoint (comments-given has no server-side signal yet)", async () => {
    const uid = await seedUser();
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "b_pierwsze_slowo", title: "Pierwsze Słowo", unlockedAt: new Date().toISOString() }] }, uid)
    );
    expect(result.extraXpEarned).toBe(0);
    const user = await getUser(uid);
    expect(user.badges.find((b: any) => b.id === "b_pierwsze_slowo")?.unlockedAt).toBeFalsy();
  });
});

describe("awardBadgeUnlocks -- architecture pass, round 13 (expensive reads moved outside the transaction)", () => {
  // Security/perf audit (2026-09-18, round 13): historyQuery/hasImagePostQuery/
  // ownPostStatsQuery used to run inside db.runTransaction, so a collision on
  // userRef with completeChallenge/awardRewardXp/awardReactionXp retried the
  // whole expensive read phase. They now run once, before the transaction,
  // and verifiedUnlocks is computed from that pre-transaction snapshot while
  // the transaction itself only re-reads userRef fresh for the actual ledger
  // check. This test exercises the concurrency case that change could have
  // broken: two calls proposing the SAME not-yet-awarded badge, racing each
  // other, must still award it exactly once -- proving the ledger check
  // inside the transaction (not the pre-transaction verifiedUnlocks snapshot)
  // is what actually prevents a double award.
  it("two concurrent calls proposing the same new unlock award it exactly once, not twice", async () => {
    const uid = await seedUser({ streak: 3 }); // b_odkrywca: streak >= 3
    const badge = { id: "b_odkrywca", title: "Odkrywca", unlockedAt: new Date().toISOString() };
    const [r1, r2] = await Promise.all([
      awardBadgeUnlocks.run(callableRequest({ badges: [{ ...badge }] }, uid)),
      awardBadgeUnlocks.run(callableRequest({ badges: [{ ...badge }] }, uid)),
    ]);
    expect(r1.extraXpEarned + r2.extraXpEarned).toBe(BADGE_XP_BONUS.b_odkrywca);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(BADGE_XP_BONUS.b_odkrywca);
    expect(user.xpAwardedBadgeIds).toEqual(["b_odkrywca"]);
  });

  it("a badge that only becomes verifiable between the pre-transaction read and the call is still awarded on THIS call, not silently dropped", async () => {
    // Regression guard for the "computed outside, re-checked inside" split:
    // history/posts data resolved before the transaction must still flow
    // correctly into a genuinely new award, not just into the "already
    // awarded" fast path exercised by the concurrency test above.
    const uid = await seedUser();
    await seedOwnPost(uid, { mediaType: "image" }); // s_fotoreporter: existence-only check
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: [{ id: "s_fotoreporter", title: "Fotoreporter", unlockedAt: new Date().toISOString() }] }, uid)
    );
    expect(result.extraXpEarned).toBe(BADGE_XP_BONUS.s_fotoreporter);
    const user = await getUser(uid);
    expect(user.xpAwardedBadgeIds).toEqual(["s_fotoreporter"]);
  });
});

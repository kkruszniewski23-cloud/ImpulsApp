import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardBadgeUnlocks } from "./awardBadgeUnlocks";
import { db } from "./admin";
import { toTotalXp } from "./domain/xp";

/**
 * Integration tests for audit finding #6's fix: awardBadgeUnlocks used to
 * count a duplicate badge id within one request multiple times, and trusted
 * the client's own `badges` array (the thing it overwrites) as the record
 * of what was already awarded -- a client could omit an already-unlocked
 * id from a later request and re-claim its XP repeatedly. These verify the
 * new server-owned xpAwardedBadgeIds ledger actually closes both holes.
 * See duelActions.integration.test.ts's header for why .run() and the
 * emulator requirement.
 */

let seq = 0;
function freshId(label: string): string {
  seq += 1;
  // Random suffix (not just Date.now()+seq): every *.integration.test.ts
  // file has its own freshId with seq starting at 1, and vitest runs these
  // files in parallel against the same emulator -- two files' first
  // seedUser() calls landing in the same millisecond otherwise collide on
  // the exact same doc id and silently overwrite each other's seeded data
  // (observed in practice: a passing suite intermittently failing on a
  // completely unrelated test file).
  return `${label}-${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 8)}`;
}

async function seedUser(overrides: Record<string, unknown> = {}): Promise<string> {
  const id = freshId("user");
  await db.collection("users").doc(id).set({
    name: "Test User",
    level: 1,
    xp: 0,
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

describe("awardBadgeUnlocks -- happy path", () => {
  it("credits the catalog's fixed XP for a genuinely new unlock", async () => {
    const uid = await seedUser();
    const result = await awardBadgeUnlocks.run(
      callableRequest(
        { badges: [{ id: "b_szybki_start", title: "Szybki Start", unlockedAt: "2020-01-01T00:00:00.000Z" }] },
        uid
      )
    );
    expect(result.extraXpEarned).toBe(50);

    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(50);
    expect(user.xpAwardedBadgeIds).toEqual(["b_szybki_start"]);
    const stored = user.badges.find((b: any) => b.id === "b_szybki_start");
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
    const uid = await seedUser();
    const badge = { id: "d_panteon_impulsu", title: "Panteon Impulsu", unlockedAt: new Date().toISOString() };
    const result = await awardBadgeUnlocks.run(
      callableRequest({ badges: Array.from({ length: 50 }, () => ({ ...badge })) }, uid)
    );
    expect(result.extraXpEarned).toBe(3000); // BADGE_XP_BONUS.d_panteon_impulsu, exactly once
    const user = await getUser(uid);
    expect(toTotalXp(user.level, user.xp)).toBe(3000);
  });

  it("cannot be replayed across separate calls even if the client omits the badge from its own array", async () => {
    const uid = await seedUser();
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

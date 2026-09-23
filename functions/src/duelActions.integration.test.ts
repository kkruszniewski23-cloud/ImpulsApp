import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { createDuel, resolveDuelAction, submitDuelDay, adminResolveDuel } from "./duelActions";
import { db, storageBucket } from "./admin";
import { toTotalXp } from "./domain/xp";

/**
 * Integration tests for the duel Cloud Functions -- the biggest and most
 * economically-sensitive handler in functions/src (603 lines, moves XP
 * between real user accounts) had zero direct test coverage: only the pure
 * logic it calls (domain/duel.ts's evaluateDuel) was tested. These call the
 * actual onCall handlers (via their .run() method, the documented way to
 * unit-test a firebase-functions v2 callable without deploying it) against
 * a real Firestore instance -- redirected to the local emulator by
 * FIRESTORE_EMULATOR_HOST, which `npm run test:integration` sets via
 * `firebase emulators:exec` (see vitest.integration.config.ts).
 *
 * Every test uses a fresh, uniquely-suffixed user/duel id instead of
 * clearing the emulator between tests -- simpler than a global reset, and
 * safe because nothing here reads any document it didn't itself just seed.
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
    ...overrides,
  });
  return id;
}

async function getUser(id: string) {
  const snap = await db.collection("users").doc(id).get();
  return snap.data()!;
}

async function seedDuel(data: Record<string, unknown>) {
  const ref = db.collection("duels").doc();
  await ref.set(data);
  return ref;
}

async function getDuel(id: string) {
  const snap = await db.collection("duels").doc(id).get();
  return snap.data();
}

// Deliberately loose typing here (as any / as CallableRequest<T>): a real
// CallableRequest's auth.token is a full DecodedIdToken and rawRequest a real
// Express Request, neither of which duelActions.ts's handlers ever read --
// they only touch request.auth?.uid and (for isAdminUser, post-merge review
// finding #32) auth.token?.email/email_verified. email_verified: true
// whenever an email is passed -- these tests only ever pass one to
// impersonate the real admin account, which is verified in practice.
function callableRequest<T>(data: T, uid: string, email?: string): CallableRequest<T> {
  return {
    data,
    auth: { uid, token: { email, email_verified: !!email } as any, rawToken: "" },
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

describe("createDuel", () => {
  it("debits both stakes' worth of XP from the challenger only and creates a pending duel", async () => {
    // level 3, xp 100 -> total 500; stake 200 leaves total 300 (level 2, xp 100).
    const p1 = await seedUser({ level: 3, xp: 100 });
    const p2 = await seedUser({ level: 5, xp: 50, nickname: "rywal" });

    const result = await createDuel.run(
      callableRequest({ opponentId: p2, challengeTitle: "Poranny bieg", stakeXp: 200 }, p1)
    );

    expect(result.duelId).toBeTruthy();
    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(300);

    const duel = await getDuel(result.duelId);
    expect(duel).toMatchObject({
      status: "pending",
      player1Id: p1,
      player2Id: p2,
      xpPool: 400,
      player1XpBet: 200,
      player2XpBet: 200,
    });

    // Opponent's own balance must be untouched -- only checked, never debited,
    // until they actually accept.
    const p2After = await getUser(p2);
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(toTotalXp(5, 50));
  });

  it("rejects a stake the challenger can't cover", async () => {
    const p1 = await seedUser({ level: 1, xp: 10 });
    const p2 = await seedUser({ level: 10, xp: 0 });
    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 5000 }, p1))
    ).rejects.toThrow(/za mało XP/);
  });

  it("rejects a stake the opponent can't cover", async () => {
    const p1 = await seedUser({ level: 20, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 5 });
    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 500 }, p1))
    ).rejects.toThrow(/mało XP/);
  });

  it("rejects challenging yourself", async () => {
    const p1 = await seedUser({ level: 5, xp: 0 });
    await expect(
      createDuel.run(callableRequest({ opponentId: p1, challengeTitle: "X", stakeXp: 10 }, p1))
    ).rejects.toThrow(/samego siebie/);
  });

  it("App Store release readiness review -- rejects a challenge when the challenger has blocked the opponent", async () => {
    const p1 = await seedUser({ level: 5, xp: 100 });
    const p2 = await seedUser({ level: 5, xp: 100 });
    await db.collection("blocked_users").doc(`block_${p1}_${p2}`).set({
      blockerId: p1,
      blockedId: p2,
      createdAt: new Date().toISOString(),
    });
    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 10 }, p1))
    ).rejects.toThrow(/Nie możesz wyzwać/);
    // Neither side's XP moved -- the block check runs before any write.
    expect(toTotalXp((await getUser(p1)).level, (await getUser(p1)).xp)).toBe(toTotalXp(5, 100));
  });

  it("App Store release readiness review -- rejects a challenge when the OPPONENT has blocked the challenger", async () => {
    const p1 = await seedUser({ level: 5, xp: 100 });
    const p2 = await seedUser({ level: 5, xp: 100 });
    await db.collection("blocked_users").doc(`block_${p2}_${p1}`).set({
      blockerId: p2,
      blockedId: p1,
      createdAt: new Date().toISOString(),
    });
    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 10 }, p1))
    ).rejects.toThrow(/Nie możesz wyzwać/);
  });

  it("rejects a non-positive or absurdly large stake", async () => {
    const p1 = await seedUser({ level: 50, xp: 0 });
    const p2 = await seedUser({ level: 50, xp: 0 });
    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 0 }, p1))
    ).rejects.toThrow(/wysokość stawki/);
    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 10_000_000 }, p1))
    ).rejects.toThrow(/wysokość stawki/);
  });

  it("rejects an opponent that doesn't exist", async () => {
    const p1 = await seedUser({ level: 50, xp: 0 });
    await expect(
      createDuel.run(callableRequest({ opponentId: "no-such-user", challengeTitle: "X", stakeXp: 10 }, p1))
    ).rejects.toThrow(/Nie znaleziono profilu/);
  });
});

describe("createDuel -- concurrent-duel limit by plan (free/premium monetization)", () => {
  it("rejects a free user's 2nd open duel while they already have 1", async () => {
    const p1 = await seedUser({ level: 50, xp: 1000, premiumPlan: "free" });
    const p2 = await seedUser({ level: 50, xp: 1000 });
    const other = await seedUser({ level: 50, xp: 1000 });
    await seedDuel({ status: "active", player1Id: p1, player2Id: other });

    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 10 }, p1))
    ).rejects.toThrow(/Plan darmowy pozwala mieć tylko 1/);
  });

  it("does not count a completed duel toward a free user's limit", async () => {
    const p1 = await seedUser({ level: 50, xp: 1000, premiumPlan: "free" });
    const p2 = await seedUser({ level: 50, xp: 1000 });
    const other = await seedUser({ level: 50, xp: 1000 });
    await seedDuel({ status: "completed", player1Id: p1, player2Id: other, winnerId: other });

    const result = await createDuel.run(
      callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 10 }, p1)
    );
    expect(result.duelId).toBeTruthy();
  });

  it("counts open duels where the caller is player2, not just player1", async () => {
    const p1 = await seedUser({ level: 50, xp: 1000, premiumPlan: "free" });
    const p2 = await seedUser({ level: 50, xp: 1000 });
    const other = await seedUser({ level: 50, xp: 1000 });
    await seedDuel({ status: "pending_ultimatum", player1Id: other, player2Id: p1 });

    await expect(
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 10 }, p1))
    ).rejects.toThrow(/Plan darmowy pozwala mieć tylko 1/);
  });

  it("lets a premium user create their 5th open duel when they already have 4", async () => {
    const p1 = await seedUser({ level: 50, xp: 100000, premiumPlan: "premium" });
    for (let i = 0; i < 4; i++) {
      const opp = await seedUser({ level: 50, xp: 1000 });
      await seedDuel({ status: "active", player1Id: p1, player2Id: opp });
    }
    const fifthOpponent = await seedUser({ level: 50, xp: 1000 });
    const result = await createDuel.run(
      callableRequest({ opponentId: fifthOpponent, challengeTitle: "X", stakeXp: 10 }, p1)
    );
    expect(result.duelId).toBeTruthy();
  });

  it("rejects a premium user's 6th open duel while they already have 5", async () => {
    const p1 = await seedUser({ level: 50, xp: 100000, premiumPlan: "premium" });
    for (let i = 0; i < 5; i++) {
      const opp = await seedUser({ level: 50, xp: 1000 });
      await seedDuel({ status: "active", player1Id: p1, player2Id: opp });
    }
    const sixthOpponent = await seedUser({ level: 50, xp: 1000 });
    await expect(
      createDuel.run(callableRequest({ opponentId: sixthOpponent, challengeTitle: "X", stakeXp: 10 }, p1))
    ).rejects.toThrow(/Masz już 5 otwartych pojedynków/);
  });

  // Security/perf audit (2026-09-18): the tests above all seed the
  // "already at the limit" state directly via seedDuel() and only ever
  // call createDuel.run() once -- proving the limit is enforced, but never
  // proving it holds under an actual race, where two calls both read "0
  // active duels" before either has committed. createSmartGoal.
  // integration.test.ts's identical-in-structure limit (count query inside
  // db.runTransaction) has exactly this concurrent test and it passes,
  // which is why the same pattern was trusted here without direct proof --
  // this closes that gap for duels specifically instead of relying on
  // analogy alone.
  it("rejects the second of two concurrent createDuel calls for a free user starting at 0 active duels", async () => {
    const p1 = await seedUser({ level: 50, xp: 1000, premiumPlan: "free" });
    const [p2, p3] = await Promise.all([
      seedUser({ level: 50, xp: 1000 }),
      seedUser({ level: 50, xp: 1000 }),
    ]);

    const results = await Promise.allSettled([
      createDuel.run(callableRequest({ opponentId: p2, challengeTitle: "X", stakeXp: 10 }, p1)),
      createDuel.run(callableRequest({ opponentId: p3, challengeTitle: "X", stakeXp: 10 }, p1)),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    // Whichever call loses the race gets retried by the SDK against the
    // now-committed state of the winner -- by then it can fail on EITHER
    // check inside the transaction (the duel-count check this test targets,
    // or the createDuel cooldown, since the winner's commit just set
    // lastDuelCreatedAt to "now"). Both are valid proof the transaction
    // serialized the two calls instead of letting both through; asserting
    // one specific message would make this test flaky on unrelated timing.
    expect(String((rejected[0] as PromiseRejectedResult).reason)).toMatch(
      /Plan darmowy pozwala mieć tylko 1|Zbyt wiele wyzwań w krótkim czasie/
    );

    // Firestore's transaction serialization is what's actually under test
    // here -- confirm the final on-disk state agrees with the promise
    // outcomes above (exactly one open duel survives), not just that one
    // call happened to throw.
    const [asP1, asP2] = await Promise.all([
      db.collection("duels").where("player1Id", "==", p1).get(),
      db.collection("duels").where("player2Id", "==", p1).get(),
    ]);
    expect(asP1.size + asP2.size).toBe(1);
  });
});

describe("resolveDuelAction -- accept/decline/cancel", () => {
  it("accept_invite debits player2 and activates the duel", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser({ level: 2, xp: 50 }); // total 250
    const duel = await seedDuel({
      status: "pending",
      player1Id: p1,
      player2Id: p2,
      player1XpBet: 200,
      player2XpBet: 200,
    });

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "accept_invite" as const }, p2));

    const p2After = await getUser(p2);
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(50);
    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("active");
    expect(duelAfter?.startedAt).toBeTruthy();
  });

  it("only the challenged player (player2) can accept", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser({ level: 5, xp: 0 });
    const duel = await seedDuel({ status: "pending", player1Id: p1, player2Id: p2, player2XpBet: 10 });
    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "accept_invite" as const }, p1))
    ).rejects.toThrow(/Tylko wyzwany gracz/);
  });

  it("independent audit round 7 -- rejects accept_invite when player2 blocked player1 after the invite was sent", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser({ level: 2, xp: 50 });
    const duel = await seedDuel({
      status: "pending",
      player1Id: p1,
      player2Id: p2,
      player1XpBet: 200,
      player2XpBet: 200,
    });
    await db.collection("blocked_users").doc(`block_${p2}_${p1}`).set({
      blockerId: p2, blockedId: p1, createdAt: new Date().toISOString(),
    });

    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "accept_invite" as const }, p2))
    ).rejects.toThrow(/Nie możesz kontynuować/);

    // No XP moved -- the block check runs before any write.
    const p2After = await getUser(p2);
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(250);
    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("pending");
  });

  it("independent audit round 7 -- rejects accept_invite when player1 blocked player2 after the invite was sent", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser({ level: 2, xp: 50 });
    const duel = await seedDuel({
      status: "pending",
      player1Id: p1,
      player2Id: p2,
      player1XpBet: 200,
      player2XpBet: 200,
    });
    await db.collection("blocked_users").doc(`block_${p1}_${p2}`).set({
      blockerId: p1, blockedId: p2, createdAt: new Date().toISOString(),
    });

    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "accept_invite" as const }, p2))
    ).rejects.toThrow(/Nie możesz kontynuować/);
  });

  it("independent audit round 7 -- decline_invite still works even when a block exists (exit paths stay open)", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser();
    const duel = await seedDuel({ status: "pending", player1Id: p1, player2Id: p2, player1XpBet: 150 });
    await db.collection("blocked_users").doc(`block_${p2}_${p1}`).set({
      blockerId: p2, blockedId: p1, createdAt: new Date().toISOString(),
    });

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "decline_invite" as const }, p2));

    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("completed");
  });

  // HIGH fix, security/perf audit round 15: raise_stake was missing from
  // the same block gate as accept_invite/accept_ultimatum -- a blocked
  // relationship could still be forced into new escalated interaction via
  // an ultimatum from the blocked side.
  it("security/perf audit round 15 -- rejects raise_stake when the caller has blocked the other participant", async () => {
    const p1 = await seedUser({ level: 5, xp: 0 });
    const p2 = await seedUser({ level: 5, xp: 0 });
    const duel = await seedDuel({ status: "active", player1Id: p1, player2Id: p2, xpPool: 200, player1XpBet: 100, player2XpBet: 100 });
    await db.collection("blocked_users").doc(`block_${p1}_${p2}`).set({
      blockerId: p1, blockedId: p2, createdAt: new Date().toISOString(),
    });
    const p1Before = await getUser(p1);

    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "raise_stake" as const, addedXp: 10 }, p1))
    ).rejects.toThrow(/Nie możesz kontynuować/);

    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("active"); // unchanged -- the raise never took effect
    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(toTotalXp(p1Before.level, p1Before.xp)); // not debited
  });

  it("security/perf audit round 15 -- rejects raise_stake when the OTHER participant has blocked the caller", async () => {
    const p1 = await seedUser({ level: 5, xp: 0 });
    const p2 = await seedUser({ level: 5, xp: 0 });
    const duel = await seedDuel({ status: "active", player1Id: p1, player2Id: p2, xpPool: 200, player1XpBet: 100, player2XpBet: 100 });
    await db.collection("blocked_users").doc(`block_${p2}_${p1}`).set({
      blockerId: p2, blockedId: p1, createdAt: new Date().toISOString(),
    });

    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "raise_stake" as const, addedXp: 10 }, p1))
    ).rejects.toThrow(/Nie możesz kontynuować/);
  });

  it("decline_invite refunds player1's stake and completes the duel", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 }); // already debited when the duel was created
    const p2 = await seedUser();
    const duel = await seedDuel({ status: "pending", player1Id: p1, player2Id: p2, player1XpBet: 150 });

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "decline_invite" as const }, p2));

    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(150);
    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("completed");
    expect(duelAfter?.winnerId).toBe("declined");
  });

  it("cancel refunds player1 and deletes the duel outright", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser();
    const duel = await seedDuel({ status: "pending", player1Id: p1, player2Id: p2, player1XpBet: 80 });

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "cancel" as const }, p1));

    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(80);
    expect((await db.collection("duels").doc(duel.id).get()).exists).toBe(false);
  });
});

describe("resolveDuelAction -- raise_stake / accept_ultimatum", () => {
  it("raising then accepting an ultimatum grows the pool and both bets, and resumes the duel", async () => {
    const p1 = await seedUser({ level: 5, xp: 0 }); // total 800
    const p2 = await seedUser({ level: 5, xp: 0 });
    const duel = await seedDuel({
      status: "active",
      player1Id: p1,
      player2Id: p2,
      xpPool: 400,
      player1XpBet: 200,
      player2XpBet: 200,
    });

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "raise_stake" as const, addedXp: 100 }, p1));
    let duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("pending_ultimatum");
    expect(duelAfter?.lastActionBy).toBe(p1);
    expect(duelAfter?.proposedAddedXp).toBe(100);

    // The player who raised the stake can't accept their own ultimatum.
    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "accept_ultimatum" as const }, p1))
    ).rejects.toThrow(/własnego podbicia/);

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "accept_ultimatum" as const }, p2));
    duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("active");
    expect(duelAfter?.xpPool).toBe(600);
    expect(duelAfter?.player1XpBet).toBe(300);
    expect(duelAfter?.player2XpBet).toBe(300);
  });

  // independent review, 2026-09-07: MAX_DUEL_STAKE (1,000,000) was only
  // ever checked in createDuel -- raise_stake/accept_ultimatum had no
  // ceiling, so a duel's pool could be ratcheted arbitrarily high.
  it("blocks raising a stake that would push the pool past MAX_DUEL_STAKE", async () => {
    const p1 = await seedUser({ level: 1, xp: 900_000 });
    const p2 = await seedUser({ level: 1, xp: 900_000 });
    const duel = await seedDuel({
      status: "active",
      player1Id: p1,
      player2Id: p2,
      xpPool: 900_000,
      player1XpBet: 450_000,
      player2XpBet: 450_000,
    });

    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "raise_stake" as const, addedXp: 100_000 }, p1))
    ).rejects.toThrow(/maksymalną dozwoloną pulę/);

    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("active"); // unchanged -- the raise never took effect
    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(900_000); // not debited
  });

  it("blocks accepting an ultimatum that would push the pool past MAX_DUEL_STAKE", async () => {
    const p1 = await seedUser({ level: 1, xp: 900_000 });
    const p2 = await seedUser({ level: 1, xp: 900_000 });
    const duel = await seedDuel({
      status: "pending_ultimatum",
      player1Id: p1,
      player2Id: p2,
      xpPool: 900_000,
      player1XpBet: 450_000,
      player2XpBet: 450_000,
      lastActionBy: p1,
      proposedAddedXp: 100_000,
    });

    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "accept_ultimatum" as const }, p2))
    ).rejects.toThrow(/przekroczyłaby maksymalny/);
  });
});

describe("resolveDuelAction -- surrender / report_dispute", () => {
  it("surrender pays the entire pool to the opponent and cannot be repeated (no double payout)", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({ status: "active", player1Id: p1, player2Id: p2, player2Name: "Rywal", xpPool: 500 });

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "surrender" as const }, p1));

    const p2After = await getUser(p2);
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(500);
    let duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("completed");
    expect(duelAfter?.winnerId).toBe(p2);

    // Same call again on the now-completed duel must not pay out a second time.
    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "surrender" as const }, p1))
    ).rejects.toThrow(/nie jest już w toku/);
    const p2Final = await getUser(p2);
    expect(toTotalXp(p2Final.level, p2Final.xp)).toBe(500); // unchanged
  });

  // independent review, 2026-09-07: an unmatched raise (proposedAddedXp) was
  // already debited from the raiser in raise_stake but only folded into
  // xpPool inside accept_ultimatum -- ending the duel any other way while
  // still "pending_ultimatum" simply destroyed that XP. It must be refunded
  // to whoever raised it instead.
  it("surrender folds an unmatched raise into the winner's payout when the raiser is the one who wins", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "pending_ultimatum",
      player1Id: p1,
      player1Name: "P1",
      player2Id: p2,
      player2Name: "Rywal",
      xpPool: 400,
      player1XpBet: 200,
      player2XpBet: 200,
      lastActionBy: p1,
      proposedAddedXp: 100,
    });

    // p2 surrenders without ever accepting p1's raise -- p1 (the raiser)
    // wins by default here, so the merge branch applies: pool + their own
    // unmatched raise both land in the one payout to the winner, not a
    // separate refund (that path is exercised by the next test instead,
    // where the RAISER is the one who surrenders).
    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "surrender" as const }, p2));

    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(500); // pool (400) + their own unmatched raise (100), not destroyed

    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.winnerId).toBe(p1);
  });

  it("surrender by the raiser themself still refunds their own unmatched raise, separately from the pool the opponent wins", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "pending_ultimatum",
      player1Id: p1,
      player1Name: "P1",
      player2Id: p2,
      player2Name: "Rywal",
      xpPool: 400,
      player1XpBet: 200,
      player2XpBet: 200,
      lastActionBy: p1,
      proposedAddedXp: 100,
    });

    // p1, the raiser, gives up.
    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "surrender" as const }, p1));

    const p2After = await getUser(p2);
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(400); // pool only -- the unmatched raise was never opponent's to win
    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(100); // the unmatched raise still comes back to whoever put it up
  });

  it("report_dispute freezes an active duel, and only an active/pending_ultimatum duel can be reported", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({ status: "active", player1Id: p1, player2Id: p2 });

    await resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "report_dispute" as const, reason: "podejrzane zdjęcie" }, p1));
    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("disputed");
    expect(duelAfter?.disputeReportedBy).toBe(p1);

    await expect(
      resolveDuelAction.run(callableRequest({ duelId: duel.id, action: "report_dispute" as const }, p1))
    ).rejects.toThrow(/aktywny pojedynek/);
  });
});

describe("submitDuelDay -- full submit/approve/reject cycle and payout", () => {
  it("finishes a 1-day duel and pays the winner exactly once", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 1,
      player1Id: p1,
      player1Name: "P1",
      player2Id: p2,
      player2Name: "P2",
      xpPool: 300,
    });

    // Both submit their own day 1 (HONOR verification -- no proof required).
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p2));

    // p2 approves p1's day 1.
    let stepResult = await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "approve" as const, dayNumber: 1 }, p2));
    expect(stepResult.isDuelFinished).toBe(false);

    // p1 rejects p2's day 1 -- this is the deciding action: p1 ends up with
    // 1 approved day, p2 with 0, so p1 wins outright (no sudden death, since
    // p2 didn't also go perfect).
    stepResult = await submitDuelDay.run(
      callableRequest({ duelId: duel.id, action: "reject" as const, dayNumber: 1, rejectReason: "brak dowodu" }, p1)
    );
    expect(stepResult.isDuelFinished).toBe(true);
    expect(stepResult.winnerId).toBe(p1);

    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(300);
    const duelAfter = await getDuel(duel.id);
    expect(duelAfter?.status).toBe("completed");
    expect(duelAfter?.winnerId).toBe(p1);

    // The duel is no longer active -- no further submitDuelDay call may run
    // the payout logic again (audit B10: no separate payoutDone flag needed
    // because this check-then-write happens inside the same transaction).
    await expect(
      submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 2 }, p1))
    ).rejects.toThrow(/nie jest aktywny/);
    const p1Final = await getUser(p1);
    expect(toTotalXp(p1Final.level, p1Final.xp)).toBe(300); // unchanged by the rejected second call
  });

  // independent review, 2026-09-07: unlike approve/reject, "submit" had no
  // guard on the day's current status -- a player could re-submit one of
  // their OWN already-approved days, un-finalizing it and forcing another
  // review round.
  it("blocks re-submitting a day that's already been approved", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 3,
      player1Id: p1,
      player2Id: p2,
      xpPool: 300,
    });

    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "approve" as const, dayNumber: 1 }, p2));

    await expect(
      submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1))
    ).rejects.toThrow(/już rozstrzygnięty/);
  });

  it("independent audit round 8 -- allows resubmitting a rejected day (the button ActiveDuelScreen.tsx actually offers)", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 3,
      player1Id: p1,
      player2Id: p2,
      xpPool: 300,
    });

    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "reject" as const, dayNumber: 1, rejectReason: "Nieczytelne zdjęcie" }, p2));

    // The resubmit itself must succeed...
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1));

    const duelAfter = await getDuel(duel.id);
    const myLog = (duelAfter?.player1DailyLogs as any[])?.find((l) => l.dayNumber === 1);
    // ...and land back in review, with the stale rejection reason cleared.
    expect(myLog?.status).toBe("submitted_for_review");
    expect(myLog?.rejectReason).toBeUndefined();
  });

  it("still blocks re-submitting a day that was rejected and then re-rejected a second time from staying stuck forever -- approve after resubmit still works", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 3,
      player1Id: p1,
      player2Id: p2,
      xpPool: 300,
    });

    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "reject" as const, dayNumber: 1, rejectReason: "spróbuj ponownie" }, p2));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "approve" as const, dayNumber: 1 }, p2));

    const duelAfter = await getDuel(duel.id);
    const myLog = (duelAfter?.player1DailyLogs as any[])?.find((l) => l.dayNumber === 1);
    expect(myLog?.status).toBe("approved");
  });

  it("reject requires a reason", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 3,
      player1Id: p1,
      player2Id: p2,
      player2DailyLogs: [{ dayNumber: 1, status: "submitted_for_review" }],
    });
    await expect(
      submitDuelDay.run(callableRequest({ duelId: duel.id, action: "reject" as const, dayNumber: 1 }, p1))
    ).rejects.toThrow(/Podanie powodu odrzucenia/);
  });
});

describe("submitDuelDay -- proofUrl/proofText validation (audit finding #22)", () => {
  async function seedPhotoDuel(): Promise<{ p1: string; p2: string; duelId: string }> {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 1,
      player1Id: p1,
      player2Id: p2,
      verificationType: "PHOTO",
    });
    return { p1, p2, duelId: duel.id };
  }

  async function seedNoteDuel(): Promise<{ p1: string; p2: string; duelId: string }> {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 1,
      player1Id: p1,
      player2Id: p2,
      verificationType: "NOTE",
    });
    return { p1, p2, duelId: duel.id };
  }

  it("rejects a PHOTO submission whose proofUrl isn't an https:// URL", async () => {
    const { p1, duelId } = await seedPhotoDuel();
    await expect(
      submitDuelDay.run(
        callableRequest({ duelId, action: "submit" as const, dayNumber: 1, proofUrl: "javascript:alert(1)" }, p1)
      )
    ).rejects.toThrow(/nieprawidłowy format/i);
  });

  it("rejects a PHOTO submission whose proofUrl is absurdly long", async () => {
    const { p1, duelId } = await seedPhotoDuel();
    const hugeUrl = "https://firebasestorage.googleapis.com/" + "a".repeat(3000);
    await expect(
      submitDuelDay.run(callableRequest({ duelId, action: "submit" as const, dayNumber: 1, proofUrl: hugeUrl }, p1))
    ).rejects.toThrow(/nieprawidłowy format/i);
  });

  it("accepts a PHOTO submission with a plausible Storage download URL for the submitter's own uid", async () => {
    const { p1, duelId } = await seedPhotoDuel();
    const result = await submitDuelDay.run(
      callableRequest(
        { duelId, action: "submit" as const, dayNumber: 1, proofUrl: `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket.name)}/o/duel-proofs%2F${p1}%2Fp.jpg?alt=media` },
        p1
      )
    );
    expect(result.message).toMatch(/Wysłano dowód/);
  });

  // Security/perf audit (2026-09-18): isValidProofUrl now also anchors the
  // `{bucket}` path segment to this project's own storage bucket -- a URL
  // that otherwise looks exactly right (right hostname, right uid prefix)
  // but points at a DIFFERENT bucket must still be rejected.
  it("rejects a PHOTO submission whose proofUrl points at a different Storage bucket", async () => {
    const { p1, duelId } = await seedPhotoDuel();
    await expect(
      submitDuelDay.run(
        callableRequest(
          { duelId, action: "submit" as const, dayNumber: 1, proofUrl: `https://firebasestorage.googleapis.com/v0/b/some-other-project.appspot.com/o/duel-proofs%2F${p1}%2Fp.jpg?alt=media` },
          p1
        )
      )
    ).rejects.toThrow(/nieprawidłowy format/i);
  });

  // independent audit round 8: isValidProofUrl used to accept ANY https://
  // URL, so an arbitrary externally-hosted image (or another user's own real
  // duel-proofs upload) passed as "proof" just as well as a genuine upload
  // by the submitter themselves.
  it("rejects a PHOTO submission whose proofUrl isn't hosted on Firebase Storage at all", async () => {
    const { p1, duelId } = await seedPhotoDuel();
    await expect(
      submitDuelDay.run(
        callableRequest({ duelId, action: "submit" as const, dayNumber: 1, proofUrl: "https://evil.example.com/fake-proof.jpg" }, p1)
      )
    ).rejects.toThrow(/nieprawidłowy format/i);
  });

  it("rejects a PHOTO submission whose proofUrl points at a DIFFERENT user's duel-proofs prefix", async () => {
    const { p1, p2, duelId } = await seedPhotoDuel();
    await expect(
      submitDuelDay.run(
        callableRequest(
          { duelId, action: "submit" as const, dayNumber: 1, proofUrl: `https://firebasestorage.googleapis.com/v0/b/${encodeURIComponent(storageBucket.name)}/o/duel-proofs%2F${p2}%2Fp.jpg?alt=media` },
          p1
        )
      )
    ).rejects.toThrow(/nieprawidłowy format/i);
  });

  it("rejects a NOTE submission whose proofText exceeds the length cap", async () => {
    const { p1, duelId } = await seedNoteDuel();
    await expect(
      submitDuelDay.run(
        callableRequest({ duelId, action: "submit" as const, dayNumber: 1, proofText: "x".repeat(1001) }, p1)
      )
    ).rejects.toThrow(/Brak notatki/);
  });

  it("accepts a NOTE submission with proofText within the length cap", async () => {
    const { p1, duelId } = await seedNoteDuel();
    const result = await submitDuelDay.run(
      callableRequest({ duelId, action: "submit" as const, dayNumber: 1, proofText: "Zrobione 45 minut cardio." }, p1)
    );
    expect(result.message).toMatch(/Wysłano dowód/);
  });
});

describe("submitDuelDay -- claim_missed_opponent's 24h deadline gate", () => {
  it("blocks the claim before the opponent's 24h window has elapsed", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "SUDDEN_DEATH",
      currentDay: 2,
      durationDays: 1,
      player1Id: p1,
      player2Id: p2,
      startedAt: new Date().toISOString(), // window for day 2 closes long from now
    });
    await expect(
      submitDuelDay.run(callableRequest({ duelId: duel.id, action: "claim_missed_opponent" as const, dayNumber: 2 }, p1))
    ).rejects.toThrow(/24h/);
  });

  it("allows the claim once the window has elapsed and pays out the claimant", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "active",
      phase: "SUDDEN_DEATH",
      currentDay: 2,
      durationDays: 1,
      player1Id: p1,
      player1Name: "P1",
      player2Id: p2,
      player2Name: "P2",
      xpPool: 200,
      startedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
    });

    const result = await submitDuelDay.run(
      callableRequest({ duelId: duel.id, action: "claim_missed_opponent" as const, dayNumber: 2 }, p1)
    );
    expect(result.isDuelFinished).toBe(true);
    expect(result.winnerId).toBe(p1);

    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(200);
  });
});

describe("submitDuelDay -- claim_missed_self guard", () => {
  // independent review, 2026-09-07: unlike claim_missed_opponent, this had
  // no guard on the target day's current status at all -- it could rewrite
  // an already-approved day in the caller's OWN log back to "missed".
  it("blocks claiming a day in your own log that's already been approved", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({
      status: "active",
      phase: "SUDDEN_DEATH",
      currentDay: 1,
      durationDays: 1,
      player1Id: p1,
      player2Id: p2,
      player1DailyLogs: [{ dayNumber: 1, status: "approved" }],
    });
    await expect(
      submitDuelDay.run(callableRequest({ duelId: duel.id, action: "claim_missed_self" as const, dayNumber: 1 }, p1))
    ).rejects.toThrow(/już rozstrzygnięty/);
  });
});

describe("adminResolveDuel", () => {
  const ADMIN_EMAIL = "k.kruszniewski23@gmail.com"; // matches admin.ts's ADMIN_EMAILS allowlist

  it("rejects a non-admin caller", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({ status: "disputed", player1Id: p1, player2Id: p2 });
    await expect(
      adminResolveDuel.run(callableRequest({ duelId: duel.id, action: "resolve_winner" as const, winnerId: p1 }, p1))
    ).rejects.toThrow(/uprawnień administratora/);
  });

  it("resolve_winner pays the declared winner and blocks a second resolution", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({ status: "disputed", player1Id: p1, player1Name: "P1", player2Id: p2, xpPool: 400 });

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "resolve_winner" as const, winnerId: p1 }, "admin-uid", ADMIN_EMAIL)
    );
    const p1After = await getUser(p1);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(400);
    expect((await getDuel(duel.id))?.status).toBe("completed");

    await expect(
      adminResolveDuel.run(
        callableRequest({ duelId: duel.id, action: "resolve_winner" as const, winnerId: p1 }, "admin-uid", ADMIN_EMAIL)
      )
    ).rejects.toThrow(/już zakończony/);
  });

  it("resolve_winner also refunds an unmatched raise to the raiser when they aren't the declared winner", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "pending_ultimatum",
      player1Id: p1,
      player1Name: "P1",
      player2Id: p2,
      player2Name: "P2",
      xpPool: 400,
      lastActionBy: p1,
      proposedAddedXp: 100,
    });

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "resolve_winner" as const, winnerId: p2 }, "admin-uid", ADMIN_EMAIL)
    );
    const p1After = await getUser(p1); // the raiser, not the declared winner
    const p2After = await getUser(p2);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(100); // unmatched raise refunded
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(400); // pool only
  });

  it("resolve_winner rejects a winnerId that isn't one of the two participants", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const outsider = await seedUser();
    const duel = await seedDuel({ status: "disputed", player1Id: p1, player2Id: p2 });
    await expect(
      adminResolveDuel.run(
        callableRequest({ duelId: duel.id, action: "resolve_winner" as const, winnerId: outsider }, "admin-uid", ADMIN_EMAIL)
      )
    ).rejects.toThrow(/jednym z uczestników/);
  });

  it("cancel_with_refund returns both stakes to their owners", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "disputed",
      player1Id: p1,
      player2Id: p2,
      player1XpBet: 120,
      player2XpBet: 90,
    });

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "cancel_with_refund" as const }, "admin-uid", ADMIN_EMAIL)
    );

    const p1After = await getUser(p1);
    const p2After = await getUser(p2);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(120);
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(90);
    expect((await getDuel(duel.id))?.winnerId).toBe("cancelled");
  });

  it("cancel_with_refund also refunds an unmatched raise on top of the matched bets", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "pending_ultimatum",
      player1Id: p1,
      player2Id: p2,
      player1XpBet: 120,
      player2XpBet: 90,
      lastActionBy: p2,
      proposedAddedXp: 30,
    });

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "cancel_with_refund" as const }, "admin-uid", ADMIN_EMAIL)
    );

    const p1After = await getUser(p1);
    const p2After = await getUser(p2);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(120); // matched bet only
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(120); // matched bet (90) + their unmatched raise (30)
  });

  it("cancel_with_refund rejects a still-pending (never accepted) duel -- audit finding #16", async () => {
    // createDuel sets player2XpBet to the full stake at creation time even
    // though player 2 hasn't paid anything yet (only accept_invite debits
    // it) -- refunding both here would hand player 2 XP they never spent.
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "pending",
      player1Id: p1,
      player2Id: p2,
      player1XpBet: 200,
      player2XpBet: 200,
    });

    await expect(
      adminResolveDuel.run(
        callableRequest({ duelId: duel.id, action: "cancel_with_refund" as const }, "admin-uid", ADMIN_EMAIL)
      )
    ).rejects.toThrow(/aktywnych lub spornych/);

    const p1After = await getUser(p1);
    const p2After = await getUser(p2);
    expect(toTotalXp(p1After.level, p1After.xp)).toBe(0);
    expect(toTotalXp(p2After.level, p2After.xp)).toBe(0); // no windfall
    expect((await getDuel(duel.id))?.status).toBe("pending"); // untouched
  });

  it("restore_to_active reopens a resolved duel without re-crediting XP, and refuses an already-active one", async () => {
    const p1 = await seedUser();
    const p2 = await seedUser();
    const duel = await seedDuel({ status: "disputed", player1Id: p1, player2Id: p2 });

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "restore_to_active" as const }, "admin-uid", ADMIN_EMAIL)
    );
    expect((await getDuel(duel.id))?.status).toBe("active");

    await expect(
      adminResolveDuel.run(
        callableRequest({ duelId: duel.id, action: "restore_to_active" as const }, "admin-uid", ADMIN_EMAIL)
      )
    ).rejects.toThrow(/już aktywny/);
  });

  it("security/perf audit (2026-09-18) -- restoring a duel that already paid out via resolve_winner zeroes the pool, so a second resolution can't double-pay", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({ status: "disputed", player1Id: p1, player1Name: "P1", player2Id: p2, player2Name: "P2", xpPool: 300 });

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "resolve_winner" as const, winnerId: p1 }, "admin-uid", ADMIN_EMAIL)
    );
    const p1AfterFirstPayout = (await getUser(p1))!;
    expect(toTotalXp(p1AfterFirstPayout.level, p1AfterFirstPayout.xp)).toBe(300);

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "restore_to_active" as const }, "admin-uid", ADMIN_EMAIL)
    );
    const restored = await getDuel(duel.id);
    expect(restored?.status).toBe("active");
    expect(restored?.xpPool).toBe(0);

    // A second resolution on the "restored" duel must not pay out again --
    // before this fix, this would have credited p1 another 300 XP from a
    // pool that was already paid out once.
    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "resolve_winner" as const, winnerId: p1 }, "admin-uid", ADMIN_EMAIL)
    );
    const p1AfterSecondAttempt = (await getUser(p1))!;
    expect(toTotalXp(p1AfterSecondAttempt.level, p1AfterSecondAttempt.xp)).toBe(300); // unchanged
  });

  it("independent review, 6th audit round -- restore_to_active resets phase off COMPLETED, so a naturally-finished duel isn't a permanent zombie", async () => {
    const p1 = await seedUser({ level: 1, xp: 0 });
    const p2 = await seedUser({ level: 1, xp: 0 });
    const duel = await seedDuel({
      status: "active",
      phase: "ONGOING",
      currentDay: 1,
      durationDays: 1,
      player1Id: p1,
      player1Name: "P1",
      player2Id: p2,
      player2Name: "P2",
      xpPool: 300,
    });

    // Drive it to a genuine natural completion (status:"completed" AND
    // phase:"COMPLETED"), same as the submitDuelDay describe block above.
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p1));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "submit" as const, dayNumber: 1 }, p2));
    await submitDuelDay.run(callableRequest({ duelId: duel.id, action: "approve" as const, dayNumber: 1 }, p2));
    await submitDuelDay.run(
      callableRequest({ duelId: duel.id, action: "reject" as const, dayNumber: 1, rejectReason: "brak dowodu" }, p1)
    );
    const naturallyCompleted = await getDuel(duel.id);
    expect(naturallyCompleted?.status).toBe("completed");
    expect(naturallyCompleted?.phase).toBe("COMPLETED");

    await adminResolveDuel.run(
      callableRequest({ duelId: duel.id, action: "restore_to_active" as const }, "admin-uid", ADMIN_EMAIL)
    );
    const restored = await getDuel(duel.id);
    expect(restored?.status).toBe("active");
    // Before the fix: phase stayed "COMPLETED" forever, so every future
    // submitDuelDay call on this duel would immediately throw "Ten
    // pojedynek już się zakończył." -- a permanently unplayable duel.
    expect(restored?.phase).not.toBe("COMPLETED");
  });
});

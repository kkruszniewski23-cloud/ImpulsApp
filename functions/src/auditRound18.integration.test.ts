import { describe, it, expect, beforeAll } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { awardBadgeUnlocks } from "./awardBadgeUnlocks";
import { awardReactionXp } from "./awardReactionXp";
import { resolveDuelsForUnavailableUser } from "./duelResolution";
import { processWeeklyLeagues } from "./leagues";
import { shouldSendStreakReminder } from "./streakReminders";
import { toTotalXp, getWeekKey } from "./domain/xp";
import { db } from "./admin";

// Audit round 18 regressions.

beforeAll(() => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) {
    throw new Error("FIRESTORE_EMULATOR_HOST is not set -- run via `npm run test:functions` from the repo root.");
  }
});

function callableRequest<T>(data: T, uid: string, token: Record<string, unknown> = {}): CallableRequest<T> {
  return { data, auth: { uid, token: token as any, rawToken: "" }, rawRequest: {} as any, acceptsStreaming: false } as CallableRequest<T>;
}

const freshId = (label: string) => `r18-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const user = async (id: string) => (await db.collection("users").doc(id).get()).data()!;

describe("R18-4: awardBadgeUnlocks stores only sanitized catalog badges", () => {
  it("drops extra fields, caps strings, forces catalog xpBonus and ignores prototype ids", async () => {
    const uid = freshId("badge");
    await db.collection("users").doc(uid).set({ name: "B", level: 1, xp: 0, streak: 3 });
    const result = (await awardBadgeUnlocks.run(
      callableRequest(
        {
          badges: [
            {
              id: "b_odkrywca", title: "T".repeat(10_000), description: "D".repeat(10_000), tier: "Mythic",
              icon: "I".repeat(1_000), xpBonus: 999_999, unlockedAt: "2020-01-01T00:00:00.000Z", junk: "x".repeat(50_000),
            },
            { id: "toString", title: "evil", unlockedAt: "2020-01-01T00:00:00.000Z" },
            { id: "constructor", title: "evil" },
          ],
        },
        uid
      )
    )) as { extraXpEarned: number };
    expect(result.extraXpEarned).toBe(50);

    const badges = (await user(uid)).badges as Array<Record<string, unknown>>;
    expect(badges.map((b) => b.id)).toEqual(["b_odkrywca"]);
    const [b] = badges;
    expect(Object.keys(b).sort()).toEqual(["description", "icon", "id", "tier", "title", "unlockedAt", "xpBonus"]);
    expect((b.title as string).length).toBeLessThanOrEqual(60);
    expect((b.description as string).length).toBeLessThanOrEqual(200);
    expect((b.icon as string).length).toBeLessThanOrEqual(40);
    expect(b.tier).toBe("Bronze");
    expect(b.xpBonus).toBe(50);
    expect(b.unlockedAt).not.toBe("2020-01-01T00:00:00.000Z");
  });

  it("normalizes oversized badge entries stored before the fix", async () => {
    const uid = freshId("badge-legacy");
    await db.collection("users").doc(uid).set({
      name: "B", level: 1, xp: 0, streak: 0,
      badges: [
        { id: "b_odkrywca", title: "x".repeat(5_000), tier: "Bronze", icon: "a", description: "d", unlockedAt: "2026-01-01T00:00:00.000Z", junk: "y" },
        { id: "not_a_badge", title: "fake" },
      ],
      xpAwardedBadgeIds: ["b_odkrywca"],
    });
    await awardBadgeUnlocks.run(callableRequest({ badges: [] }, uid));
    const badges = (await user(uid)).badges as Array<Record<string, unknown>>;
    expect(badges).toHaveLength(1);
    expect((badges[0].title as string).length).toBeLessThanOrEqual(60);
    expect(badges[0].unlockedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(badges[0].junk).toBeUndefined();
  });
});

describe("R18-5: awardReactionXp rejects inherited reaction-type keys", () => {
  for (const reactionType of ["toString", "constructor", "__proto__"]) {
    it(`"${reactionType}" is invalid-argument, not an internal error`, async () => {
      const uid = freshId("react");
      await db.collection("users").doc(uid).set({ name: "R", level: 1, xp: 0 });
      await expect(
        awardReactionXp.run(callableRequest({ postId: "any-post", reactionType } as any, uid, { email_verified: true }))
      ).rejects.toMatchObject({ code: "invalid-argument" });
    });
  }
});

describe("R18-3: stake refunds after a ban/deletion don't count as ranking XP", () => {
  it("refunds the survivor's stake to xp/level only", async () => {
    const survivor = freshId("survivor");
    const banned = freshId("banned");
    const week = getWeekKey();
    await db.collection("users").doc(survivor).set({ name: "S", level: 1, xp: 0, weeklyXp: 10, lastXpUpdateWeek: week, monthlyXp: 10 });
    await db.collection("users").doc(banned).set({ name: "X", level: 1, xp: 0 });
    await db.collection("duels").doc().set({
      player1Id: banned, player2Id: survivor, status: "active", player1XpBet: 100, player2XpBet: 100, xpPool: 200,
    });
    await resolveDuelsForUnavailableUser(banned, "banned");
    const s = await user(survivor);
    expect(toTotalXp(s.level, s.xp)).toBe(100);
    expect(s.weeklyXp).toBe(10);
    expect(s.monthlyXp).toBe(10);
  });
});

describe("R18-6: banned accounts are left out of the weekly league run", () => {
  it("neither ranks nor notifies a banned user", async () => {
    const weekKey = getWeekKey();
    await db.collection("league_runs").doc(weekKey).delete();
    const banned = freshId("league-banned");
    const active = freshId("league-active");
    const base = { leagueGroupId: "bronze_group_1", leagueTier: "BRONZE", lastXpUpdateWeek: weekKey };
    await db.collection("users").doc(banned).set({ ...base, name: "Banned", weeklyXp: 99_999, isBanned: true });
    await db.collection("users").doc(active).set({ ...base, name: "Active", weeklyXp: 50 });

    await processWeeklyLeagues.run({} as any);

    const b = await user(banned);
    expect(b.weeklyXp).toBe(99_999);
    expect(b.lastLeagueResetAt).toBeUndefined();
    const bannedNotifs = await db.collection("notifications").where("recipientId", "==", banned).get();
    expect(bannedNotifs.empty).toBe(true);
    expect((await user(active)).lastLeagueResetAt).toBeDefined();
    // Leave this week's lock free for leagues.integration.test.ts.
    await db.collection("league_runs").doc(weekKey).delete();
  });
});

describe("R18-2: streak reminders target an unfinished, still-alive streak", () => {
  // 2026-09-27 18:00 Warsaw (UTC+2).
  const now = new Date("2026-09-27T16:00:00.000Z");
  const yesterday = "2026-09-26T10:00:00.000Z";

  it("reminds when yesterday was completed and today isn't yet, regardless of app opens", () => {
    expect(shouldSendStreakReminder({ lastCompletedAt: yesterday, last_app_open_date: "2026-09-27" }, 5, now)).toBe(true);
  });

  it("does not remind once today's task is done", () => {
    expect(shouldSendStreakReminder({ lastCompletedAt: "2026-09-27T06:00:00.000Z" }, 5, now)).toBe(false);
  });

  it("does not remind about a streak that already broke", () => {
    expect(shouldSendStreakReminder({ lastCompletedAt: "2026-09-20T10:00:00.000Z" }, 5, now)).toBe(false);
  });

  it("reminds when the missed day is covered by a rest day", () => {
    expect(
      shouldSendStreakReminder({ lastCompletedAt: "2026-09-25T10:00:00.000Z", restDayDates: ["2026-09-26"] }, 5, now)
    ).toBe(true);
  });

  it("does not remind on a rest day", () => {
    expect(shouldSendStreakReminder({ lastCompletedAt: yesterday, restDayDates: ["2026-09-27"] }, 5, now)).toBe(false);
  });

  it("does not remind without a streak or completion", () => {
    expect(shouldSendStreakReminder({ lastCompletedAt: yesterday }, 0, now)).toBe(false);
    expect(shouldSendStreakReminder({}, 5, now)).toBe(false);
  });
});

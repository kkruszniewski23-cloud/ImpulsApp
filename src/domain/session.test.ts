import { describe, it, expect } from "vitest";
import { buildSessionFromUserData } from "./session";
import { Badge } from "../types";

const DEFAULT_BADGES: Badge[] = [{ id: "b1", title: "B1", description: "", tier: "Bronze", icon: "Zap" }];

const baseArgs = {
  userData: {},
  piiData: {},
  name: "Tester",
  nickname: "tester",
  email: "t@example.com",
  avatarUrl: "",
  createdAtFallback: "2026-01-01T00:00:00.000Z",
  monthlyXp: 0,
  lastXpUpdateMonth: "2026-01",
  weeklyXp: 0,
  lastXpUpdateWeek: "2026-W01",
  defaultBadges: DEFAULT_BADGES
};

describe("buildSessionFromUserData", () => {
  it("defaults every stats field for a brand-new account with an empty userData doc", () => {
    const { stats } = buildSessionFromUserData(baseArgs);
    expect(stats).toMatchObject({
      level: 1,
      xp: 0,
      streak: 0,
      completedCount: 0,
      leagueTier: "BRONZE",
      leagueGroupId: "bronze_group_1",
      bodyXp: 0,
      mindXp: 0,
      workXp: 0,
      bodyLevel: 1,
      mindLevel: 1,
      workLevel: 1
    });
    expect(stats.badges).toBe(DEFAULT_BADGES);
  });

  it("carries through real stored attribute XP/level and league fields (audit H4)", () => {
    const { stats, loggedUser } = buildSessionFromUserData({
      ...baseArgs,
      userData: {
        bodyXp: 50, mindXp: 120, workXp: 10,
        bodyLevel: 2, mindLevel: 3, workLevel: 1,
        leagueTier: "GOLD", leagueGroupId: "gold_group_1"
      }
    });
    expect(stats.bodyXp).toBe(50);
    expect(stats.mindLevel).toBe(3);
    expect(stats.leagueTier).toBe("GOLD");
    expect(loggedUser.leagueTier).toBe("GOLD");
    expect(loggedUser.leagueGroupId).toBe("gold_group_1");
  });

  it("uses the caller-resolved identity fields verbatim, not derived from userData", () => {
    const { loggedUser } = buildSessionFromUserData({
      ...baseArgs,
      name: "Apple User",
      nickname: "appleuser",
      email: "apple@example.com",
      avatarUrl: "https://example.com/pic.png"
    });
    expect(loggedUser.name).toBe("Apple User");
    expect(loggedUser.email).toBe("apple@example.com");
    expect(loggedUser.avatarUrl).toBe("https://example.com/pic.png");
  });

  it("falls back to createdAtFallback only when userData has no created_at", () => {
    const withStored = buildSessionFromUserData({ ...baseArgs, userData: { created_at: "2020-05-01" } });
    expect(withStored.loggedUser.created_at).toBe("2020-05-01");

    const withoutStored = buildSessionFromUserData(baseArgs);
    expect(withoutStored.loggedUser.created_at).toBe("2026-01-01T00:00:00.000Z");
  });

  it("pulls monthly/weekly XP from the caller-supplied (possibly rollover-adjusted) values, not userData directly", () => {
    const { stats } = buildSessionFromUserData({
      ...baseArgs,
      userData: { monthlyXp: 999, weeklyXp: 999 },
      monthlyXp: 0,
      weeklyXp: 0
    });
    expect(stats.monthlyXp).toBe(0);
    expect(stats.weeklyXp).toBe(0);
  });
});

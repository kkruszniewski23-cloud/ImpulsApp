import { describe, it, expect } from "vitest";
import { checkBadgeUnlocks, BadgeCheckInput } from "./badges";
import { Badge, Challenge } from "../types";

const b = (overrides: Partial<Badge>): Badge => ({
  id: "x",
  title: "X",
  description: "",
  tier: "Bronze",
  icon: "Zap",
  xpBonus: 50,
  ...overrides,
});

const completedChallenge = (overrides: Partial<Challenge> = {}): Challenge => ({
  id: "ch1",
  title: "X",
  description: "",
  quote: "",
  quoteAuthor: "",
  xp: 10,
  category: "test",
  imageTheme: "",
  difficulty: "easy",
  completed: true,
  ...overrides,
});

const baseInput: BadgeCheckInput = {
  currentBadges: [],
  defaultBadges: [],
  stats: { streak: 0, completedCount: 0, level: 1, xp: 0 },
  history: [],
  feedPosts: [],
  currentUserId: "u1",
  userCreatedAt: null,
  userName: "Tester",
};

describe("checkBadgeUnlocks", () => {
  it("unlocks a streak-threshold badge and awards its xpBonus", () => {
    const badge = b({ id: "b_odkrywca", xpBonus: 50 });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      stats: { ...baseInput.stats, streak: 3 },
    });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
    expect(result.extraXpEarned).toBe(50);
    expect(result.newlyUnlockedTitles).toHaveLength(1);
  });

  it("does not re-unlock or re-award an already-unlocked badge", () => {
    const badge = b({ id: "b_odkrywca", unlockedAt: "2026-01-01T00:00:00.000Z" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      stats: { ...baseInput.stats, streak: 999 },
    });
    expect(result.finalBadges[0].unlockedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(result.extraXpEarned).toBe(0);
    expect(result.newlyUnlockedTitles).toHaveLength(0);
  });

  it("leaves the condition unmet when the threshold isn't reached", () => {
    const badge = b({ id: "g_lowca_wyzwan" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      stats: { ...baseInput.stats, completedCount: 49 },
    });
    expect(result.finalBadges[0].unlockedAt).toBeUndefined();
  });

  it("counts comments authored by the user toward b_pierwsze_slowo", () => {
    const badge = b({ id: "b_pierwsze_slowo" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      feedPosts: [
        {
          id: "p1",
          authorName: "Someone",
          authorLevel: 1,
          content: "",
          likes: 0,
          commentsCount: 1,
          comments: [{ id: "c1", authorName: "Tester", text: "nice", createdAt: "2026-01-01" } as any],
          timeString: "",
          visibility: "public",
        } as any,
      ],
    });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
  });

  it("counts reactions the user gave (by uid) toward g_hojny_darczynca", () => {
    const badge = b({ id: "g_hojny_darczynca" });
    const feedPosts = Array.from({ length: 100 }, (_, i) => ({
      id: `p${i}`,
      authorId: "someone-else",
      authorName: "Someone",
      authorLevel: 1,
      content: "",
      likes: 0,
      commentsCount: 0,
      comments: [],
      timeString: "",
      visibility: "public",
      reactions: { like: [baseInput.currentUserId] },
    } as any));
    const result = checkBadgeUnlocks({ ...baseInput, currentBadges: [badge], defaultBadges: [badge], feedPosts });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
  });

  it("appends a default badge missing from a legacy account's badge list", () => {
    const owned = b({ id: "a" });
    const missing = b({ id: "b" });
    const result = checkBadgeUnlocks({ ...baseInput, currentBadges: [owned], defaultBadges: [owned, missing] });
    expect(result.finalBadges.map((x) => x.id)).toEqual(["a", "b"]);
    expect(result.badgeSetChanged).toBe(true);
  });

  it("reports no change when the badge set already matches", () => {
    const owned = b({ id: "a" });
    const result = checkBadgeUnlocks({ ...baseInput, currentBadges: [owned], defaultBadges: [owned] });
    expect(result.badgeSetChanged).toBe(false);
  });
});

describe("checkBadgeUnlocks -- day/hour badges use Europe/Warsaw, not the device's own time zone (independent review, 2026-09-07)", () => {
  it("b_srodek_tygodnia unlocks for a completion that's genuinely Wednesday in Warsaw, even though it's still Tuesday in UTC", () => {
    // 2026-01-06T23:30:00Z is Tuesday 23:30 UTC -- but Warsaw (UTC+1 in
    // January, no DST) reads this as Wednesday 00:30. A device-local
    // getDay() (in a UTC-ish environment) would see Tuesday and never
    // unlock this badge for a completion that, in Warsaw's own calendar,
    // genuinely happened on a Wednesday.
    const badge = b({ id: "b_srodek_tygodnia" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      history: [completedChallenge({ completedAt: "2026-01-06T23:30:00.000Z" })],
    });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
  });

  it("b_srodek_tygodnia does NOT unlock for a completion that's Tuesday in Warsaw", () => {
    // 2026-01-06T20:00:00Z -> Warsaw 21:00 -- still Tuesday.
    const badge = b({ id: "b_srodek_tygodnia" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      history: [completedChallenge({ completedAt: "2026-01-06T20:00:00.000Z" })],
    });
    expect(result.finalBadges[0].unlockedAt).toBeFalsy();
  });

  it("b_punktualny unlocks at Warsaw noon even when the UTC hour is 11", () => {
    // 2026-01-07T11:00:00Z -> Warsaw 12:00 (UTC+1 in January).
    const badge = b({ id: "b_punktualny" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      history: [completedChallenge({ completedAt: "2026-01-07T11:00:00.000Z" })],
    });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
  });

  it("s_przed_switem unlocks just after Warsaw midnight even though the UTC hour is still 23 (the previous day)", () => {
    // 2026-01-06T23:15:00Z -> Warsaw 00:15 the next day, well before dawn.
    const badge = b({ id: "s_przed_switem" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      history: [completedChallenge({ completedAt: "2026-01-06T23:15:00.000Z" })],
    });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
  });

  it("b_szybki_start does NOT credit two completions as 'same day' just because they share a UTC calendar date but land on different Warsaw days", () => {
    // Account created 2026-01-06T22:00:00Z (Warsaw Jan 6, 23:00 -- still
    // Jan 6). First completion at 2026-01-06T23:30:00Z (Warsaw Jan 7,
    // 00:30) -- same UTC calendar date (Jan 6) as the account creation,
    // but a DIFFERENT Warsaw calendar day. A UTC/device-local
    // toDateString() comparison would wrongly call these "the same day".
    const badge = b({ id: "b_szybki_start" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      userCreatedAt: "2026-01-06T22:00:00.000Z",
      history: [completedChallenge({ completedAt: "2026-01-06T23:30:00.000Z" })],
    });
    expect(result.finalBadges[0].unlockedAt).toBeFalsy();
  });

  it("g_nocny_cien counts a completion as late-night using Warsaw hour, not device-local (independent review, 2026-09-07)", () => {
    // 2026-01-06T21:30:00Z -> Warsaw 22:30 (UTC+1 in January) -- late night
    // in Warsaw, but the raw UTC hour (21) would NOT count under the badge's
    // 22:00-02:00 window if read device-local on a UTC-ish machine.
    const badge = b({ id: "g_nocny_cien" });
    const history = Array.from({ length: 10 }, (_, i) =>
      completedChallenge({ id: `ch${i}`, completedAt: "2026-01-06T21:30:00.000Z" })
    );
    const result = checkBadgeUnlocks({ ...baseInput, currentBadges: [badge], defaultBadges: [badge], history });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
  });

  it("b_szybki_start DOES unlock when account creation and completion genuinely fall on the same Warsaw day", () => {
    const badge = b({ id: "b_szybki_start" });
    const result = checkBadgeUnlocks({
      ...baseInput,
      currentBadges: [badge],
      defaultBadges: [badge],
      userCreatedAt: "2026-01-07T08:00:00.000Z",
      history: [completedChallenge({ completedAt: "2026-01-07T18:00:00.000Z" })],
    });
    expect(result.finalBadges[0].unlockedAt).toBeTruthy();
  });
});

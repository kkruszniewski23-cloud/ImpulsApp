import { describe, it, expect } from "vitest";
import {
  XP_PER_LEVEL,
  calculateLevelData,
  mapCategoryToAttribute,
  applyMainXp,
  applyAttributeXp,
  toTotalXp,
  getWeekKey,
  getWarsawDayKey,
  getWarsawMonthKey,
  warsawDayDiff,
  applyPeriodRollover,
  applyXpDelta,
  computeStreak,
  isGoldenDayForUser,
} from "./xp";

describe("calculateLevelData", () => {
  it("starts at level 1 with 0 xp", () => {
    expect(calculateLevelData(0)).toMatchObject({ currentLevel: 1, xpInCurrentLevel: 0 });
  });

  it("reaches level 2 at exactly 200 xp", () => {
    expect(calculateLevelData(200).currentLevel).toBe(2);
    expect(calculateLevelData(199).currentLevel).toBe(1);
  });

  it("wraps xpInCurrentLevel across multiple levels", () => {
    const data = calculateLevelData(450);
    expect(data.currentLevel).toBe(3);
    expect(data.xpInCurrentLevel).toBe(50);
  });

  it("clamps negative input to 0", () => {
    expect(calculateLevelData(-500)).toMatchObject({ currentLevel: 1, xpInCurrentLevel: 0 });
  });
});

describe("mapCategoryToAttribute", () => {
  it.each([
    ["Fitness", "Ciało"],
    ["Zdrowie", "Ciało"],
    ["Biznes", "Praca"],
    ["Produktywność", "Praca"],
    ["Mindfulness", "Umysł"],
    ["", "Umysł"],
  ] as const)("%s -> %s", (category, expected) => {
    expect(mapCategoryToAttribute(category)).toBe(expected);
  });
});

describe("applyMainXp (remainder-based main level)", () => {
  it("accumulates without leveling up below the threshold", () => {
    expect(applyMainXp(50, 3, 100)).toEqual({ xp: 150, level: 3, leveledUp: false });
  });

  it("rolls over a single level", () => {
    expect(applyMainXp(150, 3, 100)).toEqual({ xp: 50, level: 4, leveledUp: true });
  });

  it("rolls over multiple levels at once", () => {
    expect(applyMainXp(0, 1, 550)).toEqual({ xp: 150, level: 3, leveledUp: true });
  });

  it("rolls a level down on a negative amount (duel stake)", () => {
    expect(applyMainXp(20, 3, -50)).toEqual({ xp: 170, level: 2, leveledUp: false });
  });

  it("floors at level 1 / xp 0, never goes negative", () => {
    expect(applyMainXp(20, 1, -500)).toEqual({ xp: 0, level: 1, leveledUp: false });
  });
});

describe("applyAttributeXp (cumulative attribute level)", () => {
  it("reports a level-up when crossing a 200 xp boundary", () => {
    const result = applyAttributeXp(150, 100);
    expect(result.totalXp).toBe(250);
    expect(result.level).toBe(2);
    expect(result.leveledUp).toBe(true);
  });

  it("does not report a level-up when staying within the same level", () => {
    const result = applyAttributeXp(150, 30);
    expect(result.leveledUp).toBe(false);
  });

  it("never goes below 0 total xp", () => {
    expect(applyAttributeXp(10, -100).totalXp).toBe(0);
  });
});

describe("toTotalXp", () => {
  it("matches the client's (level-1)*200+xp formula", () => {
    expect(toTotalXp(3, 50)).toBe(2 * XP_PER_LEVEL + 50);
  });

  it("treats a missing/zero level as level 1", () => {
    expect(toTotalXp(0, 50)).toBe(50);
  });
});

describe("getWeekKey (audit G1)", () => {
  it("returns the same Monday for every day in the same ISO week", () => {
    // Mon 2026-08-24 .. Sun 2026-08-30, all at local noon.
    const monday = getWeekKey(new Date(2026, 7, 24, 12, 0, 0));
    const wednesday = getWeekKey(new Date(2026, 7, 26, 12, 0, 0));
    const sunday = getWeekKey(new Date(2026, 7, 30, 12, 0, 0));
    expect(wednesday).toBe(monday);
    expect(sunday).toBe(monday);
  });

  // The old version read date.getDay()/getDate() straight off the Date
  // object -- the *server's own UTC clock* here, since this runs inside a
  // Cloud Function. Right after Warsaw midnight on a Monday, UTC is still
  // Sunday evening, so the key would flip a Monday's worth of XP into the
  // previous week for several hours, every single week.
  it("flips to the new week at Warsaw midnight, not UTC midnight (winter, UTC+1)", () => {
    // Mon 2026-01-05 00:30 Warsaw = 2026-01-04 23:30 UTC (still Sunday in UTC).
    expect(getWeekKey(new Date("2026-01-04T23:30:00Z"))).toBe("2026-01-05");
    // Sun 2026-01-04 23:30 Warsaw = 2026-01-04 22:30 UTC -- correctly still the prior week.
    expect(getWeekKey(new Date("2026-01-04T22:30:00Z"))).toBe("2025-12-29");
  });

  it("flips to the new week at Warsaw midnight, not UTC midnight (summer DST, UTC+2)", () => {
    // Mon 2026-07-06 00:30 Warsaw = 2026-07-05 22:30 UTC (still Sunday in UTC).
    expect(getWeekKey(new Date("2026-07-05T22:30:00Z"))).toBe("2026-07-06");
  });

  it("is correct on the Monday right after a DST transition weekend", () => {
    // Spring-forward: 2026-03-29 Sun, clocks move 02:00 -> 03:00 Warsaw.
    // Mon 2026-03-30 00:30 Warsaw (already UTC+2) = 2026-03-29T22:30:00Z.
    expect(getWeekKey(new Date("2026-03-29T22:30:00Z"))).toBe("2026-03-30");
    // Fall-back: 2026-10-25 Sun, clocks move 03:00 -> 02:00 Warsaw.
    // Mon 2026-10-26 00:30 Warsaw (now UTC+1) = 2026-10-25T23:30:00Z.
    expect(getWeekKey(new Date("2026-10-25T23:30:00Z"))).toBe("2026-10-26");
  });
});

describe("getWarsawDayKey / getWarsawMonthKey (audit G4/G5)", () => {
  it("reflects Warsaw local date even late in the UTC evening", () => {
    // 23:30 UTC on 2026-06-30 is already 2026-07-01 01:30 in Warsaw (CEST, UTC+2)
    const key = getWarsawDayKey(new Date("2026-06-30T23:30:00Z"));
    expect(key).toBe("2026-07-01");
  });

  it("uses the correct winter offset (UTC+1), unlike the old hardcoded +2 fallback", () => {
    // 22:30 UTC on 2026-01-15 is 23:30 in Warsaw during winter (CET, UTC+1) -- still the same day.
    // The old `utcTime + 2h` fallback would have wrongly rolled this to 00:30 the next day.
    const key = getWarsawDayKey(new Date("2026-01-15T22:30:00Z"));
    expect(key).toBe("2026-01-15");
  });

  it("month key is the first 7 characters of the day key", () => {
    const d = new Date("2026-03-15T12:00:00Z");
    expect(getWarsawMonthKey(d)).toBe(getWarsawDayKey(d).substring(0, 7));
  });
});

describe("isGoldenDayForUser (audit B14)", () => {
  it("is deterministic: same uid + day always gives the same answer", () => {
    const first = isGoldenDayForUser("user-abc", "2026-06-01");
    for (let i = 0; i < 20; i++) {
      expect(isGoldenDayForUser("user-abc", "2026-06-01")).toBe(first);
    }
  });

  it("different users can get different answers on the same day", () => {
    const results = new Set<boolean>();
    for (let i = 0; i < 200; i++) {
      results.add(isGoldenDayForUser(`user-${i}`, "2026-06-01"));
    }
    // With ~10% odds across 200 users, both true and false should show up --
    // guards against an accidental always-true/always-false implementation.
    expect(results.size).toBe(2);
  });

  it("the same user can get different answers on different days", () => {
    const results = new Set<boolean>();
    const base = new Date("2026-01-01T12:00:00Z");
    for (let i = 0; i < 400; i++) {
      const d = new Date(base);
      d.setDate(d.getDate() + i);
      results.add(isGoldenDayForUser("user-fixed", getWarsawDayKey(d)));
    }
    expect(results.size).toBe(2);
  });

  it("roughly matches the intended 10% odds over a large sample", () => {
    let goldenCount = 0;
    const sampleSize = 5000;
    for (let i = 0; i < sampleSize; i++) {
      if (isGoldenDayForUser(`user-${i}`, "2026-06-01")) goldenCount++;
    }
    const ratio = goldenCount / sampleSize;
    expect(ratio).toBeGreaterThan(0.07);
    expect(ratio).toBeLessThan(0.13);
  });
});

describe("warsawDayDiff", () => {
  it("returns -1 for a missing timestamp", () => {
    expect(warsawDayDiff(null)).toBe(-1);
  });

  it("returns 0 for the same Warsaw day", () => {
    const now = new Date("2026-05-10T10:00:00Z");
    expect(warsawDayDiff("2026-05-10T08:00:00Z", now)).toBe(0);
  });

  it("returns 1 for the previous Warsaw day", () => {
    const now = new Date("2026-05-10T10:00:00Z");
    expect(warsawDayDiff("2026-05-09T10:00:00Z", now)).toBe(1);
  });

  it("returns -1 for an unparseable value", () => {
    expect(warsawDayDiff("not-a-date")).toBe(-1);
  });
});

describe("applyPeriodRollover", () => {
  it("accumulates within the same period", () => {
    expect(applyPeriodRollover(40, "2026-08", "2026-08", 10)).toEqual({ value: 50, key: "2026-08" });
  });

  it("resets when the period key changes", () => {
    expect(applyPeriodRollover(40, "2026-07", "2026-08", 10)).toEqual({ value: 10, key: "2026-08" });
  });

  it("never goes negative", () => {
    expect(applyPeriodRollover(5, "2026-08", "2026-08", -50).value).toBe(0);
  });
});

describe("applyXpDelta", () => {
  it("produces a coherent full field update", () => {
    const now = new Date("2026-08-26T10:00:00Z");
    const result = applyXpDelta({ xp: 180, level: 2, monthlyXp: 100, lastXpUpdateMonth: "2026-08", weeklyXp: 20, lastXpUpdateWeek: "2026-08-24" }, 50, now);
    expect(result.xp).toBe(30);
    expect(result.level).toBe(3);
    expect(result.monthlyXp).toBe(150);
    expect(result.weeklyXp).toBe(70);
    expect(result.updatedAt).toBe(now.toISOString());
  });
});

describe("computeStreak", () => {
  const now = new Date("2026-05-10T10:00:00Z");

  it("increments on a consecutive day", () => {
    expect(computeStreak(4, "2026-05-09T10:00:00Z", false, null, now)).toEqual({ streak: 5, usedRestDay: false });
  });

  it("resets to 1 after a genuine gap", () => {
    expect(computeStreak(4, "2026-05-07T10:00:00Z", false, null, now)).toEqual({ streak: 1, usedRestDay: false });
  });

  it("resets to 1 on first-ever completion", () => {
    expect(computeStreak(0, null, false, null, now)).toEqual({ streak: 1, usedRestDay: false });
  });

  it("stays unchanged for a same-day resubmission", () => {
    expect(computeStreak(4, "2026-05-10T02:00:00Z", false, null, now)).toEqual({ streak: 4, usedRestDay: false });
  });

  it("a rest day activated today retroactively covers exactly one missed day", () => {
    // Last completion 05-08, missed 05-09, rest day activated today (05-10).
    expect(computeStreak(4, "2026-05-08T10:00:00Z", true, "2026-05-10", now)).toEqual({ streak: 5, usedRestDay: true });
  });

  // audit round 16: an active rest day used to preserve a gap of any length.
  it("does NOT let one active rest day bridge a multi-day gap", () => {
    expect(computeStreak(4, "2026-05-07T10:00:00Z", true, "2026-05-10", now)).toEqual({ streak: 1, usedRestDay: false });
    expect(computeStreak(4, "2026-04-10T10:00:00Z", true, null, now)).toEqual({ streak: 1, usedRestDay: false });
  });

  it("does NOT let one rest day on a single missed date cover the other missed dates", () => {
    // Missed 05-07, 05-08, 05-09; only 05-08 was a rest day.
    expect(computeStreak(4, "2026-05-06T10:00:00Z", false, "2026-05-08", now)).toEqual({ streak: 1, usedRestDay: false });
  });

  it("bridges a multi-day gap when every missed day has its own rest day (restDayDates history)", () => {
    expect(computeStreak(4, "2026-05-07T10:00:00Z", false, "", now, ["2026-05-08", "2026-05-09"])).toEqual({
      streak: 5,
      usedRestDay: true,
    });
  });

  it("does not bump the streak on a same-day resubmission even with a rest day active", () => {
    expect(computeStreak(4, "2026-05-10T02:00:00Z", true, "2026-05-10", now)).toEqual({ streak: 4, usedRestDay: false });
  });

  it("preserves the streak when a missed day was covered by a rest day", () => {
    // Last completion 2026-05-08, today is 2026-05-10 -> 2026-05-09 was skipped,
    // and a rest day was activated on exactly that skipped date.
    expect(computeStreak(4, "2026-05-08T10:00:00Z", false, "2026-05-09T10:00:00Z", now)).toEqual({
      streak: 5,
      usedRestDay: true,
    });
  });

  // audit finding #28: the missed-day loop used to walk backward from `now`
  // via Date.getDate()/setDate() -- these read/write the day-of-month in
  // the RUNTIME's local timezone (Cloud Functions run with TZ=UTC), then
  // each candidate got converted to its Europe/Warsaw calendar day. Warsaw
  // civil days aren't uniformly 24h real-UTC-hours on the last Sunday of
  // March (23h, DST starts) or October (25h, DST ends), so stepping back in
  // fixed 24-UTC-hour chunks and only THEN converting to Warsaw's calendar
  // can under- or over-shoot the intended Warsaw day right at that
  // boundary -- concretely reproduced below (verified with TZ=UTC, matching
  // Cloud Functions' actual runtime, against the OLD getDate()/setDate()
  // logic before this fix): a covering rest day placed exactly on the
  // transition date was missed entirely, so the gap wrongly reset the
  // streak instead of preserving it. The fix (pure ms arithmetic on the
  // Warsaw day-key string, no real-world timezone/DST involved at all)
  // finds it correctly.
  it("preserves the streak when the covering rest day falls on Poland's DST spring-forward day (2026-03-29, a 23h Warsaw day)", () => {
    // "Today" is 2026-03-30 (Warsaw); last completion 2026-03-28 -> the one
    // missed Warsaw day is March 29, exactly where DST starts.
    const springNow = new Date("2026-03-29T22:00:00Z");
    expect(computeStreak(4, "2026-03-28T10:00:00Z", false, "2026-03-29T12:00:00Z", springNow)).toEqual({
      streak: 5,
      usedRestDay: true,
    });
  });

  it("preserves the streak when the covering rest days straddle Poland's DST fall-back day (2026-10-25, a 25h Warsaw day)", () => {
    // "Today" is 2026-10-25 (Warsaw); last completion 2026-10-22 -> missed
    // October 23 and 24, each covered by its own rest day.
    const autumnNow = new Date("2026-10-25T22:00:00Z");
    expect(computeStreak(4, "2026-10-22T10:00:00Z", false, "2026-10-24", autumnNow, ["2026-10-23T12:00:00Z"])).toEqual({
      streak: 5,
      usedRestDay: true,
    });
  });
});

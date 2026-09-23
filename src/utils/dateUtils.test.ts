import { describe, it, expect } from "vitest";
import {
  getWeekKey, getWarsawDayKey, getWarsawMonthKey, getWarsawDayOfWeek, getWarsawHour, isGoldenDayForUser,
  warsawMidnightUtc, getWarsawDayBoundsUtc,
} from "./dateUtils";

// audit (post-merge review, finding #21): these functions are documented as
// byte-for-byte mirrors of functions/src/domain/xp.ts's equivalents, which
// carry 45 tests covering exactly the timezone/DST edge cases these
// functions exist to get right (audit G1/G4/G5/B14) -- this client copy had
// none. Adapted from the server's own test suite rather than written fresh,
// so both sides are verified against the same concrete scenarios.

describe("getWeekKey (audit G1)", () => {
  it("returns the same Monday for every day in the same ISO week", () => {
    // Mon 2026-08-24 .. Sun 2026-08-30, all at local noon.
    const monday = getWeekKey(new Date(2026, 7, 24, 12, 0, 0));
    const wednesday = getWeekKey(new Date(2026, 7, 26, 12, 0, 0));
    const sunday = getWeekKey(new Date(2026, 7, 30, 12, 0, 0));
    expect(wednesday).toBe(monday);
    expect(sunday).toBe(monday);
  });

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

  it("uses the correct winter offset (UTC+1), unlike a hardcoded +2 fallback would", () => {
    // 22:30 UTC on 2026-01-15 is 23:30 in Warsaw during winter (CET, UTC+1) -- still the same day.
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

describe("getWarsawDayOfWeek / getWarsawHour", () => {
  it("getWarsawDayOfWeek reads Warsaw's calendar day, not the device's (2026-01-06T23:30Z is Tue in UTC, Wed in Warsaw/CET)", () => {
    expect(getWarsawDayOfWeek(new Date("2026-01-06T23:30:00.000Z"))).toBe(3); // Wednesday
    expect(getWarsawDayOfWeek(new Date("2026-01-06T20:00:00.000Z"))).toBe(2); // still Tuesday
  });

  it("getWarsawHour reads Warsaw's clock, not the device's (2026-01-07T11:00Z is 12:00 in Warsaw/CET)", () => {
    expect(getWarsawHour(new Date("2026-01-07T11:00:00.000Z"))).toBe(12);
  });

  // Regression test for a real CI failure (independent review follow-up,
  // 2026-09-07): Intl.DateTimeFormat's `hour12: false` formats exact
  // midnight as "24" on some Node/ICU builds (observed: Node 20, the CI
  // runner at the time) and "00" on others (observed: Node 22, this local
  // environment) for the identical instant -- a test that passed locally
  // failed in CI until getWarsawHour started normalizing via `% 24`.
  it("normalizes exact Warsaw midnight to hour 0, not 24, regardless of the runtime's own Intl/ICU quirks", () => {
    // 2026-01-06T23:00:00Z is exactly Warsaw midnight (UTC+1 in January).
    expect(getWarsawHour(new Date("2026-01-06T23:00:00.000Z"))).toBe(0);
  });
});

describe("warsawMidnightUtc / getWarsawDayBoundsUtc (security/perf audit round 14)", () => {
  it("gives the correct UTC instant for Warsaw midnight in winter (UTC+1)", () => {
    // 2026-01-15 00:00 Warsaw (CET, UTC+1) = 2026-01-14 23:00 UTC.
    expect(warsawMidnightUtc("2026-01-15").toISOString()).toBe("2026-01-14T23:00:00.000Z");
  });

  it("gives the correct UTC instant for Warsaw midnight in summer (DST, UTC+2)", () => {
    // 2026-07-06 00:00 Warsaw (CEST, UTC+2) = 2026-07-05 22:00 UTC.
    expect(warsawMidnightUtc("2026-07-06").toISOString()).toBe("2026-07-05T22:00:00.000Z");
  });

  it("round-trips through getWarsawDayKey: the returned instant's own Warsaw day key is the input", () => {
    for (const dayKey of ["2026-01-15", "2026-07-06", "2026-03-30", "2026-10-26"]) {
      expect(getWarsawDayKey(warsawMidnightUtc(dayKey))).toBe(dayKey);
    }
  });

  it("getWarsawDayBoundsUtc brackets a Warsaw calendar day, not the device's local one", () => {
    // Any instant on 2026-01-15 Warsaw time -> bounds for that exact day.
    const { startUtc, endUtc } = getWarsawDayBoundsUtc(new Date("2026-01-15T12:00:00Z"));
    expect(startUtc.toISOString()).toBe("2026-01-14T23:00:00.000Z");
    expect(endUtc.toISOString()).toBe("2026-01-15T23:00:00.000Z");
    expect(endUtc.getTime() - startUtc.getTime()).toBe(24 * 60 * 60 * 1000);
  });

  it("getWarsawDayBoundsUtc handles the shortened (23h) spring-forward day correctly", () => {
    // 2026-03-29 Warsaw: clocks jump 02:00 -> 03:00, so this day is 23h long.
    const { startUtc, endUtc } = getWarsawDayBoundsUtc(new Date("2026-03-29T12:00:00Z"));
    expect(endUtc.getTime() - startUtc.getTime()).toBe(23 * 60 * 60 * 1000);
  });

  it("getWarsawDayBoundsUtc handles the lengthened (25h) fall-back day correctly", () => {
    // 2026-10-25 Warsaw: clocks fall back 03:00 -> 02:00, so this day is 25h long.
    const { startUtc, endUtc } = getWarsawDayBoundsUtc(new Date("2026-10-25T12:00:00Z"));
    expect(endUtc.getTime() - startUtc.getTime()).toBe(25 * 60 * 60 * 1000);
  });

  it("an instant just before Warsaw midnight falls in the PREVIOUS day's bounds, not the next", () => {
    const { startUtc, endUtc } = getWarsawDayBoundsUtc(new Date("2026-01-14T22:59:00Z"));
    expect(getWarsawDayKey(startUtc)).toBe("2026-01-14");
    expect(endUtc.toISOString()).toBe("2026-01-14T23:00:00.000Z");
  });
});

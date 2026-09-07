import { describe, it, expect } from "vitest";
import { classifyCohort, distributeGroupSizes, getPromotedTier, getDemotedTier, shouldResetWeeklyXp, TIERS_IN_ORDER, LeagueMember } from "./leagues";
// audit note: these pure functions live in domain/leagues.ts (not
// functions/src/leagues.ts, which imports ./admin -- see that file's own
// header comment for why this split exists).

/**
 * Pure unit tests for the cohort-ranking/group-sharding math rewritten in
 * commit 2e29cd4 ("weekly leagues -- promotion/demotion zone overlap and
 * missing group sharding") -- this file had zero test coverage of its own
 * despite that rewrite (independent review, 2026-09-07 flagged it as a
 * gap). No emulator needed: these three functions are pure.
 */

function member(id: string, weeklyXp: number, tier = "BRONZE"): LeagueMember {
  return { id, name: id, tier, weeklyXp, lastXpUpdateWeek: "" };
}

describe("getPromotedTier / getDemotedTier", () => {
  it("promotes through the full tier ladder", () => {
    expect(getPromotedTier("BRONZE")).toBe("SILVER");
    expect(getPromotedTier("SILVER")).toBe("GOLD");
    expect(getPromotedTier("GOLD")).toBe("PLATINUM");
    expect(getPromotedTier("PLATINUM")).toBe("DIAMOND");
  });

  it("caps promotion at the top tier", () => {
    expect(getPromotedTier("DIAMOND")).toBe("DIAMOND");
  });

  it("demotes through the full tier ladder", () => {
    expect(getDemotedTier("DIAMOND")).toBe("PLATINUM");
    expect(getDemotedTier("PLATINUM")).toBe("GOLD");
    expect(getDemotedTier("GOLD")).toBe("SILVER");
    expect(getDemotedTier("SILVER")).toBe("BRONZE");
  });

  it("floors demotion at the bottom tier", () => {
    expect(getDemotedTier("BRONZE")).toBe("BRONZE");
  });

  it("treats an unrecognized tier as BRONZE for both directions", () => {
    expect(getPromotedTier("UNKNOWN")).toBe("BRONZE");
    expect(getDemotedTier("UNKNOWN")).toBe("BRONZE");
  });
});

describe("classifyCohort -- promotion/demotion zones stay disjoint at every size", () => {
  // The bug this rewrite fixed: fixed 5-person zones (i<5 promoted,
  // i>=size-5 demoted) overlapped for cohorts of 6-9, and since promotion
  // was checked first, some rightful bottom-5 members got promoted
  // instead. Verifying every size 1-15 (not just the previously-broken
  // 6-9 range) guards against a future regression at any size.
  for (let size = 1; size <= 15; size++) {
    it(`cohort of size ${size}: no member is both promoted and demoted, zone size never exceeds half the cohort`, () => {
      const sorted = Array.from({ length: size }, (_, i) => member(`u${i}`, size - i, "GOLD"));
      const ranked = classifyCohort(sorted);
      const promotedCount = ranked.filter((m) => m.newTier === "PLATINUM").length;
      const demotedCount = ranked.filter((m) => m.newTier === "SILVER").length;
      const unchangedCount = ranked.filter((m) => m.newTier === "GOLD").length;

      expect(promotedCount + demotedCount + unchangedCount).toBe(size);
      const expectedZone = Math.min(5, Math.floor(size / 2));
      expect(promotedCount).toBe(expectedZone);
      expect(demotedCount).toBe(expectedZone);
      // The very top scorer is never demoted; the very bottom scorer is
      // never promoted -- would only fail if the zones overlapped again.
      if (expectedZone > 0) {
        expect(ranked[0].newTier).toBe("PLATINUM");
        expect(ranked[size - 1].newTier).toBe("SILVER");
      }
    });
  }

  it("promotes exactly the top 5 and demotes exactly the bottom 5 once size >= 10", () => {
    const sorted = Array.from({ length: 12 }, (_, i) => member(`u${i}`, 100 - i, "SILVER"));
    const ranked = classifyCohort(sorted);
    expect(ranked.slice(0, 5).every((m) => m.newTier === "GOLD")).toBe(true);
    expect(ranked.slice(5, 7).every((m) => m.newTier === "SILVER")).toBe(true);
    expect(ranked.slice(7).every((m) => m.newTier === "BRONZE")).toBe(true);
  });

  it("a single-member cohort is left unchanged (no zone to promote/demote into)", () => {
    const ranked = classifyCohort([member("solo", 10, "GOLD")]);
    expect(ranked[0].newTier).toBe("GOLD");
  });
});

describe("distributeGroupSizes -- no group differs from another by more than one member", () => {
  it("returns an empty array for zero/negative totals", () => {
    expect(distributeGroupSizes(0)).toEqual([]);
    expect(distributeGroupSizes(-5)).toEqual([]);
  });

  it("keeps a small total in a single group rather than an empty/tiny leftover", () => {
    expect(distributeGroupSizes(5)).toEqual([5]);
  });

  it("splits an exact multiple of the target size into equal groups", () => {
    expect(distributeGroupSizes(60)).toEqual([30, 30]);
  });

  it("doesn't leave a small remainder group (28 = 30 + 2 case this rewrite fixed)", () => {
    const sizes = distributeGroupSizes(58);
    expect(sizes.length).toBe(2);
    expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    expect(sizes.reduce((a, b) => a + b, 0)).toBe(58);
  });

  it("distributes the remainder across groups one each, at various totals", () => {
    for (const total of [1, 29, 31, 61, 89, 100, 151]) {
      const sizes = distributeGroupSizes(total);
      expect(sizes.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
    }
  });
});

describe("shouldResetWeeklyXp -- guards the weekly reset against the applyPeriodRollover race (independent review, 2026-09-07)", () => {
  const endingWeekKey = "2026-08-31";

  it("resets a member whose lastXpUpdateWeek matches the week being closed out (the normal case)", () => {
    expect(shouldResetWeeklyXp({ lastXpUpdateWeek: endingWeekKey }, endingWeekKey)).toBe(true);
  });

  it("resets a legacy member with no lastXpUpdateWeek stamped at all", () => {
    expect(shouldResetWeeklyXp({ lastXpUpdateWeek: "" }, endingWeekKey)).toBe(true);
  });

  it("does NOT reset a member whose own transaction already rolled weeklyXp over to a later week", () => {
    expect(shouldResetWeeklyXp({ lastXpUpdateWeek: "2026-09-07" }, endingWeekKey)).toBe(false);
  });

  it("does NOT reset a member whose lastXpUpdateWeek is somehow from an earlier week (stale data, not this function's business to touch)", () => {
    expect(shouldResetWeeklyXp({ lastXpUpdateWeek: "2026-08-24" }, endingWeekKey)).toBe(false);
  });
});

describe("TIERS_IN_ORDER sanity", () => {
  it("is ordered BRONZE to DIAMOND with no duplicates", () => {
    expect(TIERS_IN_ORDER).toEqual(["BRONZE", "SILVER", "GOLD", "PLATINUM", "DIAMOND"]);
    expect(new Set(TIERS_IN_ORDER).size).toBe(TIERS_IN_ORDER.length);
  });
});

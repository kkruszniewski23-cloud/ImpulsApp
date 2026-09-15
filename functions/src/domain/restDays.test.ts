import { describe, it, expect } from "vitest";
import { maxRestDaysForTier, clampRestDays, MAX_REST_DAYS_FREE, MAX_REST_DAYS_PREMIUM } from "./restDays";

describe("maxRestDaysForTier", () => {
  it("returns 1 for free, 4 for premium", () => {
    expect(maxRestDaysForTier(false)).toBe(MAX_REST_DAYS_FREE);
    expect(maxRestDaysForTier(true)).toBe(MAX_REST_DAYS_PREMIUM);
  });
});

describe("clampRestDays", () => {
  it("leaves a free user's count untouched below the cap", () => {
    expect(clampRestDays(0, false)).toBe(0);
    expect(clampRestDays(1, false)).toBe(1);
  });

  it("caps a free user's count at MAX_REST_DAYS_FREE", () => {
    expect(clampRestDays(2, false)).toBe(MAX_REST_DAYS_FREE);
    expect(clampRestDays(99, false)).toBe(MAX_REST_DAYS_FREE);
  });

  it("caps a premium user's count at MAX_REST_DAYS_PREMIUM", () => {
    expect(clampRestDays(3, true)).toBe(3);
    expect(clampRestDays(4, true)).toBe(MAX_REST_DAYS_PREMIUM);
    expect(clampRestDays(99, true)).toBe(MAX_REST_DAYS_PREMIUM);
  });
});

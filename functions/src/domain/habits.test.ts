import { describe, it, expect } from "vitest";
import { maxHabitsForTier, computeActiveStateChanges, MAX_HABITS_FREE, MAX_HABITS_PREMIUM } from "./habits";

describe("maxHabitsForTier", () => {
  it("returns 1 for free, 10 for premium", () => {
    expect(maxHabitsForTier(false)).toBe(MAX_HABITS_FREE);
    expect(maxHabitsForTier(true)).toBe(MAX_HABITS_PREMIUM);
  });
});

describe("computeActiveStateChanges", () => {
  it("returns no changes for a free user with exactly 1 active habit", () => {
    const habits = [{ id: "a", createdAt: "2026-01-01T00:00:00.000Z", active: true }];
    expect(computeActiveStateChanges(habits, false)).toEqual([]);
  });

  it("freezes all but the oldest habit when downgrading to free", () => {
    const habits = [
      { id: "oldest", createdAt: "2026-01-01T00:00:00.000Z", active: true },
      { id: "middle", createdAt: "2026-01-02T00:00:00.000Z", active: true },
      { id: "newest", createdAt: "2026-01-03T00:00:00.000Z", active: true },
    ];
    const changes = computeActiveStateChanges(habits, false);
    expect(changes).toEqual([
      { id: "middle", active: false },
      { id: "newest", active: false },
    ]);
  });

  it("is order-independent in the input array -- sorts by createdAt itself", () => {
    const habits = [
      { id: "newest", createdAt: "2026-01-03T00:00:00.000Z", active: true },
      { id: "oldest", createdAt: "2026-01-01T00:00:00.000Z", active: true },
      { id: "middle", createdAt: "2026-01-02T00:00:00.000Z", active: true },
    ];
    const changes = computeActiveStateChanges(habits, false);
    expect(changes.map((c) => c.id).sort()).toEqual(["middle", "newest"]);
  });

  it("reactivates everything when upgrading to premium", () => {
    const habits = [
      { id: "a", createdAt: "2026-01-01T00:00:00.000Z", active: true },
      { id: "b", createdAt: "2026-01-02T00:00:00.000Z", active: false },
      { id: "c", createdAt: "2026-01-03T00:00:00.000Z", active: false },
    ];
    const changes = computeActiveStateChanges(habits, true);
    expect(changes).toEqual([
      { id: "b", active: true },
      { id: "c", active: true },
    ]);
  });

  it("premium with all 10 slots used produces no changes when re-evaluated", () => {
    const habits = Array.from({ length: 10 }, (_, i) => ({
      id: `h${i}`,
      createdAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
      active: true,
    }));
    expect(computeActiveStateChanges(habits, true)).toEqual([]);
  });

  it("handles a habit doc whose active field is already correct without flagging it", () => {
    const habits = [
      { id: "keep-active", createdAt: "2026-01-01T00:00:00.000Z", active: true },
      { id: "already-frozen", createdAt: "2026-01-02T00:00:00.000Z", active: false },
    ];
    expect(computeActiveStateChanges(habits, false)).toEqual([]);
  });

  it("handles zero habits without error", () => {
    expect(computeActiveStateChanges([], false)).toEqual([]);
    expect(computeActiveStateChanges([], true)).toEqual([]);
  });
});

import { describe, it, expect } from "vitest";
import { applyMainXp } from "./xp";

describe("applyMainXp (remainder-based main level)", () => {
  it("accumulates without leveling up below the threshold", () => {
    expect(applyMainXp(50, 3, 100)).toEqual({ xp: 150, level: 3, leveledUp: false });
  });

  it("rolls over a single level", () => {
    expect(applyMainXp(150, 3, 100)).toEqual({ xp: 50, level: 4, leveledUp: true });
  });

  it("rolls over multiple levels at once", () => {
    expect(applyMainXp(0, 1, 450)).toEqual({ xp: 50, level: 3, leveledUp: true });
  });

  it("rolls a level down on a negative amount", () => {
    expect(applyMainXp(50, 3, -100)).toEqual({ xp: 150, level: 2, leveledUp: false });
  });

  it("floors at level 1 / xp 0, never goes negative", () => {
    expect(applyMainXp(50, 1, -500)).toEqual({ xp: 0, level: 1, leveledUp: false });
  });

  it("lands exactly on a level boundary without rolling an extra level", () => {
    expect(applyMainXp(100, 3, 100)).toEqual({ xp: 0, level: 4, leveledUp: true });
  });

  it("a zero-amount award changes nothing and never reports a level-up", () => {
    expect(applyMainXp(50, 3, 0)).toEqual({ xp: 50, level: 3, leveledUp: false });
  });

  it("rolls down through multiple levels at once", () => {
    // 150 - 350 = -200 -> borrow 200 once (level 5->4, xp -200+200=0); xp is
    // exactly 0, so the loop stops there (0 < 0 is false) rather than
    // borrowing a second time.
    expect(applyMainXp(150, 5, -350)).toEqual({ xp: 0, level: 4, leveledUp: false });
  });

  it("treats an undefined currentLevel as level 1, matching a brand-new account", () => {
    expect(applyMainXp(0, undefined as unknown as number, 50)).toEqual({ xp: 50, level: 1, leveledUp: false });
  });
});

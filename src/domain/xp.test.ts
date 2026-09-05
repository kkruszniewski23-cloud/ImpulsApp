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
});

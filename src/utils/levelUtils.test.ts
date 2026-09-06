import { describe, it, expect } from "vitest";
import { calculateLevelData } from "./levelUtils";

// audit (post-merge review, finding #21): no test coverage existed for this
// function despite functions/src/domain/xp.ts's calculateLevelData (an
// identical formula, used there for the same Ciało/Umysł/Praca attribute
// leveling) carrying its own tests.
describe("calculateLevelData", () => {
  it("starts at level 1 with 0 xp", () => {
    expect(calculateLevelData(0)).toMatchObject({ currentLevel: 1, xpInCurrentLevel: 0 });
  });

  it("reaches level 2 at exactly 200 xp", () => {
    expect(calculateLevelData(200)).toMatchObject({ currentLevel: 2, xpInCurrentLevel: 0 });
  });

  it("stays at level 1 for 199 xp", () => {
    expect(calculateLevelData(199)).toMatchObject({ currentLevel: 1, xpInCurrentLevel: 199 });
  });

  it("computes multi-level totals correctly", () => {
    expect(calculateLevelData(450)).toMatchObject({ currentLevel: 3, xpInCurrentLevel: 50 });
  });

  it("clamps negative totals to 0 instead of going negative", () => {
    expect(calculateLevelData(-500)).toMatchObject({ currentLevel: 1, xpInCurrentLevel: 0 });
  });

  it("progressPercentage matches xpInCurrentLevel / 200", () => {
    const result = calculateLevelData(350);
    expect(result.progressPercentage).toBe((result.xpInCurrentLevel / 200) * 100);
  });
});

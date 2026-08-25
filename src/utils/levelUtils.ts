export interface LevelData {
  currentLevel: number;
  xpInCurrentLevel: number;
  xpToNextLevel: number;
  progressPercentage: number;
}

/**
 * Calculates level and progress from total XP.
 * Rule: 200 XP = 1 level.
 * Starts at Level 1 with 0 XP.
 */
export function calculateLevelData(totalXp: number): LevelData {
  const xp = Math.max(0, totalXp || 0);
  const currentLevel = Math.floor(xp / 200) + 1;
  const xpInCurrentLevel = xp % 200;
  const xpToNextLevel = 200;
  const progressPercentage = (xpInCurrentLevel / 200) * 100;

  return {
    currentLevel,
    xpInCurrentLevel,
    xpToNextLevel,
    progressPercentage,
  };
}

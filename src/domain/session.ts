import { UserPreferences, UserStats, Badge } from "../types";

/**
 * Pure mapping from a raw Firestore `users/{uid}` document (plus the
 * caller-resolved identity fields that legitimately differ per sign-in
 * provider) into the app's UserPreferences/UserStats shape.
 *
 * Extracted out of App.tsx (audit H4): this exact ~25-field object literal
 * used to be copy-pasted across all 5 login paths (onAuthStateChanged,
 * Google, Apple, mock dev login, email/password). When bodyXp/mindXp/
 * workXp/leagueTier/monthlyXp/weeklyXp were added, only the
 * onAuthStateChanged copy got updated -- the other 4 silently kept
 * defaulting those fields to 1/0/BRONZE until onAuthStateChanged's own
 * (correct) hydration caught up moments later, so anyone logging in via
 * Google/Apple/email saw wrong attribute levels and league tier for a
 * flash. A single shared function can't have that kind of drift: a new
 * field added here reaches every caller at once.
 *
 * What still varies by provider (name/nickname/email/avatarUrl fallback
 * chains, and whether monthly/weekly-rollover has already been computed by
 * the caller) is passed in pre-resolved rather than duplicated inside this
 * function -- that's provider-specific logic, not the drift-prone part.
 */
export interface SessionHydrationInput {
  userData: Record<string, any>;
  piiData: { notification_token?: string; aiInsight?: string; aiConsent?: boolean };
  name: string;
  nickname: string;
  email: string;
  avatarUrl: string;
  createdAtFallback: string;
  /** Pass the raw stored value normally; only onAuthStateChanged computes an actual rollover-reset value. */
  monthlyXp: number;
  lastXpUpdateMonth: string;
  weeklyXp: number;
  lastXpUpdateWeek: string;
  defaultBadges: Badge[];
}

export interface SessionHydrationResult {
  loggedUser: UserPreferences;
  stats: UserStats;
}

export function buildSessionFromUserData(input: SessionHydrationInput): SessionHydrationResult {
  const { userData, piiData, name, nickname, email, avatarUrl, createdAtFallback, monthlyXp, lastXpUpdateMonth, weeklyXp, lastXpUpdateWeek, defaultBadges } = input;

  const leagueTier = userData.leagueTier || "BRONZE";
  const leagueGroupId = userData.leagueGroupId || "bronze_group_1";

  const loggedUser: UserPreferences = {
    name,
    nickname,
    email,
    avatarUrl,
    interests: userData.interests || [],
    goals: userData.goals || [],
    ageRange: userData.ageRange || "25-34",
    difficulty: userData.difficulty || "intermediate",
    savedQuotes: userData.savedQuotes || [],
    notifications_enabled: userData.notifications_enabled ?? false,
    last_app_open_date: userData.last_app_open_date || null,
    current_streak: userData.current_streak || 0,
    notification_token: piiData.notification_token || "",
    aiInsight: piiData.aiInsight || undefined,
    aiConsent: piiData.aiConsent === true,
    created_at: userData.created_at || createdAtFallback,
    monthlyXp,
    lastXpUpdateMonth,
    weeklyXp,
    lastXpUpdateWeek,
    leagueTier,
    leagueGroupId
  };

  const stats: UserStats = {
    level: userData.level || 1,
    xp: userData.xp || 0,
    streak: userData.streak || 0,
    completedCount: userData.completedCount || 0,
    badges: userData.badges || defaultBadges,
    lastCompletedAt: userData.lastCompletedAt || null,
    monthlyXp,
    lastXpUpdateMonth,
    weeklyXp,
    lastXpUpdateWeek,
    leagueTier,
    leagueGroupId,
    bodyXp: userData.bodyXp || 0,
    mindXp: userData.mindXp || 0,
    workXp: userData.workXp || 0,
    bodyLevel: userData.bodyLevel || 1,
    mindLevel: userData.mindLevel || 1,
    workLevel: userData.workLevel || 1,
    totalBodyXp: userData.totalBodyXp || userData.bodyXp || 0,
    totalMindXp: userData.totalMindXp || userData.mindXp || 0,
    totalWorkXp: userData.totalWorkXp || userData.workXp || 0
  };

  return { loggedUser, stats };
}

import { Badge, Challenge, FeedPost } from "../types";
import { getWarsawDayKey, getWarsawDayOfWeek, getWarsawHour } from "../utils/dateUtils";

/**
 * Pure badge-unlock evaluation (audit H1: extracted out of App.tsx's
 * ~200-line "unified automatic badge monitoring" effect). Takes a snapshot
 * of everything unlock conditions read and returns the updated badge list
 * plus what changed -- no Firestore, no React state, no auth import. The
 * calling effect still owns deciding *when* to run this, applying the
 * result to state, writing it to Firestore, and firing alerts.
 */

export interface BadgeCheckInput {
  /** stats.badges || DEFAULT_BADGES */
  currentBadges: Badge[];
  defaultBadges: Badge[];
  stats: { streak: number; completedCount: number; level: number; xp: number };
  history: Challenge[];
  feedPosts: FeedPost[];
  currentUserId: string | undefined;
  userCreatedAt: string | null | undefined;
  userName: string | undefined;
}

export interface BadgeCheckResult {
  finalBadges: Badge[];
  newlyUnlockedTitles: string[];
  extraXpEarned: number;
  /** True if finalBadges.length !== currentBadges.length (legacy accounts missing newer badges). */
  badgeSetChanged: boolean;
}

export function checkBadgeUnlocks(input: BadgeCheckInput): BadgeCheckResult {
  const { currentBadges, defaultBadges, stats, history, feedPosts, currentUserId, userCreatedAt, userName } = input;

  const extraXpEarnedRef = { value: 0 };
  const newlyUnlockedTitles: string[] = [];

  const reactionsGivenCount = feedPosts?.reduce((acc: number, post) => {
    if (post.authorId === currentUserId) return acc;
    const reactions = post.reactions || {};
    // audit (independent review, 2026-09-07): reactions are keyed on uid,
    // not nickname (see functions/src/awardReactionXp.ts) -- currentUserId
    // is the same identity the reaction arrays now store.
    const hasReacted = !!currentUserId && Object.values(reactions).some((arr) => Array.isArray(arr) && arr.includes(currentUserId));
    return acc + (hasReacted ? 1 : 0);
  }, 0) || 0;

  const commentsGivenCount = feedPosts?.reduce((acc: number, post) => {
    const comments = post.comments || [];
    const userComments = comments.filter((c) => c.authorName === userName);
    return acc + userComments.length;
  }, 0) || 0;

  const reactionsReceivedCount = feedPosts?.reduce((acc: number, post) => {
    if (post.authorId !== currentUserId) return acc;
    const reactions = post.reactions || {};
    const totalReactionsOnPost = Object.values(reactions).reduce((pAcc: number, arr) => {
      return pAcc + (Array.isArray(arr) ? arr.length : 0);
    }, 0) as number;
    return acc + totalReactionsOnPost;
  }, 0) || 0;

  const cumulativeXp = (stats.level - 1) * 200 + stats.xp;

  const updatedBadges = currentBadges.map((badge) => {
    // If user logs in first time or has missing badges from the new system, we should map them appropriately.
    // If badge with this ID doesn't exist in currentBadges, we skip it or sync.
    const matchInDefaults = defaultBadges.find((b) => b.id === badge.id);
    const badgeToUse = { ...badge };
    if (matchInDefaults) {
      badgeToUse.title = matchInDefaults.title;
      badgeToUse.description = matchInDefaults.description;
      badgeToUse.tier = matchInDefaults.tier;
      badgeToUse.icon = matchInDefaults.icon;
      badgeToUse.xpBonus = matchInDefaults.xpBonus;
    }

    if (badgeToUse.unlockedAt) return badgeToUse; // Already unlocked

    let unlockCondition = false;

    // BRONZE. Warsaw-day/hour helpers (not device-local Date methods) --
    // independent review, 2026-09-07: these were still using the device's
    // own time zone, the same bug class already fixed elsewhere (quotes.ts,
    // computeStreak) for exactly this reason -- a habit completed at 23:30
    // Warsaw Wednesday reads as Tuesday on a device several hours west,
    // silently missing badges genuinely earned on the real Warsaw day/hour.
    if (badgeToUse.id === "b_szybki_start") {
      const isSameWarsawDay = (d1: string | Date, d2: string | Date) => getWarsawDayKey(new Date(d1)) === getWarsawDayKey(new Date(d2));
      const createdDateStr = userCreatedAt || (history.length > 0 ? history[history.length - 1].completedAt : null);
      unlockCondition = !!(createdDateStr && history.some((h) => h.completed && h.completedAt && isSameWarsawDay(h.completedAt, createdDateStr)));
    } else if (badgeToUse.id === "b_odkrywca" && stats.streak >= 3) unlockCondition = true;
    else if (badgeToUse.id === "b_srodek_tygodnia" && history.some((h) => h.completed && h.completedAt && getWarsawDayOfWeek(new Date(h.completedAt)) === 3)) unlockCondition = true;
    else if (badgeToUse.id === "b_punktualny" && history.some((h) => h.completed && h.completedAt && getWarsawHour(new Date(h.completedAt)) === 12)) unlockCondition = true;
    else if (badgeToUse.id === "b_pierwsze_slowo" && commentsGivenCount >= 1) unlockCondition = true;

    // SILVER
    else if (badgeToUse.id === "s_przed_switem" && history.some((h) => h.completed && h.completedAt && getWarsawHour(new Date(h.completedAt)) < 6)) unlockCondition = true;
    else if (badgeToUse.id === "s_stabilny_krok" && stats.streak >= 14) unlockCondition = true;
    else if (badgeToUse.id === "s_wielki_powrot" && stats.streak >= 1 && stats.completedCount >= 8) unlockCondition = true;
    else if (badgeToUse.id === "s_fotoreporter" && feedPosts?.some((p) => p.authorId === currentUserId && p.mediaUrl && p.mediaType === "image")) unlockCondition = true;
    else if (badgeToUse.id === "s_lodolamacz") {
      const reactedAuthors = new Set<string>();
      feedPosts?.forEach((post) => {
        if (post.authorId !== currentUserId && post.authorId) {
          const reactions = post.reactions || {};
          const hasReacted = !!currentUserId && Object.values(reactions).some((arr) => Array.isArray(arr) && arr.includes(currentUserId));
          if (hasReacted) reactedAuthors.add(post.authorId);
        }
      });
      if (reactedAuthors.size >= 5) unlockCondition = true;
    }

    // GOLD
    else if (badgeToUse.id === "g_sila_nawykow" && stats.streak >= 60) unlockCondition = true;
    else if (badgeToUse.id === "g_nocny_cien") {
      // audit (independent review, 2026-09-07): the only badge in this file
      // still using device-local getHours() instead of getWarsawHour(),
      // like every sibling time-of-day check above (b_punktualny,
      // s_przed_switem) already had to be fixed for -- a habit completed at
      // 23:00 Warsaw time reads as 22:00 or earlier on a device several
      // hours west, silently miscounting toward/against this badge.
      const lateNightCount = history.filter((h) => {
        if (!h.completed || !h.completedAt) return false;
        const hours = getWarsawHour(new Date(h.completedAt));
        return hours >= 22 || hours < 2;
      }).length;
      if (lateNightCount >= 10) unlockCondition = true;
    } else if (badgeToUse.id === "g_lowca_wyzwan" && stats.completedCount >= 50) unlockCondition = true;
    else if (badgeToUse.id === "g_hojny_darczynca" && reactionsGivenCount >= 100) unlockCondition = true;
    else if (
      badgeToUse.id === "g_goracy_wpis" &&
      feedPosts?.some((p) => {
        if (p.authorId !== currentUserId) return false;
        const reactionsCount = Object.values(p.reactions || {}).reduce((sum: number, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0) as number;
        const commentsCount = (p.commentsCount || p.comments?.length || 0) as number;
        return reactionsCount + commentsCount > 20;
      })
    )
      unlockCondition = true;

    // PLATINUM
    else if (badgeToUse.id === "p_pol_roku_skupienia" && stats.streak >= 180) unlockCondition = true;
    else if (badgeToUse.id === "p_weteran_xp" && cumulativeXp >= 50000) unlockCondition = true;
    else if (badgeToUse.id === "p_maratonczyk" && stats.completedCount >= 200) unlockCondition = true;
    else if (
      badgeToUse.id === "p_ulubieniec_tlumow" &&
      feedPosts?.some((p) => {
        if (p.authorId !== currentUserId) return false;
        const reactionsCount = Object.values(p.reactions || {}).reduce((sum: number, arr) => sum + (Array.isArray(arr) ? arr.length : 0), 0) as number;
        return reactionsCount >= 100;
      })
    )
      unlockCondition = true;
    else if (badgeToUse.id === "p_zawsze_na_czas" && stats.streak >= 30) unlockCondition = true;

    // DIAMOND
    else if (badgeToUse.id === "d_wladca_czasu" && stats.streak >= 500) unlockCondition = true;
    else if (badgeToUse.id === "d_gora_olimp" && cumulativeXp >= 250000) unlockCondition = true;
    else if (badgeToUse.id === "d_panteon_impulsu" && stats.completedCount >= 500) unlockCondition = true;
    else if (badgeToUse.id === "d_serce_spolecznosci" && reactionsGivenCount >= 5000) unlockCondition = true;
    else if (badgeToUse.id === "d_wielki_wplyw" && reactionsReceivedCount >= 5000) unlockCondition = true;

    if (unlockCondition) {
      extraXpEarnedRef.value += badgeToUse.xpBonus || 100;
      newlyUnlockedTitles.push(`${badgeToUse.title} (+${badgeToUse.xpBonus || 100} XP)`);
      return { ...badgeToUse, unlockedAt: new Date().toISOString() };
    }

    return badgeToUse;
  });

  // Handle case where some badges are missing in user's profile state entirely (e.g. legacy structure)
  const finalBadges = [...updatedBadges];
  defaultBadges.forEach((defaultBadge) => {
    const hasBadge = finalBadges.some((b) => b.id === defaultBadge.id);
    if (!hasBadge) {
      finalBadges.push(defaultBadge);
    }
  });

  return {
    finalBadges,
    newlyUnlockedTitles,
    extraXpEarned: extraXpEarnedRef.value,
    badgeSetChanged: finalBadges.length !== currentBadges.length,
  };
}

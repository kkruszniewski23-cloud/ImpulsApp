/**
 * Single, server-side implementation of the XP/level/streak math that used
 * to be duplicated (and drifted) across src/App.tsx, DuelsScreen.tsx,
 * ActiveDuelScreen.tsx and AdminPanel.tsx (audit H1/H4/H7, F1-F3).
 *
 * Two XP conventions coexist in this app's existing data and are both
 * replicated faithfully here (not unified -- that's a data-format change,
 * audit H7, tracked separately):
 *  - Main character xp/level: `xp` is the REMAINDER within the current
 *    level (0-199), decremented on level-up. See applyMainXp().
 *  - Attribute (Ciało/Umysł/Praca) xp/level: `totalXxxXp` is CUMULATIVE,
 *    never decremented; level is derived via calculateLevelData(). See
 *    applyAttributeXp().
 */

export const XP_PER_LEVEL = 200;

export interface LevelData {
  currentLevel: number;
  xpInCurrentLevel: number;
  xpToNextLevel: number;
  progressPercentage: number;
}

/**
 * Converts the remainder-based main xp/level pair into a single comparable
 * total, matching how the client computes `userXp` for duel stake checks
 * (App.tsx: `(stats.level - 1) * 200 + stats.xp`).
 */
export function toTotalXp(level: number, xp: number): number {
  return (Math.max(1, level || 1) - 1) * XP_PER_LEVEL + Math.max(0, xp || 0);
}

/** Mirrors src/utils/levelUtils.ts calculateLevelData -- cumulative XP convention. */
export function calculateLevelData(totalXp: number): LevelData {
  const xp = Math.max(0, totalXp || 0);
  const currentLevel = Math.floor(xp / XP_PER_LEVEL) + 1;
  const xpInCurrentLevel = xp % XP_PER_LEVEL;
  return {
    currentLevel,
    xpInCurrentLevel,
    xpToNextLevel: XP_PER_LEVEL,
    progressPercentage: (xpInCurrentLevel / XP_PER_LEVEL) * 100,
  };
}

/** Mirrors src/App.tsx's mapCategoryToAttribute. */
export function mapCategoryToAttribute(category: string): "Ciało" | "Umysł" | "Praca" {
  const cat = (category || "").toLowerCase();
  if (cat.includes("fitness") || cat.includes("sport") || cat.includes("zdrowie") || cat.includes("ciało")) {
    return "Ciało";
  }
  if (
    cat.includes("finanse") ||
    cat.includes("biznes") ||
    cat.includes("sprzedaż") ||
    cat.includes("praca") ||
    cat.includes("przedsiębiorczość") ||
    cat.includes("technologia") ||
    cat.includes("produktywność") ||
    cat.includes("przywództwo")
  ) {
    return "Praca";
  }
  return "Umysł";
}

export interface MainXpResult {
  xp: number;
  level: number;
  leveledUp: boolean;
}

/** Remainder-based convention used for the main character xp/level. */
export function applyMainXp(currentXp: number, currentLevel: number, amount: number): MainXpResult {
  // Audit round 19: every XP write funnels through here -- refuse anything
  // that isn't a finite number instead of persisting NaN/strings.
  if (typeof amount !== "number" || !Number.isFinite(amount)) {
    throw new Error(`applyMainXp: invalid XP amount ${String(amount).slice(0, 40)}`);
  }
  if (typeof currentXp !== "number" || !Number.isFinite(currentXp)) currentXp = 0;
  if (typeof currentLevel !== "number" || !Number.isFinite(currentLevel) || currentLevel < 1) currentLevel = 1;
  let xp = (currentXp || 0) + amount;
  let level = currentLevel || 1;
  let leveledUp = false;

  if (amount >= 0) {
    while (xp >= XP_PER_LEVEL) {
      xp -= XP_PER_LEVEL;
      level += 1;
      leveledUp = true;
    }
  } else {
    while (xp < 0 && level > 1) {
      level -= 1;
      xp += XP_PER_LEVEL;
    }
    if (xp < 0) xp = 0;
  }

  return { xp, level, leveledUp };
}

export interface AttributeXpResult {
  totalXp: number;
  level: number;
  leveledUp: boolean;
}

/** Cumulative convention used for the Ciało/Umysł/Praca attributes. */
export function applyAttributeXp(currentTotalXp: number, amount: number): AttributeXpResult {
  const oldLevel = calculateLevelData(currentTotalXp).currentLevel;
  const totalXp = Math.max(0, (currentTotalXp || 0) + amount);
  const newLevelData = calculateLevelData(totalXp);
  return {
    totalXp,
    level: newLevelData.currentLevel,
    leveledUp: newLevelData.currentLevel > oldLevel,
  };
}

export interface XpFieldUpdate {
  xp: number;
  level: number;
  monthlyXp: number;
  lastXpUpdateMonth: string;
  weeklyXp: number;
  lastXpUpdateWeek: string;
  updatedAt: string;
}

/**
 * Full Firestore field update for crediting/debiting a user's own xp/level +
 * monthly/weekly counters by `amount` (negative to debit, e.g. a duel
 * stake). Mirrors the awardXpToUser/awardXpToUserLocal/handleAwardXp
 * duplicates this replaces -- one implementation, used by every Cloud
 * Function that needs to move XP in or out of a user's account.
 */
export function applyXpDelta(
  userData: { xp?: number; level?: number; monthlyXp?: number; lastXpUpdateMonth?: string; weeklyXp?: number; lastXpUpdateWeek?: string },
  amount: number,
  now: Date = new Date()
): XpFieldUpdate {
  const mainXp = applyMainXp(userData.xp || 0, userData.level || 1, amount);
  const monthly = applyPeriodRollover(userData.monthlyXp || 0, userData.lastXpUpdateMonth, getWarsawMonthKey(now), amount);
  const weekly = applyPeriodRollover(userData.weeklyXp || 0, userData.lastXpUpdateWeek, getWeekKey(now), amount);
  return {
    xp: mainXp.xp,
    level: mainXp.level,
    monthlyXp: monthly.value,
    lastXpUpdateMonth: monthly.key,
    weeklyXp: weekly.value,
    lastXpUpdateWeek: weekly.key,
    updatedAt: now.toISOString(),
  };
}

/**
 * Decision after audit round 17: XP that only moves between players in a
 * duel (stakes, refunds, pool payouts) changes xp/level but NOT the weekly/
 * monthly ranking counters -- otherwise two accounts of the same person
 * could funnel XP into one account's league/leaderboard via a duel the other
 * immediately surrenders.
 */
export function applyLevelXpDelta(
  userData: { xp?: number; level?: number },
  amount: number,
  now: Date = new Date()
): { xp: number; level: number; updatedAt: string } {
  const mainXp = applyMainXp(userData.xp || 0, userData.level || 1, amount);
  return { xp: mainXp.xp, level: mainXp.level, updatedAt: now.toISOString() };
}

/**
 * Mirrors src/utils/dateUtils.ts getWeekKey exactly. See that file for the
 * full rationale (audit G1): the old version used date.getDay()/getDate()
 * straight off the Date object -- this function runs inside a Cloud
 * Function, so that's the server's own UTC clock, not Warsaw time. Right
 * after Warsaw midnight on a Monday, UTC is still Sunday evening, so
 * applyXpDelta below would keep crediting weeklyXp to the *previous* week
 * for several hours every week -- a real, server-authoritative bug, not
 * just a client-side display issue.
 */
export function getWeekKey(d: Date = new Date()): string {
  const warsawDayKey = getWarsawDayKey(d);
  const noonUtc = new Date(`${warsawDayKey}T12:00:00Z`);
  const dow = noonUtc.getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(noonUtc);
  monday.setUTCDate(monday.getUTCDate() + diff);
  const y = monday.getUTCFullYear();
  const m = String(monday.getUTCMonth() + 1).padStart(2, "0");
  const day = String(monday.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** yyyy-mm calendar month key in Europe/Warsaw, not UTC or server-local time. */
export function getWarsawMonthKey(date: Date = new Date()): string {
  return getWarsawDayKey(date).substring(0, 7);
}

/** yyyy-mm-dd calendar day key in Europe/Warsaw, not UTC or server-local time. */
export function getWarsawDayKey(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

const WARSAW_WEEKDAY_MAP: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/**
 * Mirrors src/utils/dateUtils.ts getWarsawDayOfWeek exactly (independent
 * review, 4th audit round): awardBadgeUnlocks needs a server-side copy of
 * this to re-verify the time-of-day/day-of-week badge conditions itself
 * instead of trusting whatever the client claims it computed.
 */
export function getWarsawDayOfWeek(date: Date = new Date()): number {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Warsaw", weekday: "short" }).format(date);
  return WARSAW_WEEKDAY_MAP[weekday] ?? 0;
}

/**
 * Mirrors src/utils/dateUtils.ts getWarsawHour exactly, `% 24` ICU
 * inconsistency guard included. See that file's comment for the Node
 * version discrepancy this works around.
 */
export function getWarsawHour(date: Date = new Date()): number {
  const hour = parseInt(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Warsaw", hour: "numeric", hour12: false }).format(date),
    10
  );
  return hour % 24;
}

/**
 * Deterministic per-user daily "Golden Day" (3x XP) roll: same uid + day
 * always gives the same answer, computed fresh every time rather than
 * trusted from anything stored on the user document. Replaces a client-side
 * Math.random() roll whose result (isGoldenDay/xpMultiplier) was written to
 * a document field the client could also just set directly to any number --
 * completeChallenge used to multiply the reward by whatever currentChallenge
 * .xpMultiplier said, with no bound (audit B14). This doesn't need to be
 * cryptographically unguessable, only unspoofable: a user could in principle
 * compute in advance whether today is their golden day, but they can't make
 * every day golden or claim a multiplier this function didn't independently
 * produce. Same algorithm is mirrored client-side (src/utils/dateUtils.ts)
 * purely for optimistic display -- completeChallenge never trusts that copy.
 */
export function isGoldenDayForUser(uid: string, dayKey: string): boolean {
  // FNV-1a, not a naive polynomial hash: a hash = hash*31 + charCode style
  // rolling hash barely changes output when only the last character or two
  // of a long, mostly-fixed input differ (which is exactly this input shape
  // -- same uid prefix, day key differing only in its last digits), so
  // nearly every day came out on the same side of the 0.1 threshold for a
  // given user. FNV-1a's per-character multiply+xor mixes fully every step,
  // giving the day-to-day and user-to-user spread this needs to actually
  // behave like a ~10% daily roll instead of "golden forever" or "never".
  const input = `${uid}:${dayKey}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const ratio = (hash >>> 0) / 4294967295;
  return ratio < 0.1;
}

/**
 * Calendar-day difference between a stored timestamp and now, using
 * Europe/Warsaw day boundaries (the client's equivalent used the device's
 * local timezone via toDateString() diffing -- this is deliberately more
 * consistent since Cloud Functions have no "local" timezone of their own).
 * Returns -1 for a missing/unparseable lastDateVal, matching the client's
 * "first time completion" sentinel.
 */
export function warsawDayDiff(lastDateVal: unknown, now: Date = new Date()): number {
  if (!lastDateVal) return -1;
  let lastDate: Date;
  if (typeof lastDateVal === "string") {
    lastDate = new Date(lastDateVal);
  } else if (
    lastDateVal &&
    typeof lastDateVal === "object" &&
    typeof (lastDateVal as { toDate?: () => Date }).toDate === "function"
  ) {
    lastDate = (lastDateVal as { toDate: () => Date }).toDate();
  } else if (lastDateVal && typeof lastDateVal === "object" && "seconds" in (lastDateVal as object)) {
    lastDate = new Date((lastDateVal as { seconds: number }).seconds * 1000);
  } else {
    lastDate = new Date(lastDateVal as string | number);
  }
  if (isNaN(lastDate.getTime())) return -1;

  const d1 = new Date(`${getWarsawDayKey(lastDate)}T00:00:00Z`);
  const d2 = new Date(`${getWarsawDayKey(now)}T00:00:00Z`);
  return Math.round((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24));
}

export interface RolloverResult {
  value: number;
  key: string;
}

/** Monthly/weekly XP counters reset when the period key changes. */
export function applyPeriodRollover(prevValue: number, prevKey: string | undefined, currentKey: string, amount: number): RolloverResult {
  if (typeof prevValue !== "number" || !Number.isFinite(prevValue)) prevValue = 0;
  const isSamePeriod = prevKey === currentKey;
  const value = Math.max(0, (isSamePeriod ? prevValue || 0 : 0) + amount);
  return { value, key: currentKey };
}

export interface StreakResult {
  streak: number;
  usedRestDay: boolean;
}

/**
 * Mirrors App.tsx's daily streak rules (differenceInDays === 1 -> +1;
 * an active or just-consumed rest day preserves the streak; a genuine gap
 * or first-ever completion resets to 1; same-day resubmission is a no-op),
 * but computed on Europe/Warsaw calendar days instead of the caller's
 * device timezone.
 */
export function computeStreak(
  currentStreak: number,
  lastCompletedAtVal: unknown,
  isRestDayActive: boolean,
  restDayDateVal: unknown,
  now: Date = new Date(),
  restDayDatesVal: unknown = []
): StreakResult {
  const differenceInDays = warsawDayDiff(lastCompletedAtVal, now);

  if (lastCompletedAtVal == null || differenceInDays < 0) {
    return { streak: 1, usedRestDay: false };
  }
  // Audit round 16: the same-day check used to run AFTER the rest-day
  // branch, so a second completion on the same day with a rest day active
  // bumped the streak by one extra for free.
  if (differenceInDays === 0) {
    return { streak: currentStreak, usedRestDay: false };
  }
  if (differenceInDays === 1) {
    return { streak: currentStreak + 1, usedRestDay: false };
  }

  // HIGH fix (audit round 16): any active rest day used to preserve a gap of
  // ANY length (`isRestDayActive || covered`), and one rest day matching ANY
  // missed day covered all of them -- a single rest day saved a 30-day
  // break. Now every missed Warsaw day must be covered by its own rest day:
  // - each date in restDayDates (server-only history kept by
  //   activateRestDay) and the legacy single restDayDate cover exactly that
  //   day;
  // - a rest day activated TODAY (or a legacy active one with no date) may
  //   instead cover exactly one missed day retroactively -- the "I missed
  //   yesterday, save my streak" flow the widget offers.
  const covered = new Set<string>();
  const toDayKey = (v: unknown): string | null => {
    if (typeof v !== "string" || !v) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const d = new Date(v);
    return isNaN(d.getTime()) ? null : getWarsawDayKey(d);
  };
  if (Array.isArray(restDayDatesVal)) {
    for (const v of restDayDatesVal) {
      const key = toDayKey(v);
      if (key) covered.add(key);
    }
  }
  const legacyKey = toDayKey(restDayDateVal);
  if (legacyKey) covered.add(legacyKey);

  const todayKey = getWarsawDayKey(now);
  let retroactiveCovers = isRestDayActive && (legacyKey === null || legacyKey === todayKey) ? 1 : 0;

  // audit finding #28: pure calendar-day arithmetic on the Warsaw day KEY
  // (anchor "today" at UTC midnight of its own key string, step back whole
  // 24h days) so DST transitions can't skip or double-hit a day.
  const todayWarsawMidnightUtc = new Date(`${todayKey}T00:00:00Z`);
  for (let i = 1; i < differenceInDays; i++) {
    const missedDateKey = new Date(todayWarsawMidnightUtc.getTime() - i * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    if (covered.has(missedDateKey)) continue;
    if (retroactiveCovers > 0) {
      retroactiveCovers -= 1;
      continue;
    }
    return { streak: 1, usedRestDay: false };
  }
  return { streak: currentStreak + 1, usedRestDay: true };
}

export interface StreakStateInput {
  streak?: unknown;
  lastCompletedAt?: unknown;
  isRestDayActive?: unknown;
  restDayDate?: unknown;
  restDayDates?: unknown;
  availableRestDays?: unknown;
}

/**
 * Audit round 19: the stored streak only ever changed on the next
 * completion, so a streak broken days ago was still shown everywhere
 * (widget, rankings, profiles). A streak is definitely broken when not even
 * completing today -- with a rest day activated today to cover yesterday,
 * if the user still has one -- would continue it (same rule as computeStreak).
 */
export function isStreakDefinitelyBroken(u: StreakStateInput, now: Date = new Date()): boolean {
  const streak = typeof u.streak === "number" ? u.streak : 0;
  if (streak <= 0 || typeof u.lastCompletedAt !== "string") return false;
  if (isNaN(new Date(u.lastCompletedAt).getTime())) return false;
  if (warsawDayDiff(u.lastCompletedAt, now) <= 1) return false;
  const todayKey = getWarsawDayKey(now);
  const activeToday = u.isRestDayActive === true && u.restDayDate === todayKey;
  const available = typeof u.availableRestDays === "number" ? u.availableRestDays : 1;
  const canActivateToday = !activeToday && available > 0;
  const { streak: next } = computeStreak(
    streak,
    u.lastCompletedAt,
    activeToday || canActivateToday,
    canActivateToday ? todayKey : u.restDayDate,
    now,
    u.restDayDates
  );
  return next !== streak + 1;
}

/**
 * True when today is already covered by a rest day, i.e. a completion
 * tomorrow would continue the streak even without one today.
 */
export function isTodayCoveredByRestDay(u: StreakStateInput, now: Date = new Date()): boolean {
  const streak = typeof u.streak === "number" ? u.streak : 0;
  if (streak <= 0 || typeof u.lastCompletedAt !== "string") return false;
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const { streak: next } = computeStreak(streak, u.lastCompletedAt, false, u.restDayDate, tomorrow, u.restDayDates);
  return next === streak + 1;
}

/**
 * yyyy-mm-dd key of the Monday starting the Europe/Warsaw week containing
 * `d`. Mirrors functions/src/domain/xp.ts's getWeekKey exactly.
 *
 * audit G1: the old version read date.getDay()/getDate() straight off the
 * Date object -- the device's (or, server-side, the Cloud Function's own
 * UTC) local clock, not Warsaw time. Right after Warsaw midnight on a
 * Monday, UTC is still Sunday evening, so both the client and the
 * server-authoritative applyXpDelta() would keep crediting weeklyXp to the
 * *previous* week for several hours every single week. Getting the Warsaw
 * calendar date first via getWarsawDayKey (Intl.DateTimeFormat handles
 * DST correctly), then doing the Monday-of-week arithmetic in a fixed
 * noon-UTC representation of that calendar date, sidesteps DST entirely --
 * there's no local-midnight boundary being crossed during the subtraction.
 */
export function getWeekKey(d: Date = new Date()): string {
  const warsawDayKey = getWarsawDayKey(d);
  const noonUtc = new Date(`${warsawDayKey}T12:00:00Z`);
  const dow = noonUtc.getUTCDay(); // 0=Sun..6=Sat, calendar-correct for that Y-M-D
  const diff = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(noonUtc);
  monday.setUTCDate(monday.getUTCDate() + diff);
  const y = monday.getUTCFullYear();
  const m = String(monday.getUTCMonth() + 1).padStart(2, "0");
  const day = String(monday.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * yyyy-mm-dd calendar day key in Europe/Warsaw, not the device's local time
 * zone or UTC. Mirrors functions/src/domain/xp.ts's getWarsawDayKey exactly
 * -- server-computed streak/rollover fields (lastXpUpdateMonth,
 * lastCompletedAt, etc.) are keyed against Warsaw days now, so a client-side
 * comparison using anything else (UTC via toISOString(), or the device's
 * own local date) can disagree with the server around midnight in either
 * direction (audit G4/G7).
 */
export function getWarsawDayKey(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Warsaw",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

/** yyyy-mm calendar month key in Europe/Warsaw. See getWarsawDayKey above. */
export function getWarsawMonthKey(date: Date = new Date()): string {
  return getWarsawDayKey(date).substring(0, 7);
}

const WARSAW_WEEKDAY_MAP: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/**
 * 0 (Sunday) - 6 (Saturday) day-of-week in Europe/Warsaw, matching
 * Date.prototype.getDay()'s numbering but computed in Warsaw time instead
 * of the device's local time zone (independent review, 2026-09-07: two
 * badge-unlock checks in domain/badges.ts used the device-local getDay(),
 * the same class of bug already fixed elsewhere for quotes.ts/computeStreak
 * -- a habit completed at 23:30 Warsaw Wednesday is still Tuesday for a
 * device several hours west, so that badge silently never unlocks for it).
 */
export function getWarsawDayOfWeek(date: Date = new Date()): number {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Warsaw", weekday: "short" }).format(date);
  return WARSAW_WEEKDAY_MAP[weekday] ?? 0;
}

/**
 * 0-23 hour-of-day in Europe/Warsaw, not the device's local time zone. See
 * getWarsawDayOfWeek above for why this matters for badge-unlock checks.
 *
 * `% 24` guards a real ICU inconsistency across Node/browser versions: at
 * exactly midnight, `hour12: false` formats the hour as "24" on some ICU
 * builds (observed: Node 20 in CI) and "00" on others (observed: Node 22
 * locally) for the identical instant/timeZone -- caught when a CI run
 * failed a test this same local environment passed (independent review
 * follow-up, 2026-09-07).
 */
export function getWarsawHour(date: Date = new Date()): number {
  const hour = parseInt(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Warsaw", hour: "numeric", hour12: false }).format(date),
    10
  );
  return hour % 24;
}

/**
 * A Date object anchored, in the runtime's OWN local time zone, to the
 * Warsaw calendar day encoded in `warsawDayKey` (a yyyy-mm-dd string from
 * getWarsawDayKey above). Constructing it from explicit y/m/d components --
 * not a timestamp -- means .toDateString()/.getDay()/.getMonth() on the
 * result always reproduce that same calendar day on any device, in any
 * timezone, with no further conversion.
 */
export function warsawDayKeyToLocalDate(warsawDayKey: string): Date {
  const [y, m, d] = warsawDayKey.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/**
 * `.toDateString()`-style day-bucket key for `value`'s Europe/Warsaw
 * calendar day (independent review, 2026-09-07). For UI that buckets
 * activity by day (heatmaps) and needs a key consistent with dates
 * generated via warsawDayKeyToLocalDate -- plain `new Date(value).
 * toDateString()` instead buckets by the DEVICE's own local day for that
 * instant, which can disagree with Warsaw right around midnight and
 * silently shift a completion into the wrong day's cell.
 */
export function toWarsawDateKey(value: string | number | Date): string {
  return warsawDayKeyToLocalDate(getWarsawDayKey(new Date(value))).toDateString();
}

/**
 * Deterministic per-user daily "Golden Day" (3x XP) roll -- exact mirror of
 * functions/src/domain/xp.ts's isGoldenDayForUser. Client-side use is
 * display-only (showing "today is golden" before a challenge is drawn or
 * completed); completeChallenge recomputes this independently server-side
 * and never trusts anything the client stored (audit B14).
 *
 * Before this existed, App.tsx rolled Math.random() <= 0.10 at two separate
 * call sites (auth load, and the "new day" challenge-refresh check) and
 * persisted the result to the user doc -- two independent rolls for the
 * same calendar day could disagree with each other AND with what
 * completeChallenge would actually award (audit G4): the preview UI could
 * say "not golden" while the real reward came back tripled, or vice versa.
 */
export function isGoldenDayForUser(uid: string, dayKey: string): boolean {
  const input = `${uid}:${dayKey}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const ratio = (hash >>> 0) / 4294967295;
  return ratio < 0.1;
}

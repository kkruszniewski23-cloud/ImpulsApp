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

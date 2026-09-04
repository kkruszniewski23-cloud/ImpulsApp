export function getWeekKey(d = new Date()): string {
  const date = new Date(d);
  const day = date.getDay();
  // Adjust so Monday is day 1 and Sunday is day 7
  const diff = date.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(date.setDate(diff));
  return monday.toISOString().substring(0, 10);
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

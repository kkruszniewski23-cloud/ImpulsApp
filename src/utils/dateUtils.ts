export function getWeekKey(d = new Date()): string {
  const date = new Date(d);
  const day = date.getDay();
  // Adjust so Monday is day 1 and Sunday is day 7
  const diff = date.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(date.setDate(diff));
  return monday.toISOString().substring(0, 10);
}

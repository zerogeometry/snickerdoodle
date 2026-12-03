/**
 * How long something has waited, leaving out Saturdays and Sundays: the print labs don't make anything then, so a
 * weekend isn't a delay. Counted to the minute, so between weekends it's plain elapsed time. Days are UTC, and bank
 * holidays do count: an alert a little early is the safe side.
 */
export function workingMsBetween(from: Date, to: Date): number {
  let total = 0;
  let at = from.getTime();
  const end = to.getTime();
  while (at < end) {
    const d = new Date(at);
    const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    const until = Math.min(midnight, end);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) total += until - at;
    at = until;
  }
  return total;
}

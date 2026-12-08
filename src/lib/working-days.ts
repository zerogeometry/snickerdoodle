/**
 * UK working days, for delivery dates (founder, 8 Dec 2026: "when is my stuff arriving?").
 * Weekends and England & Wales bank holidays (gov.uk/bank-holidays) don't count: Prodigi's UK labs
 * don't make or dispatch on them, and the post we quote is weekday post.
 *
 * Pure: pass the date in, never read the clock here.
 */

/** England & Wales bank holidays (gov.uk/bank-holidays). Past the last year listed, only weekends are
 * skipped — add the next year's dates here each autumn (gov.uk publishes them well ahead). */
export const UK_BANK_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  '2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28',
  // 2027
  '2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28',
  // 2028
  '2028-01-03', '2028-04-14', '2028-04-17', '2028-05-01', '2028-05-29', '2028-08-28', '2028-12-25', '2028-12-26',
]);

/** The UK calendar date of an instant, as YYYY-MM-DD. */
export function ukIsoDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const toUtc = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 12));
};
const fromUtc = (dt: Date): string => dt.toISOString().slice(0, 10);

/** Is this date (YYYY-MM-DD) a UK working day? */
export function isWorkingDay(iso: string): boolean {
  const dow = toUtc(iso).getUTCDay();
  return dow !== 0 && dow !== 6 && !UK_BANK_HOLIDAYS.has(iso);
}

/** The date `n` working days after `iso` (the day itself is day 0, so a Saturday + 1 = Monday). */
export function addWorkingDays(iso: string, n: number): string {
  const dt = toUtc(iso);
  let left = n;
  while (left > 0) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    if (isWorkingDay(fromUtc(dt))) left -= 1;
  }
  return fromUtc(dt);
}

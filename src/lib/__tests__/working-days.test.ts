import { describe, expect, it } from 'vitest';
import { addWorkingDays, isWorkingDay, UK_BANK_HOLIDAYS, ukIsoDate } from '@/lib/working-days';

describe('UK working days, for delivery dates', () => {
  it('weekends and bank holidays don’t count', () => {
    expect(isWorkingDay('2026-12-07')).toBe(true); // Monday
    expect(isWorkingDay('2026-12-12')).toBe(false); // Saturday
    expect(isWorkingDay('2026-12-25')).toBe(false); // Christmas Day
    expect(isWorkingDay('2026-12-28')).toBe(false); // Boxing Day falls on a Saturday: Monday instead
  });

  it('counts forward from the day itself', () => {
    expect(addWorkingDays('2026-12-07', 0)).toBe('2026-12-07');
    expect(addWorkingDays('2026-12-07', 1)).toBe('2026-12-08');
    expect(addWorkingDays('2026-12-11', 1)).toBe('2026-12-14'); // Friday + 1 = Monday
    expect(addWorkingDays('2026-12-12', 1)).toBe('2026-12-14'); // Saturday + 1 = Monday
    expect(addWorkingDays('2026-12-23', 3)).toBe('2026-12-30'); // over Christmas: 24, (25 sat sun 28) 29, 30
  });

  it('the UK date of an instant is London’s, not UTC’s', () => {
    expect(ukIsoDate(new Date('2026-07-01T23:30:00Z'))).toBe('2026-07-02'); // BST: already the 2nd
    expect(ukIsoDate(new Date('2026-12-01T23:30:00Z'))).toBe('2026-12-01'); // GMT
  });

  it('every listed holiday is a weekday (a typo would hide on a weekend), eight a year', () => {
    for (const d of UK_BANK_HOLIDAYS) expect([0, 6], d).not.toContain(new Date(`${d}T12:00:00Z`).getUTCDay());
    for (const y of ['2026', '2027', '2028']) expect([...UK_BANK_HOLIDAYS].filter((d) => d.startsWith(y)), y).toHaveLength(8);
  });
});

import { describe, expect, it } from 'vitest';
import { workingMsBetween } from '../workingTime';

const hours = (from: string, to: string) => workingMsBetween(new Date(from), new Date(to)) / 3_600_000;

describe('workingMsBetween: elapsed time with Saturdays and Sundays left out', () => {
  it('between weekends it is plain elapsed time', () => {
    expect(hours('2026-11-23T23:59:00Z', '2026-11-26T23:59:00Z')).toBe(72); // Mon → Thu
    expect(hours('2026-11-24T09:00:00Z', '2026-11-24T09:30:00Z')).toBe(0.5);
  });

  it('leaves out the whole weekend, and only the weekend', () => {
    expect(hours('2026-11-27T23:00:00Z', '2026-11-30T01:00:00Z')).toBe(2); // Fri 11pm → Mon 1am
    expect(hours('2026-11-28T10:00:00Z', '2026-11-29T22:00:00Z')).toBe(0); // Sat → Sun
    expect(hours('2026-11-28T10:00:00Z', '2026-11-30T06:00:00Z')).toBe(6); // sent on a Saturday: from Monday
  });

  it('several weekends, and a month and year end', () => {
    expect(hours('2026-12-18T12:00:00Z', '2027-01-04T12:00:00Z')).toBe(11 * 24); // Fri → Mon, three weekends out
  });

  it('never goes backwards', () => {
    expect(hours('2026-11-26T12:00:00Z', '2026-11-26T12:00:00Z')).toBe(0);
    expect(hours('2026-11-26T12:00:00Z', '2026-11-25T12:00:00Z')).toBe(0);
  });
});

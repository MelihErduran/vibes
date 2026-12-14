import { describe, expect, it } from 'vitest';
import {
  canSearch,
  canSpendUnits,
  nextPacificMidnight,
  pacificDay,
  quotaStatus,
  recordSearch,
  recordUnits,
  SEARCHES_PER_DAY,
  SEARCH_MARGIN,
  UNITS_PER_DAY,
  UNIT_MARGIN,
  usageOn,
  type QuotaUsage,
} from './quota';

/** Pacific time is UTC-8 in winter (PST) and UTC-7 in summer (PDT). */
const utc = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min);

describe('pacificDay', () => {
  it.each<[string, number, string]>([
    ['winter noon', utc(2026, 12, 13, 20), '2026-12-13'],
    ['a minute before midnight PST', utc(2026, 12, 14, 7, 59), '2026-12-13'],
    ['midnight PST', utc(2026, 12, 14, 8), '2026-12-14'],
    ['a UTC date ahead of Pacific', utc(2026, 12, 14, 3), '2026-12-13'],
    ['midnight PDT', utc(2026, 7, 1, 7), '2026-07-01'],
    ['a minute before midnight PDT', utc(2026, 7, 1, 6, 59), '2026-06-30'],
    ['new year in Pacific', utc(2027, 1, 1, 8), '2027-01-01'],
    ['the epoch', 0, '1969-12-31'],
  ])('%s', (_, at, day) => {
    expect(pacificDay(at)).toBe(day);
  });
});

describe('nextPacificMidnight', () => {
  it.each<[string, number, number]>([
    ['in winter', utc(2026, 12, 13, 20), utc(2026, 12, 14, 8)],
    ['in summer', utc(2026, 7, 1, 12), utc(2026, 7, 2, 7)],
    ['at midnight itself: the next one', utc(2026, 12, 14, 8), utc(2026, 12, 15, 8)],
    ['a millisecond before midnight', utc(2026, 12, 14, 8) - 1, utc(2026, 12, 14, 8)],
    // 2026-03-08 is 23 hours long in Pacific time: clocks go forward at 2 a.m.
    ['on the day clocks go forward, before 2 a.m.', utc(2026, 3, 8, 9), utc(2026, 3, 9, 7)],
    ['on the day clocks go forward, after', utc(2026, 3, 8, 20), utc(2026, 3, 9, 7)],
    ['the evening before clocks go forward', utc(2026, 3, 8, 7, 30), utc(2026, 3, 8, 8)],
    // 2026-11-01 is 25 hours long: clocks go back at 2 a.m.
    ['on the day clocks go back', utc(2026, 11, 1, 12), utc(2026, 11, 2, 8)],
    ['the evening before clocks go back', utc(2026, 11, 1, 6), utc(2026, 11, 1, 7)],
  ])('%s', (_, at, midnight) => {
    expect(nextPacificMidnight(at)).toBe(midnight);
    expect(pacificDay(midnight)).not.toBe(pacificDay(midnight - 1));
  });
});

describe('the quota guard', () => {
  const NOON = utc(2026, 12, 13, 20);
  const today = (searchesUsed: number, unitsUsed = 0): QuotaUsage => ({
    day: '2026-12-13',
    searchesUsed,
    unitsUsed,
  });

  it('starts every Pacific day from nothing', () => {
    expect(usageOn(null, NOON)).toEqual(today(0));
    expect(usageOn({ day: '2026-12-12', searchesUsed: 95, unitsUsed: 9000 }, NOON)).toEqual(
      today(0),
    );
    expect(usageOn(today(7, 3), NOON)).toEqual(today(7, 3));
  });

  it('allows searches up to the limit less the margin', () => {
    const lastAllowed = SEARCHES_PER_DAY - SEARCH_MARGIN - 1;
    expect(canSearch(null, NOON)).toBe(true);
    expect(canSearch(today(lastAllowed), NOON)).toBe(true);
    expect(canSearch(today(lastAllowed + 1), NOON)).toBe(false);
    expect(canSearch(today(SEARCHES_PER_DAY), NOON)).toBe(false);
    // Yesterday's searches do not count.
    expect(canSearch({ ...today(SEARCHES_PER_DAY), day: '2026-12-12' }, NOON)).toBe(true);
  });

  it('allows units up to the limit less the margin', () => {
    const limit = UNITS_PER_DAY - UNIT_MARGIN;
    expect(canSpendUnits(today(0, limit - 1), NOON, 1)).toBe(true);
    expect(canSpendUnits(today(0, limit - 1), NOON, 2)).toBe(false);
    expect(canSpendUnits(null, NOON, limit + 1)).toBe(false);
  });

  it('records what was spent, starting a new day when the old one is over', () => {
    expect(recordSearch(null, NOON)).toEqual(today(1));
    expect(recordSearch(today(4, 9), NOON)).toEqual(today(5, 9));
    expect(recordUnits(today(4, 9), NOON, 1)).toEqual(today(4, 10));
    expect(recordUnits({ ...today(50, 50), day: '2026-12-12' }, NOON, 1)).toEqual(today(0, 1));
  });

  it("tells the UI today's numbers, the limits it enforces and the next reset", () => {
    expect(quotaStatus(today(12, 40), NOON)).toEqual({
      day: '2026-12-13',
      searchesUsed: 12,
      searchLimit: SEARCHES_PER_DAY - SEARCH_MARGIN,
      unitsUsed: 40,
      unitLimit: UNITS_PER_DAY - UNIT_MARGIN,
      resetsAt: utc(2026, 12, 14, 8),
    });
  });
});

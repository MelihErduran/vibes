/**
 * Arithmetic over the YouTube Data API's daily quota (docs/BRIEF.md, "Resolver", item 3: "a
 * quota guard: when searches run out, show fallback visuals and queue the track for tomorrow").
 *
 * The quota is two buckets, both counted per Google Cloud project and both reset at midnight
 * Pacific time: 100 `search.list` calls a day, and 10,000 units a day for every other method
 * (`videos.list` costs 1 unit for up to 50 ids). Every request sent counts, failed ones
 * included, so the caller records a request before it sends it, not after it succeeds.
 *
 * Pure: the time comes in as epoch milliseconds, and the usage as a plain record the store
 * keeps. A record from an earlier Pacific day counts as nothing used.
 */
import type { QuotaStatus } from '@shared/match';

/** Google's default allowance of `search.list` calls a day. */
export const SEARCHES_PER_DAY = 100;

/** Google's default allowance of units a day for every other method. */
export const UNITS_PER_DAY = 10_000;

/**
 * Units a search also takes from the general bucket. Zero: searches have a bucket of their
 * own. (Under the older scheme a search cost 100 units of the 10,000.)
 */
export const SEARCH_UNIT_COST = 0;

/**
 * Searches held back. Our count can fall short of Google's: a request whose answer was lost, a
 * crash between sending and recording, a clock a minute off at midnight. Five keeps those from
 * ever reaching the hard limit, at the cost of 5% of the day's searches.
 */
export const SEARCH_MARGIN = 5;

/** Units held back, for the same reasons: 2%, which is still about 9,800 `videos.list` calls. */
export const UNIT_MARGIN = 200;

/** Google resets the quota at midnight in this time zone. */
export const QUOTA_TIME_ZONE = 'America/Los_Angeles';

/** What the store keeps: one Pacific day's usage. */
export interface QuotaUsage {
  /** The Pacific date, `YYYY-MM-DD`. */
  readonly day: string;
  readonly searchesUsed: number;
  readonly unitsUsed: number;
}

const PACIFIC = new Intl.DateTimeFormat('en-US', {
  timeZone: QUOTA_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The Pacific wall-clock time at `at`. `at` must be a finite number of epoch milliseconds. */
function pacificWallClock(at: number): WallClock {
  const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
  for (const part of PACIFIC.formatToParts(at)) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 1,
    day: parts.day ?? 1,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** The Pacific date at `at`, `YYYY-MM-DD`. */
export function pacificDay(at: number): string {
  const { year, month, day } = pacificWallClock(at);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** How far Pacific wall-clock time is ahead of UTC at `at`, in milliseconds (negative). */
function pacificOffsetMs(at: number): number {
  const wall = pacificWallClock(at);
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return asUtc - Math.floor(at / 1000) * 1000;
}

/**
 * The first instant after `at` at which the Pacific date changes. Daylight saving changes the
 * clocks at 2 a.m., never at midnight, so midnight always exists exactly once; the offset is
 * read twice in case `at` and the midnight fall on either side of a change.
 */
export function nextPacificMidnight(at: number): number {
  const { year, month, day } = pacificWallClock(at);
  const midnightAsUtc = Date.UTC(year, month - 1, day + 1);
  const guess = midnightAsUtc - pacificOffsetMs(at);
  return midnightAsUtc - pacificOffsetMs(guess);
}

/** `usage` as of `at`: a record from another day counts as nothing used. */
export function usageOn(usage: QuotaUsage | null, at: number): QuotaUsage {
  const day = pacificDay(at);
  return usage?.day === day ? usage : { day, searchesUsed: 0, unitsUsed: 0 };
}

/** Whether one more search may be sent at `at`. */
export function canSearch(usage: QuotaUsage | null, at: number): boolean {
  const today = usageOn(usage, at);
  return (
    today.searchesUsed + 1 <= SEARCHES_PER_DAY - SEARCH_MARGIN &&
    today.unitsUsed + SEARCH_UNIT_COST <= UNITS_PER_DAY - UNIT_MARGIN
  );
}

/** Whether `units` more may be spent at `at` on methods other than search. */
export function canSpendUnits(usage: QuotaUsage | null, at: number, units: number): boolean {
  return usageOn(usage, at).unitsUsed + units <= UNITS_PER_DAY - UNIT_MARGIN;
}

/** The usage after one search sent at `at`. */
export function recordSearch(usage: QuotaUsage | null, at: number): QuotaUsage {
  const today = usageOn(usage, at);
  return {
    day: today.day,
    searchesUsed: today.searchesUsed + 1,
    unitsUsed: today.unitsUsed + SEARCH_UNIT_COST,
  };
}

/** The usage after `units` were spent at `at` on methods other than search. */
export function recordUnits(usage: QuotaUsage | null, at: number, units: number): QuotaUsage {
  const today = usageOn(usage, at);
  return { ...today, unitsUsed: today.unitsUsed + units };
}

/**
 * What the UI is shown. The limits are the ones the guard enforces (margins taken off), so the
 * UI reaches "used up" exactly when searches stop.
 */
export function quotaStatus(usage: QuotaUsage | null, at: number): QuotaStatus {
  const today = usageOn(usage, at);
  return {
    day: today.day,
    searchesUsed: today.searchesUsed,
    searchLimit: SEARCHES_PER_DAY - SEARCH_MARGIN,
    unitsUsed: today.unitsUsed,
    unitLimit: UNITS_PER_DAY - UNIT_MARGIN,
    resetsAt: nextPacificMidnight(at),
  };
}

/**
 * How times are written in the window: the song clock, the debug panel's precise times and
 * drift, and when a clock event happened.
 *
 * Pure and kept out of the components, because the renderer has no DOM test environment: the
 * rounding rules are tested here instead (time-format.test.ts).
 */

/** Whole milliseconds, never negative; anything that is not a finite number counts as 0. */
function wholeMs(seconds: number): number {
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * The song clock: `m:ss`, or `h:mm:ss` from an hour up. Rounds down, like a clock, so a song
 * shows 0:00 for its whole first second.
 */
export function formatClock(seconds: number): string {
  const whole = Math.floor(wholeMs(seconds) / 1000);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = twoDigits(whole % 60);
  return hours > 0 ? `${hours}:${twoDigits(minutes)}:${rest}` : `${minutes}:${rest}`;
}

/** `m:ss.t`, for the debug panel. Rounded to the millisecond first, so 2.3 s reads 0:02.3. */
export function formatPreciseClock(seconds: number): string {
  const tenths = Math.floor(wholeMs(seconds) / 100);
  return `${formatClock(Math.floor(tenths / 10))}.${tenths % 10}`;
}

/** A signed duration in whole milliseconds: `+38 ms`, `-120 ms`, `0 ms`. */
export function formatSignedMs(ms: number): string {
  const rounded = Number.isFinite(ms) ? Math.round(ms) : 0;
  if (rounded === 0) return '0 ms';
  return `${rounded > 0 ? '+' : '-'}${Math.abs(rounded)} ms`;
}

/** Local time of day, `HH:MM`: when YouTube's daily quota starts again, say. */
export function formatHourMinute(epochMs: number): string {
  const date = new Date(epochMs);
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

/** Local time of day with milliseconds, `HH:MM:SS.mmm`: when a clock event happened. */
export function formatTimeOfDay(epochMs: number): string {
  const date = new Date(epochMs);
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}:${twoDigits(date.getSeconds())}.${ms}`;
}

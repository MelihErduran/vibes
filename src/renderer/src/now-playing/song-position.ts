/**
 * The song position the window shows, from the clock anchor the main process sends
 * (src/shared/now-playing.ts). The UI never polls for positions: it extrapolates.
 *
 * Pure, with the time passed in, so it can be tested without a DOM (song-position.test.ts).
 */
import { positionAt, type ClockAnchor } from '@shared/now-playing';

/**
 * Seconds into the song at `nowMs`, for display.
 *
 * `nowMs` comes from a clock that ticks a few times a second and stops while paused, so it
 * can be older than an anchor that has just arrived. Reading the anchor at an earlier time
 * would show the song a moment behind (or at 0:00, after a long pause), so the anchor's own
 * time is the earliest moment ever read. A duration of 0 means "unknown", not "ends at 0".
 */
export function displayPosition(
  anchor: ClockAnchor,
  durationSeconds: number,
  nowMs: number,
): number {
  return positionAt(
    anchor,
    Math.max(nowMs, anchor.at),
    durationSeconds > 0 ? durationSeconds : undefined,
  );
}

/** How much of the song has played, from 0 to 1; 0 when the duration is unknown. */
export function progressFraction(positionSeconds: number, durationSeconds: number): number {
  if (!(durationSeconds > 0) || !Number.isFinite(positionSeconds)) return 0;
  return Math.min(1, Math.max(0, positionSeconds / durationSeconds));
}

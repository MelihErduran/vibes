/**
 * The terms of the sync lock (docs/BRIEF.md, "Sync engine"), shared by the main process, which
 * remembers offsets and the latency setting, and the UI, which steers the player by them.
 *
 *   video time = song position + offset - output latency
 *
 * - The **offset** belongs to one video of one track: how many seconds into the video the song's
 *   0:00 lands. It is negative for a video that leaves out the song's beginning. A video that was
 *   found late changes nothing about it: that only decides where in the video playback starts.
 * - The **output latency** belongs to the listener's headphones or speakers: how long after
 *   Spotify plays a moment it is heard. The video waits for it. One number for the whole app.
 *
 * Pure: no I/O and no clock, so it compiles for both sides.
 */

/** Where an offset comes from, and so how far to trust it. */
export type OffsetOrigin =
  /** The user set it, or said that the guess is right. Stored. */
  | 'user'
  /**
   * vibes expects the song to start with the video: a lyric video or a visualizer as long as the
   * song. Not stored, and nothing to confirm.
   */
  | 'expected'
  /** A first guess (a music video may have an intro). The UI marks the sync as unconfirmed. */
  | 'guess';

export interface VideoOffset {
  /** Seconds into the video where the song's 0:00 lands. May be negative. */
  seconds: number;
  origin: OffsetOrigin;
}

/** Far beyond any real intro: only a bug or a hostile sender goes past it. */
export const MAX_OFFSET_SECONDS = 3_600;

/** More than any Bluetooth headphones; AirPlay speakers buffer about two seconds. */
export const MAX_OUTPUT_LATENCY_SECONDS = 3;

/** The app's sync settings: sent once on request, then whenever they change. */
export interface SyncSettings {
  /** Seconds between Spotify playing a moment and the listener hearing it; 0 for wired. */
  outputLatencySeconds: number;
}

export const DEFAULT_SYNC_SETTINGS: SyncSettings = { outputLatencySeconds: 0 };

/**
 * Where the video should be while the song is at `songSeconds`. Below 0 the video has not begun
 * yet; past its end, it is over. What to do about either is the caller's business.
 */
export function videoPositionFor(
  songSeconds: number,
  offsetSeconds: number,
  outputLatencySeconds: number,
): number {
  return songSeconds + offsetSeconds - outputLatencySeconds;
}

/** Whole milliseconds, so ten nudges of 0.1 s are 1 s and not 0.9999999999999999 s. */
export function roundToMs(seconds: number): number {
  const rounded = Math.round(seconds * 1000) / 1000;
  return rounded === 0 ? 0 : rounded; // never -0
}

// Validation, used on both sides of the bridge: the preload checks what the main process sends
// (`parseVideoOffset` inside a match snapshot, `parseSyncSettings`), and the main process checks
// the numbers the UI sends (`isOffsetSeconds`, `isOutputLatencySeconds`). As with the other
// contracts, a value that fails is dropped, never repaired.

/** Every value of the union, as a table, so adding a value without listing it fails to compile. */
const OFFSET_ORIGINS: Readonly<Record<OffsetOrigin, true>> = {
  user: true,
  expected: true,
  guess: true,
};

function isOneOf<K extends string>(table: Readonly<Record<K, true>>, value: unknown): value is K {
  return typeof value === 'string' && Object.hasOwn(table, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * A number of seconds an offset may be, or move by: finite, and no further from 0 than
 * MAX_OFFSET_SECONDS either way.
 */
export function isOffsetSeconds(value: unknown): value is number {
  return isFiniteNumber(value) && Math.abs(value) <= MAX_OFFSET_SECONDS;
}

/** A number of seconds the output latency may be: finite, from 0 to MAX_OUTPUT_LATENCY_SECONDS. */
export function isOutputLatencySeconds(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value <= MAX_OUTPUT_LATENCY_SECONDS;
}

/**
 * Checks an offset that crossed a process boundary and rebuilds it from the known fields only:
 * unknown fields are dropped, and a missing field, a number out of range or an origin that is
 * not one of the known values makes it invalid (null).
 */
export function parseVideoOffset(value: unknown): VideoOffset | null {
  if (!isRecord(value)) return null;
  const { seconds, origin } = value;
  return isOffsetSeconds(seconds) && isOneOf(OFFSET_ORIGINS, origin) ? { seconds, origin } : null;
}

/** The same for the sync settings. */
export function parseSyncSettings(value: unknown): SyncSettings | null {
  if (!isRecord(value)) return null;
  const { outputLatencySeconds } = value;
  return isOutputLatencySeconds(outputLatencySeconds) ? { outputLatencySeconds } : null;
}

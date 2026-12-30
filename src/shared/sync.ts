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
 * Also what the lock tells the main process about itself (`SyncReport`), for the trace and the
 * smoke check: numbers and fixed words, never a video id, a track or a name.
 *
 * Pure: no I/O and no clock, so it compiles for both sides.
 */
import type { HostCommand } from './player-protocol';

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
  | 'guess'
  /**
   * There is no offset: the clip is another performance of the song (live, a studio session,
   * behind the scenes), so the video plays loosely, from its start and round again, and only
   * pauses with the song. The user's own offset turns it into a locked video.
   */
  | 'loose';

export interface VideoOffset {
  /** Seconds into the video where the song's 0:00 lands. May be negative; 0 when `loose`. */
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

/**
 * What the lock is doing (src/renderer/src/sync/sync-engine.ts), for the stage, the debug panel
 * and the trace.
 */
export type SyncPhase =
  /** No video, no song that goes with it, or a player that is not running yet. */
  | 'idle'
  /** The player is off screen, so it is paused. */
  | 'off-screen'
  /** The song has not reached the video's first frame yet (a negative offset, or latency). */
  | 'before-start'
  /** A video was asked for and is not playing yet. */
  | 'loading'
  /** A seek, a resume, a nudge or an unsettled song clock: the drift means nothing yet. */
  | 'settling'
  | 'locked'
  /** A clip that is not time-locked is playing (`OffsetOrigin`, `loose`). */
  | 'loose'
  /** The song is paused, and so is the video. */
  | 'paused'
  /** The song has gone past the video's end. The stage shows no player. */
  | 'over'
  /** The player could not play the video; the resolver is looking for another. */
  | 'failed';

/** Why a command was sent, for the trace. Never holds an id or a name. */
export type SyncReason =
  | 'load'
  | 'no-video'
  | 'over'
  | 'off-screen'
  /** Back on screen: the player resumes, and is put where the song is. */
  | 'on-screen'
  /** Holding the video at its first frame until the song reaches it, and starting it then. */
  | 'before-start'
  | 'song-paused'
  | 'song-resumed'
  | 'song-seeked'
  | 'offset-changed'
  | 'drift'
  /** A loose clip has come to its end and starts again. */
  | 'loop'
  /** YouTube never answered the last load: the video is loaded again, where the song is by now. */
  | 'stalled'
  | 'unexpected-state';

/** The commands the lock sends the player: all of them but the handshake. */
export type SyncCommandType = Exclude<HostCommand['type'], 'hello'>;

/** A command the lock sent, as far as anyone outside the UI hears of it: never the video's id. */
export interface SyncCommandReport {
  /** Its number (`NumberedCommand.seq`), from 1. */
  seq: number;
  type: SyncCommandType;
  reason: SyncReason;
  /** Seconds into the video: where a load starts or a seek goes. Null for the other commands. */
  seconds: number | null;
}

/**
 * What the lock is doing, sent by the UI to the main process (`PlayerReport` of kind `sync`)
 * whenever it sends a command or its phase changes, and at most once a second besides while it
 * is locked, so that a steady lock can be watched from the trace.
 */
export interface SyncReport {
  /** When the lock made it: epoch milliseconds, by the wall clock. */
  at: number;
  phase: SyncPhase;
  /** The lock's own drift (video minus where it should be, positive: ahead), when it has one. */
  driftMs: number | null;
  /** The offset in force, in milliseconds; null when there is no video. */
  offsetMs: number | null;
  /** The output latency in force, in milliseconds. */
  latencyMs: number;
  /** The command sent in this step, if one was. */
  command: SyncCommandReport | null;
}

/** A day either way: far beyond any real drift, so only a bug or a hostile sender meets it. */
export const MAX_REPORTED_DRIFT_MS = 86_400_000;

// Validation, used on both sides of the bridge: the preload checks what the main process sends
// (`parseVideoOffset` inside a match snapshot, `parseSyncSettings`), and the main process checks
// the numbers the UI sends (`isOffsetSeconds`, `isOutputLatencySeconds`) and its reports
// (`parseSyncReport`). As with the other contracts, a value that fails is dropped, never
// repaired.

/** Every value of each union, as a table, so adding a value without listing it fails to compile. */
const OFFSET_ORIGINS: Readonly<Record<OffsetOrigin, true>> = {
  user: true,
  expected: true,
  guess: true,
  loose: true,
};
const SYNC_PHASES: Readonly<Record<SyncPhase, true>> = {
  idle: true,
  'off-screen': true,
  'before-start': true,
  loading: true,
  settling: true,
  locked: true,
  loose: true,
  paused: true,
  over: true,
  failed: true,
};
const SYNC_REASONS: Readonly<Record<SyncReason, true>> = {
  load: true,
  'no-video': true,
  over: true,
  'off-screen': true,
  'on-screen': true,
  'before-start': true,
  'song-paused': true,
  'song-resumed': true,
  'song-seeked': true,
  'offset-changed': true,
  drift: true,
  loop: true,
  stalled: true,
  'unexpected-state': true,
};
const SYNC_COMMAND_TYPES: Readonly<Record<SyncCommandType, true>> = {
  load: true,
  play: true,
  pause: true,
  stop: true,
  seek: true,
  speed: true,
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

/** A time in a video, as the player protocol allows it: not negative, under 24 h. */
function isVideoSeconds(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && value < 86_400;
}

function parseCommandReport(value: unknown): SyncCommandReport | null {
  if (!isRecord(value)) return null;
  const { seq, type, reason, seconds } = value;
  if (
    !Number.isSafeInteger(seq) ||
    (seq as number) < 1 ||
    !isOneOf(SYNC_COMMAND_TYPES, type) ||
    !isOneOf(SYNC_REASONS, reason)
  ) {
    return null;
  }
  // A load and a seek say where in the video; the other commands have no time to say.
  const timed = type === 'load' || type === 'seek';
  if (timed ? !isVideoSeconds(seconds) : seconds !== null) return null;
  return { seq: seq as number, type, reason, seconds: timed ? (seconds as number) : null };
}

/**
 * Checks a report from the UI and rebuilds it from the known fields only: unknown fields are
 * dropped at every level, and a missing field, a number out of range (a drift past
 * MAX_REPORTED_DRIFT_MS, an offset or latency past its own limit, in milliseconds), a word that
 * is not one of the known values, or a time where none belongs makes it invalid (null).
 */
export function parseSyncReport(value: unknown): SyncReport | null {
  if (!isRecord(value)) return null;
  const { at, phase, driftMs, offsetMs, latencyMs } = value;
  if (
    !isFiniteNumber(at) ||
    !isOneOf(SYNC_PHASES, phase) ||
    !(
      driftMs === null ||
      (isFiniteNumber(driftMs) && Math.abs(driftMs) <= MAX_REPORTED_DRIFT_MS)
    ) ||
    !(offsetMs === null || (isFiniteNumber(offsetMs) && isOffsetSeconds(offsetMs / 1000))) ||
    !isFiniteNumber(latencyMs) ||
    !isOutputLatencySeconds(latencyMs / 1000)
  ) {
    return null;
  }
  if (value.command === null) return { at, phase, driftMs, offsetMs, latencyMs, command: null };
  const command = parseCommandReport(value.command);
  return command ? { at, phase, driftMs, offsetMs, latencyMs, command } : null;
}

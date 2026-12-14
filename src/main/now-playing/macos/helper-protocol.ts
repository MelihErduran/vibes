/**
 * The lines the macOS now-playing helper (spotify-helper.jxa.js) prints, and what they mean as
 * NowPlayingSamples.
 *
 * The helper reports what Spotify said, raw. Every judgement is made here, where it can be
 * unit-tested without Spotify: which track ids get a video (ads and podcast episodes do not; ads
 * cannot even be produced on demand with a Premium account), the unit of `duration`, and whether
 * a reading can be trusted. What M0 measured is in docs/DECISIONS.md, D-011.
 *
 * Pure: no I/O and no clock. Input from the helper is `unknown` until it has been checked.
 */
import type { IdleReason, TrackInfo, UnavailableReason } from '@shared/now-playing';
import type { NowPlayingSample, PlayerState } from '../source';

// ---- Pacing ---------------------------------------------------------------------------------

/** How the helper paces itself. Passed to it as JSON on its command line. */
export interface HelperConfig {
  /** Between readings while a track vibes can show a video for is playing (the brief: 4 Hz). */
  playingMs: number;
  /**
   * The same track, paused or stopped. Spotify's change notification wakes the helper at once
   * (`pollNow`), so this only matters if a change comes without one.
   */
  pausedMs: number;
  /**
   * No track, an ad, an episode or an id vibes does not know: nothing to keep in sync. Also when
   * a first no-track reading is confirmed or put right: keep it above NO_TRACK_CONFIRM_MS, or a
   * genuine no-track waits a second reading to be reported.
   */
  idleMs: number;
  /** Spotify is not running. Looking for it is cheap, but pointless to do fast. */
  notRunningMs: number;
  /** macOS refused the "control Spotify" permission: try again slowly, in case it is granted. */
  notAuthorizedMs: number;
  /** After any other error. */
  errorMs: number;
  /** After a reading was dropped because it straddled a track change (D-011)... */
  retryMs: number;
  /** ...but no more than this many times in a row. */
  maxRetries: number;
  /** Metadata is read again this often for the same track, in case a line was lost. */
  metadataRefreshMs: number;
  /** Id schemes (`spotify:<scheme>:...`) vibes may show a video for: polled fast, metadata read. */
  videoSchemes: readonly string[];
}

export const HELPER_CONFIG: HelperConfig = {
  playingMs: 250,
  pausedMs: 500,
  idleMs: 1000,
  notRunningMs: 2000,
  notAuthorizedMs: 5000,
  errorMs: 1000,
  retryMs: 50,
  maxRetries: 3,
  metadataRefreshMs: 30_000,
  videoSchemes: ['track', 'local'],
};

// ---- Lines ----------------------------------------------------------------------------------

/** Track metadata as the helper read it. Any field may be missing. */
export interface RawTrack {
  name: string | null;
  artist: string | null;
  album: string | null;
  albumArtist: string | null;
  /** Unconverted: see `durationSeconds`. */
  duration: number | null;
  artworkUrl: string | null;
}

/** A position, and the clock read just before (`t0`) and after (`t1`) it, in epoch ms. */
export interface PositionReading {
  position: number;
  t0: number;
  t1: number;
}

export interface SampleMessage {
  type: 'sample';
  state: PlayerState;
  /** Spotify's track id, or null when there is no current track. */
  id: string | null;
  /**
   * Null when there is no track (the helper reads no position then), or when the position or
   * either clock reading is missing or not a number.
   */
  reading: PositionReading | null;
  /** Present when the helper (re)read the metadata, which it does when the id changes. */
  track: RawTrack | null;
  at: number;
}

export type HelperMessage =
  | { type: 'hello'; at: number }
  /** The next Apple event may wait for the user to answer macOS's permission prompt. */
  | { type: 'connecting'; at: number }
  | { type: 'not-running'; at: number }
  /** An Apple event failed. `number` is the Apple event error number, when there was one. */
  | { type: 'error'; number: number | null; message: string; at: number }
  | SampleMessage;

/** Longest line accepted. A sample line is a few hundred bytes. */
export const MAX_LINE_LENGTH = 64 * 1024;

/**
 * Returns a function that takes stdout as it arrives, in chunks of any size, and returns the
 * complete lines so far. A line split across chunks comes out once it is complete.
 */
export function lineSplitter(): (chunk: string) => string[] {
  let pending = '';
  return (chunk) => {
    pending += chunk;
    const parts = pending.split('\n');
    pending = parts.pop() ?? '';
    // A runaway line is garbage; what follows it will fail to parse and be reported.
    if (pending.length > MAX_LINE_LENGTH) pending = '';
    return parts
      .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
      .filter((line) => line.trim() !== '' && line.length <= MAX_LINE_LENGTH);
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function isPlayerState(value: unknown): value is PlayerState {
  return value === 'playing' || value === 'paused' || value === 'stopped';
}

/** Lenient: a field that is missing or of the wrong type becomes null, the rest is kept. */
function parseRawTrack(value: unknown): RawTrack | null {
  if (!isRecord(value)) return null;
  return {
    name: stringOrNull(value.name),
    artist: stringOrNull(value.artist),
    album: stringOrNull(value.album),
    albumArtist: stringOrNull(value.albumArtist),
    duration: finiteOrNull(value.duration),
    artworkUrl: stringOrNull(value.artworkUrl),
  };
}

function parseSample(value: Record<string, unknown>, at: number): SampleMessage | null {
  const { state, id } = value;
  if (!isPlayerState(state)) return null;
  if (id !== null && typeof id !== 'string') return null;
  const position = finiteOrNull(value.position);
  const t0 = finiteOrNull(value.t0);
  const t1 = finiteOrNull(value.t1);
  return {
    type: 'sample',
    state,
    id: id === '' ? null : id,
    reading: position !== null && t0 !== null && t1 !== null ? { position, t0, t1 } : null,
    track: parseRawTrack(value.track),
    at,
  };
}

/** One line from the helper, checked. Null for anything that is not a line it would print. */
export function parseHelperMessage(line: string): HelperMessage | null {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  const at = finiteOrNull(value.at);
  if (at === null) return null;
  switch (value.type) {
    case 'hello':
    case 'connecting':
    case 'not-running':
      return { type: value.type, at };
    case 'error':
      return {
        type: 'error',
        number: finiteOrNull(value.number),
        message: stringOrNull(value.message) ?? '',
        at,
      };
    case 'sample':
      return parseSample(value, at);
    default:
      return null;
  }
}

// ---- Meaning --------------------------------------------------------------------------------

/** errAEEventNotPermitted: the user refused "control Spotify"; -1744: macOS would have to ask. */
export const NOT_AUTHORIZED_ERRORS: readonly number[] = [-1743, -1744];

/**
 * Spotify is gone or not ready to answer: procNotFound, connectionInvalid, and the error JXA
 * gives for an event sent to a dead pid (D-011). The helper looks for Spotify again before it
 * reports any error, so these arrive only while Spotify is starting up or shutting down.
 */
export const NOT_RUNNING_ERRORS: readonly number[] = [-600, -609, -2700];

/** What an Apple event error says about Spotify, or null for an error that explains nothing. */
export function unavailableReasonFor(
  errorNumber: number | null,
): Exclude<UnavailableReason, 'starting' | 'source-failed'> | null {
  if (errorNumber === null) return null;
  if (NOT_AUTHORIZED_ERRORS.includes(errorNumber)) return 'not-authorized';
  if (NOT_RUNNING_ERRORS.includes(errorNumber)) return 'not-running';
  return null;
}

/**
 * What kind of thing a Spotify id names. Ads and podcast episodes get no video. Any other id
 * that is there (a scheme vibes does not know, such as an audiobook chapter or something new, or
 * not a `spotify:` id at all) gets none either, and is reported as `unsupported`: something is
 * playing, so saying "nothing is playing" would be wrong, and searching YouTube for something
 * that is not a song would be pointless. Only a missing or empty id means no track.
 */
export function classifyTrackId(
  id: string | null,
): { kind: TrackInfo['kind'] } | { idle: IdleReason } {
  if (id === null || id === '') return { idle: 'no-track' };
  const parts = id.split(':');
  if (parts.length < 3 || parts[0]?.toLowerCase() !== 'spotify') return { idle: 'unsupported' };
  switch (parts[1]?.toLowerCase()) {
    case 'track':
      return { kind: 'track' };
    case 'local':
      return { kind: 'local' };
    case 'ad':
      return { idle: 'ad' };
    case 'episode':
      return { idle: 'episode' };
    default:
      return { idle: 'unsupported' };
  }
}

/** The range of believable track lengths. Outside it, a duration only makes sense in another unit. */
export const DURATION_LIMITS_SECONDS = { min: 1, max: 24 * 60 * 60 } as const;

/**
 * Spotify's `duration`, in seconds, or null if it cannot be believed. Spotify reports
 * milliseconds although its scripting dictionary says seconds (D-011); this is the only place
 * that converts it. A value that is under a second once read as milliseconds would make sense
 * only in seconds (Spotify fixing its dictionary, say), so it is refused rather than guessed at.
 */
export function durationSeconds(raw: number | null): number | null {
  if (raw === null || !Number.isFinite(raw)) return null;
  const seconds = raw / 1000;
  return seconds >= DURATION_LIMITS_SECONDS.min && seconds <= DURATION_LIMITS_SECONDS.max
    ? seconds
    : null;
}

/**
 * How far past the reported duration a position may be before the reading is distrusted.
 * Measured: the last reading of a track was at most at its duration, with crossfade on (D-011).
 */
export const POSITION_MARGIN_SECONDS = 3;

/**
 * A position read that took longer than this cannot be dated well enough to sync a video to:
 * its time is known to ±half of it. Measured: 5 to 8 ms (D-011).
 */
export const MAX_POSITION_READ_MS = 250;

/**
 * Why a sample line produced no sample. Each is about one reading, which the next may put
 * right; what is wrong with the track itself is reported as a sample (see `DecodeNote`).
 */
export type DropReason =
  /**
   * A reading of no track that has not lasted yet. Spotify says "stopped, no track" for a moment
   * while it quits (before its process exits) and while it starts (before its track has loaded),
   * and a Spotify that is up and settled always has a current track, so a short spell of it is
   * almost always one of those moments. No track is reported only once a run of no-track
   * readings, with no other line from the helper between them, has lasted
   * `NO_TRACK_CONFIRM_MS`. By time, not by count: Spotify announces the moment with a change
   * notification, which wakes the helper (`pollNow`) for a second reading a few milliseconds
   * after the first. Expected at every quit and launch: not a problem.
   */
  | 'unconfirmed'
  /** A track with no metadata yet: lost, or still to come. */
  | 'no-metadata'
  /** No position, a negative one, or a clock that ran backwards. */
  | 'bad-position'
  /** Further past the end of the track than crossfade or rounding explains. */
  | 'position-past-end'
  | 'slow-read';

/**
 * Something about a sample that the sample does not say, for the log. So far one thing: a song
 * whose duration cannot be believed (missing, or sensible only in another unit; see
 * `durationSeconds`). No reading of it can be trusted, and dropping them all would leave the
 * previous song on screen, so it is reported as `unsupported`, which on its own looks just like
 * an audiobook chapter. The note keeps the reason and what Spotify gave.
 */
export interface DecodeNote {
  reason: 'bad-duration';
  /** The song's Spotify id. */
  id: string;
  /** The duration as Spotify gave it, unconverted. */
  duration: number | null;
}

/**
 * How long a run of no-track readings must have lasted, from its first reading to the current
 * one, before no track is reported (DropReason `'unconfirmed'`). Measured in five live runs, the
 * "no track" of a starting Spotify lasted 124 to 246 ms, and that of a quitting one under 280 ms
 * (its process is gone by then). The helper's next ordinary reading comes `idleMs` (1000 ms)
 * after the first, give or take the few ms a reading takes, and it has to be able to confirm,
 * or a genuine no-track would take two seconds to show. 750 ms is more than two and a half times
 * the longest transition seen, and 250 ms clear of that reading.
 */
export const NO_TRACK_CONFIRM_MS = 750;

export type Decoded =
  | {
      sample: NowPlayingSample;
      /** Present on every sample it applies to; the runner leaves out repeats when it logs. */
      note?: DecodeNote;
    }
  | { dropped: DropReason };

function artworkUrl(raw: string | null): string | null {
  if (raw === null || raw === '') return null;
  try {
    return new URL(raw).protocol === 'https:' ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Turns sample lines into samples. Show it every line from its helper, in order, not only the
 * samples: how it judges a reading can depend on the lines before it (see `'unconfirmed'`).
 */
export interface SampleDecoder {
  (message: SampleMessage): Decoded;
  /** Any other line has nothing to decode (null), but it ends a run of no-track readings. */
  (message: HelperMessage): Decoded | null;
}

/**
 * Returns a decoder for one helper process; use a new one for each. It remembers the metadata
 * of the last track it was sent, because the helper sends metadata only when the track changes,
 * and when the current run of no-track readings began.
 */
export function sampleDecoder(): SampleDecoder {
  let metadata: { id: string; track: RawTrack } | null = null;
  /** `at` of the first of the no-track readings in a row, or null when the last line was not one. */
  let noTrackSince: number | null = null;

  function decodeSample(message: SampleMessage): Decoded {
    const { id, state, reading } = message;
    const idle = (reason: IdleReason): NowPlayingSample => ({
      kind: 'idle',
      reason,
      state,
      at: message.at,
    });
    if (id === null) {
      noTrackSince ??= message.at;
      // A reading dated at or before the first of the run (a clock that went back) confirms
      // nothing.
      return message.at - noTrackSince >= NO_TRACK_CONFIRM_MS
        ? { sample: idle('no-track') }
        : { dropped: 'unconfirmed' };
    }
    noTrackSince = null;
    const what = classifyTrackId(id);
    if ('idle' in what) return { sample: idle(what.idle) };

    // Kept even if this reading is dropped: it describes the track, not the moment.
    if (message.track !== null) metadata = { id, track: message.track };
    if (metadata?.id !== id) return { dropped: 'no-metadata' };
    const raw = metadata.track;
    const duration = durationSeconds(raw.duration);
    if (duration === null) {
      // Newer metadata for the same track (the helper re-reads it now and then) can still
      // turn this into a song.
      return {
        sample: idle('unsupported'),
        note: { reason: 'bad-duration', id, duration: raw.duration },
      };
    }

    if (reading === null) return { dropped: 'bad-position' };
    const { position, t0, t1 } = reading;
    if (position < 0 || t1 < t0) return { dropped: 'bad-position' };
    if (t1 - t0 > MAX_POSITION_READ_MS) return { dropped: 'slow-read' };
    if (position > duration + POSITION_MARGIN_SECONDS) return { dropped: 'position-past-end' };

    const track: TrackInfo = {
      uri: id,
      kind: what.kind,
      name: raw.name ?? '',
      artist: raw.artist ?? '',
      album: raw.album ?? '',
      albumArtist: raw.albumArtist ?? '',
      durationSeconds: duration,
      artworkUrl: artworkUrl(raw.artworkUrl),
    };
    return { sample: { kind: 'track', track, state, position, at: (t0 + t1) / 2 } };
  }

  function decode(message: SampleMessage): Decoded;
  function decode(message: HelperMessage): Decoded | null;
  function decode(message: HelperMessage): Decoded | null {
    if (message.type === 'sample') return decodeSample(message);
    noTrackSince = null;
    return null;
  }
  return decode;
}

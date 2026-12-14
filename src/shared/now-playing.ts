/**
 * What the app knows about the song that is playing, in the form that crosses from the main
 * process to the UI.
 *
 * The main process does not stream positions. It sends a clock anchor ("the song was at
 * `position` seconds at time `at`") whenever something changes, and both sides work out the
 * position in between with `positionAt`. The preload checks every snapshot it is given with
 * `parseNowPlayingSnapshot` before the UI sees it. Pure: no I/O and no clock of its own, so it
 * compiles for both the main process and the UI.
 */

/** A song vibes can look for a video for. */
export interface TrackInfo {
  /** `spotify:track:...` or `spotify:local:...`. */
  uri: string;
  /** Local files have no catalogue id; they are matched by title and artist. */
  kind: 'track' | 'local';
  name: string;
  artist: string;
  album: string;
  albumArtist: string;
  /** Seconds. Shorter than the catalogue's duration by the crossfade time when crossfade is on (D-011). */
  durationSeconds: number;
  /** Album art, when Spotify has one for the track. */
  artworkUrl: string | null;
}

/** The song's position at one moment, and whether it is advancing. */
export interface ClockAnchor {
  /** Seconds into the song at `at`. */
  position: number;
  /** Epoch milliseconds. */
  at: number;
  /** While false the position stays at `position`. */
  playing: boolean;
}

/** Why there is nothing to read from the player. */
export type UnavailableReason =
  /** Nothing has been heard from the source yet. */
  | 'starting'
  | 'not-running'
  /** macOS refused the "control Spotify" permission. */
  | 'not-authorized'
  /**
   * The player cannot be read reliably at the moment: the helper that reads it failed, or the
   * player keeps answering with errors or readings that cannot be trusted. vibes keeps trying,
   * restarting its helper if that is what failed.
   */
  | 'source-failed';

/** Why the player is running with nothing vibes shows a video for. */
export type IdleReason =
  | 'no-track'
  | 'ad'
  | 'episode'
  /**
   * Spotify is playing something that is not a song vibes can follow: an id of a kind vibes does
   * not know (an audiobook chapter, say), or a song whose duration cannot be believed.
   */
  | 'unsupported';

export type Playback =
  | { status: 'unavailable'; reason: UnavailableReason }
  | { status: 'idle'; reason: IdleReason }
  | { status: 'track'; track: TrackInfo; anchor: ClockAnchor };

/** What the song clock noticed. `seek` is a jump within one track, never a track change. */
export type ClockEventType = 'track' | 'play' | 'pause' | 'seek' | 'lost' | 'found';

export interface ClockEventInfo {
  type: ClockEventType;
  /** Epoch milliseconds. */
  at: number;
}

/** The whole state the UI gets: sent once on request, then whenever it changes. */
export interface NowPlayingSnapshot {
  playback: Playback;
  /** The most recent event, for the debug panel. */
  lastEvent: ClockEventInfo | null;
}

export const INITIAL_SNAPSHOT: NowPlayingSnapshot = {
  playback: { status: 'unavailable', reason: 'starting' },
  lastEvent: null,
};

/**
 * Seconds into the song at `nowMs`, never below 0 and, when the duration is given, never
 * beyond it.
 */
export function positionAt(anchor: ClockAnchor, nowMs: number, durationSeconds?: number): number {
  const elapsed = anchor.playing ? (nowMs - anchor.at) / 1000 : 0;
  const position = Math.max(0, anchor.position + elapsed);
  return durationSeconds === undefined ? position : Math.min(position, durationSeconds);
}

// Validation. The UI checks every snapshot it is sent (the preload drops what fails), so a
// bug in the main process shows up as a dropped message rather than as a broken page.

/** Every value of each union, as a table, so adding a value without listing it fails to compile. */
const UNAVAILABLE_REASONS: Readonly<Record<UnavailableReason, true>> = {
  starting: true,
  'not-running': true,
  'not-authorized': true,
  'source-failed': true,
};
const IDLE_REASONS: Readonly<Record<IdleReason, true>> = {
  'no-track': true,
  ad: true,
  episode: true,
  unsupported: true,
};
const CLOCK_EVENT_TYPES: Readonly<Record<ClockEventType, true>> = {
  track: true,
  play: true,
  pause: true,
  seek: true,
  lost: true,
  found: true,
};
const TRACK_KINDS: Readonly<Record<TrackInfo['kind'], true>> = { track: true, local: true };

function isOneOf<K extends string>(table: Readonly<Record<K, true>>, value: unknown): value is K {
  return typeof value === 'string' && Object.hasOwn(table, value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Album art may only come from an https: URL; anything else is treated as "no artwork". */
function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function parseTrackInfo(value: unknown): TrackInfo | null {
  if (!isRecord(value)) return null;
  const { uri, kind, name, artist, album, albumArtist, durationSeconds, artworkUrl } = value;
  if (
    typeof uri !== 'string' ||
    !isOneOf(TRACK_KINDS, kind) ||
    typeof name !== 'string' ||
    typeof artist !== 'string' ||
    typeof album !== 'string' ||
    typeof albumArtist !== 'string' ||
    !isFiniteNumber(durationSeconds) ||
    durationSeconds < 0 ||
    !(artworkUrl === null || (typeof artworkUrl === 'string' && isHttpsUrl(artworkUrl)))
  ) {
    return null;
  }
  return { uri, kind, name, artist, album, albumArtist, durationSeconds, artworkUrl };
}

/**
 * `position` may be any finite number: `positionAt` never reports less than 0, and dropping
 * the whole snapshot over a slightly negative anchor would freeze the UI instead.
 */
function parseClockAnchor(value: unknown): ClockAnchor | null {
  if (!isRecord(value)) return null;
  const { position, at, playing } = value;
  if (!isFiniteNumber(position) || !isFiniteNumber(at) || typeof playing !== 'boolean') return null;
  return { position, at, playing };
}

function parsePlayback(value: unknown): Playback | null {
  if (!isRecord(value)) return null;
  switch (value.status) {
    case 'unavailable':
      return isOneOf(UNAVAILABLE_REASONS, value.reason)
        ? { status: 'unavailable', reason: value.reason }
        : null;
    case 'idle':
      return isOneOf(IDLE_REASONS, value.reason) ? { status: 'idle', reason: value.reason } : null;
    case 'track': {
      const track = parseTrackInfo(value.track);
      const anchor = parseClockAnchor(value.anchor);
      return track && anchor ? { status: 'track', track, anchor } : null;
    }
    default:
      return null;
  }
}

function parseClockEvent(value: unknown): ClockEventInfo | null {
  if (!isRecord(value)) return null;
  const { type, at } = value;
  return isOneOf(CLOCK_EVENT_TYPES, type) && isFiniteNumber(at) ? { type, at } : null;
}

/**
 * Checks a snapshot that crossed a process boundary and rebuilds it from the known fields
 * only: unknown fields are dropped, and anything missing, of the wrong type, not finite, or
 * not one of the known values makes the whole snapshot invalid (null).
 */
export function parseNowPlayingSnapshot(value: unknown): NowPlayingSnapshot | null {
  if (!isRecord(value)) return null;
  const playback = parsePlayback(value.playback);
  if (!playback) return null;
  if (value.lastEvent === null) return { playback, lastEvent: null };
  const lastEvent = parseClockEvent(value.lastEvent);
  return lastEvent ? { playback, lastEvent } : null;
}

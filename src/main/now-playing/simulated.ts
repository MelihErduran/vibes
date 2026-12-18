/**
 * A made-up song, for the smoke check (src/main/smoke.ts): it runs ad-hoc signed builds, which
 * macOS would ask the "control Spotify" question for after every rebuild (docs/DECISIONS.md,
 * D-013), so a smoke run reads nothing from Spotify. This stands in for `startNowPlaying`
 * (start.ts), and the check plays, pauses and seeks it to see the video follow.
 *
 * It is a NowPlayingSource run by the real engine and song clock, not a maker of snapshots of
 * its own. It reads out where the song is, as the macOS helper reads Spotify: at the helper's
 * rates, and at once after each command, as Spotify's notification makes the app look. So the
 * anchors and events the UI gets are those the app would send for a Spotify doing the same,
 * thresholds included: a seek of under a second while playing moves the anchor without an event.
 *
 * One way the real Spotify misleads the clock can be switched on (`stallMs`, D-027). After play,
 * and after a seek while playing, Spotify says "playing" at the new position at once, but the
 * position stays put for 75 to 350 ms. The clock's first anchor is ahead by that much, and the
 * clock corrects it by itself about half a second later, with a new anchor and no event. The
 * sync lock must not chase that.
 *
 * The smoke check's song is FIXED_TRACK_URI, the track the smoke run's fixed match names
 * (resolver/fixed.ts). It plays on repeat, as Spotify's "repeat one" does: past its end it starts
 * again, which the clock reports as a seek back to the start.
 *
 * Demo mode (src/main/demo/) plays a list of real songs instead, nobody's Spotify being read:
 * past the end of one the next starts from 0, which the clock reports as a new track, and after
 * the last the first, as Spotify's "repeat all" does. `next` skips to the next one.
 *
 * Plain TypeScript, no Electron: the time and the timers are given, and every snapshot goes to
 * `onSnapshot` for the caller to send.
 */
import type { TrackInfo } from '@shared/now-playing';
import { FIXED_TRACK_URI } from '../resolver/fixed';
import { createNowPlayingEngine, type NowPlayingEngineOptions } from './engine';
import { HELPER_CONFIG } from './macos/helper-protocol';
import type { NowPlayingSample, NowPlayingSource } from './source';
import type { NowPlaying } from './start';

/** Four minutes: the smoke video (M7lc1UVf-VE, about 22 minutes) is longer than the song. */
export const SIMULATED_TRACK: TrackInfo = {
  uri: FIXED_TRACK_URI,
  kind: 'track',
  name: 'Simulated song',
  artist: 'vibes',
  album: 'Smoke check',
  albumArtist: 'vibes',
  durationSeconds: 240,
  artworkUrl: null,
};

/** What the smoke check, and the demo, can do to the song. Each command is read out at once. */
export interface SongControl {
  /** Plays on from where the song is. Nothing happens if it is playing. */
  play(): void;
  /** Pauses where the song is. Nothing happens if it is paused. */
  pause(): void;
  /** Moves to `seconds` into the song (kept within it), playing or paused as before. */
  seek(seconds: number): void;
  /**
   * On to the start of the next song in the list, playing or paused as before; with one song,
   * back to its start.
   */
  next(): void;
  /**
   * Where the song really is now, in seconds: what would be heard. With `stallMs` set, the
   * anchor the UI has is ahead of this for about half a second after play and after a seek.
   */
  position(): number;
}

export interface SimulatedSong extends NowPlaying, SongControl {}

/** A timer, as far as the song needs one. Tests pass their own. */
export interface SongTimers {
  set(run: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

/** What the engine is given (where snapshots and events go), and the song's own settings. */
export interface SimulatedSongOptions extends Omit<NowPlayingEngineOptions, 'source'> {
  /**
   * The songs, played in turn and from the first, round and round. SIMULATED_TRACK alone, the
   * default, is the smoke check's song on repeat. Each must last longer than 0 s.
   */
  tracks?: readonly TrackInfo[];
  /** Seconds into the first song it starts playing from. */
  startPosition: number;
  /**
   * How long the position stays put after play and after a seek while playing, while the song
   * already says it is playing: 75 to 350 ms for the real Spotify (D-027). 0, the default, is
   * a song that moves at once.
   */
  stallMs?: number;
  /** Epoch milliseconds. */
  now: () => number;
  timers: SongTimers;
}

/**
 * Where the list is: at `position` into song number `index` from `at` on, advancing while
 * `playing`. During a stall `at` is still to come, and until then the song stays at `position`.
 */
interface SongState {
  readonly index: number;
  readonly position: number;
  readonly at: number;
  readonly playing: boolean;
}

/** Where a list of songs is: which song, and how far into it. */
interface Place {
  readonly index: number;
  readonly position: number;
}

/** Song number `index`, which the list has: every index here is kept within it. */
function trackAt(tracks: readonly TrackInfo[], index: number): TrackInfo {
  const track = tracks[index];
  if (track === undefined) throw new RangeError(`No song ${index} in a list of ${tracks.length}`);
  return track;
}

/**
 * Where `song` is at `now`. Pure. Past the end of a song the next starts from 0, and after the
 * last the first, however many ends were passed (a Mac asleep for an hour, say).
 */
function placeOf(tracks: readonly TrackInfo[], song: SongState, now: number): Place {
  if (!song.playing) return { index: song.index, position: song.position };
  let index = song.index;
  let position = song.position + Math.max(0, now - song.at) / 1000;
  const total = tracks.reduce((sum, track) => sum + track.durationSeconds, 0);
  // Whole rounds of the list change nothing; what is left crosses each song at most once.
  const elapsedPastFirst = position - trackAt(tracks, index).durationSeconds;
  if (elapsedPastFirst >= total) position -= Math.floor(elapsedPastFirst / total) * total;
  while (position >= trackAt(tracks, index).durationSeconds) {
    position -= trackAt(tracks, index).durationSeconds;
    index = (index + 1) % tracks.length;
  }
  return { index, position };
}

/** A position the song has. A number that is not finite is a bug in the caller, so it throws. */
function within(track: TrackInfo, seconds: number): number {
  if (!Number.isFinite(seconds)) throw new RangeError(`Not a position in the song: ${seconds}`);
  return Math.min(track.durationSeconds, Math.max(0, seconds));
}

/** Starts the first song playing from `startPosition`, and its engine with it. */
export function createSimulatedSong(options: SimulatedSongOptions): SimulatedSong {
  const {
    tracks = [SIMULATED_TRACK],
    startPosition,
    stallMs = 0,
    now,
    timers,
    ...engineOptions
  } = options;
  if (tracks.length === 0 || tracks.some((track) => !(track.durationSeconds > 0))) {
    throw new RangeError('Every simulated song must last longer than 0 s');
  }
  let song: SongState = {
    index: 0,
    position: within(trackAt(tracks, 0), startPosition),
    at: now(),
    playing: true,
  };
  /** Set while the source runs. */
  let onSample: ((sample: NowPlayingSample) => void) | null = null;
  let nextReading: unknown = null;
  let lastAt = Number.NEGATIVE_INFINITY;

  const cancelNextReading = (): void => {
    if (nextReading !== null) timers.clear(nextReading);
    nextReading = null;
  };

  /**
   * Reads the song out now, and again at the helper's rate. A reading is never dated at or
   * before the one before, which the clock would drop as a duplicate: a command in the same
   * millisecond as a reading is read out a millisecond later, where the song is by then.
   */
  const read = (): void => {
    if (onSample === null) return;
    cancelNextReading();
    const at = Math.max(now(), lastAt + 1);
    lastAt = at;
    const { index, position } = placeOf(tracks, song, at);
    const sample: NowPlayingSample = {
      kind: 'track',
      track: trackAt(tracks, index),
      state: song.playing ? 'playing' : 'paused',
      position,
      at,
    };
    // Scheduled before delivering, so that a listener that stops everything stops this too.
    nextReading = timers.set(read, song.playing ? HELPER_CONFIG.playingMs : HELPER_CONFIG.pausedMs);
    onSample(sample);
  };

  const source: NowPlayingSource = {
    start(listener) {
      onSample = listener;
      read();
    },
    stop() {
      onSample = null;
      cancelNextReading();
    },
    pollNow: read,
  };
  const engine = createNowPlayingEngine({ ...engineOptions, source });
  engine.start();

  /** Changes the song and reads it out. Nothing happens once stopped. */
  const change = (next: (at: number) => SongState | null): void => {
    if (onSample === null) return;
    const changed = next(now());
    if (changed === null) return;
    song = changed;
    read();
  };

  /** Where the list is at `at`, as a state that starts there. */
  const settled = (at: number): SongState => ({
    ...placeOf(tracks, song, at),
    at,
    playing: song.playing,
  });

  return {
    current: () => engine.current(),
    stop() {
      engine.stop();
    },
    play() {
      change((at) => (song.playing ? null : { ...settled(at), at: at + stallMs, playing: true }));
    },
    pause() {
      change((at) => (song.playing ? { ...settled(at), playing: false } : null));
    },
    seek(seconds) {
      if (!Number.isFinite(seconds)) throw new RangeError(`Not a position in the song: ${seconds}`);
      change((at) => {
        const { index } = settled(at);
        const position = within(trackAt(tracks, index), seconds);
        return { index, position, at: song.playing ? at + stallMs : at, playing: song.playing };
      });
    },
    next() {
      change((at) => {
        const index = (settled(at).index + 1) % tracks.length;
        return { index, position: 0, at: song.playing ? at + stallMs : at, playing: song.playing };
      });
    },
    position: () => placeOf(tracks, song, now()).position,
  };
}

/**
 * The song clock: turns the readings of a NowPlayingSource into what the UI is sent, a
 * `Playback` whose clock anchor lets anyone work out the song's position at any moment with
 * `positionAt`, and into events: track change, play, pause, seek, Spotify lost and found.
 *
 * A pure reducer: `step(state, sample)` returns the next state and what happened. No I/O, no
 * clock of its own, no timers. Time comes in only as the samples' `at`, wall-clock time in
 * epoch milliseconds.
 *
 * Following the position. Spotify's position advances at the wall clock's rate (slope 0.999998
 * to 1.00006 in M0), so while a song plays `position - at` is constant, and that offset is all
 * the clock estimates. The readings are not plain noise around it. In the M0 traces
 * (docs/DECISIONS.md, D-011) most readings sit within a millisecond or two of the line, but a
 * track's first readings sit on a parallel line 25 to 73 ms away, usually for about 4 s (once
 * for 40 s), before Spotify steps onto the line the rest of the song follows; the last 3 s of
 * a track can step off again by 5 to 60 ms; and now and then a single reading is tens of
 * milliseconds out. So the estimate is the median offset of the last few unbroken playing
 * readings. A median ignores up to three bad readings in seven, follows a real step completely
 * after four (about a second at 4 Hz), and does not care how far apart the readings are. An
 * average, or exponential smoothing, would be pulled by every outlier and follow a step only
 * gradually; trusting a track's first reading would keep its error for the whole song. Taking
 * the rate as exactly 1 costs at most 60 ppm over a window of under 2 s: 0.1 ms.
 *
 * The anchor the UI is sent moves only when the estimate departs from it by more than
 * ANCHOR_TOLERANCE_MS. So `playbackOf` keeps returning the same object until there is
 * something worth sending, and `step` says when there is.
 *
 * What counts as a seek, a stale position, a long gap or a wall clock set back is explained
 * where each is handled: `isReachable`, `follow`, UNBROKEN_GAP_MS and STRAGGLER_MS.
 */
import { INITIAL_SNAPSHOT, positionAt } from '@shared/now-playing';
import type {
  ClockAnchor,
  IdleReason,
  Playback,
  TrackInfo,
  UnavailableReason,
} from '@shared/now-playing';
import type { NowPlayingSample } from './source';

/**
 * A playing song that is further than this from where the clock expected it has been seeked
 * (the brief's "about 1 s"). Reading error is milliseconds, so anything near a second is a
 * person moving the playhead; smaller jumps are followed by the estimate without an event.
 */
export const SEEK_THRESHOLD_S = 1;

/**
 * The same while the song is paused and stays paused. A paused position does not move, so
 * there is no interpolation error to allow for; the furthest M0 saw any reading stray without
 * a seek was about 0.1 s (a track's first). A quarter of a second is well above that and is
 * the drift the sync loop will correct anyway (docs/BRIEF.md, M3). A smaller scrub needs no
 * event: the moved anchor reaches the UI all the same.
 */
export const PAUSED_SEEK_THRESHOLD_S = 0.25;

/**
 * Readings arrive about every 250 ms while playing (200 to 283 ms in M0). Two playing readings
 * further apart than this mean the poller or the whole Mac was stopped, by sleep for example,
 * and the song may have stopped with it: the clock no longer assumes it played throughout.
 */
export const UNBROKEN_GAP_MS = 2_000;

/**
 * A reading at most this much older than the newest is a straggler and is ignored. One older
 * than that means the wall clock was set back, and the clock carries on from it.
 */
export const STRAGGLER_MS = 1_000;

/**
 * The anchor the UI has is replaced only when the estimate departs from it by more than this.
 * It is about twice the estimate's worst error at the reading noise seen in M0, so noise alone
 * rarely replaces it (a few times a song in synthetic traces), and it is far below anything
 * visible: a video frame is 33 ms, and the sync loop leaves errors under about 100 ms alone
 * (D-012).
 */
export const ANCHOR_TOLERANCE_MS = 3;

/** How many recent playing readings the estimate is the median of. */
export const ESTIMATE_WINDOW = 7;

type LostReason = Exclude<UnavailableReason, 'starting'>;
type TrackSample = Extract<NowPlayingSample, { kind: 'track' }>;

/**
 * What the clock noticed. Within one step, events come in the order to act on them: lost or
 * found, then the track, then play or pause, then a seek.
 *
 * - `found` and `lost` alternate strictly, starting with `found`. Spotify can either be read
 *   (it has a track, or is idle) or it cannot, and start-up counts as "cannot": the first
 *   reading of a running Spotify is `found`, and a Spotify that is not running at start-up has
 *   lost nothing. A new reason while it cannot be read is not an event; the playback changes.
 * - `track` whenever the track is different from a moment ago, including to and from nothing
 *   vibes can show (`track: null`: an ad, a podcast episode, no track). `previousUri` is the
 *   track a moment ago, or null. A new track starts its own clock, so it is never also a play,
 *   pause or seek: its anchor says whether it is playing. Losing Spotify is not a track change,
 *   but a track heard on finding it again is one.
 * - `play` and `pause` when a track's play state changes. Spotify's `stopped` counts as paused.
 * - `seek` when no mix of playing and pausing explains the new position. `from` is where the
 *   clock had the song, `to` where Spotify says it is, in seconds. The same track starting
 *   over (repeat one) is a seek back to the start.
 */
export type ClockEvent =
  | { type: 'found'; at: number }
  | { type: 'lost'; at: number; reason: LostReason }
  | { type: 'track'; at: number; track: TrackInfo | null; previousUri: string | null }
  | { type: 'play'; at: number; position: number }
  | { type: 'pause'; at: number; position: number }
  | { type: 'seek'; at: number; from: number; to: number };

/** How the clock follows the current track. */
interface Following {
  /** The best estimate, as of the newest reading that told the clock anything. */
  readonly estimate: ClockAnchor;
  /** `position - at` in milliseconds for the newest unbroken run of playing readings. */
  readonly offsets: readonly number[];
  /** The newest position exactly as Spotify gave it, to notice one that stops moving. */
  readonly lastPosition: number;
  /** Whether the newest reading was stale. */
  readonly stale: boolean;
}

/** The clock's state. Opaque to callers: read it with `playbackOf`. */
export interface ClockState {
  /** What the UI is sent. Replaced only when it changes meaningfully. */
  readonly playback: Playback;
  /** The `at` of the newest reading taken. */
  readonly lastAt: number;
  /** Present exactly when the playback is a track. */
  readonly following: Following | null;
}

/** Before the first reading: the playback the UI starts with. */
export const initialClockState: ClockState = {
  playback: INITIAL_SNAPSHOT.playback,
  lastAt: Number.NEGATIVE_INFINITY,
  following: null,
};

export interface StepResult {
  state: ClockState;
  events: ClockEvent[];
  /** Whether `playbackOf(state)` changed: the caller sends the new one to the UI. */
  changed: boolean;
}

/** What the UI is sent. The same object until it changes meaningfully. */
export function playbackOf(state: ClockState): Playback {
  return state.playback;
}

/**
 * Takes in one reading. Readings that cannot be trusted change nothing: a time or position
 * that is not a finite number, a duplicate, or a straggler (see STRAGGLER_MS). A negative
 * position is taken as the start of the song. A position beyond the duration is left alone:
 * of the two numbers the duration is the less reliable one, since crossfade shortens it
 * (D-011), the clock never uses it, and `positionAt` clamps to it for display.
 */
export function step(state: ClockState, sample: NowPlayingSample): StepResult {
  if (!Number.isFinite(sample.at)) return unchanged(state);
  const age = state.lastAt - sample.at;
  if (age >= 0 && age <= STRAGGLER_MS) return unchanged(state);

  switch (sample.kind) {
    case 'unavailable':
      return onUnavailable(state, sample.reason, sample.at);
    case 'idle':
      return onIdle(state, sample.reason, sample.at);
    case 'track':
      return Number.isFinite(sample.position) ? onTrack(state, sample) : unchanged(state);
  }
}

function unchanged(state: ClockState): StepResult {
  return { state, events: [], changed: false };
}

/** Moves to `playback`, keeping the old object if nothing in it changed. */
function settle(
  state: ClockState,
  at: number,
  playback: Playback,
  following: Following | null,
  events: ClockEvent[],
): StepResult {
  const next = samePlayback(state.playback, playback) ? state.playback : playback;
  return {
    state: { playback: next, lastAt: at, following },
    events,
    changed: next !== state.playback,
  };
}

function onUnavailable(state: ClockState, reason: LostReason, at: number): StepResult {
  const events: ClockEvent[] = isReadable(state.playback) ? [{ type: 'lost', at, reason }] : [];
  return settle(state, at, { status: 'unavailable', reason }, null, events);
}

function onIdle(state: ClockState, reason: IdleReason, at: number): StepResult {
  const before = state.playback;
  const events: ClockEvent[] = [];
  if (!isReadable(before)) events.push({ type: 'found', at });
  if (before.status === 'track') {
    events.push({ type: 'track', at, track: null, previousUri: before.track.uri });
  }
  return settle(state, at, { status: 'idle', reason }, null, events);
}

function onTrack(state: ClockState, sample: TrackSample): StepResult {
  const { track, at } = sample;
  const position = Math.max(0, sample.position);
  const playing = sample.state === 'playing';
  const before = state.playback;

  if (before.status !== 'track' || state.following === null || before.track.uri !== track.uri) {
    const events: ClockEvent[] = isReadable(before) ? [] : [{ type: 'found', at }];
    const previousUri = before.status === 'track' ? before.track.uri : null;
    events.push({ type: 'track', at, track, previousUri });
    const following = startFollowing(position, at, playing);
    return settle(
      state,
      at,
      { status: 'track', track, anchor: following.estimate },
      following,
      events,
    );
  }

  const { following, events } = follow(state.following, state.lastAt, { position, at, playing });
  const anchor = republish(before.anchor, following.estimate);
  return settle(state, at, { status: 'track', track, anchor }, following, events);
}

function startFollowing(position: number, at: number, playing: boolean): Following {
  return {
    estimate: { position, at, playing },
    offsets: playing ? [position * 1000 - at] : [],
    lastPosition: position,
    stale: false,
  };
}

interface Reading {
  position: number;
  at: number;
  playing: boolean;
}

/** Takes one more reading of the same track, the previous one having been at `lastAt`. */
function follow(
  following: Following,
  lastAt: number,
  reading: Reading,
): { following: Following; events: ClockEvent[] } {
  const { position, at, playing } = reading;
  const was = following.estimate;
  // After the wall clock was set back, the time since the last reading is unknown, but not
  // negative: treat it as long.
  const elapsedMs = at > lastAt ? at - lastAt : Number.POSITIVE_INFINITY;

  // Stale: playing, yet exactly where the previous reading was. Some Spotify versions are said
  // to do this (M0 never saw it), and it is how a stall looks too. The reading says nothing
  // new, so the clock keeps running from its estimate instead of freezing or reporting a pause.
  // The next reading that moves is judged against the running clock, so a real seek back to
  // the frozen spot is still reported, one reading late.
  if (was.playing && playing && position === following.lastPosition) {
    return { following: { ...following, stale: true }, events: [] };
  }

  const events: ClockEvent[] = [];
  if (playing !== was.playing) events.push({ type: playing ? 'play' : 'pause', at, position });
  const seeked = !isReachable(positionAt(was, lastAt), was.playing, elapsedMs, reading);
  if (seeked) events.push({ type: 'seek', at, from: positionAt(was, at), to: position });

  // Only a run of playing readings with nothing between them shares one line. Anything else
  // (a seek, a pause or resume, a long gap, the end of a stale spell) starts a new one.
  const unbroken =
    was.playing && playing && elapsedMs <= UNBROKEN_GAP_MS && !following.stale && !seeked;
  if (!unbroken) return { following: startFollowing(position, at, playing), events };

  const offsets = [...following.offsets, position * 1000 - at].slice(-ESTIMATE_WINDOW);
  const estimate = { position: Math.max(0, (median(offsets) + at) / 1000), at, playing };
  return { following: { estimate, offsets, lastPosition: position, stale: false }, events };
}

/**
 * Whether the song can have got from `start` (where the clock had it at the previous reading)
 * to the new reading without a seek. In between, it may have played for all of the time or
 * none of it, depending on the play state at each end; only two playing readings close
 * together show that it played throughout. So pausing or resuming between readings, or a Mac
 * that slept while playing, is never mistaken for a seek, while a jump backwards always is,
 * however long the gap.
 */
function isReachable(
  start: number,
  wasPlaying: boolean,
  elapsedMs: number,
  reading: Reading,
): boolean {
  const mayHavePlayed = wasPlaying || reading.playing;
  const playedThroughout = wasPlaying && reading.playing && elapsedMs <= UNBROKEN_GAP_MS;
  const elapsed = elapsedMs / 1000;
  const low = start + (playedThroughout ? elapsed : 0);
  const high = start + (mayHavePlayed ? elapsed : 0);
  const slack = mayHavePlayed ? SEEK_THRESHOLD_S : PAUSED_SEEK_THRESHOLD_S;
  return reading.position >= low - slack && reading.position <= high + slack;
}

/** The anchor to send: the one the UI has, unless the estimate has moved away from it. */
function republish(sent: ClockAnchor, estimate: ClockAnchor): ClockAnchor {
  if (sent.playing !== estimate.playing) return estimate;
  const apartMs = Math.abs(positionAt(sent, estimate.at) - estimate.position) * 1000;
  return apartMs > ANCHOR_TOLERANCE_MS ? estimate : sent;
}

/** The median of `values`, which here always holds at least the newest reading. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  const lower = sorted.length % 2 === 0 ? (sorted[middle - 1] ?? upper) : upper;
  return (lower + upper) / 2;
}

function isReadable(playback: Playback): boolean {
  return playback.status !== 'unavailable';
}

function samePlayback(a: Playback, b: Playback): boolean {
  if (a.status === 'track' || b.status === 'track') {
    return (
      a.status === 'track' &&
      b.status === 'track' &&
      sameTrack(a.track, b.track) &&
      sameAnchor(a.anchor, b.anchor)
    );
  }
  return a.status === b.status && a.reason === b.reason;
}

function sameAnchor(a: ClockAnchor, b: ClockAnchor): boolean {
  return a.position === b.position && a.at === b.at && a.playing === b.playing;
}

function sameTrack(a: TrackInfo, b: TrackInfo): boolean {
  return (
    a.uri === b.uri &&
    a.kind === b.kind &&
    a.name === b.name &&
    a.artist === b.artist &&
    a.album === b.album &&
    a.albumArtist === b.albumArtist &&
    Object.is(a.durationSeconds, b.durationSeconds) &&
    a.artworkUrl === b.artworkUrl
  );
}

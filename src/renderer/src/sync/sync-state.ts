/**
 * What the sync lock remembers between calls (sync-engine.ts), and the view of one call's
 * input that its parts share. Opaque to callers: they keep the state and hand it back.
 */
import { positionAt, type ClockAnchor } from '@shared/now-playing';
import { videoPositionFor } from '@shared/sync';
import { initialBackoff, initialLags, type Backoff, type Lags, type Sample } from './sync-judge';
import type { SyncInput, SyncReason, SyncTarget } from './sync-engine';
import { END_MARGIN_S } from './sync-tuning';

/** What the player was last told about playing, and why. */
export interface Told {
  readonly kind: 'play' | 'pause' | 'stop';
  readonly seq: number;
  readonly reason: SyncReason;
}

/** The video the player was last told to load. Null before the first load and after a stop. */
export interface Loaded {
  readonly videoId: string;
  readonly seq: number;
  readonly at: number;
  /**
   * A report has shown the player on this video: a state it passes through while loading,
   * with the load's number or a later one. Until then every report is about the old video.
   */
  readonly switched: boolean;
  /** It has been seen playing since. Until it has, a pause leaves the player black (M3). */
  readonly seenPlaying: boolean;
}

/**
 * The last command that moved or started the video (a load, a play, or a seek or another speed
 * while playing),
 * until its outcome is known. Reports say where the video is only once it has taken effect.
 */
export interface Move {
  readonly kind: 'load' | 'play' | 'seek' | 'speed';
  readonly seq: number;
  readonly at: number;
  readonly reason: SyncReason;
  /** The lag it aimed for, when its outcome may teach the lag; null when not. */
  readonly learnMs: number | null;
  /** For a drift correction, the drift it corrected. */
  readonly corrected: number | null;
  /** For another speed: for how long, and how far off the video was. */
  readonly speed: { readonly durationMs: number; readonly offMs: number } | null;
  /** A play that must be followed by a seek at once: the paused video was in the wrong place. */
  readonly resync: boolean;
  /** A report with its number has shown a state other than `playing`. */
  readonly sawStill: boolean;
  /** When the first report that shows where it took the video was sampled. */
  readonly effectAt: number | null;
  /** Its outcome has been taken in. */
  readonly judged: boolean;
}

/** A load that YouTube has not answered yet, while the video should be playing (D-081). */
export interface Unanswered {
  readonly since: number;
  /** How many times the video has been loaded again for it. */
  readonly retries: number;
}

/** The video shown for the song: the target, as far as the engine has followed it. */
export interface Subject {
  readonly trackUri: string;
  readonly videoId: string;
  readonly offsetSeconds: number;
  readonly loose: boolean;
  /** The duration the player gave while it was believed to be playing this video. */
  readonly playerDuration: number | null;
  /** The song has gone past the video's end, and the player was stopped. */
  readonly over: boolean;
  /** Where the paused video was last sought to: a paused song gets one seek per position. */
  readonly pausedFrame: number | null;
}

export interface SyncState {
  /** The number of the last command sent; 0 before the first. */
  readonly seq: number;
  readonly lastCommandAt: number;
  /** When the engine was last called on screen, to notice that the Mac slept. */
  readonly lastStepAt: number;
  readonly hostReady: boolean;
  /** The last status taken in, so that the same report is never counted twice. */
  readonly statusKey: string | null;
  readonly told: Told | null;
  readonly loaded: Loaded | null;
  /**
   * The video last told to load, until a stop, even if the host has started again since: the
   * one `SyncInput.failed` is about.
   */
  readonly lastVideoId: string | null;
  /** Null once the last load is answered, and while the video is not to play anyway. */
  readonly unanswered: Unanswered | null;
  readonly move: Move | null;
  /** Reports of the playing video since the last move took effect, oldest first. */
  readonly samples: readonly Sample[];
  /** The latest of them, even if it was not kept, to tell a frozen video. */
  readonly lastPlaying: Sample | null;
  readonly subject: Subject | null;
  readonly latencySeconds: number;
  /**
   * An offset or latency change not carried out yet: when the first and the last came, and how
   * far they move the video in all.
   */
  readonly nudge: { readonly since: number; readonly last: number; readonly byMs: number } | null;
  /** Spotify was sought while playing, and the video has not followed yet. */
  readonly jumpPending: boolean;
  /** Since when the target has named another track than Spotify's. */
  readonly mismatchSince: number | null;
  /** The song event last taken in. */
  readonly handledEvent: string | null;
  /** Until then the drift means nothing: the song's anchor is still settling. */
  readonly settleUntil: number;
  /** The last play, seek or track change of the song. Reports from before it are about another. */
  readonly songEventAt: number;
  /**
   * Since then the video has neither been seen in step nor been corrected: how it started is
   * still to be judged, and what is off is put right without waiting to see whether it lasts.
   */
  readonly startUnjudged: boolean;
  /** Nothing moves the video before this: the Mac has just woken. */
  readonly quietUntil: number;
  readonly backoff: Backoff;
  readonly lags: Lags;
  /** This video did not follow a change of speed: it is only sought (SPEED_MISS_MS). */
  readonly oneSpeed: boolean;
  /** A load has been sent since the host started: the player exists, and loads are quicker. */
  readonly warm: boolean;
}

export const initialSyncState: SyncState = {
  seq: 0,
  lastCommandAt: Number.NEGATIVE_INFINITY,
  lastStepAt: Number.NEGATIVE_INFINITY,
  hostReady: false,
  statusKey: null,
  told: null,
  loaded: null,
  lastVideoId: null,
  unanswered: null,
  move: null,
  samples: [],
  lastPlaying: null,
  subject: null,
  latencySeconds: 0,
  nudge: null,
  jumpPending: false,
  mismatchSince: null,
  handledEvent: null,
  settleUntil: Number.NEGATIVE_INFINITY,
  songEventAt: Number.NEGATIVE_INFINITY,
  startUnjudged: false,
  quietUntil: Number.NEGATIVE_INFINITY,
  backoff: initialBackoff,
  lags: initialLags,
  oneSpeed: false,
  warm: false,
};

/** One call's input, as the engine's parts read it. */
export interface View {
  readonly now: number;
  /** The song Spotify is on, if it is on one. */
  readonly song: { readonly uri: string; readonly anchor: ClockAnchor } | null;
  readonly target: SyncTarget | null;
  readonly latency: number;
}

export function viewOf(input: SyncInput): View {
  const { playback } = input.nowPlaying;
  return {
    now: input.nowMs,
    song: playback.status === 'track' ? { uri: playback.track.uri, anchor: playback.anchor } : null,
    target: input.target,
    latency: input.outputLatencySeconds,
  };
}

/**
 * Where the video should be at `atMs`, while there is a song and a target for it that is locked
 * to it: a loose clip belongs nowhere in particular. The song's
 * duration is left out of `positionAt` on purpose: it is the less reliable of Spotify's numbers
 * (crossfade shortens it, D-011, D-027), and with crossfade on the song plays on past it.
 */
export function videoClockOf(view: View): ((atMs: number) => number) | null {
  const { song, target, latency } = view;
  if (song === null || target?.trackUri !== song.uri || target.loose) return null;
  return (atMs) => videoPositionFor(positionAt(song.anchor, atMs), target.offsetSeconds, latency);
}

/**
 * Where the video ends, as far as is known: the shorter of the player's duration and the
 * resolver's. The player's is good to about a second (M3), the resolver's is whole seconds.
 */
export function videoEnd(subject: Subject, target: SyncTarget): number | null {
  const known = [subject.playerDuration, target.durationSeconds].filter(
    (value): value is number => value !== null && value > 0,
  );
  return known.length === 0 ? null : Math.min(...known);
}

/** A time to put the video at: never before its start, never into the last END_MARGIN_S. */
export function clampToVideo(seconds: number, end: number | null): number {
  const latest = end === null ? seconds : end - END_MARGIN_S;
  return Math.max(0, Math.min(seconds, latest));
}

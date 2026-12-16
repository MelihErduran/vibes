/**
 * Which of the sync controls apply to what is on screen, and exactly what each would send: the
 * decisions behind SyncControls, kept out of React so they can be tested (sync-actions.test.ts).
 *
 * The controls act on the video only: vibes sends Spotify nothing (D-020). Every offset action
 * names the track and the video of the match the user is looking at, and the main process
 * ignores one for a track or video that is no longer the match (src/shared/ipc.ts). The answer
 * comes back as a new match snapshot, whose offset the lock then follows.
 */
import { positionAt, type ClockAnchor } from '@shared/now-playing';
import type { Match } from '@shared/match';
import type { HostStatus } from '@shared/player-protocol';
import {
  MAX_OUTPUT_LATENCY_SECONDS,
  isOffsetSeconds,
  roundToMs,
  videoPositionFor,
  type SyncPhase,
  type VideoOffset,
} from '@shared/sync';
import { videoTimeAt } from './drift';

/** The nudges, in seconds, in the order they are shown. Plus moves the video ahead. */
export const NUDGES: readonly number[] = [-5, -1, -0.1, 0.1, 1, 5];

/** The track and the video an offset action is about. */
export interface OffsetSubject {
  trackUri: string;
  videoId: string;
}

export interface SyncActions {
  /** There is a song: the offset controls are shown. Without one, only the latency is. */
  shown: boolean;
  /**
   * The matched video, and its offset in force. Null while the song has no video: the offset
   * controls are then shown disabled, and the offset as a dash.
   */
  video: (OffsetSubject & { offset: VideoOffset }) | null;
  /**
   * The nudges apply: there is a video, and it has an offset to move. A loose clip has none
   * until "Song starts now" gives it one, which locks it to the song.
   */
  nudges: boolean;
  /** The clip plays loosely: say so. */
  loose: boolean;
  /** The offset is vibes's first guess: show the "unconfirmed sync" badge. */
  unconfirmed: boolean;
  /** "Song starts now" can read a frame now: a video is on screen and showing one. */
  songStartsNow: boolean;
  /** "Sync is right": only for a guess, which it makes the user's. */
  confirm: OffsetSubject | null;
  /** "Reset": only when the offset is the user's. */
  reset: OffsetSubject | null;
}

/**
 * The phases in which the player shows a frame of the video to show: playing or settling to
 * it, paused with the song, or held at its first frame. Not while loading, when the last status
 * may still be about the video before.
 */
const SHOWS_A_FRAME: Readonly<Record<SyncPhase, boolean>> = {
  idle: false,
  'off-screen': false,
  'before-start': true,
  loading: false,
  settling: true,
  locked: true,
  loose: true,
  paused: true,
  over: false,
  failed: false,
};

export function syncActions(match: Match, phase: SyncPhase): SyncActions {
  if (match.status !== 'matched') {
    return {
      shown: match.status !== 'none',
      video: null,
      nudges: false,
      loose: false,
      unconfirmed: false,
      songStartsNow: false,
      confirm: null,
      reset: null,
    };
  }
  const subject: OffsetSubject = { trackUri: match.trackUri, videoId: match.video.videoId };
  const { offset } = match;
  return {
    shown: true,
    video: { ...subject, offset },
    nudges: offset.origin !== 'loose',
    loose: offset.origin === 'loose',
    unconfirmed: offset.origin === 'guess',
    songStartsNow: SHOWS_A_FRAME[phase],
    confirm: offset.origin === 'guess' ? subject : null,
    reset: offset.origin === 'user' ? subject : null,
  };
}

export interface FrameInput {
  /** The player's last status. */
  status: HostStatus | null;
  /** The song, if there is one. */
  anchor: ClockAnchor | null;
  /** The offset and output latency in force. */
  offsetSeconds: number;
  outputLatencySeconds: number;
  /** Epoch milliseconds: the moment the button was pressed. */
  nowMs: number;
}

/**
 * The time in the video of the frame on screen at `nowMs`, or null when there is none to go by.
 *
 * - `playing`: the last status's time, run on to now (the player keeps to the wall clock, D-012).
 * - `paused`: the last status's time, which is exact.
 * - `buffering`: the time it reports stands still while the picture moves on, and is wrong by
 *   up to 240 ms (D-040). Where the lock says the video should be is the better guess: the song's
 *   position plus the offset, less the latency, and never before the video's start. Without a
 *   song there is nothing better than the status's own time.
 * - `unstarted`, `cued`, `ended`: there is no moving frame to read.
 */
export function frameOnScreen({
  status,
  anchor,
  offsetSeconds,
  outputLatencySeconds,
  nowMs,
}: FrameInput): number | null {
  switch (status?.state) {
    case 'playing':
      return videoTimeAt(status, nowMs);
    case 'paused':
      return status.videoTime;
    case 'buffering':
      if (anchor === null) return status.videoTime;
      return Math.max(
        0,
        videoPositionFor(positionAt(anchor, nowMs), offsetSeconds, outputLatencySeconds),
      );
    default:
      return null;
  }
}

/**
 * The offset "Song starts now" sets: the time of the frame on screen, to the millisecond. The
 * user presses when they see the song begin in the video, so that frame is where the song's 0:00
 * lands, which is what the offset is. Nothing else enters into it: not the song's position (the
 * song may be anywhere; the lock then moves the video to it), and not the output latency, which
 * delays what is heard, not what is seen. Null when there is no frame to read, or it is further
 * into the video than any offset may be.
 */
export function songStartsNowOffset(input: FrameInput): number | null {
  const frame = frameOnScreen(input);
  if (frame === null) return null;
  const seconds = roundToMs(frame);
  return isOffsetSeconds(seconds) ? seconds : null;
}

/**
 * What a field of signed seconds would do with what was typed: refuse it (not a number, or not
 * one that `isAllowed`), leave the value as it is, or set it. It takes what the field itself
 * shows, so a sign (either minus), and the unit; and a decimal comma. `currentSeconds` is null
 * where there is no value, as for a clip without an offset: leaving the field empty is no change.
 */
export type SecondsEntry =
  { kind: 'invalid' } | { kind: 'unchanged' } | { kind: 'set'; seconds: number };

export function secondsEntry(
  text: string,
  currentSeconds: number | null,
  isAllowed: (seconds: number) => boolean,
): SecondsEntry {
  const trimmed = text.trim();
  if (trimmed === '' && currentSeconds === null) return { kind: 'unchanged' };
  const match = /^([+\-−]?)\s*(\d+(?:[.,]\d*)?|[.,]\d+)\s*s?$/i.exec(trimmed);
  if (match === null) return { kind: 'invalid' };
  const [, sign, digits = ''] = match;
  const size = Number(digits.replace(',', '.'));
  const seconds = roundToMs(sign === '-' || sign === '−' ? -size : size);
  if (!isAllowed(seconds)) return { kind: 'invalid' };
  if (currentSeconds !== null && seconds === roundToMs(currentSeconds)) {
    return { kind: 'unchanged' };
  }
  return { kind: 'set', seconds };
}

/** The output latency field takes whole milliseconds up to this. */
export const MAX_LATENCY_MS = MAX_OUTPUT_LATENCY_SECONDS * 1000;

/**
 * What the latency field would do with what was typed: refuse it (not a number from 0 to
 * MAX_LATENCY_MS), leave the setting as it is, or set it. A decimal is rounded to the
 * millisecond, as the main process would round it.
 */
export type LatencyEntry =
  | { kind: 'invalid' }
  | { kind: 'unchanged'; ms: number }
  | { kind: 'set'; ms: number; seconds: number };

export function latencyEntry(text: string, currentSeconds: number): LatencyEntry {
  const trimmed = text.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(trimmed)) return { kind: 'invalid' };
  const ms = Math.round(Number(trimmed));
  if (ms > MAX_LATENCY_MS) return { kind: 'invalid' };
  if (ms === Math.round(currentSeconds * 1000)) return { kind: 'unchanged', ms };
  return { kind: 'set', ms, seconds: ms / 1000 };
}

/** The latency in force, as the field shows it: whole milliseconds. */
export function latencyText(seconds: number): string {
  return String(Math.round(seconds * 1000));
}

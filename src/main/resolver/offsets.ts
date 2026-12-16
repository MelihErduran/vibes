/**
 * Sync offsets in the resolver service (docs/BRIEF.md, "Sync engine": "Persist per (track,
 * video)"; src/shared/sync.ts): which offset goes with the video a track shows, and what the
 * user's four ways of changing it do (controller.ts).
 *
 * The offset in force for a video of a track is the user's, if they set one, and otherwise the
 * first guess (core/offset.ts), worked out again from the video's kind and length whenever the
 * video is shown. Only the user's is stored. It travels in the match snapshot, so every path
 * that shows a video (a cached play, a verdict, a re-score, a pin, an unpin, "wrong video")
 * goes through `offsetInForce`.
 *
 * Changing an offset is not a say in which video goes with the track: the pick, a resolution
 * under way and later re-scoring are left alone, and only the offset in the match changes.
 *
 * `userOffsetAfter` is pure; `applyOffsetAction` writes to the store and may throw, and the
 * service decides what a failure means, as it does for its other actions.
 */
import type { Match, MatchedVideo } from '@shared/match';
import { MAX_OFFSET_SECONDS, isOffsetSeconds, roundToMs, type VideoOffset } from '@shared/sync';
import type { Store } from '../store/store';
import { guessOffset } from './core';
import type { TrackQuery } from './types';

export type MatchedMatch = Extract<Match, { status: 'matched' }>;

/** What the user can do to the offset of the video showing (controller.ts says it in words). */
export type OffsetAction =
  /** Move it by this much: relative, so quick clicks add up without waiting for an answer. */
  | { kind: 'nudge'; deltaSeconds: number }
  /** "Song starts now": the UI has worked out the offset from the frame on screen. */
  | { kind: 'set'; seconds: number }
  /** The offset in force is right: it becomes the user's. */
  | { kind: 'confirm' }
  /** Forget the user's offset, and go back to the first guess. */
  | { kind: 'reset' };

/** The first guess for `video` as a video of `track`. */
export function firstGuess(track: TrackQuery, video: MatchedVideo): VideoOffset {
  return guessOffset({
    kind: video.kind,
    videoDurationSeconds: video.durationSeconds,
    trackDurationSeconds: track.durationSeconds,
    sameVersion: video.reasons.some((reason) => reason.code === 'same-version'),
  });
}

/** The offset in force for `video` as a video of `track`. Reads the store: may throw. */
export function offsetInForce(store: Store, track: TrackQuery, video: MatchedVideo): VideoOffset {
  const stored = store.getOffset(track.uri, video.videoId);
  return stored === null ? firstGuess(track, video) : { seconds: stored.seconds, origin: 'user' };
}

/**
 * Whether the numbers in an action are ones the UI could have sent (`isOffsetSeconds`). They
 * were checked at the bridge (src/main/ipc.ts) and are checked again here, as the service checks
 * every other value that came from the UI.
 */
export function isOffsetAction(action: OffsetAction): boolean {
  switch (action.kind) {
    case 'nudge':
      return isOffsetSeconds(action.deltaSeconds);
    case 'set':
      return isOffsetSeconds(action.seconds);
    case 'confirm':
    case 'reset':
      return true;
  }
}

/**
 * The user's offset after `action` on the offset in force: seconds to store as theirs, in whole
 * milliseconds and no further from 0 than MAX_OFFSET_SECONDS; or null when the action forgets
 * theirs. A nudge past the limit stops at it. Pure.
 */
export function userOffsetAfter(inForce: VideoOffset, action: OffsetAction): number | null {
  switch (action.kind) {
    case 'nudge':
      return clampOffset(inForce.seconds + action.deltaSeconds);
    case 'set':
      return clampOffset(action.seconds);
    case 'confirm':
      return clampOffset(inForce.seconds);
    case 'reset':
      return null;
  }
}

function clampOffset(seconds: number): number {
  return roundToMs(Math.min(MAX_OFFSET_SECONDS, Math.max(-MAX_OFFSET_SECONDS, seconds)));
}

/**
 * Carries out `action` on the offset of `match`, the video `track` is showing, and returns the
 * same match with the offset now in force. The user's offset is stored, or forgotten, first;
 * a store that throws leaves everything as it was, and the error goes to the caller. Nothing is
 * written when nothing would change (a confirmed offset confirmed again, a nudge at the limit).
 */
export function applyOffsetAction(
  store: Store,
  track: TrackQuery,
  match: MatchedMatch,
  action: OffsetAction,
  at: number,
): MatchedMatch {
  const { videoId } = match.video;
  const seconds = userOffsetAfter(match.offset, action);
  if (seconds === null) {
    store.clearOffset(track.uri, videoId);
    return { ...match, offset: firstGuess(track, match.video) };
  }
  if (match.offset.origin !== 'user' || match.offset.seconds !== seconds) {
    store.setOffset(track, videoId, seconds, at);
  }
  return { ...match, offset: { seconds, origin: 'user' } };
}

/** What the trace says about an offset change: the action and the offset in force, in ms. */
export function offsetTraceDetail(
  action: OffsetAction,
  offset: VideoOffset,
): Readonly<Record<string, string | number>> {
  return { action: action.kind, ms: Math.round(offset.seconds * 1000), origin: offset.origin };
}

/**
 * Pinning a video to a track, for the two that do it: the resolver service, for the track that
 * is playing (a link pasted under the video), and the library (src/main/library/), for any
 * track. What YouTube's answer means for a video someone wants, and what a pin writes.
 *
 * `videoCheck` is pure; `pinInStore` writes to the store and may throw.
 */
import type { Store } from '../store/store';
import type { VideoCheck } from './controller';
import { canPlay, scoreCandidate } from './core';
import type { YouTubeVideosAnswer } from './sources/types';
import type { TrackQuery, VideoFacts } from './types';

/** Nobody was asked: there is no key, or YouTube could not be reached. */
export const TAKEN_ON_TRUST: VideoCheck = { status: 'ok', facts: null };

/**
 * What `answer`, YouTube's to `videos.list` for `videoId`, says about pinning it to `track`.
 * Null, for no answer, pins it on trust, as without a key. Only what YouTube says about playing
 * it here can refuse it: the user may pin a video the scorer would never pick.
 */
export function videoCheck(
  track: TrackQuery,
  videoId: string,
  answer: YouTubeVideosAnswer | null,
): VideoCheck {
  if (answer === null) return TAKEN_ON_TRUST;
  if (answer.missing.includes(videoId)) return { status: 'not-found' };
  const facts = answer.facts.find((found) => found.videoId === videoId) ?? null;
  if (facts === null) return TAKEN_ON_TRUST;
  const scored = scoreCandidate(
    track,
    { videoId, sources: ['pasted'], searchRank: null, facts },
    { officialChannels: [] },
  );
  return canPlay(scored)
    ? { status: 'ok', facts }
    : { status: 'not-playable', rejected: scored.rejected };
}

/**
 * Pins `videoId` to `track`, with what YouTube said about it, if anything. The user wants this
 * one, so an earlier "wrong video" on it is lifted and the player may try it again. All of it
 * happens, or none.
 */
export function pinInStore(
  store: Store,
  track: TrackQuery,
  videoId: string,
  facts: VideoFacts | null,
  at: number,
): void {
  store.transaction(() => {
    if (facts !== null) store.upsertVideoFacts([facts]);
    store.pinVideo(track, videoId, at);
    store.unrejectVideo(track.uri, videoId);
    store.clearUnplayable(videoId);
  });
}

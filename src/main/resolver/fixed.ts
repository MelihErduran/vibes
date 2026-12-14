/**
 * Stand-ins for the resolver service, for runs in which no outside service may be asked which
 * video goes with a song:
 *
 * - `createFixedMatchController` answers with one known video, whatever it is asked. For a
 *   smoke run (src/main/smoke.ts), where nothing is read from Spotify and the check waits for a
 *   video to play, in packaged builds too. The check can take the video away and give it back
 *   (`setHasVideo`), to see what the window does for a song that has none.
 * - `createIdleResolver` never has a video. For runs with `VIBES_RESOLVER=off`, such as the live
 *   check (scripts/live-check.mjs): it plays whatever is in the owner's Spotify, and what he
 *   listens to goes into no request made during development (docs/DECISIONS.md, D-029).
 */
import { INITIAL_MATCH_SNAPSHOT, type MatchSnapshot } from '@shared/match';
import type { MatchController, ResolverService } from './controller';

/**
 * The sample video from YouTube's own IFrame API documentation: public, embeddable, and not
 * going anywhere.
 */
export const SMOKE_VIDEO_ID = 'M7lc1UVf-VE';

/** Not a real track: nothing is playing in a smoke run. */
const FIXED_TRACK_URI = 'spotify:track:0000000000000000000000';

/** The fixed controller, and the one switch the smoke check has on it. */
export interface FixedMatchController extends MatchController {
  /** With false, the verdict becomes "no video"; with true, the one video again. */
  setHasVideo(hasVideo: boolean): void;
}

export function createFixedMatchController(
  videoId: string,
  onSnapshot: (snapshot: MatchSnapshot) => void = () => undefined,
): FixedMatchController {
  const withVideo: MatchSnapshot = {
    match: {
      status: 'matched',
      trackUri: FIXED_TRACK_URI,
      video: {
        videoId,
        title: null,
        channelTitle: null,
        durationSeconds: null,
        kind: 'other',
        score: 0,
        confidence: 0,
        reasons: [],
        sources: [],
      },
      index: 0,
      count: 1,
      pinned: false,
      cached: false,
    },
    quota: null,
    apiKey: 'missing',
    queued: 0,
  };
  const withoutVideo: MatchSnapshot = {
    ...withVideo,
    match: { status: 'no-match', trackUri: FIXED_TRACK_URI, reason: 'nothing-found', detail: null },
  };
  let snapshot = withVideo;

  return {
    current: () => snapshot,
    setHasVideo(hasVideo) {
      const next = hasVideo ? withVideo : withoutVideo;
      if (next === snapshot) return;
      snapshot = next;
      onSnapshot(snapshot);
    },
    wrongVideo: () => undefined,
    pinVideo: () => Promise.resolve({ ok: false, reason: 'track-changed' }),
    unpinVideo: () => undefined,
    retry: () => undefined,
    setApiKey: () => ({ ok: false, reason: 'write-failed' }),
    clearApiKey: () => undefined,
    playerFailed: () => undefined,
    stop: () => undefined,
  };
}

/** The environment variable that turns the resolver off, and the value that does. */
export const RESOLVER_SWITCH = { variable: 'VIBES_RESOLVER', off: 'off' } as const;

export function isResolverOff(env: Record<string, string | undefined>): boolean {
  return env[RESOLVER_SWITCH.variable] === RESOLVER_SWITCH.off;
}

/** Hears about every track and looks for nothing: the match stays `none`. */
export function createIdleResolver(): ResolverService {
  return {
    current: () => INITIAL_MATCH_SNAPSHOT,
    setTrack: () => undefined,
    wrongVideo: () => undefined,
    pinVideo: () => Promise.resolve({ ok: false, reason: 'track-changed' }),
    unpinVideo: () => undefined,
    retry: () => undefined,
    setApiKey: () => ({ ok: false, reason: 'write-failed' }),
    clearApiKey: () => undefined,
    playerFailed: () => undefined,
    stop: () => undefined,
  };
}

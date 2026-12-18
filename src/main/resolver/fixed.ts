/**
 * Stand-ins for the resolver service, for runs in which no outside service may be asked which
 * video goes with a song:
 *
 * - `createFixedMatchController` answers with one known video, whatever it is asked. For a
 *   smoke run (src/main/smoke.ts), where nothing is read from Spotify and the check waits for a
 *   video to play, in packaged builds too: the song is a made-up one
 *   (src/main/now-playing/simulated.ts), FIXED_TRACK_URI. The check can take the video away and
 *   give it back (`setHasVideo`), to see what the window does for a song that has none. Its sync
 *   offset really changes (nudge, "song starts now", confirm, reset, as the service does it), in
 *   memory only, so the check can see the player follow it, and sets it itself (`setOffset`) to
 *   put the video's end just ahead of the song.
 * - `createIdleResolver` never has a video. For runs with `VIBES_RESOLVER=off`, such as the live
 *   check (scripts/live-check.mjs): it plays whatever is in the owner's Spotify, and what he
 *   listens to goes into no request made during development (docs/DECISIONS.md, D-029).
 * - `createFixedResolver` gives every track it is told of a known video, under the track's own
 *   URI, with an offset of its own that really changes, in memory only. For runs with
 *   `VIBES_RESOLVER=fixed`, one video for every track: measuring the sync lock against the
 *   owner's Spotify needs a video, and what he listens to may still go into no request. The
 *   track goes no further than the match the UI is sent; the player asks YouTube for the known
 *   video, nothing else. Demo mode (src/main/demo/) gives each of its songs its own video.
 *
 * Any other value of VIBES_RESOLVER, or none, means the real resolver (src/main/index.ts).
 */
import { INITIAL_MATCH_SNAPSHOT, type MatchSnapshot, type MatchedVideo } from '@shared/match';
import type { VideoOffset } from '@shared/sync';
import type { MatchController, ResolverService } from './controller';
import { isOffsetAction, userOffsetAfter, type OffsetAction } from './offsets';
import { TAKEN_ON_TRUST } from './pinning';

/**
 * The sample video from YouTube's own IFrame API documentation: public, embeddable, and not
 * going anywhere.
 */
export const SMOKE_VIDEO_ID = 'M7lc1UVf-VE';

/** Not a real track: the made-up song a smoke run plays (src/main/now-playing/simulated.ts). */
export const FIXED_TRACK_URI = 'spotify:track:0000000000000000000000';

/** Nothing is known about the fixed video, so its first guess is 0 s and unconfirmed. */
export const FIXED_GUESS: VideoOffset = { seconds: 0, origin: 'guess' };

/** The video a fixed resolver gives a track, and the offset it starts from and resets to. */
export interface FixedVideo {
  videoId: string;
  start: VideoOffset;
}

/** The fixed controller, and the one switch the smoke check has on it. */
export interface FixedMatchController extends MatchController {
  /** With false, the verdict becomes "no video"; with true, the one video again. */
  setHasVideo(hasVideo: boolean): void;
}

/**
 * The one video, for one track: the smoke run's made-up song unless `trackUri` says otherwise
 * (`createFixedResolver` makes one for each track). Its offset starts from `start`, and "reset"
 * goes back to it.
 */
export function createFixedMatchController(
  videoId: string,
  onSnapshot: (snapshot: MatchSnapshot) => void = () => undefined,
  trackUri: string = FIXED_TRACK_URI,
  start: VideoOffset = FIXED_GUESS,
): FixedMatchController {
  const video: MatchedVideo = {
    videoId,
    title: null,
    channelTitle: null,
    durationSeconds: null,
    kind: 'other',
    score: 0,
    confidence: 0,
    reasons: [],
    sources: [],
  };
  let hasVideo = true;
  /** Kept while the video is away: it belongs to the video, as a stored one would. */
  let offset = start;

  const build = (): MatchSnapshot => ({
    match: hasVideo
      ? {
          status: 'matched',
          trackUri,
          video,
          index: 0,
          count: 1,
          pinned: false,
          cached: false,
          offset,
        }
      : { status: 'no-match', trackUri, reason: 'nothing-found', detail: null },
    quota: null,
    apiKey: 'missing',
    apiKeyRefusal: null,
    queued: 0,
  });
  let snapshot = build();

  const changeOffset = (uri: string, id: string, action: OffsetAction): void => {
    if (!hasVideo || uri !== trackUri || id !== videoId || !isOffsetAction(action)) return;
    const seconds = userOffsetAfter(offset, action);
    const next: VideoOffset = seconds === null ? start : { seconds, origin: 'user' };
    if (next.seconds === offset.seconds && next.origin === offset.origin) return;
    offset = next;
    snapshot = build();
    onSnapshot(snapshot);
  };

  return {
    current: () => snapshot,
    setHasVideo(value) {
      if (value === hasVideo) return;
      hasVideo = value;
      snapshot = build();
      onSnapshot(snapshot);
    },
    wrongVideo: () => undefined,
    pinVideo: () => Promise.resolve({ ok: false, reason: 'track-changed' }),
    unpinVideo: () => undefined,
    retry: () => undefined,
    setApiKey: () => Promise.resolve({ ok: false, reason: 'write-failed' }),
    checkApiKey: () => Promise.resolve('not-checked'),
    clearApiKey: () => undefined,
    playerFailed: () => undefined,
    nudgeOffset(trackUri, id, deltaSeconds) {
      changeOffset(trackUri, id, { kind: 'nudge', deltaSeconds });
    },
    setOffset(trackUri, id, seconds) {
      changeOffset(trackUri, id, { kind: 'set', seconds });
    },
    confirmOffset(trackUri, id) {
      changeOffset(trackUri, id, { kind: 'confirm' });
    },
    resetOffset(trackUri, id) {
      changeOffset(trackUri, id, { kind: 'reset' });
    },
    checkVideo: () => Promise.resolve(TAKEN_ON_TRUST),
    storeChanged: () => undefined,
    stop: () => undefined,
  };
}

/** The environment variable that puts a stand-in in the resolver's place, and its values. */
export const RESOLVER_SWITCH = { variable: 'VIBES_RESOLVER', off: 'off', fixed: 'fixed' } as const;

export function isResolverOff(env: Record<string, string | undefined>): boolean {
  return env[RESOLVER_SWITCH.variable] === RESOLVER_SWITCH.off;
}

export function isResolverFixed(env: Record<string, string | undefined>): boolean {
  return env[RESOLVER_SWITCH.variable] === RESOLVER_SWITCH.fixed;
}

/** Hears about every track and looks for nothing: the match stays `none`. */
export function createIdleResolver(): ResolverService {
  return {
    current: () => INITIAL_MATCH_SNAPSHOT,
    setTrack: () => undefined,
    startBackground: () => undefined,
    wrongVideo: () => undefined,
    pinVideo: () => Promise.resolve({ ok: false, reason: 'track-changed' }),
    unpinVideo: () => undefined,
    retry: () => undefined,
    setApiKey: () => Promise.resolve({ ok: false, reason: 'write-failed' }),
    checkApiKey: () => Promise.resolve('not-checked'),
    clearApiKey: () => undefined,
    playerFailed: () => undefined,
    nudgeOffset: () => undefined,
    setOffset: () => undefined,
    confirmOffset: () => undefined,
    resetOffset: () => undefined,
    checkVideo: () => Promise.resolve(TAKEN_ON_TRUST),
    storeChanged: () => undefined,
    stop: () => undefined,
  };
}

/**
 * Hears about every track and gives each the video `videoFor` names, under its own URI. Each
 * track keeps its fixed match, and so its offset, for as long as the resolver runs. With no
 * track, or none that `videoFor` knows, it is the idle resolver. Actions go to the track that is
 * playing, whose match ignores any that name another track or video.
 */
export function createFixedResolver(
  videoFor: (trackUri: string) => FixedVideo | null,
  onSnapshot: (snapshot: MatchSnapshot) => void = () => undefined,
): ResolverService {
  const idle = createIdleResolver();
  const matches = new Map<string, MatchController>();
  let playing: MatchController = idle;
  let stopped = false;
  const send = (snapshot: MatchSnapshot): void => {
    if (!stopped) onSnapshot(snapshot);
  };

  return {
    current: () => playing.current(),
    startBackground: () => undefined,
    setTrack(track) {
      if (stopped) return;
      let next: MatchController = idle;
      const video = track === null ? null : videoFor(track.uri);
      if (track !== null && video !== null) {
        next =
          matches.get(track.uri) ??
          createFixedMatchController(video.videoId, send, track.uri, video.start);
        matches.set(track.uri, next);
      }
      if (next === playing) return;
      playing = next;
      send(playing.current());
    },
    wrongVideo: (trackUri, id) => {
      playing.wrongVideo(trackUri, id);
    },
    pinVideo: (trackUri, input) => playing.pinVideo(trackUri, input),
    unpinVideo: (trackUri) => {
      playing.unpinVideo(trackUri);
    },
    retry: (trackUri) => {
      playing.retry(trackUri);
    },
    setApiKey: (key) => playing.setApiKey(key),
    checkApiKey: () => playing.checkApiKey(),
    clearApiKey: () => {
      playing.clearApiKey();
    },
    playerFailed: (id, code) => {
      playing.playerFailed(id, code);
    },
    nudgeOffset: (trackUri, id, deltaSeconds) => {
      playing.nudgeOffset(trackUri, id, deltaSeconds);
    },
    setOffset: (trackUri, id, seconds) => {
      playing.setOffset(trackUri, id, seconds);
    },
    confirmOffset: (trackUri, id) => {
      playing.confirmOffset(trackUri, id);
    },
    resetOffset: (trackUri, id) => {
      playing.resetOffset(trackUri, id);
    },
    // Every track has the one video, whatever the store says: nobody is asked, nothing reshown.
    checkVideo: () => Promise.resolve(TAKEN_ON_TRUST),
    storeChanged: () => undefined,
    stop() {
      stopped = true;
    },
  };
}

/**
 * What the rest of the main process may ask of the resolver: the seam between the IPC handlers
 * (`src/main/ipc.ts`) and whatever decides which video goes with the song that is playing.
 *
 * The real implementation is the resolver service. A fixed one stands in for it in a smoke
 * run, where nothing is read from Spotify and one known video has to play.
 *
 * Every action names the track (and, where it matters, the video) the user was looking at,
 * because the UI may be a moment behind: an action for a track that is no longer playing is
 * ignored, or answered with `track-changed`. Changes are not returned from these calls; they
 * arrive as a new `MatchSnapshot` through the `onSnapshot` the controller was created with.
 *
 * The four offset actions (src/shared/sync.ts) are ignored unless the video they name is the
 * one the match shows. They change the offset in the match and nothing else: not which video
 * is shown, not a resolution under way, and not whether a later answer may change the pick.
 */
import type { MatchSnapshot, PinResult, SetApiKeyResult } from '@shared/match';
import type { ApiKeyStore } from '../store/api-key';
import type { Store } from '../store/store';
import type { FreeSources, YouTubeSource } from './sources/types';
import type { TrackQuery } from './types';

export interface MatchController {
  /** The snapshot the UI should have right now. */
  current(): MatchSnapshot;
  /** "Wrong video": turn this video down for this track and move to the next candidate. */
  wrongVideo(trackUri: string, videoId: string): void;
  /** Pin the video that `input` (a pasted YouTube link or a video id) names to this track. */
  pinVideo(trackUri: string, input: string): Promise<PinResult>;
  /** Remove the pin, and go back to the resolver's own pick. */
  unpinVideo(trackUri: string): void;
  /** Look for a video again now, for a track that has none (after a failure, say). */
  retry(trackUri: string): void;
  /** Store the user's YouTube API key. It goes no further than the main process. */
  setApiKey(key: string): SetApiKeyResult;
  clearApiKey(): void;
  /**
   * The embedded player could not play this video: an IFrame API error for which
   * `isVideoUnplayable` (src/shared/player-protocol.ts) is true, such as 101 or 150. The
   * resolver remembers it and moves to the next candidate.
   */
  playerFailed(videoId: string, code: number): void;
  /**
   * Move the video's offset by `deltaSeconds` from the one in force (the user's, or the first
   * guess), and keep the result as the user's: rounded to whole milliseconds, and stopped at
   * MAX_OFFSET_SECONDS. Relative, so that quick clicks add up without waiting for a snapshot.
   */
  nudgeOffset(trackUri: string, videoId: string, deltaSeconds: number): void;
  /** "Song starts now": keep `seconds` as the user's offset for the video. */
  setOffset(trackUri: string, videoId: string, seconds: number): void;
  /** The offset in force is right: keep it as the user's, so the UI stops asking. */
  confirmOffset(trackUri: string, videoId: string): void;
  /** Forget the user's offset for the video, and go back to the first guess. */
  resetOffset(trackUri: string, videoId: string): void;
  /** Stops everything. Nothing is sent afterwards. */
  stop(): void;
}

/** The controller, plus the way in for the song clock. */
export interface ResolverService extends MatchController {
  /**
   * The song changed: the clock's `track` event (src/main/now-playing/song-clock.ts). Null when
   * there is nothing to find a video for (an ad, an episode, no track). The same track again is
   * not a change.
   */
  setTrack(track: TrackQuery | null): void;
}

/** What the resolver's trace may say: steps, counts and times, never a name, a title or an id. */
export interface ResolverTraceEvent {
  /** What happened, such as `cache-hit`, `search`, `scored`. */
  step: string;
  /** The track it is about. The tracer turns it into a per-run number; it is never printed. */
  trackUri: string | null;
  /** Numbers, booleans and short codes only (a failure kind, a no-match reason). */
  detail?: Readonly<Record<string, number | boolean | string | null>>;
}

/** A timer, as far as the service needs one. Tests pass their own. */
export interface ResolverTimers {
  set(run: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

/** Everything the resolver service is given. It reads no clock and opens nothing by itself. */
export interface ResolverServiceOptions {
  store: Store;
  apiKeys: ApiKeyStore;
  /**
   * A key from the environment (`VIBES_YOUTUBE_API_KEY`), used only while none is stored. The
   * main process passes one in unpackaged builds only (D-029).
   */
  fallbackApiKey: string | null;
  youtube: YouTubeSource;
  free: FreeSources;
  /** The user's country, ISO 3166-1 alpha-2, or null when the system does not say. */
  regionCode: string | null;
  /** Epoch milliseconds. */
  now: () => number;
  timers: ResolverTimers;
  /** Called with every new snapshot, and only when something in it changed. */
  onSnapshot: (snapshot: MatchSnapshot) => void;
  trace?: (event: ResolverTraceEvent) => void;
}

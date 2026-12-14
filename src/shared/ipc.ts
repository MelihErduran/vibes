/**
 * The IPC contract between the main process and the UI, defined once.
 *
 * The preload implements `VibesBridge` and exposes it as `window.vibes`; the main process
 * registers a handler per channel. The UI gets nothing else: no Node, no Electron.
 */
import type { MatchSnapshot, PinResult, SetApiKeyResult } from './match';
import type { NowPlayingSnapshot } from './now-playing';
import type { HostStatus } from './player-protocol';

export const IPC = {
  /** UI -> main, request/response. */
  getAppInfo: 'app:get-info',
  /** UI -> main, one way. */
  playerReport: 'player:report',
  /** UI -> main, request/response. */
  getWindowShown: 'window:get-shown',
  /** main -> UI, sent whenever the answer to the request above changes. */
  windowShown: 'window:shown',
  /** UI -> main, request/response: the current `NowPlayingSnapshot`. */
  getNowPlaying: 'nowplaying:get',
  /** main -> UI: a new `NowPlayingSnapshot`, sent whenever anything in it changes. */
  nowPlaying: 'nowplaying:state',
  /** UI -> main, request/response: the current `MatchSnapshot`. */
  getMatch: 'match:get',
  /** main -> UI: a new `MatchSnapshot`, sent whenever anything in it changes. */
  match: 'match:state',
  /** UI -> main, one way: `(trackUri, videoId)`. */
  wrongVideo: 'match:wrong-video',
  /** UI -> main, request/response: `(trackUri, input)`, answered with a `PinResult`. */
  pinVideo: 'match:pin',
  /** UI -> main, one way: `(trackUri)`. */
  unpinVideo: 'match:unpin',
  /** UI -> main, one way: `(trackUri)`. */
  retryMatch: 'match:retry',
  /** UI -> main, request/response: `(key)`, answered with a `SetApiKeyResult`. */
  setApiKey: 'match:set-api-key',
  /** UI -> main, one way. */
  clearApiKey: 'match:clear-api-key',
  /** UI -> main, one way: `(videoId, code)`, when the player could not play a video. */
  videoUnplayable: 'match:video-unplayable',
} as const;

/**
 * The longest text the main process reads from the UI for a pasted link or an API key. Longer
 * input is refused, not cut: a cut link could name another video.
 */
export const MAX_UI_TEXT_LENGTH = 2_048;

export interface AppInfo {
  name: string;
  version: string;
  packaged: boolean;
  bundleId: string;
  /** The Referer sent with YouTube embed requests. */
  youtubeReferer: string;
  versions: { electron: string; chrome: string; node: string };
}

/** What the UI tells the main process about the player. */
export type PlayerReport =
  { kind: 'status'; status: HostStatus } | { kind: 'error'; code: number; message: string };

export interface VibesBridge {
  getAppInfo(): Promise<AppInfo>;
  reportPlayer(report: PlayerReport): void;
  /**
   * Is the window shown and not minimized, according to the main process? The page cannot
   * work this out by itself (see src/main/window-shown.ts), and playback depends on it.
   */
  isWindowShown(): Promise<boolean>;
  /** Calls `listener` whenever that changes. Returns a function that stops listening. */
  onWindowShown(listener: (shown: boolean) => void): () => void;
  /**
   * What Spotify is playing, as a clock anchor rather than a position (src/shared/now-playing.ts).
   * Rejects if the main process answers with something that is not a valid snapshot.
   */
  getNowPlaying(): Promise<NowPlayingSnapshot>;
  /**
   * Calls `listener` with every new snapshot; invalid ones are dropped. Returns a function that
   * stops listening.
   */
  onNowPlaying(listener: (snapshot: NowPlayingSnapshot) => void): () => void;

  /**
   * Which video goes with the song that is playing (src/shared/match.ts). Rejects if the main
   * process answers with something that is not a valid snapshot.
   */
  getMatch(): Promise<MatchSnapshot>;
  /** As `onNowPlaying`, for match snapshots. */
  onMatch(listener: (snapshot: MatchSnapshot) => void): () => void;
  /**
   * "Wrong video": turn `videoId` down for the track and move to the next candidate. Like every
   * action below it names the track the user was looking at; the main process ignores it if
   * that is no longer the track playing. The result arrives as a new match snapshot.
   */
  wrongVideo(trackUri: string, videoId: string): void;
  /** Pin the video that a pasted YouTube link or video id names to the track. */
  pinVideo(trackUri: string, input: string): Promise<PinResult>;
  unpinVideo(trackUri: string): void;
  /** Look for a video again now, for a track that has none. */
  retryMatch(trackUri: string): void;
  /**
   * Hand the user's YouTube API key to the main process, which stores it encrypted. The UI
   * keeps no copy and can never read it back: the snapshot says only whether there is one.
   */
  setApiKey(key: string): Promise<SetApiKeyResult>;
  clearApiKey(): void;
  /**
   * The player could not play `videoId` (an IFrame API error for which `isVideoUnplayable` is
   * true). The resolver remembers that and moves to the next candidate.
   */
  reportUnplayable(videoId: string, code: number): void;
}

/**
 * The IPC contract between the main process and the UI, defined once.
 *
 * The preload implements `VibesBridge` and exposes it as `window.vibes`; the main process
 * registers a handler per channel. The UI gets nothing else: no Node, no Electron.
 */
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
} as const;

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
}

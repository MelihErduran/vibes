/**
 * The IPC contract between the main process and the UI, defined once.
 *
 * The preload implements `VibesBridge` and exposes it as `window.vibes`; the main process
 * registers a handler per channel. The UI gets nothing else: no Node, no Electron.
 */
import type { AppSettings, SetupStep } from './app-settings';
import type { DemoState } from './demo';
import type { HotkeyCommand } from './hotkeys';
import type { LibraryAnswer, LibraryChange, LibraryList } from './library';
import type { LyricsSnapshot } from './lyrics';
import type { ApiKeyCheck, MatchSnapshot, PinResult, SetApiKeyResult } from './match';
import type { NowPlayingSnapshot } from './now-playing';
import type { HostStatus } from './player-protocol';
import type { Showing } from './showing';
import type { SyncReport, SyncSettings } from './sync';
import type { Theme } from './theme';
import type { FullVideo, ViewMode, ViewState } from './view';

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
  /** UI -> main, request/response, answered with an `ApiKeyCheck`. */
  checkApiKey: 'match:check-api-key',
  /** UI -> main, one way. */
  clearApiKey: 'match:clear-api-key',
  /** UI -> main, one way: `(videoId, code)`, when the player could not play a video. */
  videoUnplayable: 'match:video-unplayable',
  /** UI -> main, one way: `(trackUri, videoId, deltaSeconds)`. */
  nudgeOffset: 'sync:nudge-offset',
  /** UI -> main, one way: `(trackUri, videoId, seconds)`. */
  setOffset: 'sync:set-offset',
  /** UI -> main, one way: `(trackUri, videoId)`. */
  confirmOffset: 'sync:confirm-offset',
  /** UI -> main, one way: `(trackUri, videoId)`. */
  resetOffset: 'sync:reset-offset',
  /** UI -> main, request/response: the current `SyncSettings`. */
  getSyncSettings: 'sync:get-settings',
  /** main -> UI: new `SyncSettings`, sent whenever they change. */
  syncSettings: 'sync:settings',
  /** UI -> main, one way: `(seconds)`. */
  setOutputLatency: 'sync:set-output-latency',
  /** UI -> main, request/response: the current `LyricsSnapshot`. */
  getLyrics: 'lyrics:get',
  /** main -> UI: a new `LyricsSnapshot`, sent whenever it changes. */
  lyrics: 'lyrics:state',
  /** UI -> main, request/response: the current `Showing`. */
  getShowing: 'showing:get',
  /** main -> UI: a new `Showing`, sent whenever it changes. */
  showing: 'showing:state',
  /** UI -> main, one way: `(trackUri, cover | null)`. */
  setCover: 'showing:set-cover',
  /** UI -> main, one way: `(trackUri, shown | null)`. */
  setLyricsShown: 'showing:set-lyrics-shown',
  /** UI -> main, one way: `(trackUri, seconds)`. */
  setLyricsShift: 'showing:set-lyrics-shift',
  /** UI -> main, one way: `(always)`. */
  setCoverAlways: 'showing:set-cover-always',
  /** UI -> main, request/response: the current `ViewState`. */
  getView: 'view:get',
  /** main -> UI: a new `ViewState`, sent whenever it changes. */
  view: 'view:state',
  /** UI -> main, one way: `(mode)`. */
  setViewMode: 'view:set-mode',
  /** UI -> main, one way. */
  chooseFullScreenDisplay: 'view:choose-display',
  /** UI -> main, one way: `(onTop)`. */
  setMiniOnTop: 'view:set-mini-on-top',
  /** UI -> main, one way: `(beside)`. */
  setLyricsBeside: 'view:set-lyrics-beside',
  /** UI -> main, one way: `(stays)`. */
  setStripStays: 'view:set-strip-stays',
  /** UI -> main, one way: `(fullVideo)`. */
  setFullVideo: 'view:set-full-video',
  /** UI -> main, request/response: the current `AppSettings`. */
  getAppSettings: 'settings:get',
  /** main -> UI: new `AppSettings`, sent whenever they change. */
  appSettings: 'settings:state',
  /** UI -> main, one way: `(open)`. */
  setOpenAtLogin: 'settings:set-open-at-login',
  /** UI -> main, one way: `(show)`. */
  setYouTubeControls: 'settings:set-youtube-controls',
  /** UI -> main, one way: `(show)`. */
  setDebugPanel: 'settings:set-debug-panel',
  /** UI -> main, one way: `(theme)`. */
  setTheme: 'settings:set-theme',
  /** UI -> main, one way: `(command, accelerator | null)`. */
  setHotkey: 'settings:set-hotkey',
  /** UI -> main, one way. */
  resetHotkeys: 'settings:reset-hotkeys',
  /** UI -> main, one way: `(recording)`. */
  recordHotkey: 'settings:record-hotkey',
  /** UI -> main, one way. */
  openSettings: 'settings:open',
  /** UI -> main, request/response: the current `SetupStep`. */
  getSetup: 'setup:get',
  /** main -> UI: the new `SetupStep`. */
  setup: 'setup:state',
  /** UI -> main, one way: `(step)`, the step the user has finished. */
  finishSetupStep: 'setup:finish-step',
  /** UI -> main, request/response: the current `DemoState`. */
  getDemo: 'demo:get',
  /** main -> UI: the new `DemoState`. */
  demo: 'demo:state',
  /** UI -> main, one way: `(agreedOn)`, the setup step whose terms the user agreed to, or null. */
  startDemo: 'demo:start',
  /** UI -> main, one way. */
  endDemo: 'demo:end',
  /** UI -> main, one way. */
  nextDemoSong: 'demo:next',
  /** UI -> main, one way: `(topic)`. */
  openHelp: 'help:open',
  /** UI -> main, request/response: the `LibraryList`. */
  getLibrary: 'library:list',
  /** UI -> main, request/response: `(trackUri)`, answered with a `LibraryAnswer`. */
  getLibrarySong: 'library:song',
  /** main -> UI: a `LibraryChange`, when a song of the library changed. */
  libraryChange: 'library:change',
  /** UI -> main, request/response: `(trackUri, input)`, answered with a `LibraryAnswer`. */
  libraryPin: 'library:pin',
  /** UI -> main, request/response: `(trackUri)`, answered with a `LibraryAnswer`. */
  libraryUnpin: 'library:unpin',
  /** UI -> main, request/response: `(trackUri, videoId, turnedDown)`, answered with a `LibraryAnswer`. */
  libraryTurnDown: 'library:turn-down',
  /** UI -> main, request/response: `(trackUri, videoId, seconds | null)`, answered with a `LibraryAnswer`. */
  libraryOffset: 'library:offset',
  /** UI -> main, request/response: `(trackUri, cover | null)`, answered with a `LibraryAnswer`. */
  libraryCover: 'library:cover',
  /** UI -> main, one way. */
  openLibrary: 'library:open',
  /** UI -> main, one way: `(videoId)`. */
  openOnYouTube: 'library:open-on-youtube',
  /** UI -> main, one way. */
  openAbout: 'about:open',
} as const;

/**
 * Pages outside the app that vibes can open, by name: the addresses are the main process's
 * (src/main/help.ts), so that the UI can never name one.
 */
export const HELP_TOPICS = [
  'automation-settings',
  'youtube-key',
  /** The three steps to a key, each on its page of the Google Cloud console. */
  'cloud-project',
  'cloud-enable-api',
  'cloud-credentials',
  /** What YouTube's and Google's policies ask every client to link to (D-031, D-068). */
  'youtube-terms',
  'google-privacy',
  'google-security',
  /** vibes's own terms of use and privacy policy (PRIVACY.md). */
  'privacy-policy',
  'source-code',
  'license',
  'theaudiodb',
  'musicbrainz',
  'wikidata',
  'lrclib',
] as const;
export type HelpTopic = (typeof HELP_TOPICS)[number];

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

/**
 * What the UI tells the main process about the player: a status as the host reported it (on a
 * change of state, and otherwise once a second), an error, or what the sync lock is doing.
 */
export type PlayerReport =
  | { kind: 'status'; status: HostStatus }
  | { kind: 'error'; code: number; message: string }
  | { kind: 'sync'; report: SyncReport };

/** A report about the player itself, as opposed to the sync lock's. */
export type PlayerEventReport = Exclude<PlayerReport, { kind: 'sync' }>;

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
  /**
   * Ask YouTube once more about the key there is, a refused one included: after the API was
   * enabled for its project, say. What it says arrives in the snapshot too.
   */
  checkApiKey(): Promise<ApiKeyCheck>;
  clearApiKey(): void;
  /**
   * The player could not play `videoId` (an IFrame API error for which `isVideoUnplayable` is
   * true). The resolver remembers that and moves to the next candidate.
   */
  reportUnplayable(videoId: string, code: number): void;

  /**
   * Move the sync offset of `videoId`, the video the match shows for the track, by
   * `deltaSeconds` (src/shared/sync.ts). Relative, so that quick clicks add up without waiting
   * for an answer; the main process keeps the result as the user's offset for that video of
   * that track, in whole milliseconds. Like the match actions above it names what the user was
   * looking at, and is ignored if that is no longer what the match shows. The result arrives
   * as a new match snapshot, whose `offset` is the one to steer by.
   */
  nudgeOffset(trackUri: string, videoId: string, deltaSeconds: number): void;
  /** "Song starts now": keep `seconds` as the user's offset for the video. */
  setOffset(trackUri: string, videoId: string, seconds: number): void;
  /** The offset in force is right: keep it as the user's, so the sync is no longer unconfirmed. */
  confirmOffset(trackUri: string, videoId: string): void;
  /** Forget the user's offset for the video, and go back to vibes's first guess. */
  resetOffset(trackUri: string, videoId: string): void;
  /**
   * The app's sync settings (src/shared/sync.ts). Rejects if the main process answers with
   * something that is not valid settings.
   */
  getSyncSettings(): Promise<SyncSettings>;
  /** As `onNowPlaying`, for the sync settings. */
  onSyncSettings(listener: (settings: SyncSettings) => void): () => void;
  /**
   * Set the output latency for the whole app, in seconds from 0 to
   * MAX_OUTPUT_LATENCY_SECONDS. The new settings arrive through `onSyncSettings`; a value out of
   * range is ignored.
   */
  setOutputLatency(seconds: number): void;

  /**
   * The lyrics of the song that is playing (src/shared/lyrics.ts). Rejects if the main process
   * answers with something that is not a valid snapshot.
   */
  getLyrics(): Promise<LyricsSnapshot>;
  /** As `onNowPlaying`, for the lyrics. */
  onLyrics(listener: (snapshot: LyricsSnapshot) => void): () => void;

  /**
   * What shows with the song that is playing (src/shared/showing.ts). Rejects if the main process
   * answers with something that is not valid.
   */
  getShowing(): Promise<Showing>;
  /** As `onNowPlaying`, for what shows. */
  onShowing(listener: (showing: Showing) => void): () => void;
  /**
   * The cover in place of the video for this song, or its video, or null to do as every other
   * song does. Like the match's actions, these name the song the user was looking at.
   */
  setCover(trackUri: string, cover: boolean | null): void;
  setLyricsShown(trackUri: string, shown: boolean | null): void;
  /** Above 0 the lyrics come later. Up to MAX_LYRICS_SHIFT_SECONDS either way. */
  setLyricsShift(trackUri: string, seconds: number): void;
  /** For every song without a choice of its own. */
  setCoverAlways(always: boolean): void;

  /**
   * How the window is shown (src/shared/view.ts). Rejects if the main process answers with
   * something that is not a valid state. Every change below arrives as a new state.
   */
  getView(): Promise<ViewState>;
  /** As `onNowPlaying`, for the view. */
  onView(listener: (view: ViewState) => void): () => void;
  /** Full screen goes to the display chosen last; with several and none chosen yet, it asks. */
  setViewMode(mode: ViewMode): void;
  /** Opens a menu of the displays, and goes full screen on the one picked. */
  chooseFullScreenDisplay(): void;
  setMiniOnTop(onTop: boolean): void;
  setLyricsBeside(beside: boolean): void;
  setStripStays(stays: boolean): void;
  setFullVideo(fullVideo: FullVideo): void;

  /** The settings. Rejects if the answer is not valid settings. */
  getAppSettings(): Promise<AppSettings>;
  /** As `onNowPlaying`, for the settings. */
  onAppSettings(listener: (settings: AppSettings) => void): () => void;
  setOpenAtLogin(open: boolean): void;
  setYouTubeControls(show: boolean): void;
  setDebugPanel(show: boolean): void;
  setTheme(theme: Theme): void;
  /** An accelerator by `acceleratorFor` (src/shared/hotkeys.ts), or null for none. */
  setHotkey(command: HotkeyCommand, accelerator: string | null): void;
  /** Every hotkey back to its default. */
  resetHotkeys(): void;
  /** While true, the hotkeys do nothing, so that one can be pressed to record it. */
  recordHotkey(recording: boolean): void;
  openSettings(): void;

  /** Where the first-run setup stands. Rejects if the answer is not a step. */
  getSetup(): Promise<SetupStep>;
  /** As `onNowPlaying`, for the setup. */
  onSetup(listener: (step: SetupStep) => void): () => void;
  /** On to the step after `step`, which is the one that shows. */
  finishSetupStep(step: SetupStep): void;

  /** Whether demo mode runs (D-070). Rejects if the answer is not a state. */
  getDemo(): Promise<DemoState>;
  /** As `onNowPlaying`, for demo mode. */
  onDemo(listener: (state: DemoState) => void): () => void;
  /**
   * The demo's songs in Spotify's place. Nothing happens before the terms are accepted, unless
   * `agreedOn` is the welcome or terms step that shows, whose "Agree and watch a demo" accepts
   * them; the setup then goes on once the demo is over.
   */
  startDemo(agreedOn?: SetupStep): void;
  endDemo(): void;
  nextDemoSong(): void;

  openHelp(topic: HelpTopic): void;

  /**
   * The library: every song vibes has kept something for, playing or not (src/shared/library.ts).
   * Rejects if the store cannot be read, or the answer is not a valid list.
   */
  getLibrary(): Promise<LibraryList>;
  /** One song with every video known for it. */
  getLibrarySong(trackUri: string): Promise<LibraryAnswer>;
  /** Calls `listener` when a song changed and should be asked for again; invalid news is dropped. */
  onLibraryChange(listener: (change: LibraryChange) => void): () => void;
  /**
   * Pin the video that a pasted YouTube link names, or one of the song's own videos by its id,
   * to the song. Like every action below it is answered with the song as it stands afterwards,
   * and works for a song that is not playing; for the one that is, the window follows.
   */
  pinInLibrary(trackUri: string, input: string): Promise<LibraryAnswer>;
  unpinInLibrary(trackUri: string): Promise<LibraryAnswer>;
  /** "Wrong video" for this song, or with false: allow the video again. */
  turnDownInLibrary(trackUri: string, videoId: string, turnedDown: boolean): Promise<LibraryAnswer>;
  /** The offset of this video of this song, in seconds; null goes back to vibes's first guess. */
  setLibraryOffset(
    trackUri: string,
    videoId: string,
    seconds: number | null,
  ): Promise<LibraryAnswer>;
  /** The cover in place of the video for this song, its video, or null to do as every song does. */
  setLibraryCover(trackUri: string, cover: boolean | null): Promise<LibraryAnswer>;
  openLibrary(): void;
  /** Opens the video's page on youtube.com in the browser: the address is the main process's. */
  openOnYouTube(videoId: string): void;
  /** The About window: the version, the license, the credits and the policies. */
  openAbout(): void;
}

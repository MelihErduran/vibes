/**
 * The only thing the UI can reach outside its own page: the typed bridge from src/shared/ipc.ts.
 * Runs sandboxed, with context isolation, in the top-level UI frame only.
 *
 * Whatever the main process sends is checked here before the UI sees it, and the IPC event
 * itself is never passed on (it would hand the page a way to send arbitrary messages). What
 * the UI sends is checked again by the main process (src/main/ipc.ts). Warnings about dropped
 * messages say what was dropped, never what was in it.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  parseAppSettings,
  parseSetupStep,
  type AppSettings,
  type SetupStep,
} from '@shared/app-settings';
import { parseDemoState, type DemoState } from '@shared/demo';
import { IPC, type AppInfo, type VibesBridge } from '@shared/ipc';
import {
  parseLibraryAnswer,
  parseLibraryChange,
  parseLibraryList,
  type LibraryAnswer,
  type LibraryList,
} from '@shared/library';
import { parseLyricsSnapshot, type LyricsSnapshot } from '@shared/lyrics';
import {
  parseApiKeyCheck,
  parseMatchSnapshot,
  parsePinResult,
  parseSetApiKeyResult,
  type ApiKeyCheck,
  type MatchSnapshot,
  type PinResult,
  type SetApiKeyResult,
} from '@shared/match';
import { parseNowPlayingSnapshot, type NowPlayingSnapshot } from '@shared/now-playing';
import { parseShowing, type Showing } from '@shared/showing';
import { parseSyncSettings, type SyncSettings } from '@shared/sync';
import { parseViewState, type ViewState } from '@shared/view';

/**
 * Subscribes `listener` to pushes on `channel`, passing on only what `parse` accepts. Returns a
 * function that stops listening.
 */
function subscribe<T>(
  channel: string,
  parse: (value: unknown) => T | null,
  listener: (value: T) => void,
  what: string,
): () => void {
  const onMessage = (_event: IpcRendererEvent, value: unknown): void => {
    const parsed = parse(value);
    if (parsed !== null) listener(parsed);
    else console.warn(`Dropped an invalid ${what} from the main process`);
  };
  ipcRenderer.on(channel, onMessage);
  return () => {
    ipcRenderer.removeListener(channel, onMessage);
  };
}

/** Asks the main process and checks its answer; an invalid answer rejects. */
async function request<T>(
  parse: (value: unknown) => T | null,
  what: string,
  channel: string,
  ...args: unknown[]
): Promise<T> {
  const value: unknown = await ipcRenderer.invoke(channel, ...args);
  const parsed = parse(value);
  if (parsed === null) throw new Error(`invalid ${what}`);
  return parsed;
}

const bridge: VibesBridge = {
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo) as Promise<AppInfo>,
  reportPlayer: (report) => {
    ipcRenderer.send(IPC.playerReport, report);
  },
  isWindowShown: () => ipcRenderer.invoke(IPC.getWindowShown) as Promise<boolean>,
  onWindowShown: (listener) => {
    const onMessage = (_event: IpcRendererEvent, shown: unknown): void => {
      if (typeof shown === 'boolean') listener(shown);
    };
    ipcRenderer.on(IPC.windowShown, onMessage);
    return () => {
      ipcRenderer.removeListener(IPC.windowShown, onMessage);
    };
  },
  getNowPlaying: (): Promise<NowPlayingSnapshot> =>
    request(parseNowPlayingSnapshot, 'now-playing snapshot', IPC.getNowPlaying),
  onNowPlaying: (listener) =>
    subscribe(IPC.nowPlaying, parseNowPlayingSnapshot, listener, 'now-playing snapshot'),

  getMatch: (): Promise<MatchSnapshot> =>
    request(parseMatchSnapshot, 'match snapshot', IPC.getMatch),
  onMatch: (listener) => subscribe(IPC.match, parseMatchSnapshot, listener, 'match snapshot'),
  wrongVideo: (trackUri, videoId) => {
    ipcRenderer.send(IPC.wrongVideo, trackUri, videoId);
  },
  pinVideo: (trackUri, input): Promise<PinResult> =>
    request(parsePinResult, 'answer to a pin request', IPC.pinVideo, trackUri, input),
  unpinVideo: (trackUri) => {
    ipcRenderer.send(IPC.unpinVideo, trackUri);
  },
  retryMatch: (trackUri) => {
    ipcRenderer.send(IPC.retryMatch, trackUri);
  },
  setApiKey: (key): Promise<SetApiKeyResult> =>
    request(parseSetApiKeyResult, 'answer to an API key request', IPC.setApiKey, key),
  checkApiKey: (): Promise<ApiKeyCheck> =>
    request(parseApiKeyCheck, 'answer to a key check', IPC.checkApiKey),
  clearApiKey: () => {
    ipcRenderer.send(IPC.clearApiKey);
  },
  reportUnplayable: (videoId, code) => {
    ipcRenderer.send(IPC.videoUnplayable, videoId, code);
  },

  nudgeOffset: (trackUri, videoId, deltaSeconds) => {
    ipcRenderer.send(IPC.nudgeOffset, trackUri, videoId, deltaSeconds);
  },
  setOffset: (trackUri, videoId, seconds) => {
    ipcRenderer.send(IPC.setOffset, trackUri, videoId, seconds);
  },
  confirmOffset: (trackUri, videoId) => {
    ipcRenderer.send(IPC.confirmOffset, trackUri, videoId);
  },
  resetOffset: (trackUri, videoId) => {
    ipcRenderer.send(IPC.resetOffset, trackUri, videoId);
  },
  getSyncSettings: (): Promise<SyncSettings> =>
    request(parseSyncSettings, 'sync settings', IPC.getSyncSettings),
  onSyncSettings: (listener) =>
    subscribe(IPC.syncSettings, parseSyncSettings, listener, 'sync settings'),
  setOutputLatency: (seconds) => {
    ipcRenderer.send(IPC.setOutputLatency, seconds);
  },

  getLyrics: (): Promise<LyricsSnapshot> => request(parseLyricsSnapshot, 'lyrics', IPC.getLyrics),
  onLyrics: (listener) => subscribe(IPC.lyrics, parseLyricsSnapshot, listener, 'lyrics'),

  getShowing: (): Promise<Showing> => request(parseShowing, 'showing', IPC.getShowing),
  onShowing: (listener) => subscribe(IPC.showing, parseShowing, listener, 'showing'),
  setCover: (trackUri, cover) => {
    ipcRenderer.send(IPC.setCover, trackUri, cover);
  },
  setLyricsShown: (trackUri, shown) => {
    ipcRenderer.send(IPC.setLyricsShown, trackUri, shown);
  },
  setLyricsShift: (trackUri, seconds) => {
    ipcRenderer.send(IPC.setLyricsShift, trackUri, seconds);
  },
  setCoverAlways: (always) => {
    ipcRenderer.send(IPC.setCoverAlways, always);
  },

  getView: (): Promise<ViewState> => request(parseViewState, 'view', IPC.getView),
  onView: (listener) => subscribe(IPC.view, parseViewState, listener, 'view'),
  setViewMode: (mode) => {
    ipcRenderer.send(IPC.setViewMode, mode);
  },
  chooseFullScreenDisplay: () => {
    ipcRenderer.send(IPC.chooseFullScreenDisplay);
  },
  setMiniOnTop: (onTop) => {
    ipcRenderer.send(IPC.setMiniOnTop, onTop);
  },
  setLyricsBeside: (beside) => {
    ipcRenderer.send(IPC.setLyricsBeside, beside);
  },
  setStripStays: (stays) => {
    ipcRenderer.send(IPC.setStripStays, stays);
  },
  setFullVideo: (fullVideo) => {
    ipcRenderer.send(IPC.setFullVideo, fullVideo);
  },

  getAppSettings: (): Promise<AppSettings> =>
    request(parseAppSettings, 'settings', IPC.getAppSettings),
  onAppSettings: (listener) => subscribe(IPC.appSettings, parseAppSettings, listener, 'settings'),
  setOpenAtLogin: (open) => {
    ipcRenderer.send(IPC.setOpenAtLogin, open);
  },
  setYouTubeControls: (show) => {
    ipcRenderer.send(IPC.setYouTubeControls, show);
  },
  setDebugPanel: (show) => {
    ipcRenderer.send(IPC.setDebugPanel, show);
  },
  setTheme: (theme) => {
    ipcRenderer.send(IPC.setTheme, theme);
  },
  setHotkey: (command, accelerator) => {
    ipcRenderer.send(IPC.setHotkey, command, accelerator);
  },
  resetHotkeys: () => {
    ipcRenderer.send(IPC.resetHotkeys);
  },
  recordHotkey: (recording) => {
    ipcRenderer.send(IPC.recordHotkey, recording);
  },
  openSettings: () => {
    ipcRenderer.send(IPC.openSettings);
  },

  getSetup: (): Promise<SetupStep> => request(parseSetupStep, 'setup step', IPC.getSetup),
  onSetup: (listener) => subscribe(IPC.setup, parseSetupStep, listener, 'setup step'),
  finishSetupStep: (step) => {
    ipcRenderer.send(IPC.finishSetupStep, step);
  },

  getDemo: (): Promise<DemoState> => request(parseDemoState, 'demo state', IPC.getDemo),
  onDemo: (listener) => subscribe(IPC.demo, parseDemoState, listener, 'demo state'),
  startDemo: (agreedOn) => {
    ipcRenderer.send(IPC.startDemo, agreedOn ?? null);
  },
  endDemo: () => {
    ipcRenderer.send(IPC.endDemo);
  },
  nextDemoSong: () => {
    ipcRenderer.send(IPC.nextDemoSong);
  },

  openHelp: (topic) => {
    ipcRenderer.send(IPC.openHelp, topic);
  },

  getLibrary: (): Promise<LibraryList> => request(parseLibraryList, 'library', IPC.getLibrary),
  getLibrarySong: (trackUri): Promise<LibraryAnswer> =>
    request(parseLibraryAnswer, 'song of the library', IPC.getLibrarySong, trackUri),
  onLibraryChange: (listener) =>
    subscribe(IPC.libraryChange, parseLibraryChange, listener, 'library change'),
  pinInLibrary: (trackUri, input): Promise<LibraryAnswer> =>
    request(parseLibraryAnswer, 'answer from the library', IPC.libraryPin, trackUri, input),
  unpinInLibrary: (trackUri): Promise<LibraryAnswer> =>
    request(parseLibraryAnswer, 'answer from the library', IPC.libraryUnpin, trackUri),
  turnDownInLibrary: (trackUri, videoId, turnedDown): Promise<LibraryAnswer> =>
    request(
      parseLibraryAnswer,
      'answer from the library',
      IPC.libraryTurnDown,
      trackUri,
      videoId,
      turnedDown,
    ),
  setLibraryOffset: (trackUri, videoId, seconds): Promise<LibraryAnswer> =>
    request(
      parseLibraryAnswer,
      'answer from the library',
      IPC.libraryOffset,
      trackUri,
      videoId,
      seconds,
    ),
  setLibraryCover: (trackUri, cover): Promise<LibraryAnswer> =>
    request(parseLibraryAnswer, 'answer from the library', IPC.libraryCover, trackUri, cover),
  openLibrary: () => {
    ipcRenderer.send(IPC.openLibrary);
  },
  openOnYouTube: (videoId) => {
    ipcRenderer.send(IPC.openOnYouTube, videoId);
  },
  openAbout: () => {
    ipcRenderer.send(IPC.openAbout);
  },
};

contextBridge.exposeInMainWorld('vibes', bridge);

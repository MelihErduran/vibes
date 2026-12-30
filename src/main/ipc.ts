/**
 * Main-process side of the IPC contract in src/shared/ipc.ts.
 *
 * Every handler first checks who is calling: only the top-level frame of the UI page may use
 * the bridge. A message from any other frame (the player host, a YouTube frame) is ignored.
 *
 * Then it checks every argument, because the renderer is less trusted than the main process:
 * strings only, track URIs of a plausible shape, video ids by `isVideoId`, integer error codes,
 * offsets and latencies as finite numbers within their limits (`isOffsetSeconds`,
 * `isOutputLatencySeconds`, src/shared/sync.ts), the player's and the sync lock's reports by their
 * parsers (`parseHostStatus`, `parseSyncReport`), and pasted text and API keys no longer than
 * `MAX_UI_TEXT_LENGTH` (longer is refused, never cut). A bad message on a one-way channel is
 * dropped. A bad request gets the refusal that fits (`not-a-video`, `empty`) when there is
 * one, and is rejected otherwise. Error messages are fixed strings: no argument, and above all
 * no API key, ever ends up in one.
 *
 * The library's channels (src/shared/library.ts) are checked the same way. They name any song,
 * not only the one playing, so the owner answers `unknown-song` for one the store does not have.
 */
import { app, ipcMain, type WebFrameMain } from 'electron';
import { APP_BUNDLE_ID, APP_NAME, appReferer, originOf } from '@shared/app-identity';
import { parseSetupStep, type SetupStep } from '@shared/app-settings';
import type { DemoState } from '@shared/demo';
import { isAccelerator, isHotkeyCommand } from '@shared/hotkeys';
import {
  HELP_TOPICS,
  IPC,
  MAX_UI_TEXT_LENGTH,
  type AppInfo,
  type HelpTopic,
  type PlayerReport,
} from '@shared/ipc';
import type { LibraryAnswer, LibraryList } from '@shared/library';
import type { LyricsSnapshot } from '@shared/lyrics';
import { isTrackUri, type ApiKeyCheck, type PinResult, type SetApiKeyResult } from '@shared/match';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import { isVideoId, isVideoUnplayable, parseHostStatus } from '@shared/player-protocol';
import { isLyricsShiftSeconds } from '@shared/showing';
import { isOffsetSeconds, isOutputLatencySeconds, parseSyncReport } from '@shared/sync';
import { parseTheme } from '@shared/theme';
import { isFullVideo, isViewMode } from '@shared/view';
import type { AppSettingsOwner } from './app-settings';
import type { LibraryOwner } from './library/library';
import type { MatchController } from './resolver/controller';
import type { SetupOwner } from './setup';
import type { ShowingOwner } from './showing';
import type { SyncSettingsOwner } from './sync-settings';
import type { ViewController } from './view';

export function isTrustedSender(
  frame: Pick<WebFrameMain, 'url' | 'parent'> | null,
  uiOrigin: string,
): boolean {
  return frame !== null && frame.parent === null && originOf(frame.url) === uiOrigin;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates a report from the UI. The renderer is less trusted than the main process. */
export function parsePlayerReport(value: unknown): PlayerReport | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'status') {
    const status = parseHostStatus(value.status);
    return status ? { kind: 'status', status } : null;
  }
  if (value.kind === 'error') {
    return Number.isInteger(value.code) && typeof value.message === 'string'
      ? { kind: 'error', code: value.code as number, message: value.message.slice(0, 200) }
      : null;
  }
  if (value.kind === 'sync') {
    const report = parseSyncReport(value.report);
    return report ? { kind: 'sync', report } : null;
  }
  return null;
}

export function getAppInfo(): AppInfo {
  return {
    name: APP_NAME,
    version: app.getVersion(),
    packaged: app.isPackaged,
    bundleId: APP_BUNDLE_ID,
    youtubeReferer: appReferer(),
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
  };
}

export interface IpcOptions {
  uiOrigin: string;
  onPlayerReport: (report: PlayerReport) => void;
  /** Is the window that holds these web contents shown and not minimized? */
  isWindowShown: (webContentsId: number) => boolean;
  /**
   * The now-playing state right now. Changes are pushed separately, on `IPC.nowPlaying`, by
   * whoever owns the state; this only answers the UI's first question.
   */
  getNowPlaying: () => NowPlayingSnapshot;
  /**
   * Which video goes with the song, and the user's say in it ("wrong video", pin, the API key,
   * the video's sync offset). As with now playing, changes are pushed on `IPC.match` by whoever
   * owns the state.
   */
  match: MatchController;
  /** The song's lyrics. Changes are pushed on `IPC.lyrics` by their owner. */
  getLyrics: () => LyricsSnapshot;
  /** The output latency. Changes are pushed on `IPC.syncSettings` by its owner. */
  sync: SyncSettingsOwner;
  /** What shows with the song. Changes are pushed on `IPC.showing` by its owner. */
  showing: ShowingOwner;
  /** How the window is shown. Changes are pushed on `IPC.view` by its owner. */
  view: ViewController;
  /** Open at login, the hotkeys, YouTube's own controls and the debug panel. Changes are pushed on `IPC.appSettings` by their owner. */
  settings: AppSettingsOwner;
  openSettings: () => void;
  /** The first-run setup. Changes are pushed on `IPC.setup` by its owner. */
  setup: SetupOwner;
  /**
   * Demo mode (D-070). Changes are pushed on `IPC.demo` by its owner. `start` does nothing before
   * the terms are accepted, unless `agreedOn` is the setup step that accepts them.
   */
  demo: {
    current(): DemoState;
    start(agreedOn: SetupStep | null): void;
    end(): void;
    next(): void;
  };
  openHelp: (topic: HelpTopic) => void;
  /** Every stored song and the user's say in it. Its news is pushed on `IPC.libraryChange`. */
  library: Pick<
    LibraryOwner,
    'list' | 'song' | 'pin' | 'unpin' | 'setTurnedDown' | 'setOffset' | 'setCover'
  >;
  openLibrary: () => void;
  /** Opens a video's page on YouTube; the id has been checked. */
  openOnYouTube: (videoId: string) => void;
  openAbout: () => void;
}

/** Text the user typed or pasted: a string of at most `MAX_UI_TEXT_LENGTH` characters. */
function isUiText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_UI_TEXT_LENGTH;
}

/**
 * The checks for "pin this video", before the controller sees anything. A malformed track URI
 * or something that is not a string is a broken call, not something a person typed, so it is
 * rejected; text that cannot name a video (blank, or too long to be a link) is refused in the
 * contract's own words. The controller works out which video the text names.
 */
export function checkPinRequest(
  trackUri: unknown,
  input: unknown,
): { ok: true; trackUri: string; input: string } | { ok: false; refusal: PinResult } | null {
  if (!isTrackUri(trackUri) || typeof input !== 'string') return null;
  if (!isUiText(input) || input.trim() === '') {
    return { ok: false, refusal: { ok: false, reason: 'not-a-video' } };
  }
  return { ok: true, trackUri, input };
}

/**
 * The checks for "use this API key". The same rules as above: not a string, or longer than
 * any key could be, is a broken call (the contract has no refusal for it); blank is `empty`.
 * The key is passed on exactly as given: trimming it is the controller's business.
 */
export function checkApiKey(
  key: unknown,
): { ok: true; key: string } | { ok: false; refusal: SetApiKeyResult } | null {
  if (!isUiText(key)) return null;
  if (key.trim() === '') return { ok: false, refusal: { ok: false, reason: 'empty' } };
  return { ok: true, key };
}

/**
 * The checks for the library's "pin this video", with the same rules as `checkPinRequest`: text
 * that cannot name a video is refused in the library's own words, a broken call is rejected.
 */
export function checkLibraryPin(
  trackUri: unknown,
  input: unknown,
): { ok: true; trackUri: string; input: string } | { ok: false; refusal: LibraryAnswer } | null {
  const request = checkPinRequest(trackUri, input);
  if (request === null || request.ok) return request;
  return { ok: false, refusal: { ok: false, reason: 'not-a-video' } };
}

export function registerIpc({
  uiOrigin,
  onPlayerReport,
  isWindowShown,
  getNowPlaying,
  getLyrics,
  match,
  sync,
  showing,
  view,
  settings,
  openSettings,
  setup,
  demo,
  openHelp,
  library,
  openLibrary,
  openOnYouTube,
  openAbout,
}: IpcOptions): void {
  ipcMain.handle(IPC.getAppInfo, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return getAppInfo();
  });

  ipcMain.handle(IPC.getWindowShown, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return isWindowShown(event.sender.id);
  });

  ipcMain.handle(IPC.getNowPlaying, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return getNowPlaying();
  });

  ipcMain.handle(IPC.getLyrics, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return getLyrics();
  });

  ipcMain.on(IPC.playerReport, (event, payload: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    const report = parsePlayerReport(payload);
    if (report) onPlayerReport(report);
  });

  // ---- The match: which video goes with the song, and the user's say in it ----

  ipcMain.handle(IPC.getMatch, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return match.current();
  });

  ipcMain.on(IPC.wrongVideo, (event, trackUri: unknown, videoId: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri) && isVideoId(videoId)) match.wrongVideo(trackUri, videoId);
  });

  ipcMain.handle(IPC.pinVideo, (event, trackUri: unknown, input: unknown): Promise<PinResult> => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    const request = checkPinRequest(trackUri, input);
    if (request === null) throw new Error('invalid pin request');
    if (!request.ok) return Promise.resolve(request.refusal);
    // As for the key below: Electron logs a rejection, and the controller's could name the track.
    return match.pinVideo(request.trackUri, request.input).catch(() => {
      throw new Error('pinning the video failed');
    });
  });

  ipcMain.on(IPC.unpinVideo, (event, trackUri: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri)) match.unpinVideo(trackUri);
  });

  ipcMain.on(IPC.retryMatch, (event, trackUri: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri)) match.retry(trackUri);
  });

  ipcMain.handle(
    IPC.setApiKey,
    (event, key: unknown): SetApiKeyResult | Promise<SetApiKeyResult> => {
      if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
      const request = checkApiKey(key);
      if (request === null) throw new Error('invalid API key request');
      if (!request.ok) return request.refusal;
      // Electron logs whatever a handler throws, and an error from storing or checking the key
      // could quote it, so it is replaced by one that cannot.
      const failed = (): never => {
        throw new Error('storing the API key failed');
      };
      let answer: Promise<SetApiKeyResult>;
      try {
        answer = match.setApiKey(request.key);
      } catch {
        return failed();
      }
      return answer.catch(failed);
    },
  );

  ipcMain.handle(IPC.checkApiKey, (event): Promise<ApiKeyCheck> => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    const failed = (): never => {
      throw new Error('checking the API key failed');
    };
    let answer: Promise<ApiKeyCheck>;
    try {
      answer = match.checkApiKey();
    } catch {
      return failed();
    }
    return answer.catch(failed);
  });

  ipcMain.on(IPC.clearApiKey, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    match.clearApiKey();
  });

  ipcMain.on(IPC.videoUnplayable, (event, videoId: unknown, code: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    // Only errors that are the video's fault move the resolver on. Error 153 (no Referer) is
    // ours, and skipping candidates over it would turn every video down.
    if (isVideoId(videoId) && Number.isInteger(code) && isVideoUnplayable(code as number)) {
      match.playerFailed(videoId, code as number);
    }
  });

  // ---- The sync lock: the offset of the video showing, and the output latency ----

  ipcMain.on(
    IPC.nudgeOffset,
    (event, trackUri: unknown, videoId: unknown, deltaSeconds: unknown) => {
      if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
      // A nudge further than any offset can be is a broken call, not a click.
      if (isTrackUri(trackUri) && isVideoId(videoId) && isOffsetSeconds(deltaSeconds)) {
        match.nudgeOffset(trackUri, videoId, deltaSeconds);
      }
    },
  );

  ipcMain.on(IPC.setOffset, (event, trackUri: unknown, videoId: unknown, seconds: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri) && isVideoId(videoId) && isOffsetSeconds(seconds)) {
      match.setOffset(trackUri, videoId, seconds);
    }
  });

  ipcMain.on(IPC.confirmOffset, (event, trackUri: unknown, videoId: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri) && isVideoId(videoId)) match.confirmOffset(trackUri, videoId);
  });

  ipcMain.on(IPC.resetOffset, (event, trackUri: unknown, videoId: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri) && isVideoId(videoId)) match.resetOffset(trackUri, videoId);
  });

  ipcMain.handle(IPC.getSyncSettings, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return sync.current();
  });

  ipcMain.on(IPC.setOutputLatency, (event, seconds: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isOutputLatencySeconds(seconds)) sync.setOutputLatency(seconds);
  });

  // ---- What shows with the song ----

  const isChoice = (value: unknown): value is boolean | null =>
    value === null || typeof value === 'boolean';

  ipcMain.handle(IPC.getShowing, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return showing.current();
  });

  ipcMain.on(IPC.setCover, (event, trackUri: unknown, cover: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri) && isChoice(cover)) showing.setCover(trackUri, cover);
  });

  ipcMain.on(IPC.setLyricsShown, (event, trackUri: unknown, shown: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri) && isChoice(shown)) showing.setLyricsShown(trackUri, shown);
  });

  ipcMain.on(IPC.setLyricsShift, (event, trackUri: unknown, seconds: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isTrackUri(trackUri) && isLyricsShiftSeconds(seconds)) {
      showing.setLyricsShift(trackUri, seconds);
    }
  });

  ipcMain.on(IPC.setCoverAlways, (event, always: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof always === 'boolean') showing.setCoverAlways(always);
  });

  // ---- The view: normal, full screen or mini, and lyrics beside the video ----

  ipcMain.handle(IPC.getView, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return view.current();
  });

  ipcMain.on(IPC.setViewMode, (event, mode: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isViewMode(mode)) view.setMode(mode);
  });

  ipcMain.on(IPC.chooseFullScreenDisplay, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    view.chooseFullScreenDisplay();
  });

  ipcMain.on(IPC.setMiniOnTop, (event, onTop: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof onTop === 'boolean') view.setMiniOnTop(onTop);
  });

  ipcMain.on(IPC.setLyricsBeside, (event, beside: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof beside === 'boolean') view.setLyricsBeside(beside);
  });

  ipcMain.on(IPC.setStripStays, (event, stays: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof stays === 'boolean') view.setStripStays(stays);
  });

  ipcMain.on(IPC.setFullVideo, (event, fullVideo: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isFullVideo(fullVideo)) view.setFullVideo(fullVideo);
  });

  // ---- The settings window and the first-run setup ----

  ipcMain.handle(IPC.getAppSettings, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return settings.current();
  });

  ipcMain.on(IPC.setOpenAtLogin, (event, open: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof open === 'boolean') settings.setOpenAtLogin(open);
  });

  ipcMain.on(IPC.setYouTubeControls, (event, show: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof show === 'boolean') settings.setYouTubeControls(show);
  });

  ipcMain.on(IPC.setDebugPanel, (event, show: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof show === 'boolean') settings.setDebugPanel(show);
  });

  ipcMain.on(IPC.setTheme, (event, value: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    const theme = parseTheme(value);
    if (theme !== null) settings.setTheme(theme);
  });

  ipcMain.on(IPC.setHotkey, (event, command: unknown, accelerator: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isHotkeyCommand(command) && (accelerator === null || isAccelerator(accelerator))) {
      settings.setHotkey(command, accelerator);
    }
  });

  ipcMain.on(IPC.resetHotkeys, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    settings.resetHotkeys();
  });

  ipcMain.on(IPC.recordHotkey, (event, recording: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (typeof recording === 'boolean') settings.recordHotkey(recording);
  });

  ipcMain.on(IPC.openSettings, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    openSettings();
  });

  ipcMain.handle(IPC.getSetup, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return setup.current();
  });

  ipcMain.on(IPC.finishSetupStep, (event, value: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    const step = parseSetupStep(value);
    if (step !== null) setup.next(step);
  });

  ipcMain.handle(IPC.getDemo, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return demo.current();
  });

  ipcMain.on(IPC.startDemo, (event, agreedOn: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    demo.start(parseSetupStep(agreedOn));
  });

  ipcMain.on(IPC.endDemo, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    demo.end();
  });

  ipcMain.on(IPC.nextDemoSong, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    demo.next();
  });

  ipcMain.on(IPC.openHelp, (event, value: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    const topic = HELP_TOPICS.find((known) => known === value);
    if (topic !== undefined) openHelp(topic);
  });

  // ---- The library: every stored song, playing or not ----

  /**
   * An action of the library's. Electron logs what a handler throws, and an error from the store
   * or the owner could name a song, so whatever is thrown is replaced by words that cannot.
   */
  const answered = (act: () => LibraryAnswer): LibraryAnswer => {
    try {
      return act();
    } catch {
      throw new Error('the library failed');
    }
  };

  ipcMain.handle(IPC.getLibrary, (event): LibraryList => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    try {
      return library.list();
    } catch {
      throw new Error('reading the library failed');
    }
  });

  ipcMain.handle(IPC.getLibrarySong, (event, trackUri: unknown): LibraryAnswer => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    if (!isTrackUri(trackUri)) throw new Error('invalid library request');
    return answered(() => library.song(trackUri));
  });

  ipcMain.handle(
    IPC.libraryPin,
    (event, trackUri: unknown, input: unknown): Promise<LibraryAnswer> => {
      if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
      const request = checkLibraryPin(trackUri, input);
      if (request === null) throw new Error('invalid library request');
      if (!request.ok) return Promise.resolve(request.refusal);
      return library.pin(request.trackUri, request.input).catch(() => {
        throw new Error('the library failed');
      });
    },
  );

  ipcMain.handle(IPC.libraryUnpin, (event, trackUri: unknown): LibraryAnswer => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    if (!isTrackUri(trackUri)) throw new Error('invalid library request');
    return answered(() => library.unpin(trackUri));
  });

  ipcMain.handle(
    IPC.libraryTurnDown,
    (event, trackUri: unknown, videoId: unknown, turnedDown: unknown): LibraryAnswer => {
      if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
      if (!isTrackUri(trackUri) || !isVideoId(videoId) || typeof turnedDown !== 'boolean') {
        throw new Error('invalid library request');
      }
      return answered(() => library.setTurnedDown(trackUri, videoId, turnedDown));
    },
  );

  ipcMain.handle(
    IPC.libraryOffset,
    (event, trackUri: unknown, videoId: unknown, seconds: unknown): LibraryAnswer => {
      if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
      if (
        !isTrackUri(trackUri) ||
        !isVideoId(videoId) ||
        !(seconds === null || isOffsetSeconds(seconds))
      ) {
        throw new Error('invalid library request');
      }
      return answered(() => library.setOffset(trackUri, videoId, seconds));
    },
  );

  ipcMain.handle(IPC.libraryCover, (event, trackUri: unknown, cover: unknown): LibraryAnswer => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    if (!isTrackUri(trackUri) || !isChoice(cover)) throw new Error('invalid library request');
    return answered(() => library.setCover(trackUri, cover));
  });

  ipcMain.on(IPC.openLibrary, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    openLibrary();
  });

  ipcMain.on(IPC.openOnYouTube, (event, videoId: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    if (isVideoId(videoId)) openOnYouTube(videoId);
  });

  ipcMain.on(IPC.openAbout, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    openAbout();
  });
}

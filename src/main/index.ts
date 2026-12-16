import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, Menu, safeStorage, screen, session } from 'electron';
import { APP_NAME, APP_UI_ORIGIN, appUserAgent, originOf } from '@shared/app-identity';
import { IPC } from '@shared/ipc';
import { INITIAL_LYRICS } from '@shared/lyrics';
import { INITIAL_SNAPSHOT, type TrackInfo } from '@shared/now-playing';
import { registerAppScheme, serveAppProtocol } from './app-protocol';
import { readDevApiKey } from './dev-api-key';
import { registerIpc } from './ipc';
import { createLrclib } from './lyrics/lrclib';
import { createIdleLyrics, createLyricsService, type LyricsService } from './lyrics/service';
import { createSimulatedSong } from './now-playing/simulated';
import { startNowPlaying, type NowPlaying } from './now-playing/start';
import type { MatchController, ResolverService, ResolverTimers } from './resolver/controller';
import {
  createFixedMatchController,
  createFixedResolver,
  createIdleResolver,
  isResolverFixed,
  isResolverOff,
  SMOKE_VIDEO_ID,
} from './resolver/fixed';
import { createResolverService } from './resolver/service';
import { createSources, timerSleep } from './resolver/sources';
import { createHttp } from './resolver/sources/http';
import type { TrackQuery } from './resolver/types';
import { createApiKeyStore } from './store/api-key';
import { denyAllPermissions, hardenApp } from './security/guards';
import { uiCsp } from './security/csp';
import { installYoutubeReferer } from './security/youtube-referer';
import { createSmoke, smokeOutputPath } from './smoke';
import { describeOpening, openAppStore, type AppStore } from './store/app-store';
import { probeStore } from './store/probe';
import { createSyncSettings } from './sync-settings';
import { tracerFromEnvironment } from './trace';
import { createViewController, type ViewController } from './view';
import { createMainWindow, WINDOW_MINIMUM } from './window';
import { watchWindowShown, type WindowShownWatcher } from './window-shown';

app.setName(APP_NAME);
registerAppScheme();

const smokeOut = smokeOutputPath();
const smoke = smokeOut === undefined ? undefined : createSmoke(smokeOut);
// A smoke run must not collide with (or be swallowed by) a copy of the app the user has open.
if (smoke) app.setPath('userData', join(tmpdir(), 'vibes-smoke-userdata'));

/**
 * The window stays above the others and does not take the focus: the smoke check's, and the live
 * check's (`VIBES_ON_TOP=1`, development only), which can judge only a video that can be seen
 * while the Mac is being used for something else (D-053).
 */
const keepOnTop = smoke !== undefined || (!app.isPackaged && process.env.VIBES_ON_TOP === '1');

// JSON lines on stdout for testing from a terminal, with VIBES_TRACE=1 or 2; otherwise nothing.
const tracer = tracerFromEnvironment();

/**
 * What Spotify is playing, or in a smoke run the made-up song that stands in for it; null until
 * the app is ready, and off macOS.
 */
let nowPlaying: NowPlaying | null = null;

/** What vibes remembers between runs (src/main/store/); null until the app is ready. */
let appStore: AppStore | null = null;

/** Which video goes with the song (src/main/resolver/); null until the app is ready. */
let match: MatchController | null = null;

/** The song's lyrics (src/main/lyrics/); null until the app is ready. */
let lyrics: LyricsService | null = null;

/** Normal window, full screen or mini player (src/main/view.ts); null until the app is ready. */
let view: ViewController | null = null;

// In `npm run dev` electron-vite serves the UI from its dev server and tells us where.
const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const devServerOrigin =
  devServerUrl === undefined ? undefined : (originOf(devServerUrl) ?? undefined);
const uiOrigin = devServerOrigin ?? APP_UI_ORIGIN;
const uiUrl = devServerUrl ?? `${APP_UI_ORIGIN}/index.html`;

/** Per window (by web contents id): is it shown and not minimized? The UI plays only if so. */
const shownWatchers = new Map<number, WindowShownWatcher>();

/** Node's own timers, for what takes its timers as an argument (the resolver, the smoke's song). */
const nodeTimers: ResolverTimers = {
  set: (run, delayMs) => setTimeout(run, delayMs),
  clear: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

/**
 * Where a smoke run's made-up song starts: some way in, like a song that was already playing
 * when vibes started, and past the largest output latency (3 s), so that the song is never
 * before the video's first frame.
 */
const SMOKE_SONG_START_SECONDS = 10;

/** Sends a pushed state (a match snapshot, the sync settings) to every open window. */
function sendToAllWindows(channel: string, value: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    const { webContents } = window;
    if (!webContents.isDestroyed()) webContents.send(channel, value);
  }
}

/** What the resolver is told about a track: what Spotify reported, without the artwork. */
function trackQueryOf(track: TrackInfo): TrackQuery {
  const { uri, kind, name, artist, album, albumArtist, durationSeconds } = track;
  return { uri, kind, name, artist, album, albumArtist, durationSeconds };
}

/**
 * The resolver over the real sources. Its requests go out with Node's own `fetch`, not through
 * the browser session: they are the main process's, carry no cookies, and are held to a few
 * hosts by src/main/resolver/sources/http.ts rather than by the pages' CSP.
 */
function startResolver(store: AppStore['store']): ResolverService {
  const { youtube, free } = createSources({
    fetch: globalThis.fetch,
    now: Date.now,
    sleep: timerSleep,
    artists: store,
    userAgent: appUserAgent(app.getVersion()),
  });
  const region = app.getLocaleCountryCode();
  return createResolverService({
    store,
    apiKeys: createApiKeyStore({ userDataDir: app.getPath('userData'), safeStorage }),
    fallbackApiKey: readDevApiKey({
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
      env: process.env,
      loadEnvFile: (path) => {
        process.loadEnvFile(path);
      },
    }),
    youtube,
    free,
    regionCode: region === '' ? null : region,
    now: Date.now,
    timers: nodeTimers,
    onSnapshot: (snapshot) => {
      sendToAllWindows(IPC.match, snapshot);
    },
    trace: (event) => {
      tracer.resolver(event);
    },
  });
}

/**
 * The resolver for a run that reads Spotify, by VIBES_RESOLVER (src/main/resolver/fixed.ts):
 * `off` looks for nothing, `fixed` gives every track the one known video, and anything else is
 * the real resolver. Neither stand-in asks anyone anything about the track.
 */
function chooseResolver(store: AppStore['store']): ResolverService {
  if (isResolverOff(process.env)) return createIdleResolver();
  if (isResolverFixed(process.env)) {
    return createFixedResolver(SMOKE_VIDEO_ID, (snapshot) => {
      sendToAllWindows(IPC.match, snapshot);
    });
  }
  return startResolver(store);
}

/**
 * The lyrics for a run that reads Spotify. With VIBES_RESOLVER set to a stand-in, no outside
 * service is asked anything about the track, LRCLIB included.
 */
function chooseLyrics(store: AppStore['store']): LyricsService {
  if (isResolverOff(process.env) || isResolverFixed(process.env)) return createIdleLyrics();
  const http = createHttp({
    fetch: globalThis.fetch,
    now: Date.now,
    sleep: timerSleep,
    userAgent: appUserAgent(app.getVersion()),
  });
  return createLyricsService({
    store,
    source: createLrclib(http, app.getVersion()),
    now: Date.now,
    timers: nodeTimers,
    onSnapshot: (snapshot) => {
      sendToAllWindows(IPC.lyrics, snapshot);
    },
    trace: (event) => {
      tracer.resolver(event);
    },
  });
}

function createView(store: AppStore['store']): ViewController {
  const controller = createViewController({
    store,
    normalMinimum: WINDOW_MINIMUM,
    displays: () => screen.getAllDisplays(),
    displayOf: (bounds) => screen.getDisplayMatching(bounds),
    askForDisplay: (displays, checkedId, chosen) => {
      Menu.buildFromTemplate(
        displays.map((display, index) => ({
          label: display.label === '' ? `Display ${String(index + 1)}` : display.label,
          type: 'checkbox',
          checked: display.id === checkedId,
          click: () => {
            chosen(display);
          },
        })),
      ).popup();
    },
    alwaysOnTop: keepOnTop,
    onChange: (state) => {
      sendToAllWindows(IPC.view, state);
    },
  });
  for (const event of ['display-added', 'display-removed'] as const) {
    screen.on(event as 'display-added', () => {
      controller.displaysChanged();
    });
  }
  return controller;
}

function openMainWindow(): BrowserWindow {
  const window = createMainWindow({
    preload: join(__dirname, '../preload/index.js'),
    url: uiUrl,
    inactive: keepOnTop,
  });

  const { webContents } = window;
  const contentsId = webContents.id;
  const watcher = watchWindowShown(window, (shown) => {
    tracer.window(shown);
    if (!webContents.isDestroyed()) webContents.send(IPC.windowShown, shown);
  });
  shownWatchers.set(contentsId, watcher);
  window.once('closed', () => {
    shownWatchers.delete(contentsId);
  });

  if (keepOnTop) window.setAlwaysOnTop(true, 'floating');
  view?.attach(window);
  // Here and not in the page: the keyboard may be in the player's frame.
  webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'Escape') return;
    if (view?.current().mode !== 'full') return;
    event.preventDefault();
    view.setMode('normal');
  });

  smoke?.attach(window);
  return window;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  hardenApp(app, uiOrigin);

  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });

  void app.whenReady().then(() => {
    tracer.app('ready', { packaged: app.isPackaged, pid: process.pid });
    const defaultSession = session.defaultSession;
    denyAllPermissions(defaultSession);
    installYoutubeReferer(defaultSession);
    serveAppProtocol(defaultSession, {
      rendererRoot: join(__dirname, '../renderer'),
      playerHostScript: join(__dirname, '../preload/player-host.js'),
      uiOrigin,
    });

    if (devServerOrigin !== undefined) {
      // The dev server knows nothing about our policy, so attach it to the page it serves.
      // (Built apps get the same header from the vibes:// handler.)
      const policy = uiCsp({ devServerOrigin });
      defaultSession.webRequest.onHeadersReceived(
        { urls: [`${devServerOrigin}/*`] },
        (details, callback) => {
          if (details.resourceType !== 'mainFrame') {
            callback({});
            return;
          }
          callback({
            responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [policy] },
          });
        },
      );
    }

    // If the file cannot be used, this session runs on a memory store and the file is left
    // as it was (src/main/store/app-store.ts).
    appStore = openAppStore(app.getPath('userData'));
    const storeNote = describeOpening(appStore);
    if (storeNote !== null) console.warn(storeNote);
    smoke?.onStore(probeStore(appStore, `${String(process.pid)}-${String(Date.now())}`));

    // The output latency, kept in the store's settings, in a smoke run too.
    const sync = createSyncSettings({
      store: appStore.store,
      onChange: (settings) => {
        sendToAllWindows(IPC.syncSettings, settings);
      },
    });
    // The smoke check allows for the latency when it works out where the video should be.
    smoke?.onSyncSettings(sync);

    // The smoke check is about the player, not Spotify, and it runs an ad-hoc signed build that
    // macOS would ask the "control Spotify" question for after every rebuild (D-013). So a
    // smoke run reads nothing from Spotify: it plays a made-up song (now-playing/simulated.ts),
    // which the check can play, pause and seek. It asks no outside service for a video either,
    // and shows one known video with the song. Otherwise Spotify is read, and VIBES_RESOLVER
    // says what finds the video: with `off` (the live check) nothing is looked for, with `fixed`
    // every track gets the known video, and without either the real resolver looks.
    if (smoke === undefined) {
      const resolver = chooseResolver(appStore.store);
      const words = chooseLyrics(appStore.store);
      match = resolver;
      lyrics = words;
      nowPlaying = startNowPlaying(tracer, {
        onTrack: (track) => {
          const query = track === null ? null : trackQueryOf(track);
          resolver.setTrack(query);
          words.setTrack(query);
        },
      });
    } else {
      const fixed = createFixedMatchController(SMOKE_VIDEO_ID, (snapshot) => {
        sendToAllWindows(IPC.match, snapshot);
      });
      smoke.onMatch(fixed);
      match = fixed;
      const song = createSimulatedSong({
        startPosition: SMOKE_SONG_START_SECONDS,
        now: Date.now,
        timers: nodeTimers,
        onSnapshot: (snapshot) => {
          tracer.push(snapshot);
          sendToAllWindows(IPC.nowPlaying, snapshot);
        },
        onClockEvent: (event) => {
          tracer.clock(event);
        },
        onSample: (sample) => {
          tracer.sample(sample);
        },
      });
      smoke.onSong(song);
      nowPlaying = song;
    }

    const viewOwner = createView(appStore.store);
    view = viewOwner;
    smoke?.onView(viewOwner);

    registerIpc({
      uiOrigin,
      onPlayerReport: (report) => {
        if (report.kind === 'sync') tracer.sync(report.report);
        else tracer.player(report);
        smoke?.onPlayerReport(report);
      },
      isWindowShown: (webContentsId) => shownWatchers.get(webContentsId)?.current() ?? false,
      getNowPlaying: () => nowPlaying?.current() ?? INITIAL_SNAPSHOT,
      getLyrics: () => lyrics?.current() ?? INITIAL_LYRICS,
      match,
      sync,
      view: viewOwner,
    });
    openMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) openMainWindow();
    });
  });

  // The helper also exits by itself when this process goes away (it watches its parent and
  // its stdin), but a clean quit stops it here rather than leaving that to chance.
  app.on('will-quit', () => {
    tracer.app('quit', { packaged: app.isPackaged, pid: process.pid });
    nowPlaying?.stop();
    nowPlaying = null;
    match?.stop();
    match = null;
    lyrics?.stop();
    lyrics = null;
    appStore?.store.close();
    appStore = null;
  });

  // macOS convention: closing the window does not quit the app.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  app,
  BrowserWindow,
  globalShortcut,
  Menu,
  safeStorage,
  screen,
  session,
  shell,
  type Tray,
} from 'electron';
import { APP_NAME, APP_UI_ORIGIN, appUserAgent, originOf } from '@shared/app-identity';
import type { SetupStep } from '@shared/app-settings';
import { DEMO_OFF, type DemoState } from '@shared/demo';
import { IPC, type HelpTopic } from '@shared/ipc';
import { INITIAL_LYRICS } from '@shared/lyrics';
import type { MatchSnapshot } from '@shared/match';
import { INITIAL_SNAPSHOT, type TrackInfo } from '@shared/now-playing';
import { createAboutWindow } from './about-window';
import { DEMO_MENU_ID, installAppMenu } from './app-menu';
import { registerAppScheme, serveAppProtocol } from './app-protocol';
import { createAppSettings, type LoginItem } from './app-settings';
import { createCommands } from './commands';
import { createDemoMode, type DemoMode } from './demo/demo-mode';
import { createMatchRouter } from './demo/match-router';
import { keepDemoSongsInMemory, type ShowingAndLyricsStore } from './demo/memory-store';
import { DEMO_TRACKS, demoVideoFor, isDemoUri } from './demo/songs';
import { readDevApiKey } from './dev-api-key';
import { HELP_URLS, youtubeWatchUrl } from './help';
import { createHotkeys, type HotkeysOwner } from './hotkeys';
import { registerIpc } from './ipc';
import { createLibrary, type LibraryOwner } from './library/library';
import { createLibraryWindow } from './library-window';
import { createLrclib } from './lyrics/lrclib';
import { createIdleLyrics, createLyricsService, type LyricsService } from './lyrics/service';
import { createMainWindowKeeper, type MainWindowKeeper } from './main-window';
import { createMenuBar } from './menu-bar';
import { createSimulatedSong } from './now-playing/simulated';
import { startNowPlaying, type NowPlaying } from './now-playing/start';
import type { MatchController, ResolverService, ResolverTimers } from './resolver/controller';
import {
  createFixedMatchController,
  createFixedResolver,
  createIdleResolver,
  FIXED_GUESS,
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
import { createSettingsWindow } from './settings-window';
import { createSetup, setupModeFrom } from './setup';
import { createShowing } from './showing';
import { createSmoke, smokeOutputPath } from './smoke';
import { describeOpening, openAppStore, type AppStore } from './store/app-store';
import { probeStore } from './store/probe';
import { createSyncSettings } from './sync-settings';
import { tracerFromEnvironment } from './trace';
import { createTrackGate } from './track-gate';
import { createViewController, type ViewController } from './view';
import { createMainWindow, WINDOW_BUTTONS, windowMinimum } from './window';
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

/**
 * Demo mode (src/main/demo/, D-070): the demo's songs, or Spotify's. Null until the app is ready,
 * and in a smoke run, which has a song of its own.
 */
let demo: DemoMode | null = null;

/** Every stored song, for the library window (src/main/library/); null until the app is ready. */
let library: LibraryOwner | null = null;

/** Normal window, full screen or mini player (src/main/view.ts); null until the app is ready. */
let view: ViewController | null = null;

/** The window with the player, shown or hidden (src/main/main-window.ts); null until ready. */
let mainWindow: MainWindowKeeper | null = null;

/** The global hotkeys (src/main/hotkeys.ts); null until the app is ready, and in a smoke run. */
let hotkeys: HotkeysOwner | null = null;

/** The menu bar's icon. Held here, because one that is garbage collected disappears. */
let menuBar: Tray | null = null;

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

/** The Help menu's "Demo" is checked while the demo runs, and only then. */
function showDemoInMenu(): void {
  const item = Menu.getApplicationMenu()?.getMenuItemById(DEMO_MENU_ID);
  if (item) item.checked = demo?.running() ?? false;
}

/** Sends a pushed state (a match snapshot, the sync settings) to every open window. */
function sendToAllWindows(channel: string, value: unknown): void {
  for (const window of BrowserWindow.getAllWindows()) {
    const { webContents } = window;
    if (!webContents.isDestroyed()) webContents.send(channel, value);
  }
}

/** A new match snapshot: for the windows, and for the library, whose song it may have changed. */
function sendMatch(snapshot: MatchSnapshot): void {
  sendToAllWindows(IPC.match, snapshot);
  library?.matchChanged(snapshot);
}

/**
 * Open at login. In development the login item would be Electron itself, so there is none.
 */
const loginItem: LoginItem = {
  get: () => (app.isPackaged ? app.getLoginItemSettings().openAtLogin : null),
  set: (openAtLogin) => {
    app.setLoginItemSettings({ openAtLogin });
  },
};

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
function startResolver(
  store: AppStore['store'],
  onSnapshot: (snapshot: MatchSnapshot) => void,
): ResolverService {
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
    onSnapshot,
    trace: (event) => {
      tracer.resolver(event);
    },
    // Not before the terms are accepted: `startSpotify` below starts it (D-068).
    waitToStart: true,
  });
}

/**
 * The resolver for a run that reads Spotify, by VIBES_RESOLVER (src/main/resolver/fixed.ts):
 * `off` looks for nothing, `fixed` gives every track the one known video, and anything else is
 * the real resolver. Neither stand-in asks anyone anything about the track.
 */
function chooseResolver(
  store: AppStore['store'],
  onSnapshot: (snapshot: MatchSnapshot) => void,
): ResolverService {
  if (isResolverOff(process.env)) return createIdleResolver();
  if (isResolverFixed(process.env)) {
    return createFixedResolver(() => ({ videoId: SMOKE_VIDEO_ID, start: FIXED_GUESS }), onSnapshot);
  }
  return startResolver(store, onSnapshot);
}

/**
 * The lyrics for a run that reads Spotify. With VIBES_RESOLVER set to a stand-in, no outside
 * service is asked anything about the track, LRCLIB included.
 */
function chooseLyrics(store: ShowingAndLyricsStore): LyricsService {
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
    normalMinimum: windowMinimum(false),
    buttons: WINDOW_BUTTONS,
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

/** `onShown` is called whenever macOS says the window can be seen again. */
function openMainWindow(onShown: () => void): BrowserWindow {
  const window = createMainWindow({
    preload: join(__dirname, '../preload/index.js'),
    url: uiUrl,
    inactive: keepOnTop,
  });

  const { webContents } = window;
  const contentsId = webContents.id;
  const watcher = watchWindowShown(window, (shown) => {
    tracer.window(shown);
    if (shown) onShown();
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
    mainWindow?.show();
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
    /** Starts following the song. Null for the smoke check's, which is already playing. */
    let startSpotify: (() => void) | null = null;
    /** Finds a video for a song. The smoke check's stand-in has its one whatever the song is. */
    let findVideo: ResolverService['setTrack'] = () => undefined;
    /** Looks a song up only if the window can show a video for it (src/main/track-gate.ts). */
    const gate = createTrackGate<TrackQuery>({
      away: () => mainWindow?.away() ?? false,
      cover: () => showing.cover(),
      findVideo: (track) => {
        findVideo(track);
      },
      findLyrics: (track) => {
        lyrics?.setTrack(track);
      },
    });
    // A demo song's choices and lyrics stay in memory: written, it would be in the Library.
    const shownStore = keepDemoSongsInMemory(appStore.store, isDemoUri);
    const showing = createShowing({
      store: shownStore,
      now: Date.now,
      onChange: (state) => {
        sendToAllWindows(IPC.showing, state);
        library?.showingChanged(state);
      },
      onChoice: () => {
        gate.onShowing();
      },
    });
    /** The song changed, Spotify's or the demo's: what shows with it, then its video and lyrics. */
    const onTrack = (track: TrackInfo | null): void => {
      const query = track === null ? null : trackQueryOf(track);
      // First, so that the window never has the song's video without knowing it wants none.
      showing.setTrack(query);
      gate.onTrack(query);
    };
    let matchOwner: MatchController;
    if (smoke === undefined) {
      // The real resolver never hears of a demo song; the router gives those to the demo's own.
      const router = createMatchRouter({ isDemo: isDemoUri, onSnapshot: sendMatch });
      const resolver = chooseResolver(appStore.store, (snapshot) => {
        router.fromReal(snapshot);
      });
      router.setReal(resolver);
      findVideo = (track) => {
        router.setTrack(track);
      };
      matchOwner = router;
      lyrics = chooseLyrics(shownStore);
      const mode = createDemoMode({
        startSpotify: () => startNowPlaying(tracer, { onTrack }),
        startDemo: () => {
          const videos = createFixedResolver(demoVideoFor, (snapshot) => {
            router.fromDemo(snapshot);
          });
          // Before the songs start: the first is announced at once.
          router.setDemo(videos);
          const songs = createSimulatedSong({
            tracks: DEMO_TRACKS,
            startPosition: 0,
            now: Date.now,
            timers: nodeTimers,
            onSnapshot: (snapshot) => {
              tracer.push(snapshot);
              sendToAllWindows(IPC.nowPlaying, snapshot);
            },
            onClockEvent: (event) => {
              tracer.clock(event);
              if (event.type === 'track') onTrack(event.track);
            },
            onSample: (sample) => {
              tracer.sample(sample);
            },
          });
          return {
            current: () => songs.current(),
            next: () => {
              songs.next();
            },
            stop: () => {
              songs.stop();
              router.setDemo(null);
              videos.stop();
            },
          };
        },
        onNoTrack: () => {
          onTrack(null);
        },
        onSnapshot: (snapshot) => {
          sendToAllWindows(IPC.nowPlaying, snapshot);
        },
        onChange: (running) => {
          sendToAllWindows(IPC.demo, { running } satisfies DemoState);
          showDemoInMenu();
        },
      });
      demo = mode;
      nowPlaying = mode;
      // `VIBES_DEMO=1`: the demo from the start, once the terms are accepted (for recordings).
      let demoAtStart = process.env.VIBES_DEMO === '1';
      startSpotify = () => {
        resolver.startBackground();
        if (demoAtStart) mode.start();
        demoAtStart = false;
        mode.allowSpotify();
      };
    } else {
      const fixed = createFixedMatchController(SMOKE_VIDEO_ID, sendMatch);
      smoke.onMatch(fixed);
      matchOwner = fixed;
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
      const { playback } = song.current();
      if (playback.status === 'track') showing.setTrack(trackQueryOf(playback.track));
    }

    match = matchOwner;

    const { store } = appStore;
    // After the match and what shows have their owners: it reads both, and hears their news.
    const libraryOwner = createLibrary({
      store,
      match: matchOwner,
      showing,
      now: Date.now,
      onChange: (change) => {
        sendToAllWindows(IPC.libraryChange, change);
      },
    });
    library = libraryOwner;
    const viewOwner = createView(store);
    view = viewOwner;
    smoke?.onView(viewOwner);

    const keeper = createMainWindowKeeper({
      open: () =>
        openMainWindow(() => {
          gate.onBack();
        }),
      view: viewOwner,
      activate: () => {
        app.show();
        app.focus({ steal: true });
      },
      onHidden: () => {
        // Nothing of vibes left to look at: the app that was in front before gets the keyboard.
        if (!BrowserWindow.getAllWindows().some((window) => window.isVisible())) app.hide();
      },
    });
    mainWindow = keeper;
    // The smoke check opens and closes windows as it likes.
    if (smoke !== undefined) keeper.letClose();

    const setup = createSetup({
      store,
      mode: setupModeFrom(process.env, smoke !== undefined),
      startSpotify: () => startSpotify?.(),
      onChange: (step) => {
        sendToAllWindows(IPC.setup, step);
      },
    });

    /** What the UI and the Help menu may do with demo mode (D-070). */
    const demoControl = {
      current: (): DemoState => (demo === null ? DEMO_OFF : { running: demo.running() }),
      /** `agreedOn`: the setup step whose "Agree and watch a demo" was pressed. */
      start(agreedOn: SetupStep | null): void {
        if (agreedOn !== null) setup.agreeForDemo(agreedOn);
        // The demo asks YouTube and LRCLIB about its songs: not before the terms (D-068).
        if (setup.accepted()) demo?.start();
      },
      end(): void {
        // The setup first: it may allow Spotify, which the demo's end then starts.
        setup.demoEnded();
        demo?.end();
      },
      next(): void {
        demo?.next();
      },
    };
    /** The window shows the app, not the setup: it is done, or the demo plays. */
    const ready = (): boolean => setup.current() === 'done' || (demo?.running() ?? false);

    const commands = createCommands({
      window: keeper,
      view: viewOwner,
      match: matchOwner,
      showing,
      ready,
    });
    const hotkeysOwner = createHotkeys({
      store,
      // A smoke run takes no shortcuts from a copy of the app that is in use.
      shortcuts:
        smoke === undefined
          ? globalShortcut
          : { register: () => false, unregister: () => undefined },
      run: commands.run,
    });
    hotkeys = hotkeysOwner;
    const settings = createAppSettings({
      login: loginItem,
      hotkeys: hotkeysOwner,
      store,
      onChange: (next) => {
        viewOwner.setNormalMinimum(windowMinimum(next.debugPanel));
        sendToAllWindows(IPC.appSettings, next);
      },
    });
    viewOwner.setNormalMinimum(windowMinimum(settings.current().debugPanel));
    const settingsWindow = createSettingsWindow({
      preload: join(__dirname, '../preload/index.js'),
      url: uiUrl,
      onClosed: () => {
        // It may have been closed while recording a shortcut.
        hotkeysOwner.pause(false);
      },
    });

    const libraryWindow = createLibraryWindow({
      preload: join(__dirname, '../preload/index.js'),
      url: uiUrl,
    });
    const aboutWindow = createAboutWindow({
      preload: join(__dirname, '../preload/index.js'),
      url: uiUrl,
    });
    const openHelp = (topic: HelpTopic): void => {
      void shell.openExternal(HELP_URLS[topic]);
    };
    // Both can reach outside services (the key's check, a pinned link): not before the terms
    // are accepted (D-068). The About window holds the terms, so it always opens.
    const openSettings = (): void => {
      if (setup.accepted()) settingsWindow.open();
    };
    const openLibrary = (): void => {
      if (setup.accepted()) libraryWindow.open();
    };

    installAppMenu({
      development: !app.isPackaged,
      run: commands.run,
      show: keeper.show,
      openSettings,
      openLibrary,
      openAbout: aboutWindow.open,
      openHelp,
      toggleDemo: () => {
        if (demo?.running() === true) demoControl.end();
        else demoControl.start(null);
        // A click checks it at once, whether the demo started or not.
        showDemoInMenu();
      },
    });
    if (smoke === undefined) {
      menuBar = createMenuBar({
        state: () => ({
          nowPlaying: nowPlaying?.current() ?? INITIAL_SNAPSHOT,
          match: matchOwner.current(),
          mode: viewOwner.current().mode,
          away: keeper.away(),
          held: gate.holding(),
          hasVideo: commands.hasVideo(),
          hasSong: commands.hasSong(),
          cover: showing.cover(),
          ready: ready(),
          hotkeys: hotkeysOwner.current(),
        }),
        run: commands.run,
        show: keeper.show,
        hide: keeper.hide,
        openSettings,
        openLibrary,
        quit: () => {
          app.quit();
        },
      });
    }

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
      match: matchOwner,
      sync,
      showing,
      view: viewOwner,
      settings,
      openSettings,
      setup,
      demo: demoControl,
      openHelp,
      library: libraryOwner,
      openLibrary,
      openOnYouTube: (videoId) => {
        const url = youtubeWatchUrl(videoId);
        if (url !== null) void shell.openExternal(url);
      },
      openAbout: aboutWindow.open,
    });
    // Opened by macOS at login, vibes waits in the menu bar; opened by hand, it shows itself.
    if (!app.isPackaged || !app.getLoginItemSettings().wasOpenedAtLogin) keeper.show();

    // A click on the Dock icon.
    app.on('activate', () => {
      if (keeper.away()) keeper.show();
    });
  });

  // Until here closing the window only hid it.
  app.on('before-quit', () => {
    mainWindow?.letClose();
  });

  // The helper also exits by itself when this process goes away (it watches its parent and
  // its stdin), but a clean quit stops it here rather than leaving that to chance.
  app.on('will-quit', () => {
    tracer.app('quit', { packaged: app.isPackaged, pid: process.pid });
    hotkeys?.stop();
    menuBar?.destroy();
    nowPlaying?.stop();
    nowPlaying = null;
    demo = null;
    match?.stop();
    match = null;
    lyrics?.stop();
    lyrics = null;
    library = null;
    appStore?.store.close();
    appStore = null;
  });

  // vibes stays in the menu bar when its windows are gone.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

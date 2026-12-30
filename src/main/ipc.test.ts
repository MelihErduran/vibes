import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_OFF } from '@shared/demo';
import { IPC, MAX_UI_TEXT_LENGTH } from '@shared/ipc';
import {
  INITIAL_MATCH_SNAPSHOT,
  MAX_TRACK_URI_LENGTH,
  type MatchSnapshot,
  type PinResult,
} from '@shared/match';
import { INITIAL_LYRICS } from '@shared/lyrics';
import { INITIAL_SHOWING, MAX_LYRICS_SHIFT_SECONDS } from '@shared/showing';
import { DEFAULT_THEME } from '@shared/theme';
import { INITIAL_VIEW } from '@shared/view';
import { INITIAL_SNAPSHOT, type NowPlayingSnapshot } from '@shared/now-playing';
import {
  DEFAULT_SYNC_SETTINGS,
  MAX_OFFSET_SECONDS,
  MAX_OUTPUT_LATENCY_SECONDS,
  type SyncSettings,
} from '@shared/sync';
import type { LibraryAnswer } from '@shared/library';
import type { LibraryOwner } from './library/library';
import type { MatchController } from './resolver/controller';
import type { ShowingOwner } from './showing';
import type { SyncSettingsOwner } from './sync-settings';
import type { ViewController } from './view';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

/** What registerIpc hands to ipcMain, by channel, so the tests can call it like Electron would. */
const handlers = vi.hoisted(() => new Map<string, Handler>());

vi.mock('electron', () => ({
  app: {},
  ipcMain: {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
    on: (channel: string, listener: Handler) => handlers.set(channel, listener),
  },
}));

const { checkApiKey, checkPinRequest, isTrustedSender, parsePlayerReport, registerIpc } =
  await import('./ipc');

// Made-up track, videos and key: none of these is real.
const TRACK = 'spotify:track:0TestTrack000000000000a';
const LOCAL = 'spotify:local:Test+Artist:Test+Album:Test+Song:215';
const VIDEO = 'AAAAAAAAAA1';
const KEY = 'AIzaTestKeyThatIsNotReal_0000000000000';

/** Track URIs no handler may pass on. */
const BAD_TRACK_URIS: unknown[] = [
  undefined,
  null,
  42,
  ['spotify:track:x'],
  { uri: TRACK },
  '',
  'spotify:episode:0TestEpisode00000000000',
  'spotify:ad:x',
  'spotify:track:',
  `spotify:track:abc\n`,
  `spotify:local:${'x'.repeat(MAX_TRACK_URI_LENGTH)}`,
];

/** Video ids no handler may pass on. */
const BAD_VIDEO_IDS: unknown[] = [
  undefined,
  null,
  7,
  '',
  'short',
  `${VIDEO}x`,
  `https://youtu.be/${VIDEO}`,
];

/** Numbers no offset handler may pass on, as an offset or as a nudge. */
const BAD_OFFSETS: unknown[] = [
  undefined,
  null,
  '1',
  Number.NaN,
  Number.POSITIVE_INFINITY,
  MAX_OFFSET_SECONDS + 0.001,
  -MAX_OFFSET_SECONDS - 0.001,
  [1],
  { seconds: 1 },
];

describe('isTrustedSender', () => {
  const top = (url: string) => ({ url, parent: null });

  it('accepts the top-level UI frame', () => {
    expect(isTrustedSender(top('vibes://app/index.html'), 'vibes://app')).toBe(true);
    expect(isTrustedSender(top('http://localhost:5173/'), 'http://localhost:5173')).toBe(true);
  });

  it('rejects other origins', () => {
    expect(isTrustedSender(top('vibes://player/'), 'vibes://app')).toBe(false);
    expect(isTrustedSender(top('https://www.youtube.com/embed/x'), 'vibes://app')).toBe(false);
    expect(isTrustedSender(top('http://localhost:5173/'), 'vibes://app')).toBe(false);
  });

  it('rejects subframes even when they share the UI origin', () => {
    const parent = top('vibes://app/index.html');
    const child = { url: 'vibes://app/other.html', parent };
    expect(isTrustedSender(child as never, 'vibes://app')).toBe(false);
  });

  it('rejects a frame that is already gone', () => {
    expect(isTrustedSender(null, 'vibes://app')).toBe(false);
  });
});

describe('parsePlayerReport', () => {
  const status = {
    seq: 1,
    state: 'playing',
    videoTime: 3.2,
    duration: 200,
    muted: true,
    sampledAt: 1,
  };

  it('accepts well-formed reports', () => {
    expect(parsePlayerReport({ kind: 'status', status })).toEqual({ kind: 'status', status });
    expect(parsePlayerReport({ kind: 'error', code: 153, message: 'missing Referer' })).toEqual({
      kind: 'error',
      code: 153,
      message: 'missing Referer',
    });
  });

  it('rejects malformed reports', () => {
    const bad: unknown[] = [
      null,
      'status',
      {},
      { kind: 'status' },
      { kind: 'status', status: { ...status, state: 'exploding' } },
      { kind: 'status', status: { ...status, videoTime: '3' } },
      { kind: 'status', status: { ...status, muted: 1 } },
      { kind: 'error', code: '153', message: 'x' },
      { kind: 'error', code: 153 },
      { kind: 'shutdown' },
    ];
    for (const value of bad) expect(parsePlayerReport(value)).toBeNull();
  });

  it("accepts the sync lock's reports, checked by their own parser", () => {
    const report = {
      at: 1,
      phase: 'locked',
      driftMs: 8,
      offsetMs: 0,
      latencyMs: 150,
      command: { seq: 4, type: 'seek', reason: 'drift', seconds: 61.07 },
    };
    expect(parsePlayerReport({ kind: 'sync', report })).toEqual({ kind: 'sync', report });
    expect(parsePlayerReport({ kind: 'sync', report: { ...report, videoId: VIDEO } })).toEqual({
      kind: 'sync',
      report,
    });
    for (const bad of [undefined, null, { ...report, phase: 'adrift' }, { ...report, at: '1' }]) {
      expect(parsePlayerReport({ kind: 'sync', report: bad })).toBeNull();
    }
  });

  it('caps the length of error messages', () => {
    const report = parsePlayerReport({ kind: 'error', code: 5, message: 'x'.repeat(5000) });
    expect(report?.kind === 'error' && report.message.length).toBe(200);
  });
});

describe('checkPinRequest', () => {
  it('passes on a track URI and text exactly as given', () => {
    const input = `  https://www.youtube.com/watch?v=${VIDEO}&t=3  `;
    expect(checkPinRequest(TRACK, input)).toEqual({ ok: true, trackUri: TRACK, input });
    expect(checkPinRequest(LOCAL, VIDEO)).toEqual({ ok: true, trackUri: LOCAL, input: VIDEO });
    const longest = 'x'.repeat(MAX_UI_TEXT_LENGTH);
    expect(checkPinRequest(TRACK, longest)).toEqual({ ok: true, trackUri: TRACK, input: longest });
  });

  it('refuses blank or over-long text as not a video, rather than cutting it', () => {
    const notAVideo = { ok: false, refusal: { ok: false, reason: 'not-a-video' } };
    expect(checkPinRequest(TRACK, '')).toEqual(notAVideo);
    expect(checkPinRequest(TRACK, ' \n\t ')).toEqual(notAVideo);
    expect(checkPinRequest(TRACK, 'x'.repeat(MAX_UI_TEXT_LENGTH + 1))).toEqual(notAVideo);
  });

  it('treats anything but a track URI and a string as a broken call', () => {
    for (const uri of BAD_TRACK_URIS) expect(checkPinRequest(uri, VIDEO)).toBeNull();
    for (const input of [undefined, null, 5, [VIDEO], { input: VIDEO }]) {
      expect(checkPinRequest(TRACK, input)).toBeNull();
    }
  });
});

describe('checkApiKey', () => {
  it('passes the key on exactly as given', () => {
    expect(checkApiKey(KEY)).toEqual({ ok: true, key: KEY });
    expect(checkApiKey(` ${KEY}\n`)).toEqual({ ok: true, key: ` ${KEY}\n` });
  });

  it('refuses a blank key as empty', () => {
    for (const blank of ['', '   ', '\n']) {
      expect(checkApiKey(blank)).toEqual({ ok: false, refusal: { ok: false, reason: 'empty' } });
    }
  });

  it('treats anything but a string of plausible length as a broken call', () => {
    for (const key of [undefined, null, 1, [KEY], { key: KEY }])
      expect(checkApiKey(key)).toBeNull();
    expect(checkApiKey('x'.repeat(MAX_UI_TEXT_LENGTH + 1))).toBeNull();
  });
});

describe('registerIpc', () => {
  const uiOrigin = 'vibes://app';
  const fromUi = {
    senderFrame: { url: 'vibes://app/index.html', parent: null },
    sender: { id: 7 },
  };
  const fromPlayerHost = {
    senderFrame: { url: 'vibes://player/', parent: fromUi.senderFrame },
    sender: { id: 7 },
  };
  const fromElsewhere = {
    senderFrame: { url: 'https://www.youtube.com/', parent: null },
    sender: { id: 7 },
  };

  let current: NowPlayingSnapshot = INITIAL_SNAPSHOT;
  let currentMatch: MatchSnapshot = INITIAL_MATCH_SNAPSHOT;
  let currentSync: SyncSettings = DEFAULT_SYNC_SETTINGS;
  const onPlayerReport = vi.fn();
  const match = {
    current: vi.fn(() => currentMatch),
    wrongVideo: vi.fn(),
    pinVideo: vi.fn<MatchController['pinVideo']>(() => Promise.resolve({ ok: true })),
    unpinVideo: vi.fn(),
    retry: vi.fn(),
    setApiKey: vi.fn<MatchController['setApiKey']>(() =>
      Promise.resolve({ ok: true, check: 'works' }),
    ),
    checkApiKey: vi.fn<MatchController['checkApiKey']>(() => Promise.resolve('works')),
    clearApiKey: vi.fn(),
    playerFailed: vi.fn(),
    nudgeOffset: vi.fn(),
    setOffset: vi.fn(),
    confirmOffset: vi.fn(),
    resetOffset: vi.fn(),
    // The library's, in the main process: no channel reaches these two.
    checkVideo: vi.fn<MatchController['checkVideo']>(() =>
      Promise.resolve({ status: 'ok', facts: null }),
    ),
    storeChanged: vi.fn(),
    stop: vi.fn(),
  } satisfies MatchController;
  const sync = {
    current: vi.fn(() => currentSync),
    setOutputLatency: vi.fn(() => true),
  } satisfies SyncSettingsOwner;
  const view = {
    current: vi.fn(() => INITIAL_VIEW),
    attach: vi.fn(),
    setMode: vi.fn(),
    leaveFullThen: vi.fn(),
    chooseFullScreenDisplay: vi.fn(),
    setMiniOnTop: vi.fn(),
    setLyricsBeside: vi.fn(),
    setStripStays: vi.fn(),
    setFullVideo: vi.fn(),
    setNormalMinimum: vi.fn(),
    displaysChanged: vi.fn(),
  } satisfies ViewController;
  const showing = {
    setTrack: vi.fn(),
    current: vi.fn(() => INITIAL_SHOWING),
    cover: vi.fn(() => false),
    setCover: vi.fn(),
    setCoverFor: vi.fn(),
    setLyricsShown: vi.fn(),
    setLyricsShift: vi.fn(),
    setCoverAlways: vi.fn(),
    toggleCover: vi.fn(),
  } satisfies ShowingOwner;
  const settings = {
    current: vi.fn(),
    setOpenAtLogin: vi.fn(),
    setYouTubeControls: vi.fn(),
    setDebugPanel: vi.fn(),
    setTheme: vi.fn(),
    setHotkey: vi.fn(),
    resetHotkeys: vi.fn(),
    recordHotkey: vi.fn(),
  };
  const setup = {
    current: vi.fn(() => 'done' as const),
    accepted: vi.fn(() => true),
    next: vi.fn(),
    agreeForDemo: vi.fn(() => true),
    demoEnded: vi.fn(),
  };
  const demo = {
    current: vi.fn(() => DEMO_OFF),
    start: vi.fn(),
    end: vi.fn(),
    next: vi.fn(),
  };
  const openSettings = vi.fn();
  const openHelp = vi.fn();
  const SONG: LibraryAnswer = { ok: false, reason: 'unknown-song' };
  const library = {
    list: vi.fn<LibraryOwner['list']>(() => ({ songs: [], more: 0 })),
    song: vi.fn<LibraryOwner['song']>(() => SONG),
    pin: vi.fn<LibraryOwner['pin']>(() => Promise.resolve(SONG)),
    unpin: vi.fn<LibraryOwner['unpin']>(() => SONG),
    setTurnedDown: vi.fn<LibraryOwner['setTurnedDown']>(() => SONG),
    setOffset: vi.fn<LibraryOwner['setOffset']>(() => SONG),
    setCover: vi.fn<LibraryOwner['setCover']>(() => SONG),
  };
  const openLibrary = vi.fn();
  const openOnYouTube = vi.fn();
  const openAbout = vi.fn();
  registerIpc({
    uiOrigin,
    onPlayerReport,
    isWindowShown: (id) => id === 7,
    getNowPlaying: () => current,
    getLyrics: () => INITIAL_LYRICS,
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
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const call = (channel: string, event: unknown, ...args: unknown[]): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`nothing registered on ${channel}`);
    return handler(event, ...args);
  };

  /** Every controller method that the UI can reach. */
  const actions = [
    match.current,
    match.wrongVideo,
    match.pinVideo,
    match.unpinVideo,
    match.retry,
    match.setApiKey,
    match.checkApiKey,
    match.clearApiKey,
    match.playerFailed,
    match.nudgeOffset,
    match.setOffset,
    match.confirmOffset,
    match.resetOffset,
    sync.current,
    sync.setOutputLatency,
    ...Object.values(showing),
    view.current,
    view.setMode,
    view.chooseFullScreenDisplay,
    view.setMiniOnTop,
    view.setLyricsBeside,
    view.setStripStays,
    view.setFullVideo,
    ...Object.values(settings),
    ...Object.values(setup),
    ...Object.values(demo),
    openSettings,
    openHelp,
    ...Object.values(library),
    openLibrary,
    openOnYouTube,
    openAbout,
  ];
  const expectNoAction = (): void => {
    for (const action of actions) expect(action).not.toHaveBeenCalled();
    expect(match.stop).not.toHaveBeenCalled();
  };

  it('passes on the settings and the setup, checked', () => {
    call(IPC.setOpenAtLogin, fromUi, true);
    call(IPC.setHotkey, fromUi, 'mini', 'Control+Alt+M');
    call(IPC.setHotkey, fromUi, 'mini', null);
    call(IPC.recordHotkey, fromUi, true);
    call(IPC.finishSetupStep, fromUi, 'welcome');
    call(IPC.openHelp, fromUi, 'youtube-key');
    expect(settings.setOpenAtLogin).toHaveBeenCalledExactlyOnceWith(true);
    expect(settings.setHotkey.mock.calls).toEqual([
      ['mini', 'Control+Alt+M'],
      ['mini', null],
    ]);
    expect(settings.recordHotkey).toHaveBeenCalledExactlyOnceWith(true);
    expect(setup.next).toHaveBeenCalledExactlyOnceWith('welcome');
    expect(openHelp).toHaveBeenCalledExactlyOnceWith('youtube-key');
  });

  it('passes on demo mode, from the UI only', () => {
    expect(call(IPC.getDemo, fromUi)).toBe(DEMO_OFF);
    call(IPC.startDemo, fromUi, null);
    call(IPC.startDemo, fromUi, 'welcome');
    call(IPC.startDemo, fromUi, 'everything');
    call(IPC.nextDemoSong, fromUi);
    call(IPC.endDemo, fromUi);
    expect(demo.start.mock.calls).toEqual([[null], ['welcome'], [null]]);
    expect(demo.next).toHaveBeenCalledOnce();
    expect(demo.end).toHaveBeenCalledOnce();
    vi.clearAllMocks();

    for (const event of [fromPlayerHost, fromElsewhere]) {
      expect(() => call(IPC.getDemo, event)).toThrow('untrusted sender');
      call(IPC.startDemo, event, 'welcome');
      call(IPC.nextDemoSong, event);
      call(IPC.endDemo, event);
    }
    expectNoAction();
  });

  it('drops settings, setup steps and help topics that are none', () => {
    const bad: [string, ...unknown[]][] = [
      [IPC.setOpenAtLogin, 'yes'],
      [IPC.setHotkey, 'quit', 'Control+Alt+M'],
      [IPC.setHotkey, 'mini', 'Command+C'],
      [IPC.setHotkey, 'mini'],
      [IPC.recordHotkey, 1],
      [IPC.finishSetupStep, 'all'],
      [IPC.openHelp, 'https://example.com/'],
    ];
    for (const [channel, ...args] of bad) call(channel, fromUi, ...args);
    for (const event of [fromPlayerHost, fromElsewhere]) {
      call(IPC.setOpenAtLogin, event, true);
      call(IPC.setHotkey, event, 'mini', null);
      call(IPC.resetHotkeys, event);
      call(IPC.recordHotkey, event, true);
      call(IPC.openSettings, event);
      call(IPC.finishSetupStep, event, 'welcome');
      call(IPC.openHelp, event, 'youtube-key');
    }
    expectNoAction();
  });

  it('answers the now-playing request with the state at the time of asking', () => {
    expect(call(IPC.getNowPlaying, fromUi)).toBe(INITIAL_SNAPSHOT);
    current = {
      playback: { status: 'idle', reason: 'episode' },
      lastEvent: { type: 'track', at: 9 },
    };
    expect(call(IPC.getNowPlaying, fromUi)).toBe(current);
  });

  it('refuses every request from anything but the top-level UI frame', () => {
    const requests: [string, ...unknown[]][] = [
      [IPC.getAppInfo],
      [IPC.getWindowShown],
      [IPC.getNowPlaying],
      [IPC.getLyrics],
      [IPC.getView],
      [IPC.getMatch],
      [IPC.pinVideo, TRACK, VIDEO],
      [IPC.setApiKey, KEY],
      [IPC.getSyncSettings],
      [IPC.getAppSettings],
      [IPC.getSetup],
      [IPC.getLibrary],
      [IPC.getLibrarySong, TRACK],
      [IPC.libraryPin, TRACK, VIDEO],
      [IPC.libraryUnpin, TRACK],
      [IPC.libraryTurnDown, TRACK, VIDEO, true],
      [IPC.libraryOffset, TRACK, VIDEO, 1.5],
      [IPC.libraryCover, TRACK, true],
    ];
    for (const [channel, ...args] of requests) {
      expect(() => call(channel, fromPlayerHost, ...args)).toThrow('untrusted sender');
      expect(() => call(channel, fromElsewhere, ...args)).toThrow('untrusted sender');
      expect(() => call(channel, { senderFrame: null, sender: { id: 7 } }, ...args)).toThrow(
        'untrusted sender',
      );
    }
    expectNoAction();
  });

  it('ignores every one-way message about the match or the sync from anything but the top-level UI frame', () => {
    const messages: [string, ...unknown[]][] = [
      [IPC.wrongVideo, TRACK, VIDEO],
      [IPC.unpinVideo, TRACK],
      [IPC.retryMatch, TRACK],
      [IPC.clearApiKey],
      [IPC.videoUnplayable, VIDEO, 150],
      [IPC.nudgeOffset, TRACK, VIDEO, 0.1],
      [IPC.setOffset, TRACK, VIDEO, 12],
      [IPC.confirmOffset, TRACK, VIDEO],
      [IPC.resetOffset, TRACK, VIDEO],
      [IPC.setOutputLatency, 0.2],
      [IPC.setViewMode, 'mini'],
      [IPC.chooseFullScreenDisplay],
      [IPC.setMiniOnTop, true],
      [IPC.setLyricsBeside, true],
      [IPC.setStripStays, true],
      [IPC.setFullVideo, 'fill'],
      [IPC.setCover, TRACK, true],
      [IPC.setLyricsShown, TRACK, false],
      [IPC.setLyricsShift, TRACK, 0.5],
      [IPC.setCoverAlways, true],
      [IPC.setYouTubeControls, true],
      [IPC.setDebugPanel, true],
      [IPC.setTheme, DEFAULT_THEME],
    ];
    for (const [channel, ...args] of messages) {
      call(channel, fromPlayerHost, ...args);
      call(channel, fromElsewhere, ...args);
      call(channel, { senderFrame: null, sender: { id: 7 } }, ...args);
    }
    expectNoAction();
  });

  it('answers the match request with the state at the time of asking', () => {
    expect(call(IPC.getMatch, fromUi)).toBe(INITIAL_MATCH_SNAPSHOT);
    currentMatch = {
      ...INITIAL_MATCH_SNAPSHOT,
      match: { status: 'resolving', trackUri: TRACK, stage: 'search' },
    };
    expect(call(IPC.getMatch, fromUi)).toBe(currentMatch);
  });

  it('passes "wrong video" on only for a valid track and video', () => {
    for (const uri of BAD_TRACK_URIS) call(IPC.wrongVideo, fromUi, uri, VIDEO);
    for (const id of BAD_VIDEO_IDS) call(IPC.wrongVideo, fromUi, TRACK, id);
    call(IPC.wrongVideo, fromUi);
    expectNoAction();

    call(IPC.wrongVideo, fromUi, TRACK, VIDEO, 'extra');
    expect(match.wrongVideo).toHaveBeenCalledExactlyOnceWith(TRACK, VIDEO);
  });

  it('passes "unpin" and "try again" on only for a valid track', () => {
    for (const uri of BAD_TRACK_URIS) {
      call(IPC.unpinVideo, fromUi, uri);
      call(IPC.retryMatch, fromUi, uri);
    }
    expectNoAction();

    call(IPC.unpinVideo, fromUi, LOCAL);
    call(IPC.retryMatch, fromUi, TRACK);
    expect(match.unpinVideo).toHaveBeenCalledExactlyOnceWith(LOCAL);
    expect(match.retry).toHaveBeenCalledExactlyOnceWith(TRACK);
  });

  it('pins through the controller and answers with its result', async () => {
    match.pinVideo.mockResolvedValueOnce({ ok: false, reason: 'not-playable' });
    const input = `https://youtu.be/${VIDEO}?si=x`;
    await expect(call(IPC.pinVideo, fromUi, TRACK, input)).resolves.toEqual({
      ok: false,
      reason: 'not-playable',
    });
    expect(match.pinVideo).toHaveBeenCalledExactlyOnceWith(TRACK, input);
  });

  it('refuses blank or over-long pasted text without asking the controller', async () => {
    for (const input of ['', '  ', 'x'.repeat(MAX_UI_TEXT_LENGTH + 1)]) {
      await expect(call(IPC.pinVideo, fromUi, TRACK, input)).resolves.toEqual({
        ok: false,
        reason: 'not-a-video',
      });
    }
    expectNoAction();
  });

  it('rejects a malformed pin request', () => {
    for (const uri of BAD_TRACK_URIS) {
      expect(() => call(IPC.pinVideo, fromUi, uri, VIDEO)).toThrow('invalid pin request');
    }
    for (const input of [undefined, null, 11, [VIDEO]]) {
      expect(() => call(IPC.pinVideo, fromUi, TRACK, input)).toThrow('invalid pin request');
    }
    expectNoAction();
  });

  it("does not pass on the controller's own error, which could name the track", async () => {
    match.pinVideo.mockRejectedValueOnce(new Error(`no luck with ${TRACK}`));
    const answer = call(IPC.pinVideo, fromUi, TRACK, VIDEO) as Promise<PinResult>;
    await expect(answer).rejects.toThrow('pinning the video failed');
    await answer.catch((error: unknown) => {
      expect(String(error)).not.toContain(TRACK);
    });
  });

  it('hands a valid API key to the controller exactly as given, and answers with its result', async () => {
    match.setApiKey.mockResolvedValueOnce({ ok: false, reason: 'encryption-unavailable' });
    await expect(call(IPC.setApiKey, fromUi, KEY)).resolves.toEqual({
      ok: false,
      reason: 'encryption-unavailable',
    });
    expect(match.setApiKey).toHaveBeenCalledExactlyOnceWith(KEY);
  });

  it('checks the key again when the UI asks, and never quotes an error doing so', async () => {
    match.checkApiKey.mockResolvedValueOnce('refused');
    await expect(call(IPC.checkApiKey, fromUi)).resolves.toBe('refused');
    match.checkApiKey.mockRejectedValueOnce(new Error(`could not send ${KEY}`));
    const answer = call(IPC.checkApiKey, fromUi) as Promise<unknown>;
    await expect(answer).rejects.toThrow(/^checking the API key failed$/);
    expect(() => call(IPC.checkApiKey, fromPlayerHost)).toThrow('untrusted sender');
  });

  it('refuses a blank key as empty without handing it on', () => {
    expect(call(IPC.setApiKey, fromUi, '   ')).toEqual({ ok: false, reason: 'empty' });
    expectNoAction();
  });

  it('rejects a key that is not a string or is too long, without quoting it', () => {
    const tooLong = `${KEY}${'x'.repeat(MAX_UI_TEXT_LENGTH)}`;
    for (const key of [undefined, null, 42, [KEY], { key: KEY }, tooLong]) {
      let thrown: unknown;
      try {
        call(IPC.setApiKey, fromUi, key);
      } catch (error) {
        thrown = error;
      }
      expect(String(thrown)).toContain('invalid API key request');
      expect(String(thrown)).not.toContain(KEY);
    }
    expectNoAction();
  });

  it('never lets an error from storing the key quote it', async () => {
    match.setApiKey.mockImplementationOnce((key: string) => {
      throw new Error(`could not encrypt ${key}`);
    });
    let thrown: unknown;
    try {
      call(IPC.setApiKey, fromUi, KEY);
    } catch (error) {
      thrown = error;
    }
    expect(String(thrown)).toContain('storing the API key failed');
    expect(String(thrown)).not.toContain(KEY);

    match.setApiKey.mockImplementationOnce((key: string) =>
      Promise.reject(new Error(`could not check ${key}`)),
    );
    const answer = call(IPC.setApiKey, fromUi, KEY) as Promise<unknown>;
    await expect(answer).rejects.toThrow(/^storing the API key failed$/);
  });

  it('clears the API key when the UI asks', () => {
    call(IPC.clearApiKey, fromUi, 'ignored');
    expect(match.clearApiKey).toHaveBeenCalledExactlyOnceWith();
  });

  it('passes on a video the player cannot play, and only for errors that are the video’s', () => {
    for (const id of BAD_VIDEO_IDS) call(IPC.videoUnplayable, fromUi, id, 150);
    for (const code of [undefined, null, '150', 150.5, Number.NaN, 153, 0, -1]) {
      call(IPC.videoUnplayable, fromUi, VIDEO, code);
    }
    expectNoAction();

    for (const code of [2, 5, 100, 101, 150]) call(IPC.videoUnplayable, fromUi, VIDEO, code);
    expect(match.playerFailed.mock.calls).toEqual([
      [VIDEO, 2],
      [VIDEO, 5],
      [VIDEO, 100],
      [VIDEO, 101],
      [VIDEO, 150],
    ]);
  });

  it('passes the four offset actions on only for a valid track, video and number', () => {
    for (const uri of BAD_TRACK_URIS) {
      call(IPC.nudgeOffset, fromUi, uri, VIDEO, 0.1);
      call(IPC.setOffset, fromUi, uri, VIDEO, 12);
      call(IPC.confirmOffset, fromUi, uri, VIDEO);
      call(IPC.resetOffset, fromUi, uri, VIDEO);
    }
    for (const id of BAD_VIDEO_IDS) {
      call(IPC.nudgeOffset, fromUi, TRACK, id, 0.1);
      call(IPC.setOffset, fromUi, TRACK, id, 12);
      call(IPC.confirmOffset, fromUi, TRACK, id);
      call(IPC.resetOffset, fromUi, TRACK, id);
    }
    for (const seconds of BAD_OFFSETS) {
      call(IPC.nudgeOffset, fromUi, TRACK, VIDEO, seconds);
      call(IPC.setOffset, fromUi, TRACK, VIDEO, seconds);
    }
    expectNoAction();

    call(IPC.nudgeOffset, fromUi, TRACK, VIDEO, -0.1, 'extra');
    call(IPC.nudgeOffset, fromUi, LOCAL, VIDEO, MAX_OFFSET_SECONDS);
    call(IPC.setOffset, fromUi, TRACK, VIDEO, -12.5);
    call(IPC.confirmOffset, fromUi, TRACK, VIDEO);
    call(IPC.resetOffset, fromUi, LOCAL, VIDEO);
    expect(match.nudgeOffset.mock.calls).toEqual([
      [TRACK, VIDEO, -0.1],
      [LOCAL, VIDEO, MAX_OFFSET_SECONDS],
    ]);
    expect(match.setOffset).toHaveBeenCalledExactlyOnceWith(TRACK, VIDEO, -12.5);
    expect(match.confirmOffset).toHaveBeenCalledExactlyOnceWith(TRACK, VIDEO);
    expect(match.resetOffset).toHaveBeenCalledExactlyOnceWith(LOCAL, VIDEO);
  });

  it('answers the sync settings request with the settings at the time of asking', () => {
    expect(call(IPC.getSyncSettings, fromUi)).toBe(DEFAULT_SYNC_SETTINGS);
    currentSync = { outputLatencySeconds: 0.18 };
    expect(call(IPC.getSyncSettings, fromUi)).toBe(currentSync);
  });

  it('passes an output latency on only when it is in range', () => {
    const bad: unknown[] = [
      undefined,
      null,
      '0.2',
      -0.001,
      MAX_OUTPUT_LATENCY_SECONDS + 0.001,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      { outputLatencySeconds: 0.2 },
    ];
    for (const seconds of bad) call(IPC.setOutputLatency, fromUi, seconds);
    expectNoAction();

    call(IPC.setOutputLatency, fromUi, 0);
    call(IPC.setOutputLatency, fromUi, MAX_OUTPUT_LATENCY_SECONDS);
    expect(sync.setOutputLatency.mock.calls).toEqual([[0], [MAX_OUTPUT_LATENCY_SECONDS]]);
  });

  it('switches YouTube’s controls and the debug panel on and off, and nothing in between', () => {
    for (const value of [undefined, null, 1, 'true']) {
      call(IPC.setYouTubeControls, fromUi, value);
      call(IPC.setDebugPanel, fromUi, value);
    }
    expectNoAction();
    call(IPC.setYouTubeControls, fromUi, true);
    expect(settings.setYouTubeControls).toHaveBeenCalledExactlyOnceWith(true);
    call(IPC.setDebugPanel, fromUi, true);
    expect(settings.setDebugPanel).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('passes on a theme, and only a whole one', () => {
    for (const value of [undefined, 'rose', { name: 'rose' }, { name: 'own', own: 'red' }])
      call(IPC.setTheme, fromUi, value);
    expectNoAction();
    call(IPC.setTheme, fromUi, { name: 'own', own: '#102030', more: 1 });
    expect(settings.setTheme).toHaveBeenCalledExactlyOnceWith({ name: 'own', own: '#102030' });
  });

  it('passes on what to show with a song, checked', () => {
    expect(call(IPC.getShowing, fromUi)).toBe(INITIAL_SHOWING);
    expect(() => call(IPC.getShowing, fromPlayerHost)).toThrow('untrusted sender');
    vi.clearAllMocks();
    for (const value of [undefined, 1, 'true']) {
      call(IPC.setCover, fromUi, TRACK, value);
      call(IPC.setLyricsShown, fromUi, TRACK, value);
      call(IPC.setCoverAlways, fromUi, value);
    }
    call(IPC.setCoverAlways, fromUi, null);
    for (const seconds of [undefined, '1', Number.NaN, MAX_LYRICS_SHIFT_SECONDS + 1])
      call(IPC.setLyricsShift, fromUi, TRACK, seconds);
    for (const uri of [undefined, '', 'spotify:ad:1']) {
      call(IPC.setCover, fromUi, uri, true);
      call(IPC.setLyricsShown, fromUi, uri, true);
      call(IPC.setLyricsShift, fromUi, uri, 1);
    }
    expectNoAction();

    call(IPC.setCover, fromUi, TRACK, true);
    call(IPC.setLyricsShown, fromUi, TRACK, null);
    call(IPC.setLyricsShift, fromUi, TRACK, -1.5);
    call(IPC.setCoverAlways, fromUi, false);
    expect(showing.setCover).toHaveBeenCalledExactlyOnceWith(TRACK, true);
    expect(showing.setLyricsShown).toHaveBeenCalledExactlyOnceWith(TRACK, null);
    expect(showing.setLyricsShift).toHaveBeenCalledExactlyOnceWith(TRACK, -1.5);
    expect(showing.setCoverAlways).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('passes on changes of the view, and only whole ones', () => {
    expect(call(IPC.getView, fromUi)).toBe(INITIAL_VIEW);
    vi.clearAllMocks();
    for (const mode of [undefined, 'huge', 1, { mode: 'mini' }])
      call(IPC.setViewMode, fromUi, mode);
    for (const value of [undefined, 1, 'true']) {
      call(IPC.setMiniOnTop, fromUi, value);
      call(IPC.setLyricsBeside, fromUi, value);
      call(IPC.setStripStays, fromUi, value);
      call(IPC.setFullVideo, fromUi, value);
    }
    expectNoAction();

    call(IPC.setViewMode, fromUi, 'mini');
    call(IPC.chooseFullScreenDisplay, fromUi);
    call(IPC.setMiniOnTop, fromUi, false);
    call(IPC.setLyricsBeside, fromUi, true);
    call(IPC.setStripStays, fromUi, true);
    call(IPC.setFullVideo, fromUi, 'fill');
    expect(view.setMode).toHaveBeenCalledExactlyOnceWith('mini');
    expect(view.chooseFullScreenDisplay).toHaveBeenCalledOnce();
    expect(view.setMiniOnTop).toHaveBeenCalledExactlyOnceWith(false);
    expect(view.setLyricsBeside).toHaveBeenCalledExactlyOnceWith(true);
    expect(view.setStripStays).toHaveBeenCalledExactlyOnceWith(true);
    expect(view.setFullVideo).toHaveBeenCalledExactlyOnceWith('fill');
  });

  describe('the library', () => {
    it('answers with the list, and with a song', () => {
      expect(call(IPC.getLibrary, fromUi)).toEqual({ songs: [], more: 0 });
      expect(call(IPC.getLibrarySong, fromUi, TRACK)).toBe(SONG);
      expect(library.song).toHaveBeenCalledExactlyOnceWith(TRACK);
    });

    it('passes every action on, checked, and answers with the owner’s answer', async () => {
      expect(await call(IPC.libraryPin, fromUi, TRACK, `youtu.be/${VIDEO}`)).toBe(SONG);
      expect(call(IPC.libraryUnpin, fromUi, TRACK)).toBe(SONG);
      expect(call(IPC.libraryTurnDown, fromUi, TRACK, VIDEO, true)).toBe(SONG);
      expect(call(IPC.libraryTurnDown, fromUi, TRACK, VIDEO, false)).toBe(SONG);
      expect(call(IPC.libraryOffset, fromUi, TRACK, VIDEO, -2.5)).toBe(SONG);
      expect(call(IPC.libraryOffset, fromUi, TRACK, VIDEO, null)).toBe(SONG);
      expect(call(IPC.libraryCover, fromUi, TRACK, null)).toBe(SONG);
      expect(library.pin).toHaveBeenCalledExactlyOnceWith(TRACK, `youtu.be/${VIDEO}`);
      expect(library.unpin).toHaveBeenCalledExactlyOnceWith(TRACK);
      expect(library.setTurnedDown.mock.calls).toEqual([
        [TRACK, VIDEO, true],
        [TRACK, VIDEO, false],
      ]);
      expect(library.setOffset.mock.calls).toEqual([
        [TRACK, VIDEO, -2.5],
        [TRACK, VIDEO, null],
      ]);
      expect(library.setCover).toHaveBeenCalledExactlyOnceWith(TRACK, null);
    });

    it('refuses blank or over-long pasted text without asking the owner', async () => {
      for (const input of ['', '   ', 'x'.repeat(MAX_UI_TEXT_LENGTH + 1)]) {
        expect(await call(IPC.libraryPin, fromUi, TRACK, input)).toEqual({
          ok: false,
          reason: 'not-a-video',
        });
      }
      expect(library.pin).not.toHaveBeenCalled();
    });

    it('rejects a request that does not fit, without passing anything on', () => {
      const bad: [string, ...unknown[]][] = [
        [IPC.getLibrarySong, 'spotify:episode:1'],
        [IPC.getLibrarySong],
        [IPC.libraryPin, 'spotify:ad:1', VIDEO],
        [IPC.libraryPin, TRACK, 5],
        [IPC.libraryUnpin, 7],
        [IPC.libraryTurnDown, TRACK, 'too short', true],
        [IPC.libraryTurnDown, TRACK, VIDEO, 'yes'],
        [IPC.libraryTurnDown, TRACK, VIDEO],
        [IPC.libraryOffset, TRACK, VIDEO, NaN],
        [IPC.libraryOffset, TRACK, VIDEO, MAX_OFFSET_SECONDS + 1],
        [IPC.libraryOffset, TRACK, VIDEO, '1'],
        [IPC.libraryOffset, TRACK, VIDEO],
        [IPC.libraryOffset, 'x', VIDEO, 1],
        [IPC.libraryCover, TRACK, 'cover'],
        [IPC.libraryCover, TRACK],
      ];
      for (const [channel, ...args] of bad) {
        expect(() => call(channel, fromUi, ...args)).toThrow('invalid library request');
      }
      expectNoAction();
    });

    it('never passes on what the owner throws, which could name a song', async () => {
      const secret = new Error(`no row for ${TRACK}`);
      const messageOf = (attempt: () => unknown): string => {
        try {
          attempt();
        } catch (error) {
          return String(error);
        }
        throw new Error('did not throw');
      };
      library.list.mockImplementationOnce(() => {
        throw secret;
      });
      expect(messageOf(() => call(IPC.getLibrary, fromUi))).toBe(
        'Error: reading the library failed',
      );
      library.song.mockImplementationOnce(() => {
        throw secret;
      });
      expect(messageOf(() => call(IPC.getLibrarySong, fromUi, TRACK))).toBe(
        'Error: the library failed',
      );
      library.unpin.mockImplementationOnce(() => {
        throw secret;
      });
      expect(messageOf(() => call(IPC.libraryUnpin, fromUi, TRACK))).toBe(
        'Error: the library failed',
      );
      library.pin.mockImplementationOnce(() => Promise.reject(secret));
      await expect(call(IPC.libraryPin, fromUi, TRACK, VIDEO)).rejects.toThrow(
        /^the library failed$/,
      );
    });

    it('opens the window, and a video’s page on YouTube for a video id only', () => {
      call(IPC.openAbout, fromUi);
      expect(openAbout).toHaveBeenCalledTimes(1);
      call(IPC.openLibrary, fromUi);
      call(IPC.openOnYouTube, fromUi, VIDEO);
      for (const bad of ['https://example.com/', `${VIDEO}&list=1`, '', 5, null, undefined]) {
        call(IPC.openOnYouTube, fromUi, bad);
      }
      expect(openLibrary).toHaveBeenCalledTimes(1);
      expect(openOnYouTube).toHaveBeenCalledExactlyOnceWith(VIDEO);
    });

    it('ignores the one-way messages from anything but the top-level UI frame', () => {
      for (const event of [fromPlayerHost, fromElsewhere]) {
        call(IPC.openAbout, event);
        call(IPC.openLibrary, event);
        call(IPC.openOnYouTube, event, VIDEO);
      }
      expectNoAction();
    });
  });

  it('answers the window question for the window that asks', () => {
    expect(call(IPC.getWindowShown, fromUi)).toBe(true);
    expect(call(IPC.getWindowShown, { ...fromUi, sender: { id: 8 } })).toBe(false);
  });

  it('passes on valid player reports from the UI only', () => {
    const report = { kind: 'error', code: 150, message: 'not embeddable' };
    call(IPC.playerReport, fromPlayerHost, report);
    call(IPC.playerReport, fromUi, { kind: 'error', code: 'x' });
    expect(onPlayerReport).not.toHaveBeenCalled();
    call(IPC.playerReport, fromUi, report);
    expect(onPlayerReport).toHaveBeenCalledWith(report);
  });
});

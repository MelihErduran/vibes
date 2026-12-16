import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc';
import type { Tracer } from '../trace';
import type { MacOsSourceOptions } from './macos/macos-source';
import type { NowPlayingSample, NowPlayingSource } from './source';

type NotificationCallback = (event: string, userInfo: unknown, object: string) => void;

interface FakeWindow {
  webContents: { isDestroyed(): boolean; send(channel: string, value: unknown): void };
}

/** Stand-ins for the parts of Electron and the macOS source that start.ts uses. */
const fakes = vi.hoisted(() => {
  const state = {
    windows: [] as FakeWindow[],
    resumeListeners: new Set<() => void>(),
    subscriptions: new Map<number, { event: string; callback: NotificationCallback }>(),
    nextId: 0,
    sourceCalls: { start: 0, stop: 0, pollNow: 0 },
    onSample: null as ((sample: NowPlayingSample) => void) | null,
    log: undefined as ((message: string) => void) | undefined,
  };
  const source: NowPlayingSource = {
    start(onSample) {
      state.sourceCalls.start += 1;
      state.onSample = onSample;
    },
    stop() {
      state.sourceCalls.stop += 1;
      state.onSample = null;
    },
    pollNow() {
      state.sourceCalls.pollNow += 1;
    },
  };
  return { state, source };
});

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => fakes.state.windows },
  powerMonitor: {
    on: (event: string, listener: () => void) => {
      if (event === 'resume') fakes.state.resumeListeners.add(listener);
    },
    removeListener: (event: string, listener: () => void) => {
      if (event === 'resume') fakes.state.resumeListeners.delete(listener);
    },
  },
  systemPreferences: {
    subscribeNotification: (event: string, callback: NotificationCallback) => {
      fakes.state.nextId += 1;
      fakes.state.subscriptions.set(fakes.state.nextId, { event, callback });
      return fakes.state.nextId;
    },
    unsubscribeNotification: (id: number) => {
      fakes.state.subscriptions.delete(id);
    },
  },
}));

vi.mock('./macos/macos-source', () => ({
  createMacOsNowPlayingSource: (options: MacOsSourceOptions) => {
    fakes.state.log = options.log;
    return fakes.source;
  },
}));

const { startNowPlaying } = await import('./start');

const T0 = Date.UTC(2026, 11, 13, 20);
const READING: NowPlayingSample = {
  kind: 'track',
  track: {
    uri: 'spotify:track:A',
    kind: 'track',
    name: 'Song A',
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    durationSeconds: 200,
    artworkUrl: null,
  },
  state: 'playing',
  position: 10,
  at: T0,
};

/** A tracer that records which of its methods were called, in order. */
function recordingTracer() {
  const calls: [string, unknown][] = [];
  const record =
    (kind: string) =>
    (value: unknown): void => {
      calls.push([kind, value]);
    };
  const tracer: Tracer = {
    level: 1,
    app: record('app'),
    window: record('window'),
    source: record('source'),
    sample: record('sample'),
    clock: record('clock'),
    push: record('push'),
    notification: record('notification'),
    resolver: record('resolver'),
    player: record('player'),
    sync: record('sync'),
  };
  return { tracer, calls, kinds: () => calls.map(([kind]) => kind) };
}

function fakeWindow(destroyed = false) {
  const sent: [string, unknown][] = [];
  const window: FakeWindow = {
    webContents: {
      isDestroyed: () => destroyed,
      send: (channel, value) => sent.push([channel, value]),
    },
  };
  return { window, sent };
}

function post(userInfo: unknown): void {
  for (const { event, callback } of [...fakes.state.subscriptions.values()]) {
    callback(event, userInfo, '');
  }
}

/** The notification only exists on macOS, and start.ts checks the platform. */
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
beforeAll(() => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
});
afterAll(() => {
  if (realPlatform) Object.defineProperty(process, 'platform', realPlatform);
});

let running: ReturnType<typeof startNowPlaying> = null;
beforeEach(() => {
  fakes.state.windows = [];
  fakes.state.sourceCalls = { start: 0, stop: 0, pollNow: 0 };
});
afterEach(() => {
  running?.stop();
  running = null;
});

describe('startNowPlaying', () => {
  it('starts the source and sends every new snapshot to every open window', () => {
    const open = fakeWindow();
    const closing = fakeWindow(true);
    fakes.state.windows = [open.window, closing.window];
    const { tracer, kinds } = recordingTracer();
    running = startNowPlaying(tracer);
    expect(fakes.state.sourceCalls.start).toBe(1);

    fakes.state.onSample?.(READING);
    const snapshot = running?.current();
    expect(snapshot?.playback.status).toBe('track');
    expect(open.sent).toEqual([[IPC.nowPlaying, snapshot]]);
    expect(closing.sent).toEqual([]);
    expect(kinds()).toEqual(['sample', 'clock', 'clock', 'push']);
  });

  it('tells the listener which track to find a video for, before the snapshot goes out', () => {
    const open = fakeWindow();
    fakes.state.windows = [open.window];
    const order: string[] = [];
    const tracks: (string | null)[] = [];
    open.window.webContents.send = () => order.push('snapshot');
    running = startNowPlaying(recordingTracer().tracer, {
      onTrack: (track) => {
        order.push('track');
        tracks.push(track?.uri ?? null);
      },
    });

    fakes.state.onSample?.(READING);
    expect(tracks).toEqual(['spotify:track:A']);
    expect(order).toEqual(['track', 'snapshot']);

    // The same song goes on: no news for the listener.
    fakes.state.onSample?.({ ...READING, position: 11, at: T0 + 1_000 });
    expect(tracks).toEqual(['spotify:track:A']);

    // Spotify can no longer be read: no song to follow, so no video.
    fakes.state.onSample?.({ kind: 'unavailable', reason: 'not-running', at: T0 + 2_000 });
    expect(tracks).toEqual(['spotify:track:A', null]);

    // Found again with the same song: the listener hears of it again.
    fakes.state.onSample?.({ ...READING, position: 13, at: T0 + 3_000 });
    expect(tracks).toEqual(['spotify:track:A', null, 'spotify:track:A']);
  });

  it('asks for a reading now when Spotify posts its notification, and traces it', () => {
    const { tracer, calls } = recordingTracer();
    running = startNowPlaying(tracer);
    expect([...fakes.state.subscriptions.values()].map(({ event }) => event)).toEqual([
      'com.spotify.client.PlaybackStateChanged',
    ]);

    post({ 'Player State': 'Paused', 'Playback Position': 3, 'Track ID': 'spotify:track:A' });
    expect(fakes.state.sourceCalls.pollNow).toBe(1);
    expect(calls).toEqual([
      ['notification', { state: 'Paused', position: 3, trackId: 'spotify:track:A' }],
    ]);
  });

  it('asks for a reading now when the Mac wakes', () => {
    running = startNowPlaying(recordingTracer().tracer);
    for (const listener of fakes.state.resumeListeners) listener();
    expect(fakes.state.sourceCalls.pollNow).toBe(1);
  });

  it("writes the source's log to the console and to the trace", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { tracer, calls } = recordingTracer();
    running = startNowPlaying(tracer);
    fakes.state.log?.('now-playing: the helper exited (exit code 1)');
    expect(warn).toHaveBeenCalledWith('now-playing: the helper exited (exit code 1)');
    expect(calls).toEqual([['source', 'now-playing: the helper exited (exit code 1)']]);
    warn.mockRestore();
  });

  it('stops the source and every subscription, once', () => {
    const open = fakeWindow();
    fakes.state.windows = [open.window];
    running = startNowPlaying(recordingTracer().tracer);
    running?.stop();
    running?.stop();

    expect(fakes.state.sourceCalls.stop).toBe(1);
    expect(fakes.state.subscriptions.size).toBe(0);
    expect(fakes.state.resumeListeners.size).toBe(0);
    post({});
    expect(fakes.state.sourceCalls.pollNow).toBe(0);
    expect(open.sent).toEqual([]);
  });
});

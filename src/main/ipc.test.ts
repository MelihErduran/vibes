import { describe, expect, it, vi } from 'vitest';
import { IPC } from '@shared/ipc';
import { INITIAL_SNAPSHOT, type NowPlayingSnapshot } from '@shared/now-playing';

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

const { isTrustedSender, parsePlayerReport, registerIpc } = await import('./ipc');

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
  const status = { state: 'playing', videoTime: 3.2, duration: 200, muted: true, sampledAt: 1 };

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

  it('caps the length of error messages', () => {
    const report = parsePlayerReport({ kind: 'error', code: 5, message: 'x'.repeat(5000) });
    expect(report?.kind === 'error' && report.message.length).toBe(200);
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
  const onPlayerReport = vi.fn();
  registerIpc({
    uiOrigin,
    onPlayerReport,
    isWindowShown: (id) => id === 7,
    getNowPlaying: () => current,
  });

  const call = (channel: string, event: unknown, ...args: unknown[]): unknown => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`nothing registered on ${channel}`);
    return handler(event, ...args);
  };

  it('answers the now-playing request with the state at the time of asking', () => {
    expect(call(IPC.getNowPlaying, fromUi)).toBe(INITIAL_SNAPSHOT);
    current = {
      playback: { status: 'idle', reason: 'episode' },
      lastEvent: { type: 'track', at: 9 },
    };
    expect(call(IPC.getNowPlaying, fromUi)).toBe(current);
  });

  it('refuses every request from anything but the top-level UI frame', () => {
    for (const channel of [IPC.getAppInfo, IPC.getWindowShown, IPC.getNowPlaying]) {
      expect(() => call(channel, fromPlayerHost)).toThrow('untrusted sender');
      expect(() => call(channel, fromElsewhere)).toThrow('untrusted sender');
      expect(() => call(channel, { senderFrame: null, sender: { id: 7 } })).toThrow(
        'untrusted sender',
      );
    }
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

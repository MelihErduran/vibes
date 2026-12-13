import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: {}, ipcMain: {} }));

const { isTrustedSender, parsePlayerReport } = await import('./ipc');

describe('isTrustedSender', () => {
  const top = (url: string) => ({ url, parent: null });

  it('accepts the top-level UI frame', () => {
    expect(isTrustedSender(top('klip://app/index.html'), 'klip://app')).toBe(true);
    expect(isTrustedSender(top('http://localhost:5173/'), 'http://localhost:5173')).toBe(true);
  });

  it('rejects other origins', () => {
    expect(isTrustedSender(top('klip://player/'), 'klip://app')).toBe(false);
    expect(isTrustedSender(top('https://www.youtube.com/embed/x'), 'klip://app')).toBe(false);
    expect(isTrustedSender(top('http://localhost:5173/'), 'klip://app')).toBe(false);
  });

  it('rejects subframes even when they share the UI origin', () => {
    const parent = top('klip://app/index.html');
    const child = { url: 'klip://app/other.html', parent };
    expect(isTrustedSender(child as never, 'klip://app')).toBe(false);
  });

  it('rejects a frame that is already gone', () => {
    expect(isTrustedSender(null, 'klip://app')).toBe(false);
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

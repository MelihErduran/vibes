import { describe, expect, it } from 'vitest';
import { formatTimeOfDay } from '../now-playing/time-format';
import { readDrift, readLock, readOffset } from './sync-readout';

const T0 = Date.UTC(2026, 11, 15, 20);

describe('readOffset', () => {
  it('gives the offset in milliseconds with whose it is', () => {
    expect(readOffset({ seconds: 4.5, origin: 'guess' }, 0)).toBe('+4500 ms (guess)');
    expect(readOffset({ seconds: -1.25, origin: 'user' }, 0)).toBe('-1250 ms (user)');
    expect(readOffset({ seconds: 0, origin: 'expected' }, 0)).toBe('0 ms (expected)');
  });

  it('adds the output latency when there is one', () => {
    expect(readOffset({ seconds: 4.5, origin: 'user' }, 0.2)).toBe(
      '+4500 ms (user) · latency 200 ms',
    );
  });

  it('is n/a without a video, with the latency if there is one', () => {
    expect(readOffset(null, 0)).toBe('n/a');
    expect(readOffset(null, 0.15)).toBe('n/a · latency 150 ms');
  });
});

describe('readDrift', () => {
  it("prefers the lock's own drift to the raw reading", () => {
    expect(readDrift({ driftMs: 12 }, 40)).toBe('+12 ms');
    expect(readDrift({ driftMs: 0 }, 40)).toBe('0 ms');
  });

  it('falls back on the raw reading while the lock has none', () => {
    expect(readDrift({ driftMs: null }, -230)).toBe('-230 ms');
    expect(readDrift({ driftMs: null }, null)).toBe('n/a');
  });
});

describe('readLock', () => {
  it('says when nothing has been sent yet', () => {
    expect(readLock({ phase: 'idle', lastCommand: null })).toBe('idle · nothing sent yet');
  });

  it('gives the last command with where it went, its reason and its time', () => {
    const at = T0 + 3512;
    expect(
      readLock({
        phase: 'locked',
        lastCommand: { seq: 4, type: 'seek', reason: 'drift', seconds: 64.78, at },
      }),
    ).toBe(`locked · seek 1:04.7 (drift) at ${formatTimeOfDay(at)}`);
    expect(
      readLock({
        phase: 'off-screen',
        lastCommand: { seq: 5, type: 'pause', reason: 'off-screen', seconds: null, at },
      }),
    ).toBe(`off-screen · pause (off-screen) at ${formatTimeOfDay(at)}`);
  });
});

import { describe, expect, it } from 'vitest';
import type { ClockAnchor } from '@shared/now-playing';
import { displayPosition, progressFraction } from './song-position';

const at = 1_797_190_000_000;
const playing: ClockAnchor = { position: 30, at, playing: true };
const paused: ClockAnchor = { position: 30, at, playing: false };

describe('displayPosition', () => {
  it('extrapolates a playing anchor', () => {
    expect(displayPosition(playing, 200, at + 2500)).toBeCloseTo(32.5);
  });

  it('holds a paused anchor', () => {
    expect(displayPosition(paused, 200, at + 60_000)).toBe(30);
  });

  it('never reads an anchor before its own time', () => {
    // The ticking clock was last read before this anchor arrived (or never: 0).
    expect(displayPosition(playing, 200, at - 250)).toBe(30);
    expect(displayPosition(playing, 200, 0)).toBe(30);
    // After a minute's pause the clock is a minute old: still not 0:00.
    expect(displayPosition({ position: 95, at, playing: true }, 200, at - 60_000)).toBe(95);
  });

  it('stops at the end of the song', () => {
    expect(displayPosition(playing, 200, at + 600_000)).toBe(200);
  });

  it('treats a duration of 0 as unknown, not as the end', () => {
    expect(displayPosition(playing, 0, at + 1000)).toBeCloseTo(31);
  });
});

describe('progressFraction', () => {
  it.each<[number, number, number]>([
    [0, 200, 0],
    [50, 200, 0.25],
    [200, 200, 1],
    [250, 200, 1],
    [-5, 200, 0],
    [50, 0, 0],
    [50, -1, 0],
    [Number.NaN, 200, 0],
    [50, Number.NaN, 0],
  ])('%s s of %s s is %s', (position, duration, fraction) => {
    expect(progressFraction(position, duration)).toBe(fraction);
  });
});

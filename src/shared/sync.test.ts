import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SYNC_SETTINGS,
  MAX_OFFSET_SECONDS,
  MAX_OUTPUT_LATENCY_SECONDS,
  isOffsetSeconds,
  isOutputLatencySeconds,
  parseSyncSettings,
  parseVideoOffset,
  roundToMs,
  videoPositionFor,
  type VideoOffset,
} from './sync';

describe('videoPositionFor', () => {
  it('adds the offset and waits for the latency', () => {
    expect(videoPositionFor(10, 0, 0)).toBe(10);
    // An intro of 12 s: the song's 0:00 is 12 s into the video.
    expect(videoPositionFor(10, 12, 0)).toBe(22);
    // A video that leaves out the song's first 30 s has not begun yet.
    expect(videoPositionFor(10, -30, 0)).toBe(-20);
    // Headphones that play 0.2 s late: the video is held back as much.
    expect(videoPositionFor(10, 12, 0.2)).toBeCloseTo(21.8, 12);
  });
});

describe('roundToMs', () => {
  it('rounds to whole milliseconds', () => {
    expect(roundToMs(1.2344)).toBe(1.234);
    expect(roundToMs(1.2346)).toBe(1.235);
    expect(roundToMs(-3.0001)).toBe(-3);
  });

  it('makes ten nudges of 0.1 s exactly 1 s', () => {
    let offset = 0;
    for (let i = 0; i < 10; i += 1) offset = roundToMs(offset + 0.1);
    expect(offset).toBe(1);
  });

  it('never answers -0', () => {
    expect(Object.is(roundToMs(-0.0004), 0)).toBe(true);
    expect(Object.is(roundToMs(-0), 0)).toBe(true);
  });
});

describe('isOffsetSeconds', () => {
  it('accepts any finite number of seconds up to the limit either way', () => {
    for (const value of [0, -0, 0.1, -1, 12.345, MAX_OFFSET_SECONDS, -MAX_OFFSET_SECONDS]) {
      expect(isOffsetSeconds(value)).toBe(true);
    }
  });

  it.each<[string, unknown]>([
    ['past the limit', MAX_OFFSET_SECONDS + 0.001],
    ['past the limit below 0', -MAX_OFFSET_SECONDS - 0.001],
    ['NaN', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
    ['a number in a string', '1.5'],
    ['null', null],
    ['undefined', undefined],
    ['a boxed number', Object(1)],
  ])('refuses %s', (_name, value) => {
    expect(isOffsetSeconds(value)).toBe(false);
  });
});

describe('isOutputLatencySeconds', () => {
  it('accepts 0 up to the limit', () => {
    for (const value of [0, 0.15, 2, MAX_OUTPUT_LATENCY_SECONDS]) {
      expect(isOutputLatencySeconds(value)).toBe(true);
    }
  });

  it.each<[string, unknown]>([
    ['a negative latency', -0.001],
    ['past the limit', MAX_OUTPUT_LATENCY_SECONDS + 0.001],
    ['NaN', Number.NaN],
    ['infinity', Number.POSITIVE_INFINITY],
    ['a number in a string', '0.2'],
    ['null', null],
  ])('refuses %s', (_name, value) => {
    expect(isOutputLatencySeconds(value)).toBe(false);
  });
});

describe('parseVideoOffset', () => {
  it('accepts every origin, and the limits, unchanged', () => {
    const valid: VideoOffset[] = [
      { seconds: 0, origin: 'guess' },
      { seconds: 0, origin: 'expected' },
      { seconds: 12.345, origin: 'user' },
      { seconds: -30, origin: 'user' },
      { seconds: MAX_OFFSET_SECONDS, origin: 'user' },
      { seconds: -MAX_OFFSET_SECONDS, origin: 'user' },
    ];
    for (const offset of valid) expect(parseVideoOffset(offset)).toEqual(offset);
  });

  it('drops fields that are not part of the contract', () => {
    expect(parseVideoOffset({ seconds: 1, origin: 'user', setAt: 5, videoId: 'x' })).toEqual({
      seconds: 1,
      origin: 'user',
    });
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a number', 1.5],
    ['an array', [1.5, 'user']],
    ['no seconds', { origin: 'user' }],
    ['seconds in a string', { seconds: '1.5', origin: 'user' }],
    ['NaN seconds', { seconds: Number.NaN, origin: 'user' }],
    ['seconds past the limit', { seconds: MAX_OFFSET_SECONDS + 1, origin: 'user' }],
    ['no origin', { seconds: 0 }],
    ['an unknown origin', { seconds: 0, origin: 'measured' }],
    ['an inherited property as an origin', { seconds: 0, origin: 'toString' }],
  ])('refuses %s', (_name, value) => {
    expect(parseVideoOffset(value)).toBeNull();
  });
});

describe('parseSyncSettings', () => {
  it('accepts the defaults and any latency in range', () => {
    expect(parseSyncSettings(DEFAULT_SYNC_SETTINGS)).toEqual({ outputLatencySeconds: 0 });
    expect(parseSyncSettings({ outputLatencySeconds: 0.18 })).toEqual({
      outputLatencySeconds: 0.18,
    });
    expect(parseSyncSettings({ outputLatencySeconds: MAX_OUTPUT_LATENCY_SECONDS })).toEqual({
      outputLatencySeconds: MAX_OUTPUT_LATENCY_SECONDS,
    });
  });

  it('drops fields that are not part of the contract', () => {
    expect(parseSyncSettings({ outputLatencySeconds: 0.1, device: 'AirPods' })).toEqual({
      outputLatencySeconds: 0.1,
    });
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a number', 0.2],
    ['an array', [0.2]],
    ['no latency', {}],
    ['a negative latency', { outputLatencySeconds: -0.1 }],
    ['a latency past the limit', { outputLatencySeconds: MAX_OUTPUT_LATENCY_SECONDS + 1 }],
    ['a latency in milliseconds by mistake', { outputLatencySeconds: 180 }],
    ['a latency in a string', { outputLatencySeconds: '0.2' }],
    ['an infinite latency', { outputLatencySeconds: Number.POSITIVE_INFINITY }],
  ])('refuses %s', (_name, value) => {
    expect(parseSyncSettings(value)).toBeNull();
  });
});

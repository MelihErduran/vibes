import { describe, expect, it } from 'vitest';
import {
  formatClock,
  formatHourMinute,
  formatPreciseClock,
  formatSignedMs,
  formatTimeOfDay,
} from './time-format';

describe('formatClock', () => {
  it.each<[number, string]>([
    [0, '0:00'],
    [0.999, '0:00'],
    [1, '0:01'],
    [59.9, '0:59'],
    [60, '1:00'],
    [213.6, '3:33'],
    [599, '9:59'],
    [600, '10:00'],
    [3599.99, '59:59'],
    [3600, '1:00:00'],
    [3725, '1:02:05'],
  ])('writes %s s as %s', (seconds, text) => {
    expect(formatClock(seconds)).toBe(text);
  });

  it('writes anything that is not a time as 0:00', () => {
    for (const bad of [-1, -0.2, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(formatClock(bad)).toBe('0:00');
    }
  });

  it('rounds to the millisecond before rounding down, so float noise does not lose a second', () => {
    expect(formatClock(2.9999999999)).toBe('0:03');
    expect(formatClock(59.9994)).toBe('0:59');
    expect(formatClock(59.9996)).toBe('1:00');
  });
});

describe('formatPreciseClock', () => {
  it.each<[number, string]>([
    [0, '0:00.0'],
    [2.3, '0:02.3'],
    [42.123, '0:42.1'],
    [42.199, '0:42.1'],
    [61.05, '1:01.0'],
    [213, '3:33.0'],
    [-3, '0:00.0'],
  ])('writes %s s as %s', (seconds, text) => {
    expect(formatPreciseClock(seconds)).toBe(text);
  });
});

describe('formatSignedMs', () => {
  it.each<[number, string]>([
    [0, '0 ms'],
    [0.4, '0 ms'],
    [-0.4, '0 ms'],
    [38, '+38 ms'],
    [37.6, '+38 ms'],
    [-120, '-120 ms'],
    [1530, '+1530 ms'],
    [Number.NaN, '0 ms'],
  ])('writes %s as %s', (ms, text) => {
    expect(formatSignedMs(ms)).toBe(text);
  });
});

describe('formatTimeOfDay', () => {
  it('writes local time with milliseconds, zero-padded', () => {
    expect(formatTimeOfDay(new Date(2026, 11, 13, 16, 5, 9, 42).getTime())).toBe('16:05:09.042');
    expect(formatTimeOfDay(new Date(2026, 11, 13, 0, 0, 0, 0).getTime())).toBe('00:00:00.000');
  });
});

describe('formatHourMinute', () => {
  it('writes local hours and minutes, zero-padded', () => {
    expect(formatHourMinute(new Date(2026, 11, 14, 9, 0, 59).getTime())).toBe('09:00');
    expect(formatHourMinute(new Date(2026, 11, 14, 23, 7).getTime())).toBe('23:07');
    expect(formatHourMinute(new Date(2026, 11, 14, 0, 0).getTime())).toBe('00:00');
  });
});

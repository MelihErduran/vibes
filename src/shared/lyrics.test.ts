import { describe, expect, it } from 'vitest';
import {
  INITIAL_LYRICS,
  lineAt,
  MAX_LYRIC_LINES,
  parseLyrics,
  parseLyricsSnapshot,
  type TimedLine,
} from './lyrics';

const URI = 'spotify:track:0000000000000000000001';
const LINES: TimedLine[] = [
  { at: 4, text: 'bir' },
  { at: 8, text: 'iki' },
  { at: 8, text: 'üç' },
  { at: 12, text: '' },
];

describe('lineAt', () => {
  it.each([
    [0, -1],
    [3.99, -1],
    [4, 0],
    [7.9, 0],
    // Two lines at once: the later one.
    [8, 2],
    [11.99, 2],
    [12, 3],
    [9_999, 3],
  ])('at %d s is line %d', (seconds, index) => {
    expect(lineAt(LINES, seconds)).toBe(index);
  });

  it('is before the first line when there are none', () => {
    expect(lineAt([], 10)).toBe(-1);
  });
});

describe('parseLyrics', () => {
  it('accepts each status, and drops what it does not know', () => {
    expect(parseLyrics({ status: 'none', lines: 3 })).toEqual({ status: 'none' });
    expect(parseLyrics({ status: 'plain', lines: ['bir', '', 'iki'], by: 'x' })).toEqual({
      status: 'plain',
      lines: ['bir', '', 'iki'],
    });
    expect(parseLyrics({ status: 'synced', lines: [{ at: 1, text: 'bir', extra: 1 }] })).toEqual({
      status: 'synced',
      lines: [{ at: 1, text: 'bir' }],
    });
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['an unknown status', { status: 'karaoke', lines: ['a'] }],
    ['no lines', { status: 'synced', lines: [] }],
    ['plain lines that are not text', { status: 'plain', lines: ['a', 2] }],
    ['a line without a time', { status: 'synced', lines: [{ text: 'a' }] }],
    ['a time that is not a number', { status: 'synced', lines: [{ at: NaN, text: 'a' }] }],
    ['a negative time', { status: 'synced', lines: [{ at: -1, text: 'a' }] }],
    [
      'lines out of order',
      {
        status: 'synced',
        lines: [
          { at: 2, text: 'a' },
          { at: 1, text: 'b' },
        ],
      },
    ],
    ['a line far too long', { status: 'plain', lines: ['a'.repeat(501)] }],
    ['far too many lines', { status: 'plain', lines: Array(MAX_LYRIC_LINES + 1).fill('a') }],
  ])('refuses %s', (_, value) => {
    expect(parseLyrics(value)).toBeNull();
  });

  it('checks the track of a snapshot', () => {
    expect(parseLyricsSnapshot(INITIAL_LYRICS)).toEqual(INITIAL_LYRICS);
    const snapshot = { trackUri: URI, lyrics: { status: 'synced', lines: LINES } };
    expect(parseLyricsSnapshot(snapshot)).toEqual(snapshot);
    expect(parseLyricsSnapshot({ ...snapshot, trackUri: 'x' })).toBeNull();
    expect(parseLyricsSnapshot({ trackUri: URI })).toBeNull();
  });
});

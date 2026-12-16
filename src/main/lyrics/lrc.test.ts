import { describe, expect, it } from 'vitest';
import { MAX_LYRIC_LINES } from '@shared/lyrics';
import { parseLrc, plainLines } from './lrc';

describe('parseLrc', () => {
  it('reads the times LRC files use', () => {
    expect(parseLrc('[00:12.34]bir\n[01:02]  iki \r\n[02:03:5]üç\n[100:00.123]dört')).toEqual([
      { at: 12.34, text: 'bir' },
      { at: 62, text: 'iki' },
      { at: 123.5, text: 'üç' },
      { at: 6000.123, text: 'dört' },
    ]);
  });

  it('puts a line sung more than once at each of its times', () => {
    expect(parseLrc('[00:30.00][00:10.00] nakarat\n[00:20.00]söz')).toEqual([
      { at: 10, text: 'nakarat' },
      { at: 20, text: 'söz' },
      { at: 30, text: 'nakarat' },
    ]);
  });

  it('keeps breaks, and leaves out tags, word times and lines without a time', () => {
    const text =
      '[ar:Gölge]\n[length: 03:34]\nnot a line\n[00:05.00]<00:05.00>bir <00:06.10>iki\n[00:09.00]';
    expect(parseLrc(text)).toEqual([
      { at: 5, text: 'bir iki' },
      { at: 9, text: '' },
    ]);
  });

  it('moves every line by the offset tag: positive is sooner, never before the start', () => {
    expect(parseLrc('[offset:+500]\n[00:00.20]a\n[00:10.00]b').map((line) => line.at)).toEqual([
      0, 9.5,
    ]);
    expect(parseLrc('[offset:-500]\n[00:10.00]b')[0]?.at).toBe(10.5);
    expect(parseLrc('[offset:soon]\n[00:10.00]b')[0]?.at).toBe(10);
  });

  it('is empty for text without times, and never longer than any song', () => {
    expect(parseLrc('bir\niki')).toEqual([]);
    expect(parseLrc('[00:01.00]a\n'.repeat(MAX_LYRIC_LINES + 5))).toHaveLength(MAX_LYRIC_LINES);
  });
});

describe('plainLines', () => {
  it('keeps one empty line between verses and none at the ends', () => {
    expect(plainLines('\n\n bir\niki  \n\n\n\nüç\n\n')).toEqual(['bir', 'iki', '', 'üç']);
    expect(plainLines(' \n ')).toEqual([]);
  });
});

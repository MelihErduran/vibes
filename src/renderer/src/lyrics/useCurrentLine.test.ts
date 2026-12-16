import { describe, expect, it } from 'vitest';
import { msToNextLine } from './useCurrentLine';

const LINES = [
  { at: 4, text: 'bir' },
  { at: 8, text: 'iki' },
];

describe('msToNextLine', () => {
  it('waits for the line after this one, and for nothing after the last', () => {
    expect(msToNextLine(LINES, -1, 1.5)).toBe(2_500);
    expect(msToNextLine(LINES, 0, 4)).toBe(4_000);
    expect(msToNextLine(LINES, 1, 9)).toBeNull();
    expect(msToNextLine([], -1, 0)).toBeNull();
  });

  it('never asks again at once when a timer fires early', () => {
    expect(msToNextLine(LINES, 0, 7.9999)).toBe(15);
  });
});

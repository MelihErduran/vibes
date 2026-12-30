import { describe, expect, it } from 'vitest';
import black from '../../../../build/icons/vibes-logo-black.svg?raw';
import white from '../../../../build/icons/vibes-logo-white.svg?raw';
import mark from '../../../../build/icons/vibes-mark-black.svg?raw';
import { LETTERS, MARK } from './logo-paths';

const pathsOf = (svg: string): (string | undefined)[] =>
  [...svg.matchAll(/ d="([^"]+)"/g)].map(([, path]) => path);

describe('the logo in the app', () => {
  it('is the one in the README, in both of its colours', () => {
    expect(pathsOf(white)).toEqual([MARK, ...LETTERS]);
    expect(pathsOf(black)).toEqual([MARK, ...LETTERS]);
    expect(pathsOf(mark)).toEqual([MARK]);
  });

  it('comes from files that hold the drawing and nothing else (D-076)', () => {
    for (const svg of [black, white]) expect(svg).not.toMatch(/metadata|c2pa/i);
  });
});

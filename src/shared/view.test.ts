import { describe, expect, it } from 'vitest';
import {
  INITIAL_VIEW,
  MINI_PLAYER_MIN_WIDTH,
  MINI_PLAYER_WIDTH,
  miniWindowSize,
  parseViewState,
} from './view';

describe('the view', () => {
  it('is rebuilt from its known fields, and refused when one is wrong', () => {
    expect(parseViewState({ ...INITIAL_VIEW, mode: 'mini', more: 1 })).toEqual({
      ...INITIAL_VIEW,
      mode: 'mini',
    });
    for (const value of [null, 'mini', {}, { ...INITIAL_VIEW, mode: 'huge' }]) {
      expect(parseViewState(value)).toBeNull();
    }
    for (const field of ['miniOnTop', 'lyricsBeside', 'stripStays', 'fullVideo', 'manyDisplays']) {
      expect(parseViewState({ ...INITIAL_VIEW, [field]: 1 })).toBeNull();
    }
  });

  it('gives the mini player at least the size YouTube asks for', () => {
    expect(MINI_PLAYER_MIN_WIDTH).toBeGreaterThanOrEqual(356);
    expect((MINI_PLAYER_MIN_WIDTH * 9) / 16).toBeGreaterThanOrEqual(200);
    expect(miniWindowSize(MINI_PLAYER_WIDTH)).toEqual({ width: 492, height: 326 });
  });
});

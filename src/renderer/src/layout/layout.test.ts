import { describe, expect, it } from 'vitest';
import { layoutFor, PLAYER_MIN_WIDTH, type LayoutInput } from './layout';

const NONE = { left: 0, right: 0, lyricsButton: false };

function layout(width: number, height: number, more: Partial<LayoutInput> = {}) {
  return layoutFor({
    width,
    height,
    mode: 'normal',
    video: true,
    lyrics: true,
    lyricsBeside: false,
    ...more,
  });
}

describe('layoutFor', () => {
  it('centres the video on an ultrawide, with the same room at both sides', () => {
    const full = layout(5120, 1400, { mode: 'full' });
    expect(full).toEqual({ left: 1315, right: 1315, lyricsButton: false });
    // Without lyrics the right side stays empty rather than moving the video.
    expect(layout(5120, 1400, { mode: 'full', lyrics: false })).toEqual(full);
  });

  it('puts lyrics at one side where only that fits', () => {
    expect(layout(1600, 700)).toEqual({ left: 0, right: 355, lyricsButton: false });
    expect(layout(1600, 700, { lyrics: false })).toEqual(NONE);
  });

  it('leaves the video its size unless lyrics were asked for', () => {
    expect(layout(1280, 597)).toEqual({ left: 0, right: 0, lyricsButton: true });
    expect(layout(1280, 597, { lyricsBeside: true })).toEqual({
      left: 0,
      right: 333,
      lyricsButton: true,
    });
    expect(layout(1280, 597, { lyrics: false, lyricsBeside: true })).toEqual(NONE);
  });

  it('splits the space between cover and lyrics when there is no video', () => {
    expect(layout(1280, 597, { video: false })).toEqual({ ...NONE, right: 640 });
    expect(layout(1280, 597, { video: false, lyrics: false })).toEqual(NONE);
    expect(layout(520, 200, { video: false })).toEqual(NONE);
  });

  it('never has panels in the mini player, nor before the window was measured', () => {
    expect(layout(5120, 1400, { mode: 'mini', lyricsBeside: true })).toEqual(NONE);
    expect(layout(0, 0)).toEqual(NONE);
  });

  it('takes nothing from the video by itself, and never too much when asked', () => {
    for (let width = 520; width <= 5120; width += 37) {
      for (let height = 200; height <= 1600; height += 41) {
        const largest = Math.min(width, (height * 16) / 9);
        const own = layout(width, height);
        expect(width - own.left - own.right).toBeGreaterThanOrEqual(Math.floor(largest));
        const asked = layout(width, height, { lyricsBeside: true });
        expect(width - asked.left - asked.right).toBeGreaterThanOrEqual(
          Math.floor(Math.min(largest, PLAYER_MIN_WIDTH)),
        );
      }
    }
  });
});

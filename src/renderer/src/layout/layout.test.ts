import { describe, expect, it } from 'vitest';
import {
  layoutFor,
  lyricsChoiceAfterPress,
  PLAYER_MIN_WIDTH,
  roomFor,
  type LayoutInput,
} from './layout';

const NONE = { left: 0, right: 0, lyricsShown: false, lyricsButton: false };

const input = (width: number, height: number, more: Partial<LayoutInput> = {}): LayoutInput => ({
  width,
  height,
  mode: 'normal',
  video: true,
  lyrics: true,
  lyricsWanted: null,
  ...more,
});
const layout = (...args: Parameters<typeof input>) => layoutFor(input(...args));

describe('layoutFor', () => {
  it('centres the video on an ultrawide, with the same room at both sides', () => {
    const full = layout(5120, 1400, { mode: 'full' });
    expect(full).toEqual({ left: 1315, right: 1315, lyricsShown: true, lyricsButton: true });
    // Without lyrics the right side stays empty rather than moving the video.
    expect(layout(5120, 1400, { mode: 'full', lyricsWanted: false })).toEqual({
      ...full,
      lyricsShown: false,
    });
    expect(layout(5120, 1400, { mode: 'full', lyrics: false })).toEqual({
      ...full,
      lyricsShown: false,
      lyricsButton: false,
    });
  });

  it('puts lyrics at one side where only that fits', () => {
    const beside = { left: 0, right: 355, lyricsShown: true, lyricsButton: true };
    expect(layout(1600, 700)).toEqual(beside);
    expect(layout(1600, 700, { lyricsWanted: false })).toEqual({ ...NONE, lyricsButton: true });
    expect(layout(1600, 700, { lyrics: false })).toEqual(NONE);
  });

  it('leaves the video its size unless lyrics were asked for', () => {
    expect(layout(1280, 597)).toEqual({ ...NONE, lyricsButton: true });
    expect(layout(1280, 597, { lyricsWanted: true })).toEqual({
      left: 0,
      right: 333,
      lyricsShown: true,
      lyricsButton: true,
    });
    expect(layout(1280, 597, { lyrics: false, lyricsWanted: true })).toEqual(NONE);
  });

  it('splits a full screen between cover and lyrics when there is no video', () => {
    expect(layout(1920, 1080, { video: false, mode: 'full' })).toEqual({
      left: 0,
      right: 960,
      lyricsShown: true,
      lyricsButton: true,
    });
  });

  it('gives lyrics the same column beside the cover as beside a video in the normal window', () => {
    for (const [width, height] of [
      [1280, 597],
      [1600, 700],
      [2560, 900],
      [600, 263],
    ] as const) {
      const besideVideo = layout(width, height, { lyricsWanted: true });
      const besideCover = layout(width, height, { video: false });
      expect(besideVideo.right).toBeGreaterThan(0);
      expect(besideCover).toEqual({ ...besideVideo, left: 0 });
    }
    expect(layout(1280, 597, { video: false, lyricsWanted: false })).toEqual({
      ...NONE,
      lyricsButton: true,
    });
    expect(layout(1280, 597, { video: false, lyrics: false })).toEqual(NONE);
    expect(layout(520, 200, { video: false })).toEqual(NONE);
  });

  it('never has panels in the mini player, nor before the window was measured', () => {
    expect(layout(5120, 1400, { mode: 'mini', lyricsWanted: true })).toEqual(NONE);
    expect(layout(0, 0)).toEqual(NONE);
  });

  it('takes nothing from the video by itself, and never too much when asked', () => {
    for (let width = 520; width <= 5120; width += 37) {
      for (let height = 200; height <= 1600; height += 41) {
        const largest = Math.min(width, (height * 16) / 9);
        for (const lyricsWanted of [null, false]) {
          const own = layout(width, height, { lyricsWanted });
          expect(width - own.left - own.right).toBeGreaterThanOrEqual(Math.floor(largest));
        }
        const asked = layout(width, height, { lyricsWanted: true });
        expect(width - asked.left - asked.right).toBeGreaterThanOrEqual(
          Math.floor(Math.min(largest, PLAYER_MIN_WIDTH)),
        );
      }
    }
  });
});

describe('roomFor', () => {
  it('leaves out the rows of the normal window, and only there', () => {
    const window = { width: 1256, height: 800 };
    expect(roomFor(window, 'normal', false)).toEqual({ width: 1256, height: 636 });
    expect(roomFor(window, 'normal', true)).toEqual({ width: 1256, height: 583 });
    expect(roomFor(window, 'full', true)).toEqual(window);
    expect(roomFor(window, 'mini', true)).toEqual(window);
    expect(roomFor({ width: 0, height: 0 }, 'normal', false)).toEqual({ width: 0, height: 0 });
  });
});

describe('lyricsChoiceAfterPress', () => {
  it('makes room for the lyrics, and takes it back without leaving a choice', () => {
    expect(lyricsChoiceAfterPress(input(1280, 597), null)).toBe(true);
    expect(lyricsChoiceAfterPress(input(1280, 597, { lyricsWanted: true }), null)).toBeNull();
  });

  it('hides lyrics that show by themselves, and forgets that when they are back', () => {
    const cover = { video: false };
    expect(lyricsChoiceAfterPress(input(1280, 597, cover), null)).toBe(false);
    expect(
      lyricsChoiceAfterPress(input(1280, 597, { ...cover, lyricsWanted: false }), null),
    ).toBeNull();
  });

  it('is a choice against every other song where those show them', () => {
    const everySong = true;
    expect(lyricsChoiceAfterPress(input(1280, 597, { lyricsWanted: everySong }), everySong)).toBe(
      false,
    );
  });
});

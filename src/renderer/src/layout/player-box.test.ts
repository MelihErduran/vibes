import { describe, expect, it } from 'vitest';
import type { FullVideo, ViewMode } from '@shared/view';
import { layoutFor } from './layout';
import { fillsStage, playerBox } from './player-box';
import { FULL_STRIP_HEIGHT, STRIP_FOOT, stripPlace } from './strip-place';

interface More {
  mode?: ViewMode;
  video?: boolean;
  beside?: boolean;
  stays?: boolean;
  youtubeControls?: boolean;
}

/** The player as App.tsx and styles.css lay it out while the strip shows, and its stage. */
function full(width: number, height: number, fullVideo: FullVideo, more: More = {}) {
  const { mode = 'full', video = true, beside = false } = more;
  const { stays = false, youtubeControls = false } = more;
  const layout = layoutFor({
    width,
    height,
    mode,
    video,
    lyrics: beside,
    lyricsWanted: beside ? true : null,
  });
  const input = { width, height, mode, layout, video, youtubeControls };
  const fills = fillsStage({ ...input, fullVideo });
  const strip = stripPlace({ ...input, fills, stays });
  const stage = {
    width: width - layout.left - layout.right,
    height: height - (strip.needsRoom ? FULL_STRIP_HEIGHT : 0),
  };
  return { fills, strip, stage, player: playerBox(stage, fills) };
}

const MACBOOK = [1512, 945] as const;

describe('the player on a 16:10 display', () => {
  it('covers it when it is to fill, in the middle, exactly 16:9', () => {
    const { fills, player } = full(...MACBOOK, 'fill');
    expect(fills).toBe(true);
    // 84 px, or 5% of the picture, are cut off on each side.
    expect(player).toEqual({ x: -84, y: 0, width: 1680, height: 945 });
    expect(player.width / player.height).toBe(16 / 9);
  });

  it('is whole when it is to fit, with bars above and below', () => {
    const { fills, player } = full(...MACBOOK, 'fit');
    expect(fills).toBe(false);
    expect(player).toEqual({ x: 0, y: 47.25, width: 1512, height: 850.5 });
  });

  it('fills what a strip that always shows leaves of it', () => {
    const { stage, strip, player } = full(...MACBOOK, 'fill', { stays: true });
    expect(strip).toMatchObject({ needsRoom: true, overPlayer: false });
    expect(stage.height).toBe(905);
    expect(player.y).toBe(0);
    expect(player.height).toBeCloseTo(905);
    expect(player.x).toBeCloseTo(-48.4, 1);
    expect(player.x + player.width / 2).toBeCloseTo(1512 / 2);
  });

  it("stays whole while YouTube's own controls are on, or with lyrics beside it", () => {
    for (const more of [{ youtubeControls: true }, { beside: true }]) {
      const filled = full(...MACBOOK, 'fill', more);
      expect(filled.fills).toBe(false);
      expect(filled).toEqual(full(...MACBOOK, 'fit', more));
    }
  });

  it('has the strip over it when it fills, and does not move for it', () => {
    const { stage, strip } = full(...MACBOOK, 'fill');
    expect(strip).toEqual({
      panelWidth: null,
      needsRoom: false,
      overPlayer: true,
      bottom: STRIP_FOOT,
    });
    expect(stage.height).toBe(945);
    expect(full(...MACBOOK, 'fit').strip.overPlayer).toBe(false);
  });
});

describe('filling changes nothing', () => {
  it('on a 16:9 display, or a wider one', () => {
    for (const [width, height] of [
      [1920, 1080],
      [2560, 1440],
      [3440, 1440],
      [5120, 1440],
    ] as const) {
      for (const more of [{}, { stays: true }, { beside: true }, { youtubeControls: true }]) {
        const filled = full(width, height, 'fill', more);
        expect(filled.fills).toBe(false);
        expect(filled).toEqual(full(width, height, 'fit', more));
      }
    }
  });

  it('in the normal window, in the mini player, or for a cover', () => {
    for (const more of [{ mode: 'normal' }, { mode: 'mini' }, { video: false }] as const) {
      expect(full(...MACBOOK, 'fill', more)).toEqual(full(...MACBOOK, 'fit', more));
    }
  });
});

it('is 16:9 and in the middle at every size, whole or covering', () => {
  for (let width = 800; width <= 5120; width += 37) {
    for (let height = 480; height <= 2160; height += 41) {
      for (const fullVideo of ['fit', 'fill'] as const) {
        for (const stays of [false, true]) {
          const { fills, stage, player } = full(width, height, fullVideo, { stays });
          expect(player.width / player.height).toBeCloseTo(16 / 9);
          expect(player.x + player.width / 2).toBeCloseTo(stage.width / 2);
          expect(player.y + player.height / 2).toBeCloseTo(stage.height / 2);
          const over = Math.min(player.width - stage.width, player.height - stage.height);
          if (fills) expect(over).toBeGreaterThan(-1e-6);
          else {
            expect(player.x).toBeGreaterThan(-1e-6);
            expect(player.y).toBeGreaterThan(-1e-6);
          }
        }
      }
    }
  }
});

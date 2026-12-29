import { describe, expect, it } from 'vitest';
import type { ViewMode } from '@shared/view';
import { layoutFor, type Layout } from './layout';
import {
  FULL_STRIP_HEIGHT,
  STRIP_FOOT,
  stripPlace,
  YOUTUBE_CONTROLS_HEIGHT,
  type StripPlace,
} from './strip-place';

interface More {
  mode?: ViewMode;
  video?: boolean;
  /** Lyrics beside the video, which make it smaller. */
  beside?: boolean;
  stays?: boolean;
  youtubeControls?: boolean;
}

function place(width: number, height: number, more: More = {}) {
  const { mode = 'full', video = true, beside = false } = more;
  const { stays = false, youtubeControls = false } = more;
  const layout = layoutFor({
    width,
    height,
    mode,
    video,
    lyrics: true,
    lyricsWanted: beside ? true : null,
  });
  return {
    layout,
    place: stripPlace({
      width,
      height,
      mode,
      layout,
      video,
      fills: false,
      stays,
      youtubeControls,
    }),
  };
}

/**
 * The player's top and bottom, as `.stage` and `.player` in styles.css lay it out. One that fills
 * the display is in player-box.test.ts.
 */
function playerAt(
  width: number,
  height: number,
  layout: Layout,
  strip: StripPlace,
  shown: boolean,
) {
  const stage = {
    width: width - layout.left - layout.right,
    height: height - (shown && strip.needsRoom ? FULL_STRIP_HEIGHT : 0),
  };
  const player = Math.min(stage.height, (stage.width * 9) / 16);
  return { top: (stage.height - player) / 2, bottom: (stage.height + player) / 2 };
}

const AT_THE_FOOT = { panelWidth: null, needsRoom: false, overPlayer: false, bottom: 0 };

/** Every size of display, with and without lyrics beside the video. */
function* sizes(): Generator<{ width: number; height: number; beside: boolean }> {
  for (let width = 800; width <= 5120; width += 37) {
    for (let height = 480; height <= 2160; height += 41) {
      for (const beside of [false, true]) yield { width, height, beside };
    }
  }
}

describe('stripPlace', () => {
  it('lies in the middle of the bar under the video on a MacBook', () => {
    const inBar = { ...AT_THE_FOOT, bottom: 3 };
    expect(place(1512, 945).place).toEqual(inBar);
    expect(place(1512, 945, { stays: true, youtubeControls: true }).place).toEqual(inBar);
  });

  it('lies over the foot of the video on a 16:9 display, unless lyrics make it smaller', () => {
    const above = { ...AT_THE_FOOT, bottom: STRIP_FOOT };
    expect(place(2560, 1440).place).toEqual({ ...above, overPlayer: true });
    expect(place(2560, 1440, { beside: true }).place).toEqual(above);
  });

  it('has the video give way on a 16:9 display when it always shows', () => {
    expect(place(2560, 1440, { stays: true }).place).toEqual({ ...AT_THE_FOOT, needsRoom: true });
  });

  it('lies over nothing before the window has been measured', () => {
    expect(place(0, 0, { youtubeControls: true }).place).toEqual(AT_THE_FOOT);
  });

  it('goes into the left panel on an ultrawide', () => {
    const inPanel = { ...AT_THE_FOOT, panelWidth: 1280 };
    expect(place(5120, 1440).place).toEqual(inPanel);
    expect(place(5120, 1440, { stays: true, youtubeControls: true }).place).toEqual(inPanel);
  });

  it('keeps clear of the cover and the message under it', () => {
    expect(place(1512, 945, { video: false }).place).toEqual({ ...AT_THE_FOOT, bottom: 24 });
    expect(place(1280, 720, { video: false }).place).toEqual({ ...AT_THE_FOOT, needsRoom: true });
  });

  it('leaves the player exactly where it is at 1920x1080, whether it shows or not', () => {
    for (const youtubeControls of [false, true]) {
      const { layout, place: strip } = place(1920, 1080, { youtubeControls });
      expect(strip.overPlayer).toBe(true);
      const player = playerAt(1920, 1080, layout, strip, true);
      expect(player).toEqual({ top: 0, bottom: 1080 });
      expect(playerAt(1920, 1080, layout, strip, false)).toEqual(player);
    }
  });

  it('lies over the player only in full screen, for a strip that goes, with no bar for it', () => {
    let over = 0;
    for (const { width, height, beside } of sizes()) {
      for (const stays of [false, true]) {
        const { layout, place: strip } = place(width, height, { beside, stays });
        if (strip.panelWidth !== null) {
          expect(strip.panelWidth).toBeLessThanOrEqual(layout.left);
          expect(strip.overPlayer).toBe(false);
          continue;
        }
        const top = height - strip.bottom - FULL_STRIP_HEIGHT;
        const bar = height - playerAt(width, height, layout, strip, false).bottom;
        expect(strip.overPlayer).toBe(!stays && bar < FULL_STRIP_HEIGHT);
        if (strip.overPlayer) over += 1;
        else {
          const { bottom } = playerAt(width, height, layout, strip, true);
          expect(bottom).toBeLessThanOrEqual(top + 1e-6);
        }
      }
      for (const mode of ['normal', 'mini'] as const) {
        expect(place(width, height, { mode, beside }).place).toEqual(AT_THE_FOOT);
      }
    }
    expect(over).toBeGreaterThan(0);
  });

  it('never moves the video as it comes and goes', () => {
    for (const { width, height, beside } of sizes()) {
      const { layout, place: strip } = place(width, height, { beside });
      expect(playerAt(width, height, layout, strip, true)).toEqual(
        playerAt(width, height, layout, strip, false),
      );
    }
  });

  it("stays clear of YouTube's own controls at the foot of the player", () => {
    expect(place(1920, 1080, { youtubeControls: true }).place.bottom).toBe(YOUTUBE_CONTROLS_HEIGHT);
    for (const { width, height, beside } of sizes()) {
      const { layout, place: strip } = place(width, height, { beside, youtubeControls: true });
      if (!strip.overPlayer) continue;
      const { bottom } = playerAt(width, height, layout, strip, true);
      expect(height - strip.bottom).toBeLessThanOrEqual(bottom - YOUTUBE_CONTROLS_HEIGHT + 1e-6);
    }
  });
});

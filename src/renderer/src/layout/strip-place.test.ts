import { describe, expect, it } from 'vitest';
import { layoutFor } from './layout';
import { FULL_STRIP_HEIGHT, stripPlace } from './strip-place';

function place(width: number, height: number, more: { video?: boolean; beside?: boolean } = {}) {
  const { video = true, beside = false } = more;
  const layout = layoutFor({
    width,
    height,
    mode: 'full',
    video,
    lyrics: true,
    lyricsWanted: beside ? true : null,
  });
  return { layout, place: stripPlace({ width, height, layout, video }) };
}

describe('stripPlace', () => {
  it('lies in the black bar under the video on a MacBook', () => {
    expect(place(1512, 945).place).toEqual({ panelWidth: null, needsRoom: false });
  });

  it('needs room on a 16:9 display, unless lyrics make the video smaller', () => {
    expect(place(2560, 1440).place).toEqual({ panelWidth: null, needsRoom: true });
    expect(place(2560, 1440, { beside: true }).place.needsRoom).toBe(false);
  });

  it('goes into the left panel on an ultrawide', () => {
    expect(place(5120, 1440).place).toEqual({ panelWidth: 1280, needsRoom: false });
  });

  it('keeps clear of the cover and the message under it', () => {
    expect(place(1512, 945, { video: false }).place.needsRoom).toBe(false);
    expect(place(1280, 720, { video: false }).place.needsRoom).toBe(true);
  });

  it('never lies over the player, whatever the size of the display', () => {
    for (let width = 800; width <= 5120; width += 37) {
      for (let height = 480; height <= 2160; height += 41) {
        for (const beside of [false, true]) {
          const { layout, place: strip } = place(width, height, { beside });
          if (strip.panelWidth !== null) {
            expect(strip.panelWidth).toBeLessThanOrEqual(layout.left);
            continue;
          }
          // As `.stage` and `.player` in styles.css lay it out while the strip shows.
          const stage = {
            width: width - layout.left - layout.right,
            height: height - (strip.needsRoom ? FULL_STRIP_HEIGHT : 0),
          };
          const player = Math.min(stage.height, (stage.width * 9) / 16);
          const bottom = (stage.height + player) / 2;
          expect(bottom).toBeLessThanOrEqual(height - FULL_STRIP_HEIGHT + 1e-6);
        }
      }
    }
  });
});

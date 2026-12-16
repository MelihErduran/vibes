/**
 * Where the strip goes in full screen: pure, like layout.ts, whose panels it is given.
 *
 * The video has the whole height there. The strip lies where the video is not: at the foot of the
 * left panel on an ultrawide, or in the black bar under the video. Only where that bar is too
 * thin does the video give way, by the strip's height and only while the strip shows. It is never
 * over the player (a YouTube requirement).
 */
import type { Layout } from './layout';

/** In pixels; `styles.css` has the same number. */
export const FULL_STRIP_HEIGHT = 40;

/** The largest cover and the message under it (`.cover-stage` in styles.css). */
const COVER_STAGE_HEIGHT = 640 + 84;

export interface StripPlaceInput {
  /** The window's, in full screen. */
  width: number;
  height: number;
  layout: Pick<Layout, 'left' | 'right'>;
  /** The player is showing, not the cover. */
  video: boolean;
}

export interface StripPlace {
  /** In the left panel, which names the song already: as wide as that. Null: the whole width. */
  panelWidth: number | null;
  /** The stage has to give way while the strip shows. */
  needsRoom: boolean;
}

export function stripPlace({ width, height, layout, video }: StripPlaceInput): StripPlace {
  if (layout.left > 0) return { panelWidth: layout.left, needsRoom: false };
  const shown = video ? ((width - layout.left - layout.right) * 9) / 16 : COVER_STAGE_HEIGHT;
  const under = (height - shown) / 2;
  return { panelWidth: null, needsRoom: under < FULL_STRIP_HEIGHT };
}

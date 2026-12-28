/**
 * Where the player is on the stage, and whether it fills it: pure, like layout.ts. `.player` in
 * styles.css lays it out the same way.
 *
 * The player is always exactly 16:9 and never stretched. It is whole, with bars beside it, except
 * where the user chose to fill a display that is taller than 16:9 (D-075): then it is as large as
 * it takes to cover the stage, and the window cuts off what is too much, the same on both sides.
 */
import type { FullVideo, ViewMode } from '@shared/view';
import type { Layout } from './layout';

export interface FillInput {
  /** The window's, in full screen. */
  width: number;
  height: number;
  mode: ViewMode;
  layout: Pick<Layout, 'left' | 'right'>;
  /** The player is showing, not the cover. */
  video: boolean;
  fullVideo: FullVideo;
  /** YouTube's own controls are on (a setting, D-063): the ends of their bar would be cut off. */
  youtubeControls: boolean;
}

/**
 * Not beside a panel: the lyrics on a 16:10 display, or an ultrawide's cover and lyrics, would
 * cost a quarter of the picture or more.
 */
export function fillsStage(input: FillInput): boolean {
  const { width, height, mode, layout, video, fullVideo, youtubeControls } = input;
  if (mode !== 'full' || !video || fullVideo !== 'fill' || youtubeControls) return false;
  if (layout.left > 0 || layout.right > 0) return false;
  return width > 0 && height > (width * 9) / 16;
}

export interface PlayerBox {
  /** From the stage's top left corner: below 0 where the edge is cut off. */
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The player on a stage of this size: the largest that fits, or the smallest that covers it. */
export function playerBox(stage: { width: number; height: number }, fills: boolean): PlayerBox {
  const byHeight = (stage.height * 16) / 9;
  const width = fills ? Math.max(stage.width, byHeight) : Math.min(stage.width, byHeight);
  const height = (width * 9) / 16;
  return { x: (stage.width - width) / 2, y: (stage.height - height) / 2, width, height };
}

/**
 * Where the strip goes in full screen: pure, like layout.ts, whose panels it is given.
 *
 * The video has the whole height there, and it stays as it is when the strip comes and goes. The
 * strip lies where the video is not, if there is such a place: at the foot of the left panel on
 * an ultrawide, or in the black bar under the video. Where that bar is too thin, it lies over the
 * foot of the player for as long as it shows. That is the one thing that ever does (D-074).
 *
 * The stage gives way by the strip's height only for a strip that always shows, which would cover
 * the video for good, and for the cover, which has a message at its foot.
 */
import type { ViewMode } from '@shared/view';
import type { Layout } from './layout';
import { playerBox } from './player-box';

/** In pixels; `styles.css` has the same number. */
export const FULL_STRIP_HEIGHT = 40;

/**
 * How much of the player's foot YouTube's own controls take: the time, the line under it, and the
 * row with the logo. Measured at 126 px for players of 1280, 1920 and 2560 px (D-074).
 */
export const YOUTUBE_CONTROLS_HEIGHT = 128;

/** The strip's distance from the foot of the window, where there is room for it. */
export const STRIP_FOOT = 24;

/** The largest cover and the message under it (`.cover-stage` in styles.css). */
const COVER_STAGE_HEIGHT = 640 + 84;

export interface StripPlaceInput {
  /** The window's, in full screen. */
  width: number;
  height: number;
  mode: ViewMode;
  layout: Pick<Layout, 'left' | 'right'>;
  /** The player is showing, not the cover. */
  video: boolean;
  /** The player fills the display, which leaves no bar (player-box.ts). */
  fills: boolean;
  /** The strip always shows (a setting), and would cover the video for good. */
  stays: boolean;
  /** YouTube's own controls are on (a setting, D-063), at the foot of the player. */
  youtubeControls: boolean;
}

export interface StripPlace {
  /** In the left panel, which names the song already: as wide as that. Null: under the video. */
  panelWidth: number | null;
  /** The stage has to give way while the strip shows. */
  needsRoom: boolean;
  /** It lies over the foot of the player while it shows. */
  overPlayer: boolean;
  /** From the foot of the window, in pixels. */
  bottom: number;
}

/** Apart from the player, at the foot: also in the other views, where the strip has its own row. */
const APART: StripPlace = { panelWidth: null, needsRoom: false, overPlayer: false, bottom: 0 };

export function stripPlace(input: StripPlaceInput): StripPlace {
  const { width, height, mode, layout, video, fills, stays, youtubeControls } = input;
  if (mode !== 'full' || width <= 0 || height <= 0) return APART;
  if (layout.left > 0) return { ...APART, panelWidth: layout.left };
  const stage = { width: width - layout.left - layout.right, height };
  const shown = video ? playerBox(stage, fills).height : COVER_STAGE_HEIGHT;
  const under = Math.max(0, (height - shown) / 2);
  if (under >= FULL_STRIP_HEIGHT) {
    return { ...APART, bottom: Math.min(STRIP_FOOT, Math.floor((under - FULL_STRIP_HEIGHT) / 2)) };
  }
  if (!video || stays) return { ...APART, needsRoom: true };
  const bottom = youtubeControls ? Math.ceil(under) + YOUTUBE_CONTROLS_HEIGHT : STRIP_FOOT;
  return { ...APART, overPlayer: true, bottom };
}

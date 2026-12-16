/**
 * Where things go around the video: pure, so every window size can be tested.
 *
 * The space is the window without its title bar and the rows below. The video is the largest
 * 16:9 rectangle that fits; lyrics and the cover go into what is left beside it, never over it
 * (a YouTube requirement) and, unless the user asked for lyrics, never at its expense:
 *
 * - room on both sides (an ultrawide): the video in the middle, cover and track on the left,
 *   lyrics on the right;
 * - room on one side: the lyrics there;
 * - no room: only the video, and a button that makes room for the lyrics.
 *
 * With no video the cover takes its place, and shares the space with the lyrics.
 */
import type { ViewMode } from '@shared/view';

/** The narrowest side panel worth having. */
export const PANEL_MIN_WIDTH = 280;
/** The lyrics' share when the video gives way for them, and its limits. */
export const FORCED_SHARE = 0.26;
export const FORCED_MIN_WIDTH = 220;
export const FORCED_MAX_WIDTH = 560;
/** YouTube's smallest player, 356x200, with a little to spare. */
export const PLAYER_MIN_WIDTH = 360;
/** Narrower than this, the cover has the space to itself. */
export const SPLIT_MIN_WIDTH = 600;

export interface LayoutInput {
  width: number;
  height: number;
  mode: ViewMode;
  /** The player is showing, not the cover. */
  video: boolean;
  lyrics: boolean;
  /** The user wants lyrics beside the video although it gets smaller. */
  lyricsBeside: boolean;
}

export interface Layout {
  /** Width of the panel with the cover and the track; 0 for none. */
  left: number;
  /** Width of the panel with the lyrics; 0 for none. On an ultrawide it may be empty. */
  right: number;
  /** The button that makes room for lyrics would change something. */
  lyricsButton: boolean;
}

const NO_PANELS: Layout = { left: 0, right: 0, lyricsButton: false };

export function layoutFor(input: LayoutInput): Layout {
  const { width, height, mode, video, lyrics, lyricsBeside } = input;
  if (mode === 'mini' || width <= 0 || height <= 0) return NO_PANELS;

  if (!video) {
    return lyrics && width >= SPLIT_MIN_WIDTH
      ? { ...NO_PANELS, right: Math.floor(width / 2) }
      : NO_PANELS;
  }

  const spare = width - (height * 16) / 9;
  if (spare >= 2 * PANEL_MIN_WIDTH) {
    const side = Math.floor(spare / 2);
    return { left: side, right: side, lyricsButton: false };
  }
  if (!lyrics) return NO_PANELS;
  if (spare >= PANEL_MIN_WIDTH) return { ...NO_PANELS, right: Math.floor(spare) };

  const wanted = Math.round(width * FORCED_SHARE);
  const forced = Math.min(FORCED_MAX_WIDTH, Math.max(FORCED_MIN_WIDTH, wanted));
  const right = Math.max(forced, Math.floor(spare));
  if (width - right < PLAYER_MIN_WIDTH) return NO_PANELS;
  return { left: 0, right: lyricsBeside ? right : 0, lyricsButton: true };
}

/**
 * Where things go around the video: pure, so every window size can be tested.
 *
 * The space is the window without its fixed rows (`roomFor`). The video is the largest
 * 16:9 rectangle that fits; lyrics and the cover go into what is left beside it, never over it
 * (a YouTube requirement) and, unless the user asked for lyrics, never at its expense:
 *
 * - room on both sides (an ultrawide): the video in the middle, cover and track on the left,
 *   lyrics on the right;
 * - room on one side: the lyrics there;
 * - no room: only the video, until the lyrics are asked for.
 *
 * With no video the cover takes its place. In full screen it shares the space with the lyrics; in
 * the normal window they have the column they have beside a video, or the strip next to them would
 * change its width whenever the cover takes over. Lyrics the user does not want are nowhere.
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

/**
 * The normal window's fixed rows, in pixels, as in `styles.css`: the title bar, the line under the
 * player that names YouTube, and the strip with the gaps above and below it.
 */
export const NORMAL_ROWS_HEIGHT = 40 + 30 + 6 + 76 + 12;
/** The debug panel, the normal window's last row while it is switched on. */
export const DEBUG_PANEL_HEIGHT = 53;

/**
 * The room for the video and what goes beside it, in a window of this size. In the normal window
 * it is what is left while the drawer over the strip is closed, also while it is open: the video
 * then gets smaller, and the room that leaves at its sides is not for panels to come into.
 */
export function roomFor(
  window: { width: number; height: number },
  mode: ViewMode,
  debugPanel: boolean,
): { width: number; height: number } {
  if (mode !== 'normal') return window;
  const { width, height } = window;
  const rows = NORMAL_ROWS_HEIGHT + (debugPanel ? DEBUG_PANEL_HEIGHT : 0);
  return { width, height: Math.max(0, height - rows) };
}

export interface LayoutInput {
  /** The room there is (`roomFor`). */
  width: number;
  height: number;
  mode: ViewMode;
  /** The player is showing, not the cover. */
  video: boolean;
  lyrics: boolean;
  /**
   * The user's word on the lyrics: shown although the video gets smaller, or not at all. Null:
   * where there is room for them.
   */
  lyricsWanted: boolean | null;
}

export interface Layout {
  /** Width of the panel with the cover and the track; 0 for none. */
  left: number;
  /** Width of the lyrics' column, with the gap to it; 0 for none. On an ultrawide it may be empty. */
  right: number;
  /** The lyrics are in the right panel. */
  lyricsShown: boolean;
  /** There are lyrics, and room to be made for them: asking for them, or not, changes something. */
  lyricsButton: boolean;
}

const NO_PANELS: Layout = { left: 0, right: 0, lyricsShown: false, lyricsButton: false };

export function layoutFor(input: LayoutInput): Layout {
  const { width, height, mode, video, lyrics, lyricsWanted } = input;
  if (mode === 'mini' || width <= 0 || height <= 0) return NO_PANELS;

  /** Lyrics in a panel of this width, if they are to show. */
  const beside = (panel: number, show: boolean): Layout => ({
    left: 0,
    right: show ? panel : 0,
    lyricsShown: show,
    lyricsButton: true,
  });

  if (!video) {
    if (!lyrics || width < SPLIT_MIN_WIDTH) return NO_PANELS;
    const { right } =
      mode === 'full'
        ? { right: Math.floor(width / 2) }
        : layoutFor({ ...input, video: true, lyricsWanted: true });
    return right === 0 ? NO_PANELS : beside(right, lyricsWanted !== false);
  }

  const spare = width - (height * 16) / 9;
  if (spare >= 2 * PANEL_MIN_WIDTH) {
    const side = Math.floor(spare / 2);
    const lyricsShown = lyrics && lyricsWanted !== false;
    return { left: side, right: side, lyricsShown, lyricsButton: lyrics };
  }
  if (!lyrics) return NO_PANELS;
  if (spare >= PANEL_MIN_WIDTH) return beside(Math.floor(spare), lyricsWanted !== false);

  const wanted = Math.round(width * FORCED_SHARE);
  const forced = Math.min(FORCED_MAX_WIDTH, Math.max(FORCED_MIN_WIDTH, wanted));
  const right = Math.max(forced, Math.floor(spare));
  if (width - right < PLAYER_MIN_WIDTH) return NO_PANELS;
  return beside(right, lyricsWanted === true);
}

/**
 * The song's choice after "Lyrics" is pressed: the other of shown and not shown, here. If that is
 * what a song without a choice would do (`lyricsWanted` for every song), it is no choice.
 */
export function lyricsChoiceAfterPress(
  input: LayoutInput,
  everySong: boolean | null,
): boolean | null {
  const next = !layoutFor(input).lyricsShown;
  return next === layoutFor({ ...input, lyricsWanted: everySong }).lyricsShown ? null : next;
}

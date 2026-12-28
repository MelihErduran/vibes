/**
 * How the window is shown: the normal window, full screen, or the mini player. The main process
 * owns it (src/main/view.ts), because it moves and sizes the window; the UI draws the layout that
 * goes with it and asks for changes.
 *
 * It is always the same window and the same page, so the player is never loaded again when the
 * view changes.
 */

export const VIEW_MODES = ['normal', 'full', 'mini'] as const;
export type ViewMode = (typeof VIEW_MODES)[number];

/**
 * How the video sits in full screen: whole, with bars where the display has another shape, or
 * larger than a display that is taller than 16:9, which then cuts off its edges (D-075).
 */
export const FULL_VIDEOS = ['fit', 'fill'] as const;
export type FullVideo = (typeof FULL_VIDEOS)[number];

export interface ViewState {
  mode: ViewMode;
  /** The mini player stays above other windows. */
  miniOnTop: boolean;
  /**
   * Show the lyrics beside a video even where that makes the video smaller, for every song without
   * a choice of its own (showing.ts).
   */
  lyricsBeside: boolean;
  /**
   * In full screen the strip with the song's name stays, rather than showing for a moment when the
   * song changes or the mouse moves.
   */
  stripStays: boolean;
  fullVideo: FullVideo;
  /** More than one display is connected, so full screen can be on either. */
  manyDisplays: boolean;
}

export const INITIAL_VIEW: ViewState = {
  mode: 'normal',
  miniOnTop: true,
  lyricsBeside: false,
  stripStays: false,
  fullVideo: 'fit',
  manyDisplays: false,
};

/**
 * The mini player's measures, in pixels; `styles.css` has the same numbers. The video keeps
 * `MINI_INSET` from the window's top and sides, because macOS rounds the window's corners and
 * would cut the player's off (nothing may crop the player). YouTube's smallest player is 356x200
 * at 16:9 and it recommends 480x270.
 */
export const MINI_INSET = 6;
export const MINI_STRIP_HEIGHT = 44;
export const MINI_PLAYER_MIN_WIDTH = 360;
export const MINI_PLAYER_WIDTH = 480;

/** What a mini window adds to its 16:9 player. */
export const MINI_EXTRA = {
  width: 2 * MINI_INSET,
  height: MINI_INSET + MINI_STRIP_HEIGHT,
} as const;

/** The window around a player of this width. */
export function miniWindowSize(playerWidth: number): { width: number; height: number } {
  return {
    width: playerWidth + MINI_EXTRA.width,
    height: Math.ceil((playerWidth * 9) / 16) + MINI_EXTRA.height,
  };
}

export function isViewMode(value: unknown): value is ViewMode {
  return VIEW_MODES.some((mode) => mode === value);
}

export function isFullVideo(value: unknown): value is FullVideo {
  return FULL_VIDEOS.some((choice) => choice === value);
}

/** Checks a state that crossed the process boundary, and rebuilds it from the known fields. */
export function parseViewState(value: unknown): ViewState | null {
  if (typeof value !== 'object' || value === null) return null;
  const { mode, miniOnTop, lyricsBeside, stripStays, fullVideo, manyDisplays } = value as Record<
    string,
    unknown
  >;
  if (
    !isViewMode(mode) ||
    typeof miniOnTop !== 'boolean' ||
    typeof lyricsBeside !== 'boolean' ||
    typeof stripStays !== 'boolean' ||
    !isFullVideo(fullVideo) ||
    typeof manyDisplays !== 'boolean'
  ) {
    return null;
  }
  return { mode, miniOnTop, lyricsBeside, stripStays, fullVideo, manyDisplays };
}

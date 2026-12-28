/**
 * The one owner of how the window is shown: normal, full screen, or the mini player
 * (src/shared/view.ts). It moves and sizes the window, and remembers in the store's settings
 * where the mini player was, whether it stays on top, the display chosen for full screen,
 * whether lyrics are wanted beside the video, whether the strip stays in full screen, and whether
 * the video fills it. The app always starts in the normal window.
 *
 * Full screen is macOS's own, so the green button and the menu's "Toggle Full Screen" work too:
 * the mode follows the window's events rather than the request. Full screen and the mini player
 * are entered from the normal window only.
 *
 * No Electron import: the window and the displays come in as the few things used, which keeps
 * this testable.
 */
import {
  INITIAL_VIEW,
  isFullVideo,
  MINI_EXTRA,
  MINI_PLAYER_MIN_WIDTH,
  MINI_PLAYER_WIDTH,
  miniWindowSize,
  type FullVideo,
  type ViewMode,
  type ViewState,
} from '@shared/view';
import type { JsonValue, Store } from './store/store';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Size = Pick<Box, 'width' | 'height'>;

export interface ViewDisplay {
  id: number;
  label: string;
  workArea: Box;
}

type ViewEvent = 'enter-full-screen' | 'leave-full-screen' | 'moved' | 'resized';

/** What is used of a `BrowserWindow`. */
export interface ViewWindow {
  isDestroyed(): boolean;
  isFullScreen(): boolean;
  setFullScreen(full: boolean): void;
  getBounds(): Box;
  setBounds(bounds: Box): void;
  setMinimumSize(width: number, height: number): void;
  setAspectRatio(ratio: number, extra?: { width: number; height: number }): void;
  setAlwaysOnTop(onTop: boolean, level?: 'floating'): void;
  setFullScreenable(allowed: boolean): void;
  setMaximizable(allowed: boolean): void;
  /** macOS only: the three buttons in the corner. */
  setWindowButtonVisibility?(visible: boolean): void;
  setWindowButtonPosition?(position: { x: number; y: number }): void;
  on(event: ViewEvent, listener: () => void): unknown;
  once(event: 'closed', listener: () => void): unknown;
}

export interface ViewController {
  current(): ViewState;
  /** The window to show things in. There is one at a time. */
  attach(window: ViewWindow): void;
  /** From any view to any other; out of full screen by way of the normal window. */
  setMode(mode: ViewMode): void;
  /** Does `then` once the window is not full screen: a full-screen window must not be hidden. */
  leaveFullThen(then: () => void): void;
  /** Asks which display to use, then goes full screen there. */
  chooseFullScreenDisplay(): void;
  setMiniOnTop(onTop: boolean): void;
  setLyricsBeside(beside: boolean): void;
  setStripStays(stays: boolean): void;
  setFullVideo(fullVideo: FullVideo): void;
  /** What the normal window needs at least. One that is smaller grows. */
  setNormalMinimum(minimum: Size): void;
  /** A display was connected or disconnected. */
  displaysChanged(): void;
}

export interface ViewOptions {
  store: Pick<Store, 'getSetting' | 'setSetting'>;
  normalMinimum: Size;
  /** Where the three buttons are. macOS forgets it while they are hidden. */
  buttons: { x: number; y: number };
  displays: () => ViewDisplay[];
  /** The display most of `bounds` is on. */
  displayOf: (bounds: Box) => ViewDisplay;
  /** Lets the user pick one (a menu). `chosen` may never be called. */
  askForDisplay: (
    displays: readonly ViewDisplay[],
    checkedId: number | null,
    chosen: (display: ViewDisplay) => void,
  ) => void;
  /** The window is on top in every view: the smoke check's is. */
  alwaysOnTop?: boolean;
  onChange: (state: ViewState) => void;
}

/** The key in the store's `settings` table. */
export const VIEW_SETTINGS_KEY = 'view';

const MINI_MARGIN = 16;

interface Saved {
  miniOnTop: boolean;
  lyricsBeside: boolean;
  stripStays: boolean;
  fullVideo: FullVideo;
  mini: Box | null;
  /** By id, or by name when the id is gone: macOS may number a display anew. */
  display: { id: number; label: string } | null;
}

export function createViewController(options: ViewOptions): ViewController {
  const { store, displays, displayOf, askForDisplay, onChange } = options;
  const alwaysOnTop = options.alwaysOnTop ?? false;

  let saved = read();
  let { normalMinimum } = options;
  let state: ViewState = {
    ...INITIAL_VIEW,
    miniOnTop: saved.miniOnTop,
    lyricsBeside: saved.lyricsBeside,
    stripStays: saved.stripStays,
    fullVideo: saved.fullVideo,
    manyDisplays: displays().length > 1,
  };
  let window: ViewWindow | null = null;
  /** Where the normal window goes back to after the mini player or another display. */
  let home: Box | null = null;
  /** Full screen was asked for and macOS is still on its way there. */
  let goingFull = false;
  /** What to do once macOS has left full screen, which takes it about a second. */
  let afterFull: (() => void) | null = null;

  function read(): Saved {
    try {
      return parseSaved(store.getSetting(VIEW_SETTINGS_KEY));
    } catch {
      return parseSaved(undefined);
    }
  }

  function save(change: Partial<Saved>): void {
    saved = { ...saved, ...change };
    try {
      store.setSetting(VIEW_SETTINGS_KEY, saved as unknown as JsonValue);
    } catch {
      // Remembered for this session only.
    }
  }

  function update(change: Partial<ViewState>): void {
    state = { ...state, ...change };
    onChange(state);
  }

  function usable(): ViewWindow | null {
    return window === null || window.isDestroyed() ? null : window;
  }

  /** `bounds`, moved onto a display if the one it was on is gone or has changed. */
  function onScreen(bounds: Box): Box {
    return fitInto(bounds, displayOf(bounds).workArea);
  }

  function applyNormalMinimum(target: ViewWindow): void {
    target.setMinimumSize(normalMinimum.width, normalMinimum.height);
    const bounds = target.getBounds();
    const width = Math.max(bounds.width, normalMinimum.width);
    const height = Math.max(bounds.height, normalMinimum.height);
    if (width === bounds.width && height === bounds.height) return;
    target.setBounds(onScreen({ ...bounds, width, height }));
  }

  function enterFull(display: ViewDisplay | null): void {
    const target = usable();
    if (target === null || state.mode !== 'normal') return;
    if (display !== null) {
      const bounds = target.getBounds();
      if (displayOf(bounds).id !== display.id) {
        home = bounds;
        target.setBounds(centredIn(display.workArea, bounds));
      }
    }
    goingFull = true;
    target.setFullScreen(true);
  }

  function chooseFullScreenDisplay(): void {
    if (usable() === null || state.mode !== 'normal') return;
    const all = displays();
    askForDisplay(all, findDisplay(all, saved.display)?.id ?? null, (display) => {
      save({ display: { id: display.id, label: display.label } });
      enterFull(display);
    });
  }

  function enterMini(target: ViewWindow): void {
    if (goingFull || target.isFullScreen()) return;
    const bounds = target.getBounds();
    home = bounds;
    const smallest = miniWindowSize(MINI_PLAYER_MIN_WIDTH);
    target.setFullScreenable(false);
    target.setMaximizable(false);
    target.setWindowButtonVisibility?.(false);
    target.setMinimumSize(smallest.width, smallest.height);
    target.setAspectRatio(16 / 9, MINI_EXTRA);
    target.setBounds(
      saved.mini === null ? miniCorner(displayOf(bounds).workArea) : onScreen(saved.mini),
    );
    target.setAlwaysOnTop(alwaysOnTop || state.miniOnTop, 'floating');
    update({ mode: 'mini' });
  }

  function leaveMini(target: ViewWindow): void {
    target.setAlwaysOnTop(alwaysOnTop);
    target.setAspectRatio(0);
    if (home !== null) target.setBounds(onScreen(home));
    home = null;
    applyNormalMinimum(target);
    target.setWindowButtonVisibility?.(true);
    target.setWindowButtonPosition?.(options.buttons);
    target.setMaximizable(true);
    target.setFullScreenable(true);
    update({ mode: 'normal' });
  }

  /** Does `then` at once, or once the window has left full screen. */
  function leaveFullThen(then: () => void): void {
    const target = usable();
    if (target === null || state.mode !== 'full') {
      then();
      return;
    }
    afterFull = then;
    target.setFullScreen(false);
  }

  function rememberMini(target: ViewWindow): void {
    if (state.mode === 'mini' && !target.isDestroyed()) save({ mini: target.getBounds() });
  }

  return {
    current: () => state,

    attach(next) {
      window = next;
      applyNormalMinimum(next);
      next.on('enter-full-screen', () => {
        goingFull = false;
        update({ mode: 'full' });
      });
      next.on('leave-full-screen', () => {
        goingFull = false;
        if (home !== null) next.setBounds(onScreen(home));
        home = null;
        applyNormalMinimum(next);
        update({ mode: 'normal' });
        const then = afterFull;
        afterFull = null;
        then?.();
      });
      next.on('moved', () => {
        rememberMini(next);
      });
      next.on('resized', () => {
        rememberMini(next);
      });
      next.once('closed', () => {
        if (window !== next) return;
        window = null;
        home = null;
        goingFull = false;
        afterFull = null;
        state = { ...state, mode: 'normal' };
      });
    },

    setMode(mode) {
      const target = usable();
      if (target === null || mode === state.mode) return;
      if (mode === 'normal') {
        if (state.mode === 'mini') leaveMini(target);
        else target.setFullScreen(false);
      } else if (mode === 'mini') {
        // From full screen too (the menu bar and the hotkeys can ask for it there).
        leaveFullThen(() => {
          enterMini(target);
        });
      } else {
        if (state.mode === 'mini') leaveMini(target);
        if (displays().length < 2) enterFull(null);
        else {
          const remembered = findDisplay(displays(), saved.display);
          if (remembered === null) chooseFullScreenDisplay();
          else enterFull(remembered);
        }
      }
    },

    leaveFullThen,

    chooseFullScreenDisplay,

    setMiniOnTop(miniOnTop) {
      if (miniOnTop === state.miniOnTop) return;
      save({ miniOnTop });
      if (state.mode === 'mini') usable()?.setAlwaysOnTop(alwaysOnTop || miniOnTop, 'floating');
      update({ miniOnTop });
    },

    setLyricsBeside(lyricsBeside) {
      if (lyricsBeside === state.lyricsBeside) return;
      save({ lyricsBeside });
      update({ lyricsBeside });
    },

    setStripStays(stripStays) {
      if (stripStays === state.stripStays) return;
      save({ stripStays });
      update({ stripStays });
    },

    setFullVideo(fullVideo) {
      if (fullVideo === state.fullVideo) return;
      save({ fullVideo });
      update({ fullVideo });
    },

    setNormalMinimum(minimum) {
      normalMinimum = minimum;
      const target = usable();
      if (target !== null && state.mode === 'normal' && !goingFull) applyNormalMinimum(target);
    },

    displaysChanged() {
      const manyDisplays = displays().length > 1;
      if (manyDisplays !== state.manyDisplays) update({ manyDisplays });
    },
  };
}

function findDisplay(
  displays: readonly ViewDisplay[],
  wanted: Saved['display'],
): ViewDisplay | null {
  if (wanted === null) return null;
  return (
    displays.find(({ id }) => id === wanted.id) ??
    displays.find(({ label }) => label !== '' && label === wanted.label) ??
    null
  );
}

/** Moved inside `area`, and made smaller only if it is larger than that. */
export function fitInto(bounds: Box, area: Box): Box {
  const width = Math.min(bounds.width, area.width);
  const height = Math.min(bounds.height, area.height);
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width,
    height,
  };
}

function centredIn(area: Box, { width, height }: Box): Box {
  return fitInto(
    {
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 2),
      width,
      height,
    },
    area,
  );
}

/** The mini player's first place: the bottom right corner. */
function miniCorner(area: Box): Box {
  const size = miniWindowSize(MINI_PLAYER_WIDTH);
  return {
    x: area.x + area.width - size.width - MINI_MARGIN,
    y: area.y + area.height - size.height - MINI_MARGIN,
    ...size,
  };
}

/** Field by field, so that one damaged value does not lose the others. */
function parseSaved(value: unknown): Saved {
  const fields = (typeof value === 'object' && value !== null ? value : {}) as Partial<
    Record<keyof Saved, unknown>
  >;
  return {
    miniOnTop: typeof fields.miniOnTop === 'boolean' ? fields.miniOnTop : INITIAL_VIEW.miniOnTop,
    lyricsBeside:
      typeof fields.lyricsBeside === 'boolean' ? fields.lyricsBeside : INITIAL_VIEW.lyricsBeside,
    stripStays:
      typeof fields.stripStays === 'boolean' ? fields.stripStays : INITIAL_VIEW.stripStays,
    // Also for a choice this version does not know, which a later one may have stored.
    fullVideo: isFullVideo(fields.fullVideo) ? fields.fullVideo : INITIAL_VIEW.fullVideo,
    mini: parseMini(fields.mini),
    display: parseDisplay(fields.display),
  };
}

/** The width is the user's. The height goes with it: an earlier version's strip was lower. */
function parseMini(value: unknown): Box | null {
  if (typeof value !== 'object' || value === null) return null;
  const { x, y, width, height } = value as Record<string, unknown>;
  const smallest = miniWindowSize(MINI_PLAYER_MIN_WIDTH);
  if (!isWhole(x) || !isWhole(y) || !isWhole(width) || !isWhole(height)) return null;
  if (width < smallest.width) return null;
  return { x, y, ...miniWindowSize(width - MINI_EXTRA.width) };
}

function parseDisplay(value: unknown): Saved['display'] {
  if (typeof value !== 'object' || value === null) return null;
  const { id, label } = value as Record<string, unknown>;
  return typeof id === 'number' && typeof label === 'string' ? { id, label } : null;
}

function isWhole(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

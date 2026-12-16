/**
 * The one window with the player, as the menu bar, the hotkeys and the Dock see it: shown,
 * hidden or not there yet. Closing it hides it, so that the player keeps its video and vibes
 * stays in the menu bar; only quitting destroys it. While it is hidden the player is paused, as
 * for any window that cannot be seen (window-shown.ts).
 *
 * `away` is what the rest of the app asks: nobody can be watching, because the window is hidden,
 * minimized or was never opened. A window that is covered or on another Space is not away: it
 * may be back any moment.
 *
 * No Electron import: the window and the app come in as the few methods used.
 */
import type { ViewController } from './view';

export interface HideableWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
  isFocused(): boolean;
  isAlwaysOnTop(): boolean;
  show(): void;
  hide(): void;
  restore(): void;
  focus(): void;
  on(event: 'close', listener: (event: { preventDefault: () => void }) => void): unknown;
  once(event: 'closed' | 'show', listener: () => void): unknown;
}

export interface MainWindowKeeper {
  show: () => void;
  hide: () => void;
  /** The hotkey: hides a window that is in front, and brings any other to the front. */
  toggle: () => void;
  away: () => boolean;
  /** The app is quitting: the window may close now. */
  letClose: () => void;
}

export interface MainWindowOptions {
  /** Makes the window. It shows itself once its page has been drawn. */
  open: () => HideableWindow;
  view: Pick<ViewController, 'leaveFullThen'>;
  /** Brings the app to the front: a hotkey is pressed while another app is. */
  activate: () => void;
  /** The window has been hidden: gives the keyboard back to the app that had it. */
  onHidden: () => void;
}

export function createMainWindowKeeper(options: MainWindowOptions): MainWindowKeeper {
  let window: HideableWindow | null = null;
  /** Opened, and its page not drawn yet: not visible, but on its way. */
  let opening = false;
  let closing = false;

  function usable(): HideableWindow | null {
    return window === null || window.isDestroyed() ? null : window;
  }

  function open(): void {
    const next = options.open();
    window = next;
    opening = true;
    next.once('show', () => {
      opening = false;
    });
    next.on('close', (event) => {
      if (closing) return;
      event.preventDefault();
      hide();
    });
    next.once('closed', () => {
      if (window === next) window = null;
    });
  }

  function show(): void {
    const target = usable();
    if (target === null) {
      open();
      return;
    }
    options.activate();
    if (target.isMinimized()) target.restore();
    target.show();
    target.focus();
  }

  function hide(): void {
    options.view.leaveFullThen(() => {
      const target = usable();
      if (target === null) return;
      // It may never have been seen: opened behind an app in full screen, say.
      opening = false;
      target.hide();
      options.onHidden();
    });
  }

  function away(): boolean {
    const target = usable();
    if (target === null) return true;
    return !opening && (!target.isVisible() || target.isMinimized());
  }

  return {
    show,
    hide,
    toggle() {
      const target = usable();
      const inFront = !away() && target !== null && (target.isFocused() || target.isAlwaysOnTop());
      if (inFront) hide();
      else show();
    },
    away,
    letClose() {
      closing = true;
    },
  };
}

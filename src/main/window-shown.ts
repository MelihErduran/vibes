/**
 * Is the window shown and not minimized, according to the window itself?
 *
 * The UI needs this from the main process because the page's own `document.visibilityState`
 * cannot be trusted on macOS. Electron updates it only when the window's on-screen state
 * changes, so a window that is shown while it cannot be seen (on another Space, behind a
 * full-screen app) reports "visible", and hiding it then changes nothing: measured in M0, a
 * video kept playing in a hidden window (docs/DECISIONS.md, D-015). YouTube allows no
 * background playback, so the player may play only while this AND the page say visible.
 *
 * No Electron import: the window comes in as the few methods used, which keeps this testable.
 */

type StateEvent = 'show' | 'hide' | 'minimize' | 'restore';

export interface WindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
}

export interface WatchableWindow extends WindowLike {
  on(event: StateEvent, listener: () => void): unknown;
  once(event: 'closed', listener: () => void): unknown;
}

export function isWindowShown(window: WindowLike): boolean {
  return !window.isDestroyed() && window.isVisible() && !window.isMinimized();
}

export interface WindowShownWatcher {
  /** The answer right now, read from the window. */
  current(): boolean;
  stop(): void;
}

/**
 * How often the window is re-read when no event announced a change. The events are hints at
 * best: on macOS "show" and "hide" follow the window's occlusion state, fire in bursts around
 * minimize and restore, and do not fire at all for a window that was never on screen.
 */
export const WINDOW_SHOWN_POLL_MS = 500;

/** Calls `onChange` whenever the answer changes, until the window closes or `stop()` is called. */
export function watchWindowShown(
  window: WatchableWindow,
  onChange: (shown: boolean) => void,
): WindowShownWatcher {
  let last = isWindowShown(window);
  let stopped = false;

  const read = (): boolean => {
    const now = isWindowShown(window);
    if (now !== last && !stopped) {
      last = now;
      onChange(now);
    }
    return now;
  };

  const timer = setInterval(read, WINDOW_SHOWN_POLL_MS);
  const stop = (): void => {
    stopped = true;
    clearInterval(timer);
  };

  const events: StateEvent[] = ['show', 'hide', 'minimize', 'restore'];
  for (const event of events) window.on(event, read);
  window.once('closed', stop);

  return { current: read, stop };
}

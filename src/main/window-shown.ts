/**
 * Is the window on screen, as far as the main process can tell? The UI lets the player play
 * only while this AND the page's own visibility say yes (docs/DECISIONS.md, D-015). YouTube
 * allows no background playback, so when in doubt the answer is no.
 *
 * Why the main process has to answer at all: on macOS the page's `document.visibilityState`
 * changes only when the window's on-screen state changes. A window that is shown where it
 * cannot be seen (behind a full-screen app, on another Space) reports "visible", and hiding it
 * then changes nothing: measured in M0, a video kept playing in a hidden window.
 *
 * The answer is yes only while both of these hold:
 *
 *   1. The window says it is shown: not destroyed, `isVisible()`, not minimized. Some changes
 *      send no event, so besides every event it is re-read every WINDOW_SHOWN_POLL_MS.
 *   2. The last of its `show` and `hide` events was `show`, counting from "not seen yet". On
 *      macOS Electron sends these when the window server says the window became visible or
 *      stopped being visible (its occlusion state), not when our code calls show() or hide().
 *      They come in bursts (a minimize can send minimize, hide, show, hide), and in every state
 *      recorded in M0 the last event of a burst matched the window server. None at all comes
 *      for a window that is shown where it cannot be seen, which is the point: a window that
 *      opens behind a full-screen app stays "not seen yet", and does not play, until macOS says
 *      it can be seen. On Windows and Linux the events only follow the window being shown and
 *      hidden, so this adds nothing to (1) there, but it is still true of a shown window.
 *
 * The events only reach a watcher that is listening, so attach it before the window is first
 * shown; a watcher attached later says no until the next `show`.
 *
 * A no is reported at once: pausing must never wait. A yes is reported only once it has held
 * for WINDOW_SHOWN_SETTLE_MS, so that a `show` in the middle of a burst cannot start the video.
 *
 * No Electron import: the window comes in as the few methods used, which keeps this testable.
 */

type StateEvent = 'show' | 'hide' | 'minimize' | 'restore';

/** The last of the window's `show` and `hide` events; `undefined` before the first one. */
export type LastShowHide = 'show' | 'hide' | undefined;

export interface WindowLike {
  isDestroyed(): boolean;
  isVisible(): boolean;
  isMinimized(): boolean;
}

export interface WatchableWindow extends WindowLike {
  on(event: StateEvent, listener: () => void): unknown;
  once(event: 'closed', listener: () => void): unknown;
  removeListener(event: StateEvent | 'closed', listener: () => void): unknown;
}

/**
 * The rule, given the last `show`/`hide` event. Only something listening to the window from
 * before it was shown knows that event, so outside tests use `watchWindowShown`.
 */
export function isWindowShown(window: WindowLike, lastShowHide: LastShowHide): boolean {
  // A destroyed window throws if asked anything else, so it is asked that first.
  if (window.isDestroyed() || lastShowHide !== 'show') return false;
  return window.isVisible() && !window.isMinimized();
}

export interface WindowShownWatcher {
  /**
   * The answer as reported to `onChange`, after re-reading the window (so a no found now is
   * reported, and returned, at once). Always false once the watcher has stopped.
   */
  current(): boolean;
  stop(): void;
}

/** How often the window is re-read when no event announced a change. */
export const WINDOW_SHOWN_POLL_MS = 500;

/**
 * How long a yes must hold before it is reported. Every burst recorded in M0 was over within
 * 12 ms, and in one of them the video started buffering on a `show` that a `hide` took back
 * 12 ms later. This is more than ten times that, and short next to the quarter of a second the
 * player itself takes to resume.
 */
export const WINDOW_SHOWN_SETTLE_MS = 200;

/** Calls `onChange` whenever the answer changes, until the window closes or `stop()` is called. */
export function watchWindowShown(
  window: WatchableWindow,
  onChange: (shown: boolean) => void,
): WindowShownWatcher {
  let lastShowHide: LastShowHide;
  let reported = false;
  let stopped = false;
  let settling: ReturnType<typeof setTimeout> | undefined;

  const cancelSettling = (): void => {
    if (settling === undefined) return;
    clearTimeout(settling);
    settling = undefined;
  };

  const confirmShown = (): void => {
    settling = undefined;
    // Read the window again rather than trust the reading that started the wait. If it now
    // says no, nothing was reported yet, so there is nothing to take back.
    if (!stopped && isWindowShown(window, lastShowHide)) {
      reported = true;
      onChange(true);
    }
  };

  /**
   * Re-reads the window. A no is reported now. A yes starts the settle wait, which is not
   * restarted by later readings that agree, so it is reported at most WINDOW_SHOWN_SETTLE_MS
   * after it began; any no on the way cancels it.
   */
  const update = (): void => {
    if (stopped) return;
    if (!isWindowShown(window, lastShowHide)) {
      cancelSettling();
      if (reported) {
        reported = false;
        onChange(false);
      }
    } else if (!reported && settling === undefined) {
      settling = setTimeout(confirmShown, WINDOW_SHOWN_SETTLE_MS);
    }
  };

  const listeners: [StateEvent, () => void][] = [
    [
      'show',
      () => {
        lastShowHide = 'show';
        update();
      },
    ],
    [
      'hide',
      () => {
        lastShowHide = 'hide';
        update();
      },
    ],
    ['minimize', update],
    ['restore', update],
  ];
  for (const [event, listener] of listeners) window.on(event, listener);
  const poll = setInterval(update, WINDOW_SHOWN_POLL_MS);

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    reported = false;
    clearInterval(poll);
    cancelSettling();
    for (const [event, listener] of listeners) window.removeListener(event, listener);
    window.removeListener('closed', stop);
  };
  window.once('closed', stop);

  return {
    current: () => {
      update();
      return reported;
    },
    stop,
  };
}

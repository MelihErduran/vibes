import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WINDOW_SHOWN_POLL_MS,
  WINDOW_SHOWN_SETTLE_MS,
  isWindowShown,
  watchWindowShown,
  type WatchableWindow,
} from './window-shown';

/**
 * A window whose state the test sets directly, with the events the watcher listens for. As on
 * macOS, setting the state sends no event: the test emits the events macOS would send.
 */
function fakeWindow(initial = { visible: true, minimized: false }) {
  const listeners = new Map<string, (() => void)[]>();
  const state = { ...initial, destroyed: false };
  const add = (event: string, listener: () => void): void => {
    listeners.set(event, [...(listeners.get(event) ?? []), listener]);
  };
  const window: WatchableWindow = {
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    on: add,
    once: add,
    removeListener(event, listener) {
      listeners.set(
        event,
        (listeners.get(event) ?? []).filter((each) => each !== listener),
      );
    },
  };
  const emit = (...events: string[]): void => {
    for (const event of events) {
      for (const listener of listeners.get(event) ?? []) listener();
    }
  };
  const listenerCount = (): number =>
    [...listeners.values()].reduce((sum, each) => sum + each.length, 0);
  return { window, state, emit, listenerCount };
}

describe('isWindowShown', () => {
  it('is true only for a visible, unminimized window whose last show/hide event was show', () => {
    const shown = fakeWindow({ visible: true, minimized: false }).window;
    expect(isWindowShown(shown, 'show')).toBe(true);
    expect(isWindowShown(shown, 'hide')).toBe(false);
    expect(isWindowShown(shown, undefined)).toBe(false);
    expect(isWindowShown(fakeWindow({ visible: false, minimized: false }).window, 'show')).toBe(
      false,
    );
    expect(isWindowShown(fakeWindow({ visible: true, minimized: true }).window, 'show')).toBe(
      false,
    );
  });

  it('is false for a destroyed window, without asking it anything else', () => {
    const { window, state } = fakeWindow();
    state.destroyed = true;
    window.isVisible = () => {
      throw new Error('Object has been destroyed');
    };
    expect(isWindowShown(window, 'show')).toBe(false);
  });
});

describe('watchWindowShown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A watched window that macOS has said is visible, with the answer already settled. */
  function shownWindow() {
    const fake = fakeWindow();
    const onChange = vi.fn();
    const watcher = watchWindowShown(fake.window, onChange);
    fake.emit('show');
    vi.advanceTimersByTime(WINDOW_SHOWN_SETTLE_MS);
    expect(onChange.mock.calls).toEqual([[true]]);
    onChange.mockClear();
    return { ...fake, onChange, watcher };
  }

  it('does not count the window as shown before its first show event', () => {
    // A window shown behind a full-screen app calls itself visible and gets no event at all.
    const { window } = fakeWindow({ visible: true, minimized: false });
    const onChange = vi.fn();
    const watcher = watchWindowShown(window, onChange);

    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 20);
    expect(watcher.current()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reports shown once the first show has held for the settle time, and not before', () => {
    const { window, emit } = fakeWindow();
    const onChange = vi.fn();
    const watcher = watchWindowShown(window, onChange);

    emit('show');
    vi.advanceTimersByTime(WINDOW_SHOWN_SETTLE_MS - 1);
    expect(watcher.current()).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onChange.mock.calls).toEqual([[true]]);
    expect(watcher.current()).toBe(true);
  });

  it('reports not shown at once, without waiting for anything', () => {
    const { state, emit, onChange } = shownWindow();

    state.minimized = true;
    emit('minimize');
    expect(onChange.mock.calls).toEqual([[false]]);
  });

  it('is not shown while the last event was hide, even though the window calls itself visible', () => {
    // Covered completely, or left behind on another Space: isVisible() stays true.
    const { state, emit, onChange, watcher } = shownWindow();

    emit('hide');
    expect(state.visible).toBe(true);
    expect(onChange.mock.calls).toEqual([[false]]);
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 20);
    expect(watcher.current()).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);

    emit('show');
    vi.advanceTimersByTime(WINDOW_SHOWN_SETTLE_MS);
    expect(onChange.mock.calls).toEqual([[false], [true]]);
  });

  it('settles every burst recorded in M0 on the right answer', () => {
    // The sequences are those of the M0 smoke runs (docs/DECISIONS.md, D-014 and D-015).
    const { state, emit, onChange, watcher } = shownWindow();
    const settle = (): boolean => {
      vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 4);
      return watcher.current();
    };

    // hide(): isVisible() is false at once, the hide event comes about 250 ms later.
    state.visible = false;
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS);
    emit('hide');
    expect(settle()).toBe(false);

    // showInactive() on screen: show.
    state.visible = true;
    emit('show');
    expect(settle()).toBe(true);

    // minimize(): minimize, hide, show, hide.
    state.minimized = true;
    emit('minimize', 'hide', 'show', 'hide');
    expect(settle()).toBe(false);

    // restore() on screen: restore, show.
    state.minimized = false;
    emit('restore', 'show');
    expect(settle()).toBe(true);

    // minimize(), the shorter burst: minimize, hide.
    state.minimized = true;
    emit('minimize', 'hide');
    expect(settle()).toBe(false);

    // restore() where macOS then says the window cannot be seen: restore, show, hide.
    state.minimized = false;
    emit('restore', 'show', 'hide');
    expect(settle()).toBe(false);

    // ...and the window being seen again later: show.
    emit('show');
    expect(settle()).toBe(true);

    expect(onChange.mock.calls).toEqual([[false], [true], [false], [true], [false], [true]]);
  });

  it('never reports a show that a hide takes back within the settle time', () => {
    // Recorded: restore, show, then hide 12 ms later, with the page already buffering.
    const { state, emit, onChange } = shownWindow();
    state.minimized = true;
    emit('minimize', 'hide');
    onChange.mockClear();

    state.minimized = false;
    emit('restore', 'show');
    vi.advanceTimersByTime(12);
    emit('hide');
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 4);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('starts the settle time again after a show is taken back', () => {
    const { window, emit } = fakeWindow();
    const onChange = vi.fn();
    watchWindowShown(window, onChange);

    emit('show');
    vi.advanceTimersByTime(12);
    emit('hide');
    vi.advanceTimersByTime(WINDOW_SHOWN_SETTLE_MS / 2);
    emit('show');
    vi.advanceTimersByTime(WINDOW_SHOWN_SETTLE_MS - 1);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onChange.mock.calls).toEqual([[true]]);
  });

  it('counts the settle time from the first yes, so more events cannot hold it off', () => {
    const { window, emit } = fakeWindow();
    const onChange = vi.fn();
    watchWindowShown(window, onChange);

    emit('show');
    vi.advanceTimersByTime(WINDOW_SHOWN_SETTLE_MS / 2);
    emit('show', 'restore');
    vi.advanceTimersByTime(WINDOW_SHOWN_SETTLE_MS / 2);
    expect(onChange.mock.calls).toEqual([[true]]);
  });

  it('notices, by polling, a change to not shown that no event announced', () => {
    const { state, onChange } = shownWindow();

    state.minimized = true;
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS);
    expect(onChange.mock.calls).toEqual([[false]]);

    state.visible = false;
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 10);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('notices, by polling, a change back to shown that no event announced, if the last event was show', () => {
    const { state, onChange } = shownWindow();
    state.visible = false;
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS);
    expect(onChange.mock.calls).toEqual([[false]]);

    state.visible = true;
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS + WINDOW_SHOWN_SETTLE_MS);
    expect(onChange.mock.calls).toEqual([[false], [true]]);
  });

  it('answers current() with what it has reported, after re-reading the window', () => {
    const { state, onChange, watcher } = shownWindow();
    expect(watcher.current()).toBe(true);

    state.visible = false;
    expect(watcher.current()).toBe(false);
    expect(onChange.mock.calls).toEqual([[false]]);
  });

  it('calls onChange only when the answer changes', () => {
    const { state, emit, onChange } = shownWindow();

    emit('show', 'restore', 'show');
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 10);
    expect(onChange).not.toHaveBeenCalled();

    state.minimized = true;
    emit('minimize', 'hide', 'hide', 'minimize');
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 10);
    expect(onChange.mock.calls).toEqual([[false]]);
  });

  it('stops when the window closes, removing its listeners and timers', () => {
    const { window, state, emit, listenerCount } = fakeWindow();
    const onChange = vi.fn();
    const watcher = watchWindowShown(window, onChange);
    emit('show');

    state.destroyed = true;
    emit('closed');
    expect(listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 4);
    expect(onChange).not.toHaveBeenCalled();
    expect(watcher.current()).toBe(false);
  });

  it('stops on stop(), removing its listeners and timers, and answers no from then on', () => {
    const { emit, onChange, watcher, listenerCount } = shownWindow();

    watcher.stop();
    expect(listenerCount()).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(watcher.current()).toBe(false);
    emit('hide', 'show');
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 4);
    expect(onChange).not.toHaveBeenCalled();
  });
});

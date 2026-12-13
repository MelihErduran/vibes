import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  WINDOW_SHOWN_POLL_MS,
  isWindowShown,
  watchWindowShown,
  type WatchableWindow,
} from './window-shown';

/** A window whose state the test sets directly, with the events the watcher listens for. */
function fakeWindow(initial = { visible: true, minimized: false }) {
  const listeners = new Map<string, (() => void)[]>();
  const state = { ...initial, destroyed: false };
  const window: WatchableWindow = {
    isDestroyed: () => state.destroyed,
    isVisible: () => state.visible,
    isMinimized: () => state.minimized,
    on(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
    once(event, listener) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
    },
  };
  const emit = (event: string): void => {
    for (const listener of listeners.get(event) ?? []) listener();
  };
  return { window, state, emit };
}

describe('isWindowShown', () => {
  it('is true only for a window that is visible and not minimized', () => {
    expect(isWindowShown(fakeWindow({ visible: true, minimized: false }).window)).toBe(true);
    expect(isWindowShown(fakeWindow({ visible: false, minimized: false }).window)).toBe(false);
    expect(isWindowShown(fakeWindow({ visible: true, minimized: true }).window)).toBe(false);
  });

  it('is false for a destroyed window, without asking it anything else', () => {
    const { window, state } = fakeWindow();
    state.destroyed = true;
    window.isVisible = () => {
      throw new Error('Object has been destroyed');
    };
    expect(isWindowShown(window)).toBe(false);
  });
});

describe('watchWindowShown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports a change as soon as an event announces it', () => {
    const { window, state, emit } = fakeWindow();
    const onChange = vi.fn();
    watchWindowShown(window, onChange);

    state.visible = false;
    emit('hide');
    expect(onChange).toHaveBeenLastCalledWith(false);

    state.visible = true;
    emit('show');
    expect(onChange).toHaveBeenLastCalledWith(true);

    state.minimized = true;
    emit('minimize');
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('reads the window instead of believing the event name', () => {
    // macOS sends "show" in the middle of a minimize, and "hide" right after a restore.
    const { window, state, emit } = fakeWindow();
    const onChange = vi.fn();
    watchWindowShown(window, onChange);

    state.minimized = true;
    emit('minimize');
    emit('show');
    emit('hide');
    expect(onChange.mock.calls).toEqual([[false]]);

    state.minimized = false;
    emit('restore');
    emit('show');
    emit('hide');
    expect(onChange.mock.calls).toEqual([[false], [true]]);
  });

  it('notices a change that no event announced', () => {
    // Measured: hiding a window that was never actually on screen fires no event at all.
    const { window, state } = fakeWindow();
    const onChange = vi.fn();
    watchWindowShown(window, onChange);

    state.visible = false;
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS);
    expect(onChange.mock.calls).toEqual([[false]]);

    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 10);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('answers current() from the window, and reports what it finds', () => {
    const { window, state } = fakeWindow();
    const onChange = vi.fn();
    const watcher = watchWindowShown(window, onChange);
    expect(watcher.current()).toBe(true);

    state.visible = false;
    expect(watcher.current()).toBe(false);
    expect(onChange.mock.calls).toEqual([[false]]);
  });

  it('stops when the window closes', () => {
    const { window, state, emit } = fakeWindow();
    const onChange = vi.fn();
    watchWindowShown(window, onChange);

    state.destroyed = true;
    emit('closed');
    vi.advanceTimersByTime(WINDOW_SHOWN_POLL_MS * 4);
    emit('hide');
    expect(onChange).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

import { describe, expect, it } from 'vitest';
import type { ViewState } from '@shared/view';
import { MEMORY, openDatabase } from './store/database';
import { createSqliteStore } from './store/sqlite-store';
import {
  createViewController,
  fitInto,
  VIEW_SETTINGS_KEY,
  type Box,
  type ViewDisplay,
  type ViewOptions,
  type ViewWindow,
} from './view';

const BUILT_IN: ViewDisplay = {
  id: 1,
  label: 'Built-in',
  workArea: { x: 0, y: 30, width: 1512, height: 950 },
};
const WIDE: ViewDisplay = {
  id: 2,
  label: 'Ultrawide',
  workArea: { x: 1512, y: 0, width: 5120, height: 1410 },
};
const HOME: Box = { x: 100, y: 100, width: 1280, height: 800 };
const NORMAL = { width: 520, height: 403 };
const BUTTONS = { x: 16, y: 14 };

/** A window that does as it is told, and goes full screen when the test says it has. */
class FakeWindow implements ViewWindow {
  bounds = HOME;
  minimum = { ...NORMAL };
  full = false;
  onTop = false;
  ratio = 0;
  buttons = true;
  buttonsAt: { x: number; y: number } | null = BUTTONS;
  destroyed = false;
  private readonly listeners = new Map<string, (() => void)[]>();

  isDestroyed = () => this.destroyed;
  isFullScreen = () => this.full;
  setFullScreen = (full: boolean) => {
    this.full = full;
  };
  getBounds = () => this.bounds;
  setBounds = (bounds: Box) => {
    this.bounds = bounds;
  };
  setMinimumSize = (width: number, height: number) => {
    this.minimum = { width, height };
  };
  setAspectRatio = (ratio: number) => {
    this.ratio = ratio;
  };
  setAlwaysOnTop = (onTop: boolean) => {
    this.onTop = onTop;
  };
  setFullScreenable = () => undefined;
  setMaximizable = () => undefined;
  setWindowButtonVisibility = (visible: boolean) => {
    this.buttons = visible;
    this.buttonsAt = null;
  };
  setWindowButtonPosition = (position: { x: number; y: number }) => {
    this.buttonsAt = position;
  };
  on = (event: string, listener: () => void) => {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  };
  once = this.on;
  emit(event: string): void {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }
}

function harness(more: Partial<ViewOptions> = {}, screens: ViewDisplay[] = [BUILT_IN]) {
  const store = more.store ?? createSqliteStore(openDatabase(MEMORY).db, {});
  const states: ViewState[] = [];
  const asked: { checkedId: number | null; choose: (display: ViewDisplay) => void }[] = [];
  const controller = createViewController({
    store,
    normalMinimum: NORMAL,
    buttons: BUTTONS,
    displays: () => screens,
    displayOf: ({ x }) =>
      screens.find(({ workArea }) => x >= workArea.x && x < workArea.x + workArea.width) ??
      BUILT_IN,
    askForDisplay: (_displays, checkedId, choose) => asked.push({ checkedId, choose }),
    onChange: (state) => states.push(state),
    ...more,
  });
  const window = new FakeWindow();
  controller.attach(window);
  return { controller, window, store, states, asked, screens };
}

describe('going from one view straight to another', () => {
  it('leaves full screen first, and is mini once macOS has left it', () => {
    const { controller, window } = harness();
    controller.setMode('full');
    window.emit('enter-full-screen');
    controller.setMode('mini');
    expect(window.full).toBe(false);
    expect(controller.current().mode).toBe('full');
    window.emit('leave-full-screen');
    expect(controller.current().mode).toBe('mini');
    expect(window.bounds.width).toBe(492);

    controller.setMode('full');
    expect(window.full).toBe(true);
    window.emit('enter-full-screen');
    expect(controller.current().mode).toBe('full');
    window.emit('leave-full-screen');
    expect(controller.current().mode).toBe('normal');
    expect(window.bounds).toEqual(HOME);
  });

  it('does something at once, or after full screen', () => {
    const { controller, window } = harness();
    const done: string[] = [];
    controller.leaveFullThen(() => done.push('at once'));
    expect(done).toEqual(['at once']);
    controller.setMode('full');
    window.emit('enter-full-screen');
    controller.leaveFullThen(() => done.push('after'));
    expect(done).toEqual(['at once']);
    window.emit('leave-full-screen');
    expect(done).toEqual(['at once', 'after']);
  });
});

describe('the mini player', () => {
  it('is a small window on top, in the corner, and leads back to where the window was', () => {
    const { controller, window, states } = harness();
    controller.setMode('mini');
    expect(window.bounds).toEqual({ x: 1004, y: 638, width: 492, height: 326 });
    expect(window.minimum).toEqual({ width: 372, height: 259 });
    expect(window).toMatchObject({ onTop: true, buttons: false, ratio: 16 / 9 });

    controller.setMode('normal');
    expect(window.bounds).toEqual(HOME);
    expect(window.minimum).toEqual(NORMAL);
    expect(window).toMatchObject({ onTop: false, buttons: true, buttonsAt: BUTTONS, ratio: 0 });
    expect(states.map(({ mode }) => mode)).toEqual(['mini', 'normal']);
  });

  it('remembers its place and whether it stays on top, also in the next run', () => {
    const first = harness();
    first.controller.setMode('mini');
    first.controller.setMiniOnTop(false);
    expect(first.window.onTop).toBe(false);
    const moved = { x: 40, y: 60, width: 652, height: 416 };
    first.window.bounds = moved;
    first.window.emit('moved');
    first.controller.setMode('normal');
    // Moving the normal window is not remembered as the mini player's place.
    first.window.emit('moved');

    const second = harness({ store: first.store });
    expect(second.controller.current()).toMatchObject({ mode: 'normal', miniOnTop: false });
    second.controller.setMode('mini');
    expect(second.window.bounds).toEqual(moved);
    expect(second.window.onTop).toBe(false);
  });

  it('fits its strip after a run whose strip was lower', () => {
    const { store } = harness();
    const mini = { x: 40, y: 60, width: 652, height: 410 };
    store.setSetting(VIEW_SETTINGS_KEY, { mini });
    const { controller, window } = harness({ store });
    controller.setMode('mini');
    expect(window.bounds).toEqual({ ...mini, height: 416 });
  });

  it('comes back onto a display when the one it was on is gone', () => {
    const { controller, window, store } = harness({}, [BUILT_IN, WIDE]);
    controller.setMode('mini');
    window.bounds = { x: 6000, y: 900, width: 492, height: 326 };
    window.emit('moved');

    const later = harness({ store });
    later.controller.setMode('mini');
    expect(later.window.bounds).toEqual({ x: 1020, y: 654, width: 492, height: 326 });
  });

  it('stays on top in every view when the run wants that', () => {
    const { controller, window } = harness({ alwaysOnTop: true });
    controller.setMode('mini');
    controller.setMiniOnTop(false);
    expect(window.onTop).toBe(true);
    controller.setMode('normal');
    expect(window.onTop).toBe(true);
  });
});

describe('the normal window’s minimum', () => {
  const MORE = { width: 520, height: 456 };
  const SMALL: Box = { x: 100, y: 540, width: 520, height: 403 };

  it('is there from the start, and a window that has become too small grows on its display', () => {
    const { controller, window } = harness({ normalMinimum: MORE });
    expect(window.minimum).toEqual(MORE);
    controller.setNormalMinimum(NORMAL);
    expect(window.minimum).toEqual(NORMAL);
    expect(window.bounds).toEqual(HOME);

    window.bounds = SMALL;
    controller.setNormalMinimum(MORE);
    expect(window.bounds).toEqual({ x: 100, y: 524, width: 520, height: 456 });
  });

  it('waits for the normal window', () => {
    const { controller, window } = harness();
    window.bounds = SMALL;
    controller.setMode('mini');
    const mini = window.minimum;
    controller.setNormalMinimum(MORE);
    expect(window.minimum).toEqual(mini);
    controller.setMode('normal');
    expect(window.minimum).toEqual(MORE);
    expect(window.bounds.height).toBe(456);

    controller.setMode('full');
    controller.setNormalMinimum(NORMAL);
    expect(window.minimum).toEqual(MORE);
    window.emit('enter-full-screen');
    window.emit('leave-full-screen');
    expect(window.minimum).toEqual(NORMAL);
  });
});

describe('full screen', () => {
  it('is in force when macOS says so, whoever asked', () => {
    const { controller, window } = harness();
    controller.setMode('full');
    expect(window.full).toBe(true);
    expect(controller.current().mode).toBe('normal');
    // On the way there, the mini player has to wait.
    controller.setMode('mini');
    expect(window.bounds).toEqual(HOME);
    window.emit('enter-full-screen');
    expect(controller.current().mode).toBe('full');

    controller.setMode('normal');
    expect(window.full).toBe(false);
    window.emit('leave-full-screen');
    expect(controller.current().mode).toBe('normal');

    window.emit('enter-full-screen');
    expect(controller.current().mode).toBe('full');
  });

  it('asks once which display, remembers it, and puts the window back afterwards', () => {
    const { controller, window, asked, store } = harness({}, [BUILT_IN, WIDE]);
    expect(controller.current().manyDisplays).toBe(true);
    controller.setMode('full');
    expect(window.full).toBe(false);
    expect(asked[0]?.checkedId).toBeNull();
    asked[0]?.choose(WIDE);
    expect(window.bounds).toEqual({ x: 3432, y: 305, width: 1280, height: 800 });
    expect(window.full).toBe(true);
    window.emit('enter-full-screen');
    window.full = false;
    window.emit('leave-full-screen');
    expect(window.bounds).toEqual(HOME);

    controller.setMode('full');
    expect(asked).toHaveLength(1);
    expect(window.bounds.x).toBe(3432);

    // Choosing again shows the last choice. A display that comes back with another id is known
    // by its name.
    const renumbered = harness({ store }, [BUILT_IN, { ...WIDE, id: 9 }]);
    renumbered.controller.chooseFullScreenDisplay();
    expect(renumbered.asked[0]?.checkedId).toBe(9);
  });

  it('asks nothing with one display, or when the chosen one is not connected', () => {
    const { controller, window, store } = harness({}, [BUILT_IN]);
    store.setSetting(VIEW_SETTINGS_KEY, { display: { id: 2, label: 'Ultrawide' } });
    controller.setMode('full');
    expect(window.full).toBe(true);
    expect(window.bounds).toEqual(HOME);
  });
});

describe('the rest of the view', () => {
  it('remembers lyrics beside the video, the strip that stays, and a video that fills', () => {
    const { controller, store, states } = harness();
    controller.setLyricsBeside(true);
    controller.setLyricsBeside(true);
    controller.setStripStays(true);
    controller.setStripStays(true);
    controller.setFullVideo('fill');
    controller.setFullVideo('fill');
    expect(states).toHaveLength(3);
    expect(harness({ store }).controller.current()).toMatchObject({
      lyricsBeside: true,
      stripStays: true,
      fullVideo: 'fill',
    });
  });

  it('shows the whole video when the stored choice is one it does not know', () => {
    const { store } = harness();
    for (const fullVideo of [undefined, true, 'more', { choice: 'fill' }]) {
      store.setSetting(VIEW_SETTINGS_KEY, { stripStays: true, ...(fullVideo && { fullVideo }) });
      expect(harness({ store }).controller.current()).toMatchObject({
        stripStays: true,
        fullVideo: 'fit',
      });
    }
  });

  it('reads damaged settings field by field', () => {
    const { store } = harness();
    store.setSetting(VIEW_SETTINGS_KEY, {
      lyricsBeside: true,
      miniOnTop: 'yes',
      mini: { x: 1, y: 2, width: 10, height: 10 },
      display: 3,
    });
    const { controller, window } = harness({ store });
    expect(controller.current()).toMatchObject({ lyricsBeside: true, miniOnTop: true });
    controller.setMode('mini');
    expect(window.bounds.width).toBe(492);
  });

  it('follows displays coming and going', () => {
    const { controller, screens, states } = harness();
    screens.push(WIDE);
    controller.displaysChanged();
    controller.displaysChanged();
    expect(states.map(({ manyDisplays }) => manyDisplays)).toEqual([true]);
  });

  it('starts over with the normal window when the window is closed', () => {
    const { controller, window } = harness();
    controller.setMode('mini');
    window.destroyed = true;
    window.emit('closed');
    expect(controller.current().mode).toBe('normal');
    controller.setMode('mini');
    expect(controller.current().mode).toBe('normal');
  });

  it('fits a window into a display', () => {
    const area = { x: 10, y: 20, width: 100, height: 80 };
    expect(fitInto({ x: 0, y: 0, width: 50, height: 50 }, area)).toEqual({
      x: 10,
      y: 20,
      width: 50,
      height: 50,
    });
    expect(fitInto({ x: 90, y: 90, width: 500, height: 50 }, area)).toEqual({
      x: 10,
      y: 50,
      width: 100,
      height: 50,
    });
  });
});

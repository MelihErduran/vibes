/** The app around the window: the window's keeper, the commands, the track gate and the setup. */
import { describe, expect, it, vi } from 'vitest';
import { INITIAL_MATCH_SNAPSHOT, type MatchSnapshot } from '@shared/match';
import { INITIAL_SHOWING } from '@shared/showing';
import { INITIAL_VIEW, type ViewMode } from '@shared/view';
import { createCommands } from './commands';
import { createMainWindowKeeper, type HideableWindow } from './main-window';
import {
  createSetup,
  SETUP_SETTINGS_KEY,
  setupModeFrom,
  TERMS_SETTINGS_KEY,
  type SetupOptions,
} from './setup';
import type { JsonValue } from './store/store';
import { createTrackGate } from './track-gate';

const TRACK = 'spotify:track:0TestTrack000000000000a';

class FakeWindow implements HideableWindow {
  visible = false;
  minimized = false;
  focused = false;
  onTop = false;
  destroyed = false;
  private readonly listeners = new Map<string, ((event: never) => void)[]>();

  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  isMinimized = () => this.minimized;
  isFocused = () => this.focused;
  isAlwaysOnTop = () => this.onTop;
  show = () => {
    this.visible = true;
    this.emit('show');
  };
  hide = () => {
    this.visible = false;
    this.focused = false;
  };
  restore = () => {
    this.minimized = false;
  };
  focus = () => {
    this.focused = true;
  };
  on = (event: string, listener: (event: never) => void) => {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
  };
  once = this.on;
  emit(event: string, payload?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload as never);
  }
  /** Cmd+W, or the red button. */
  close(): void {
    const preventDefault = vi.fn();
    this.emit('close', { preventDefault });
    if (preventDefault.mock.calls.length > 0) return;
    this.destroyed = true;
    this.emit('closed');
  }
}

function keeper() {
  const windows: FakeWindow[] = [];
  const onHidden = vi.fn();
  const activate = vi.fn();
  const kept = createMainWindowKeeper({
    open: () => {
      const window = new FakeWindow();
      windows.push(window);
      return window;
    },
    view: {
      leaveFullThen: (then) => {
        then();
      },
    },
    activate,
    onHidden,
  });
  return { kept, windows, onHidden, activate };
}

describe('the main window', () => {
  it('is hidden by closing it, and is the same one when shown again', () => {
    const { kept, windows, onHidden } = keeper();
    expect(kept.away()).toBe(true);
    kept.show();
    const [window] = windows;
    // On its way: its page is being drawn, and the song for it should be looked up.
    expect(kept.away()).toBe(false);
    window?.show();
    window?.close();
    expect(window).toMatchObject({ destroyed: false, visible: false });
    expect(onHidden).toHaveBeenCalledOnce();
    expect(kept.away()).toBe(true);
    kept.show();
    expect(windows).toHaveLength(1);
    expect(window).toMatchObject({ visible: true, focused: true });
  });

  it('really closes when the app quits, and opens anew if asked after all', () => {
    const { kept, windows } = keeper();
    kept.show();
    windows[0]?.show();
    kept.letClose();
    windows[0]?.close();
    expect(windows[0]?.destroyed).toBe(true);
    expect(kept.away()).toBe(true);
    kept.show();
    expect(windows).toHaveLength(2);
  });

  it('is hidden by the hotkey when in front or on top, and brought to the front otherwise', () => {
    const { kept, windows, activate } = keeper();
    kept.toggle();
    const window = windows[0];
    if (window === undefined) throw new Error('no window');
    window.show();
    // In view, but another app is in front.
    kept.toggle();
    expect(window).toMatchObject({ visible: true, focused: true });
    expect(activate).toHaveBeenCalledOnce();
    kept.toggle();
    expect(window.visible).toBe(false);
    kept.toggle();
    window.focused = false;
    window.onTop = true;
    kept.toggle();
    expect(window.visible).toBe(false);
    window.visible = true;
    window.minimized = true;
    expect(kept.away()).toBe(true);
    kept.toggle();
    expect(window).toMatchObject({ visible: true, minimized: false });
  });
});

describe('the commands', () => {
  const matched = {
    ...INITIAL_MATCH_SNAPSHOT,
    match: { status: 'matched', trackUri: TRACK, video: { videoId: 'AAAAAAAAAA1' } },
  } as unknown as MatchSnapshot;

  interface RigOptions {
    away?: boolean;
    ready?: boolean;
    match?: MatchSnapshot;
    cover?: boolean;
    song?: string | null;
  }

  function rig(options: RigOptions = {}) {
    let mode: ViewMode = 'normal';
    let away = options.away ?? false;
    const calls: string[] = [];
    const commands = createCommands({
      window: {
        show: () => {
          away = false;
          calls.push('show');
        },
        hide: () => calls.push('hide'),
        toggle: () => calls.push('toggle'),
        away: () => away,
        letClose: () => undefined,
      },
      view: {
        current: () => ({ ...INITIAL_VIEW, mode }),
        setMode: (next) => {
          mode = next;
          calls.push(next);
        },
      },
      match: {
        current: () => options.match ?? matched,
        wrongVideo: (trackUri, videoId) => calls.push(`wrong ${trackUri} ${videoId}`),
        nudgeOffset: (_trackUri, videoId, seconds) =>
          calls.push(`nudge ${videoId} ${String(seconds)}`),
      },
      showing: {
        current: () => ({
          ...INITIAL_SHOWING,
          trackUri: options.song === undefined ? TRACK : options.song,
        }),
        cover: () => options.cover ?? false,
        toggleCover: () => calls.push('cover'),
      },
      ready: () => options.ready ?? true,
    });
    return { commands, calls };
  }

  it('enter a view and leave it again', () => {
    const { commands, calls } = rig();
    commands.run('mini');
    commands.run('full-screen');
    commands.run('full-screen');
    commands.run('toggle-window');
    expect(calls).toEqual(['mini', 'full', 'normal', 'toggle']);
  });

  it('show a hidden window in the view asked for, even if it was hidden in it', () => {
    const { commands, calls } = rig({ away: true });
    commands.run('mini');
    expect(calls).toEqual(['show', 'mini']);
    const again = rig({ away: true });
    again.commands.run('mini');
    again.commands.run('mini');
    expect(again.calls).toEqual(['show', 'mini', 'normal']);
  });

  it('act on the video that shows', () => {
    const { commands, calls } = rig();
    expect(commands.hasVideo()).toBe(true);
    commands.run('wrong-video');
    commands.run('nudge-back');
    commands.run('nudge-ahead');
    expect(calls).toEqual([
      `wrong ${TRACK} AAAAAAAAAA1`,
      'nudge AAAAAAAAAA1 -0.1',
      'nudge AAAAAAAAAA1 0.1',
    ]);
  });

  it('leave a video alone that nobody can see, or that is not there', () => {
    for (const options of [
      { away: true },
      { match: INITIAL_MATCH_SNAPSHOT },
      { ready: false },
      { cover: true },
    ]) {
      const { commands, calls } = rig(options);
      expect(commands.hasVideo()).toBe(false);
      commands.run('wrong-video');
      commands.run('nudge-ahead');
      expect(calls).toEqual([]);
    }
  });

  it('switch between the cover and the video of a song that can be seen', () => {
    const { commands, calls } = rig({ match: INITIAL_MATCH_SNAPSHOT });
    expect(commands.hasSong()).toBe(true);
    commands.run('cover');
    expect(calls).toEqual(['cover']);
    for (const options of [{ away: true }, { ready: false }, { song: null }]) {
      const none = rig(options);
      expect(none.commands.hasSong()).toBe(false);
      none.commands.run('cover');
      expect(none.calls).toEqual([]);
    }
  });

  it('only show and hide the window until vibes is set up', () => {
    const { commands, calls } = rig({ ready: false });
    commands.run('mini');
    commands.run('full-screen');
    commands.run('toggle-window');
    expect(calls).toEqual(['toggle']);
  });
});

describe('the track gate', () => {
  function rig() {
    const state = { away: false, cover: false };
    const video: (string | null)[] = [];
    const lyrics: (string | null)[] = [];
    const gate = createTrackGate<string>({
      away: () => state.away,
      cover: () => state.cover,
      findVideo: (track) => video.push(track),
      findLyrics: (track) => lyrics.push(track),
    });
    return { state, video, lyrics, gate };
  }

  it('holds a new song while the window is away, and passes the latest when it is back', () => {
    const { state, video, lyrics, gate } = rig();
    gate.onTrack('a');
    state.away = true;
    // The window is back before the song changed: its video is still there.
    gate.onBack();
    expect(video).toEqual(['a']);
    gate.onTrack('b');
    gate.onTrack('c');
    expect(gate.holding()).toBe(true);
    expect(video).toEqual(['a', null, null]);
    state.away = false;
    gate.onBack();
    gate.onBack();
    expect(video).toEqual(['a', null, null, 'c']);
    expect(lyrics).toEqual(video);
    expect(gate.holding()).toBe(false);
  });

  it('holds nothing when there is no song', () => {
    const { state, video, gate } = rig();
    state.away = true;
    gate.onTrack('a');
    gate.onTrack(null);
    gate.onBack();
    expect(video).toEqual([null, null]);
  });

  it('looks for lyrics only while the cover shows, and for the video once it is wanted', () => {
    const { state, video, lyrics, gate } = rig();
    state.cover = true;
    gate.onTrack('a');
    expect(video).toEqual([null]);
    expect(lyrics).toEqual(['a']);
    gate.onShowing(); // another choice, such as the lyrics' times
    expect(video).toEqual([null]);
    state.cover = false;
    gate.onShowing();
    gate.onShowing();
    expect(video).toEqual([null, 'a']);
    expect(lyrics).toEqual(['a']);
  });

  it('keeps a video that was found before the cover was chosen', () => {
    const { state, video, gate } = rig();
    gate.onTrack('a');
    state.cover = true;
    gate.onShowing();
    state.cover = false;
    gate.onShowing();
    expect(video).toEqual(['a']);
  });

  it('looks for no video of a held song whose cover shows', () => {
    const { state, video, lyrics, gate } = rig();
    state.away = true;
    state.cover = true;
    gate.onTrack('a');
    state.away = false;
    gate.onBack();
    expect(video).toEqual([null, null]);
    expect(lyrics).toEqual([null, 'a']);
    // Chosen while the window was away: nothing was held back for it then.
    state.cover = false;
    gate.onShowing();
    expect(video).toEqual([null, null, 'a']);
  });
});

describe('the first-run setup', () => {
  /** `terms`: what is stored as the terms accepted, or null for nothing. */
  function rig(stored: unknown, mode: SetupOptions['mode'] = 'stored', terms: unknown = 1) {
    const store = new Map<string, unknown>([[SETUP_SETTINGS_KEY, stored]]);
    if (terms !== null) store.set(TERMS_SETTINGS_KEY, terms);
    const startSpotify = vi.fn();
    const steps: string[] = [];
    const setup = createSetup({
      store: {
        getSetting: (key) => store.get(key) as JsonValue | undefined,
        setSetting: (key, value) => store.set(key, value),
      },
      mode,
      startSpotify,
      onChange: (step) => steps.push(step),
    });
    return { setup, startSpotify, steps, store };
  }

  it('asks Spotify nothing until Continue, and is done once', () => {
    const { setup, startSpotify, steps, store } = rig(undefined, 'stored', null);
    expect(setup.current()).toBe('welcome');
    expect(setup.accepted()).toBe(false);
    expect(startSpotify).not.toHaveBeenCalled();
    setup.next('welcome');
    expect(store.get(TERMS_SETTINGS_KEY)).toBe(1);
    expect(setup.accepted()).toBe(true);
    setup.next('welcome'); // a double click
    expect(setup.current()).toBe('spotify');
    expect(startSpotify).toHaveBeenCalledOnce();
    setup.next('spotify');
    expect(store.get(SETUP_SETTINGS_KEY)).toBeUndefined();
    setup.next('key');
    setup.next('done');
    expect(steps).toEqual(['spotify', 'key', 'done']);
    expect(store.get(SETUP_SETTINGS_KEY)).toBe('done');
    expect(startSpotify).toHaveBeenCalledOnce();
  });

  it('accepts the terms for the demo without moving on, and moves on once it is over', () => {
    const { setup, startSpotify, steps, store } = rig(undefined, 'stored', null);
    setup.demoEnded(); // no demo was watched: nothing moves
    expect(setup.agreeForDemo('spotify')).toBe(false); // a step it does not show
    expect(setup.accepted()).toBe(false);
    expect(setup.agreeForDemo('welcome')).toBe(true);
    expect(setup.accepted()).toBe(true);
    expect(store.get(TERMS_SETTINGS_KEY)).toBe(1);
    expect(setup.current()).toBe('welcome');
    expect(startSpotify).not.toHaveBeenCalled();
    expect(steps).toEqual([]);

    setup.demoEnded();
    expect(setup.current()).toBe('spotify');
    expect(startSpotify).toHaveBeenCalledOnce();
    setup.demoEnded(); // a step that accepts nothing: it stays
    expect(setup.current()).toBe('spotify');
    expect(setup.agreeForDemo('spotify')).toBe(false);

    const done = rig('done', 'stored', 0);
    expect(done.setup.agreeForDemo('terms')).toBe(true);
    done.setup.demoEnded();
    expect(done.setup.current()).toBe('done');
    expect(done.steps).toEqual(['done']);
  });

  it('does not come again, unless asked to', () => {
    expect(rig('done').startSpotify).toHaveBeenCalledOnce();
    expect(rig('done').setup.current()).toBe('done');
    expect(rig('done', 'show').setup.current()).toBe('welcome');
    expect(rig(undefined, 'skip').startSpotify).toHaveBeenCalledOnce();
  });

  it('asks someone who is done to accept terms they have not accepted, and nothing else', () => {
    for (const terms of [null, 0, '1']) {
      const { setup, startSpotify, steps, store } = rig('done', 'stored', terms);
      expect(setup.current()).toBe('terms');
      expect(setup.accepted()).toBe(false);
      expect(startSpotify).not.toHaveBeenCalled();
      setup.next('welcome'); // a step it does not show
      expect(setup.current()).toBe('terms');
      setup.next('terms');
      setup.next('terms');
      expect(steps).toEqual(['done']);
      expect(store.get(TERMS_SETTINGS_KEY)).toBe(1);
      expect(startSpotify).toHaveBeenCalledOnce();
      expect(setup.accepted()).toBe(true);
    }
  });

  it('starts over when the terms were accepted but the setup was left halfway', () => {
    expect(rig(undefined, 'stored', 1).setup.current()).toBe('welcome');
  });

  it('asks again when it cannot read what was stored', () => {
    const setup = createSetup({
      store: {
        getSetting: () => {
          throw new Error('locked');
        },
        setSetting: () => {
          throw new Error('locked');
        },
      },
      mode: 'stored',
      startSpotify: vi.fn(),
      onChange: vi.fn(),
    });
    expect(setup.current()).toBe('welcome');
    setup.next('welcome');
    expect(setup.current()).toBe('spotify');
  });

  it('stays out of the way of the checks', () => {
    expect(setupModeFrom({}, false)).toBe('stored');
    expect(setupModeFrom({}, true)).toBe('skip');
    expect(setupModeFrom({ VIBES_RESOLVER: 'fixed' }, false)).toBe('skip');
    expect(setupModeFrom({ VIBES_SETUP: 'show' }, false)).toBe('show');
  });
});

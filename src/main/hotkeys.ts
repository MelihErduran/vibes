/**
 * The global hotkeys (src/shared/hotkeys.ts): registered with macOS, and kept in the store's
 * `settings` table. They work while another app is in front, which is what they are for.
 *
 * What is stored are the user's choices, one by one, so that a command added in a later version
 * starts with its default. A choice that cannot be read counts as not made. No Electron import:
 * `globalShortcut` comes in as the two methods used.
 */
import {
  DEFAULT_HOTKEYS,
  HOTKEY_COMMANDS,
  isAccelerator,
  type Hotkey,
  type HotkeyCommand,
  type Hotkeys,
} from '@shared/hotkeys';
import type { Store } from './store/store';

/** The key in the store's `settings` table. */
export const HOTKEYS_SETTINGS_KEY = 'hotkeys';

export interface Shortcuts {
  /** False when macOS refuses: something else holds it. */
  register(accelerator: string, run: () => void): boolean;
  unregister(accelerator: string): void;
}

export interface HotkeysOptions {
  store: Pick<Store, 'getSetting' | 'setSetting'>;
  shortcuts: Shortcuts;
  run: (command: HotkeyCommand) => void;
}

export interface HotkeysOwner {
  current(): Hotkeys;
  /** Null turns it off. A shortcut another command has moves to this one, and that one is off. */
  set(command: HotkeyCommand, accelerator: string | null): void;
  /** Every command back to its default. */
  reset(): void;
  /** While the settings window records one: pressing a hotkey must reach the window, not act. */
  pause(paused: boolean): void;
  stop(): void;
}

type Choices = Partial<Record<HotkeyCommand, string | null>>;

export function createHotkeys({ store, shortcuts, run }: HotkeysOptions): HotkeysOwner {
  let choices = read();
  let hotkeys: Hotkeys = everyCommand(() => ({ accelerator: null, status: 'off' }));
  let registered: string[] = [];
  let paused = false;
  registerAll();

  function read(): Choices {
    let stored: unknown;
    try {
      stored = store.getSetting(HOTKEYS_SETTINGS_KEY);
    } catch {
      return {};
    }
    if (typeof stored !== 'object' || stored === null) return {};
    const given = stored as Record<string, unknown>;
    const kept: Choices = {};
    for (const command of HOTKEY_COMMANDS) {
      const choice = given[command];
      if (choice === null || isAccelerator(choice)) kept[command] = choice;
    }
    return kept;
  }

  function choiceOf(command: HotkeyCommand): string | null {
    const choice = choices[command];
    return choice === undefined ? DEFAULT_HOTKEYS[command] : choice;
  }

  function unregisterAll(): void {
    for (const accelerator of registered) shortcuts.unregister(accelerator);
    registered = [];
  }

  function registerAll(): void {
    unregisterAll();
    hotkeys = everyCommand((command) => {
      const accelerator = choiceOf(command);
      if (accelerator === null) return { accelerator, status: 'off' };
      const on =
        !registered.includes(accelerator) &&
        shortcuts.register(accelerator, () => {
          run(command);
        });
      if (on) registered.push(accelerator);
      return { accelerator, status: on ? 'on' : 'taken' };
    });
  }

  function change(next: Choices): void {
    choices = next;
    try {
      store.setSetting(HOTKEYS_SETTINGS_KEY, next);
    } catch {
      // In force for this session only.
    }
    registerAll();
    // Registered to learn whether macOS takes it, but not yet to act.
    if (paused) unregisterAll();
  }

  return {
    current: () => hotkeys,
    set(command, accelerator) {
      const next: Choices = { ...choices, [command]: accelerator };
      for (const other of HOTKEY_COMMANDS) {
        if (other !== command && accelerator !== null && choiceOf(other) === accelerator) {
          next[other] = null;
        }
      }
      change(next);
    },
    reset() {
      change({});
    },
    pause(next) {
      if (next === paused) return;
      paused = next;
      if (paused) unregisterAll();
      else registerAll();
    },
    stop: unregisterAll,
  };
}

function everyCommand(make: (command: HotkeyCommand) => Hotkey): Hotkeys {
  return Object.fromEntries(HOTKEY_COMMANDS.map((command) => [command, make(command)])) as Record<
    HotkeyCommand,
    Hotkey
  >;
}

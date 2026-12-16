/** The words of the settings window. Pure. */
import { HOTKEY_COMMANDS, shortcutText, type Hotkey, type HotkeyCommand } from '@shared/hotkeys';

export const HOTKEY_LABELS: Readonly<Record<HotkeyCommand, string>> = {
  'toggle-window': 'Show or hide vibes',
  mini: 'Mini player',
  'full-screen': 'Full screen',
  cover: 'Cover or video',
  'wrong-video': 'Wrong video',
  'nudge-back': 'Video 0.1 s earlier',
  'nudge-ahead': 'Video 0.1 s later',
};

/** The order they are listed in. */
export const HOTKEY_ORDER: readonly HotkeyCommand[] = HOTKEY_COMMANDS;

export const RECORDING = 'Press the keys…';

/** What the button of a shortcut says. */
export function hotkeyButton({ accelerator }: Hotkey): string {
  return accelerator === null ? 'None' : shortcutText(accelerator);
}

/** Next to a shortcut that needs a word, and null for one that just works. */
export function hotkeyNote({ status }: Hotkey): string | null {
  return status === 'taken' ? 'In use by macOS or another app' : null;
}

/** When the keys pressed cannot be a shortcut. */
export const NOT_A_SHORTCUT = 'Use at least two of ⌃ ⌥ ⇧ ⌘ with a key, or a function key';

export const OPEN_AT_LOGIN_IN_DEV = 'Only in the packaged app';

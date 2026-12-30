/** The words of the settings window, and of the key guide it shares with the setup. Pure. */
import { HOTKEY_COMMANDS, shortcutText, type Hotkey, type HotkeyCommand } from '@shared/hotkeys';
import type { HelpTopic } from '@shared/ipc';
import type { ThemeName } from '@shared/theme';

export const SETTINGS_TEXT = { title: 'Settings' } as const;

/** The themes' names and the words around them (D-079). Drafts for Melih to change. */
export const THEME_LABELS: Readonly<Record<ThemeName, string>> = {
  'album-art': 'Album art',
  graphite: 'Graphite',
  blue: 'Blue',
  green: 'Green',
  amber: 'Amber',
  rose: 'Rose',
  own: 'Your own',
};

export const THEME_TEXT = {
  heading: 'Theme',
  own: 'Your own colour',
  help:
    'Album art takes the colours of the song’s cover. A colour of your own is made lighter ' +
    'where it has to be, so that everything stays readable.',
} as const;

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

/** One step to a YouTube API key, with the page of the Google Cloud console it is taken on. */
export interface KeyGuideStep {
  text: string;
  button: string;
  topic: HelpTopic;
}

/**
 * The way to a key in three steps (D-069), each with a button that opens its page. Drafts for
 * Melih to change.
 */
export const KEY_GUIDE: readonly KeyGuideStep[] = [
  {
    text: 'Create a project in the Google Cloud console. Any name will do.',
    button: 'New project',
    topic: 'cloud-project',
  },
  {
    text: 'Enable the YouTube Data API v3 for that project.',
    button: 'The API',
    topic: 'cloud-enable-api',
  },
  {
    text: 'Create an API key, let it use only YouTube Data API v3, and copy it.',
    button: 'Credentials',
    topic: 'cloud-credentials',
  },
];

export const KEY_GUIDE_TEXT = {
  /** Above the steps in Settings, folded away. */
  summary: 'How to get a key',
  /** Under the steps. */
  free: 'It is free: Google gives each project 100 searches a day.',
  more: 'Google’s own guide',
  checkAgain: 'Check again',
  checking: 'Checking…',
} as const;

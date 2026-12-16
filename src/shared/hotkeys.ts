/**
 * Global hotkeys: which commands can have one, and how a shortcut is written. The main process
 * registers them with macOS (src/main/hotkeys.ts); the settings window shows and records them.
 *
 * A shortcut is kept as an Electron accelerator in one fixed spelling, such as
 * `Control+Alt+Command+V`, and shown as macOS writes it: ⌃⌥⌘V. Pure.
 */

export const HOTKEY_COMMANDS = [
  'toggle-window',
  'mini',
  'full-screen',
  'cover',
  'wrong-video',
  'nudge-back',
  'nudge-ahead',
] as const;
export type HotkeyCommand = (typeof HOTKEY_COMMANDS)[number];

export type HotkeyChoices = Readonly<Record<HotkeyCommand, string | null>>;

/** Melih's choice (D-054), but for the cover's, which came later (D-061). */
export const DEFAULT_HOTKEYS: HotkeyChoices = {
  'toggle-window': 'Control+Alt+Command+V',
  mini: 'Control+Alt+Command+M',
  'full-screen': 'Control+Alt+Command+F',
  cover: 'Control+Alt+Command+C',
  'wrong-video': 'Control+Alt+Command+X',
  'nudge-back': 'Control+Alt+Command+J',
  'nudge-ahead': 'Control+Alt+Command+K',
};

/** In the order macOS writes them. */
const MODIFIERS = [
  ['Control', '⌃'],
  ['Alt', '⌥'],
  ['Shift', '⇧'],
  ['Command', '⌘'],
] as const;
type Modifier = (typeof MODIFIERS)[number][0];

/** `KeyboardEvent.code` to the accelerator's name, and the sign shown when it is another. */
const OTHER_KEYS: Readonly<Record<string, { key: string; sign?: string }>> = {
  ArrowLeft: { key: 'Left', sign: '←' },
  ArrowRight: { key: 'Right', sign: '→' },
  ArrowUp: { key: 'Up', sign: '↑' },
  ArrowDown: { key: 'Down', sign: '↓' },
  Space: { key: 'Space' },
  Minus: { key: '-' },
  Equal: { key: '=' },
  BracketLeft: { key: '[' },
  BracketRight: { key: ']' },
  Semicolon: { key: ';' },
  Quote: { key: "'" },
  Comma: { key: ',' },
  Period: { key: '.' },
  Slash: { key: '/' },
  Backslash: { key: '\\' },
  Backquote: { key: '`' },
};
const SIGNS = new Map(Object.values(OTHER_KEYS).map(({ key, sign }) => [key, sign ?? key]));

const isFunctionKey = (key: string): boolean => /^F([1-9]|1\d|20)$/.test(key);
const isKey = (key: string): boolean =>
  /^[A-Z0-9]$/.test(key) || isFunctionKey(key) || SIGNS.has(key);

function keyOf(code: string): string | null {
  const plain = /^(?:Key|Digit)([A-Z0-9])$/.exec(code)?.[1];
  if (plain !== undefined) return plain;
  return isFunctionKey(code) ? code : (OTHER_KEYS[code]?.key ?? null);
}

/**
 * A shortcut that works everywhere must not take one that apps use: it needs two modifiers, one
 * of them not Shift, unless it is a function key.
 */
function isAllowed(modifiers: readonly Modifier[], key: string): boolean {
  if (isFunctionKey(key)) return true;
  return modifiers.length >= 2;
}

interface Shortcut {
  modifiers: Modifier[];
  key: string;
}

function parse(accelerator: string): Shortcut | null {
  const parts = accelerator.split('+');
  const key = parts.pop();
  if (key === undefined || !isKey(key)) return null;
  const modifiers = MODIFIERS.map(([name]) => name).filter((name) => parts.includes(name));
  // Unknown or repeated parts, or another order: not a spelling this file makes.
  if (modifiers.join('+') !== parts.join('+')) return null;
  return isAllowed(modifiers, key) ? { modifiers, key } : null;
}

export function isAccelerator(value: unknown): value is string {
  return typeof value === 'string' && parse(value) !== null;
}

/** `⌃⌥⌘V`; empty for something that is not a shortcut. */
export function shortcutText(accelerator: string): string {
  const shortcut = parse(accelerator);
  if (shortcut === null) return '';
  const signs = MODIFIERS.filter(([name]) => shortcut.modifiers.includes(name));
  return signs.map(([, sign]) => sign).join('') + (SIGNS.get(shortcut.key) ?? shortcut.key);
}

/** The parts of a `KeyboardEvent` that matter. */
export interface KeyPress {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

/**
 * The shortcut a key press makes: null while only modifiers are down, and no accelerator when it
 * is one vibes does not take. By `code`, the key's place, because ⌥ changes what it types.
 */
export function acceleratorFor(press: KeyPress): { accelerator: string | null } | null {
  if (/^(Control|Alt|Shift|Meta)/.test(press.code) || press.code === 'CapsLock') return null;
  const key = keyOf(press.code);
  if (key === null) return { accelerator: null };
  const down: Record<Modifier, boolean> = {
    Control: press.ctrlKey,
    Alt: press.altKey,
    Shift: press.shiftKey,
    Command: press.metaKey,
  };
  const modifiers = MODIFIERS.map(([name]) => name).filter((name) => down[name]);
  return { accelerator: isAllowed(modifiers, key) ? [...modifiers, key].join('+') : null };
}

/**
 * Whether macOS took a shortcut: `taken` when it refused, because something else holds it. `off`
 * has none. macOS does not say when another app merely listens for the same keys.
 */
export type HotkeyStatus = 'on' | 'off' | 'taken';

export interface Hotkey {
  accelerator: string | null;
  status: HotkeyStatus;
}

export type Hotkeys = Readonly<Record<HotkeyCommand, Hotkey>>;

export function isHotkeyCommand(value: unknown): value is HotkeyCommand {
  return HOTKEY_COMMANDS.some((command) => command === value);
}

export function parseHotkeys(value: unknown): Hotkeys | null {
  if (typeof value !== 'object' || value === null) return null;
  const given = value as Record<string, unknown>;
  const entries: [HotkeyCommand, Hotkey][] = [];
  for (const command of HOTKEY_COMMANDS) {
    const hotkey = parseHotkey(given[command]);
    if (hotkey === null) return null;
    entries.push([command, hotkey]);
  }
  return Object.fromEntries(entries) as Record<HotkeyCommand, Hotkey>;
}

function parseHotkey(value: unknown): Hotkey | null {
  if (typeof value !== 'object' || value === null) return null;
  const { accelerator, status } = value as Record<string, unknown>;
  if (status === 'off') return accelerator === null ? { accelerator, status } : null;
  if (status !== 'on' && status !== 'taken') return null;
  return isAccelerator(accelerator) ? { accelerator, status } : null;
}

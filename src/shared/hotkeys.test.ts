import { describe, expect, it } from 'vitest';
import {
  acceleratorFor,
  DEFAULT_HOTKEYS,
  HOTKEY_COMMANDS,
  isAccelerator,
  parseHotkeys,
  shortcutText,
  type KeyPress,
} from './hotkeys';

function press(code: string, held = ''): KeyPress {
  return {
    code,
    ctrlKey: held.includes('⌃'),
    altKey: held.includes('⌥'),
    shiftKey: held.includes('⇧'),
    metaKey: held.includes('⌘'),
  };
}

describe('a shortcut', () => {
  it('is recorded by the key’s place, in one spelling, and shown as macOS writes it', () => {
    expect(acceleratorFor(press('KeyV', '⌘⌥⌃'))).toEqual({ accelerator: 'Control+Alt+Command+V' });
    expect(shortcutText('Control+Alt+Command+V')).toBe('⌃⌥⌘V');
    expect(acceleratorFor(press('ArrowLeft', '⇧⌘'))).toEqual({ accelerator: 'Shift+Command+Left' });
    expect(shortcutText('Shift+Command+Left')).toBe('⇧⌘←');
    expect(acceleratorFor(press('Digit1', '⌃⌥'))).toEqual({ accelerator: 'Control+Alt+1' });
    expect(acceleratorFor(press('F6'))).toEqual({ accelerator: 'F6' });
  });

  it('waits while only modifiers are down', () => {
    expect(acceleratorFor(press('AltLeft', '⌥'))).toBeNull();
    expect(acceleratorFor(press('MetaRight', '⌘⌃'))).toBeNull();
  });

  it('may not be one that apps use, or that types', () => {
    for (const [code, held] of [
      ['KeyC', '⌘'],
      ['KeyV', ''],
      ['KeyV', '⇧'],
      ['KeyV', '⌥'],
      ['Tab', '⌃⌥'],
      ['IntlBackslash', '⌃⌥'],
    ] as const) {
      expect(acceleratorFor(press(code, held)), `${held}${code}`).toEqual({ accelerator: null });
    }
  });

  it('read back is checked: spelling, order, keys and modifiers', () => {
    for (const command of HOTKEY_COMMANDS) {
      expect(isAccelerator(DEFAULT_HOTKEYS[command])).toBe(true);
    }
    for (const bad of [
      '',
      'V',
      'Command+V',
      'Command+Control+V',
      'Control+Alt+Enter',
      'Fn+Alt+V',
    ]) {
      expect(isAccelerator(bad), bad).toBe(false);
      expect(shortcutText(bad)).toBe('');
    }
    expect(isAccelerator(null)).toBe(false);
  });
});

describe('the hotkeys that cross to the settings window', () => {
  const on = { accelerator: 'Control+Alt+V', status: 'on' };
  const all = (hotkey: unknown) => Object.fromEntries(HOTKEY_COMMANDS.map((c) => [c, hotkey]));

  it('need every command, with a shortcut unless off', () => {
    expect(parseHotkeys(all(on))).toEqual(all(on));
    expect(parseHotkeys(all({ accelerator: null, status: 'off' }))).not.toBeNull();
    expect(parseHotkeys({ ...all(on), mini: undefined })).toBeNull();
    expect(parseHotkeys(all({ accelerator: null, status: 'on' }))).toBeNull();
    expect(parseHotkeys(all({ accelerator: 'Control+Alt+V', status: 'off' }))).toBeNull();
    expect(parseHotkeys(all({ accelerator: 'V', status: 'on' }))).toBeNull();
  });
});

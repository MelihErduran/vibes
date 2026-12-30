import { describe, expect, it } from 'vitest';
import { parseAppSettings, parseSetupStep } from './app-settings';
import { HOTKEY_COMMANDS } from './hotkeys';
import { DEFAULT_THEME } from './theme';

const hotkeys = Object.fromEntries(
  HOTKEY_COMMANDS.map((command) => [command, { accelerator: null, status: 'off' }]),
);

describe('the settings on the bridge', () => {
  it('are taken as a whole or not at all', () => {
    const whole = {
      openAtLogin: null,
      hotkeys,
      youtubeControls: true,
      debugPanel: false,
      theme: DEFAULT_THEME,
    };
    expect(parseAppSettings({ ...whole, extra: 1 })).toEqual(whole);
    for (const bad of [
      null,
      {},
      { openAtLogin: true },
      { ...whole, openAtLogin: 1 },
      { ...whole, hotkeys: {} },
      { ...whole, youtubeControls: undefined },
      { ...whole, debugPanel: 'on' },
      { ...whole, theme: undefined },
      { ...whole, theme: { ...DEFAULT_THEME, name: 'light' } },
    ])
      expect(parseAppSettings(bad)).toBeNull();
  });

  it('know the setup steps', () => {
    expect(parseSetupStep('key')).toBe('key');
    expect(parseSetupStep('finished')).toBeNull();
    expect(parseSetupStep(undefined)).toBeNull();
  });
});

import { describe, expect, it } from 'vitest';
import { parseAppSettings, parseSetupStep } from './app-settings';
import { HOTKEY_COMMANDS } from './hotkeys';

const hotkeys = Object.fromEntries(
  HOTKEY_COMMANDS.map((command) => [command, { accelerator: null, status: 'off' }]),
);

describe('the settings on the bridge', () => {
  it('are taken as a whole or not at all', () => {
    expect(parseAppSettings({ openAtLogin: null, hotkeys })).toEqual({
      openAtLogin: null,
      hotkeys,
    });
    for (const bad of [
      null,
      {},
      { openAtLogin: true },
      { openAtLogin: 1, hotkeys },
      { openAtLogin: true, hotkeys: {} },
    ])
      expect(parseAppSettings(bad)).toBeNull();
  });

  it('know the setup steps', () => {
    expect(parseSetupStep('key')).toBe('key');
    expect(parseSetupStep('finished')).toBeNull();
    expect(parseSetupStep(undefined)).toBeNull();
  });
});

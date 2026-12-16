/**
 * The settings window's settings (src/shared/app-settings.ts): open at login, and the hotkeys.
 *
 * Open at login is macOS's own setting (System Settings > General > Login Items), read when asked
 * for and never stored here, so that the two cannot disagree.
 */
import type { AppSettings } from '@shared/app-settings';
import type { HotkeyCommand } from '@shared/hotkeys';
import type { HotkeysOwner } from './hotkeys';

export interface LoginItem {
  /** Null where vibes cannot be a login item: in development. */
  get(): boolean | null;
  set(open: boolean): void;
}

export interface AppSettingsOwner {
  current(): AppSettings;
  setOpenAtLogin(open: boolean): void;
  setHotkey(command: HotkeyCommand, accelerator: string | null): void;
  resetHotkeys(): void;
  recordHotkey(recording: boolean): void;
}

export interface AppSettingsOptions {
  login: LoginItem;
  hotkeys: HotkeysOwner;
  onChange: (settings: AppSettings) => void;
}

export function createAppSettings({
  login,
  hotkeys,
  onChange,
}: AppSettingsOptions): AppSettingsOwner {
  const current = (): AppSettings => ({ openAtLogin: login.get(), hotkeys: hotkeys.current() });
  return {
    current,
    setOpenAtLogin(open) {
      if (login.get() === null) return;
      login.set(open);
      // What macOS made of it, which may not be what was asked.
      onChange(current());
    },
    setHotkey(command, accelerator) {
      hotkeys.set(command, accelerator);
      onChange(current());
    },
    resetHotkeys() {
      hotkeys.reset();
      onChange(current());
    },
    recordHotkey(recording) {
      hotkeys.pause(recording);
    },
  };
}

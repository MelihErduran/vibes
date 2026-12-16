/**
 * The settings of the app as a whole (src/shared/app-settings.ts): open at login, the hotkeys, and
 * YouTube's own controls.
 *
 * Open at login is macOS's own setting (System Settings > General > Login Items), read when asked
 * for and never stored here, so that the two cannot disagree.
 */
import type { AppSettings } from '@shared/app-settings';
import type { HotkeyCommand } from '@shared/hotkeys';
import type { HotkeysOwner } from './hotkeys';
import type { Store } from './store/store';

const YOUTUBE_CONTROLS_KEY = 'youtube-controls';

export interface LoginItem {
  /** Null where vibes cannot be a login item: in development. */
  get(): boolean | null;
  set(open: boolean): void;
}

export interface AppSettingsOwner {
  current(): AppSettings;
  setOpenAtLogin(open: boolean): void;
  setYouTubeControls(show: boolean): void;
  setHotkey(command: HotkeyCommand, accelerator: string | null): void;
  resetHotkeys(): void;
  recordHotkey(recording: boolean): void;
}

export interface AppSettingsOptions {
  login: LoginItem;
  hotkeys: HotkeysOwner;
  store: Pick<Store, 'getSetting' | 'setSetting'>;
  onChange: (settings: AppSettings) => void;
}

export function createAppSettings({
  login,
  hotkeys,
  store,
  onChange,
}: AppSettingsOptions): AppSettingsOwner {
  let youtubeControls = readYouTubeControls(store);
  const current = (): AppSettings => ({
    openAtLogin: login.get(),
    hotkeys: hotkeys.current(),
    youtubeControls,
  });
  return {
    current,
    setOpenAtLogin(open) {
      if (login.get() === null) return;
      login.set(open);
      // What macOS made of it, which may not be what was asked.
      onChange(current());
    },
    setYouTubeControls(show) {
      if (show === youtubeControls) return;
      youtubeControls = show;
      try {
        store.setSetting(YOUTUBE_CONTROLS_KEY, show);
      } catch (error) {
        console.error('[settings] YouTube’s controls: not stored:', error);
      }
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

/** Off until asked for, and where what is stored cannot be read. */
function readYouTubeControls(store: AppSettingsOptions['store']): boolean {
  try {
    return store.getSetting(YOUTUBE_CONTROLS_KEY) === true;
  } catch {
    return false;
  }
}

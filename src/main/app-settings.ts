/**
 * The settings of the app as a whole (src/shared/app-settings.ts): open at login, the hotkeys,
 * YouTube's own controls, the debug panel and the theme.
 *
 * Open at login is macOS's own setting (System Settings > General > Login Items), read when asked
 * for and never stored here, so that the two cannot disagree.
 */
import type { AppSettings } from '@shared/app-settings';
import type { HotkeyCommand } from '@shared/hotkeys';
import { DEFAULT_THEME, isSameTheme, themeFrom, type Theme } from '@shared/theme';
import type { HotkeysOwner } from './hotkeys';
import type { JsonValue, Store } from './store/store';

const YOUTUBE_CONTROLS_KEY = 'youtube-controls';
const DEBUG_PANEL_KEY = 'debug-panel';
const THEME_KEY = 'theme';

export interface LoginItem {
  /** Null where vibes cannot be a login item: in development. */
  get(): boolean | null;
  set(open: boolean): void;
}

export interface AppSettingsOwner {
  current(): AppSettings;
  setOpenAtLogin(open: boolean): void;
  setYouTubeControls(show: boolean): void;
  setDebugPanel(show: boolean): void;
  setTheme(theme: Theme): void;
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
  let youtubeControls = readSwitch(store, YOUTUBE_CONTROLS_KEY);
  let debugPanel = readSwitch(store, DEBUG_PANEL_KEY);
  let theme = readTheme(store);
  const current = (): AppSettings => ({
    openAtLogin: login.get(),
    hotkeys: hotkeys.current(),
    youtubeControls,
    debugPanel,
    theme,
  });
  const keep = (key: string, value: JsonValue, name: string): void => {
    try {
      store.setSetting(key, value);
    } catch (error) {
      console.error(`[settings] ${name}: not stored:`, error);
    }
  };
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
      keep(YOUTUBE_CONTROLS_KEY, show, 'YouTube’s controls');
      onChange(current());
    },
    setDebugPanel(show) {
      if (show === debugPanel) return;
      debugPanel = show;
      keep(DEBUG_PANEL_KEY, show, 'the debug panel');
      onChange(current());
    },
    setTheme(next) {
      if (isSameTheme(next, theme)) return;
      theme = next;
      keep(THEME_KEY, { name: next.name, own: next.own }, 'the theme');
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
function readSwitch(store: AppSettingsOptions['store'], key: string): boolean {
  try {
    return store.getSetting(key) === true;
  } catch {
    return false;
  }
}

function readTheme(store: AppSettingsOptions['store']): Theme {
  try {
    return themeFrom(store.getSetting(THEME_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

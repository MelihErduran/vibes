/**
 * The settings window: an ordinary small window with the same page as the main one, which draws
 * the settings for its address (src/renderer/src/main.tsx). It has no player. Opening it again
 * brings the one there is to the front.
 */
import { BrowserWindow } from 'electron';
import { APP_NAME } from '@shared/app-identity';
import { SETTINGS_HASH } from '@shared/app-settings';

export interface SettingsWindowOptions {
  preload: string;
  /** URL of the UI page. */
  url: string;
  onClosed: () => void;
}

export function createSettingsWindow({ preload, url, onClosed }: SettingsWindowOptions): {
  open: () => void;
} {
  let window: BrowserWindow | null = null;
  return {
    open() {
      if (window !== null && !window.isDestroyed()) {
        window.show();
        window.focus();
        return;
      }
      const next = new BrowserWindow({
        width: 560,
        height: 760,
        useContentSize: true,
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        show: false,
        title: `${APP_NAME} Settings`,
        backgroundColor: '#111114',
        webPreferences: {
          preload,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          spellcheck: false,
        },
      });
      window = next;
      next.once('ready-to-show', () => {
        next.show();
      });
      next.once('closed', () => {
        window = null;
        onClosed();
      });
      void next.loadURL(`${url}#${SETTINGS_HASH}`);
    },
  };
}

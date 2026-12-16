import { BrowserWindow } from 'electron';
import { APP_NAME } from '@shared/app-identity';

export interface MainWindowOptions {
  preload: string;
  /** URL of the UI page. */
  url: string;
  /** Show the window without taking focus (used by the smoke check). */
  inactive?: boolean;
}

/**
 * Smallest window that still leaves room for a 16:9 player of at least 356x200, the minimum
 * YouTube allows (the player viewport must be at least 200 px on each side). The arithmetic is
 * in src/renderer/src/styles.css: below the stage there are 171 px of fixed rows (the strip, two
 * control rows, the debug panel) and a 32 px title bar, so 200 + 171 + 32 = 403.
 */
const MIN_WIDTH = 520;
const MIN_HEIGHT = 403;

export function createMainWindow({
  preload,
  url,
  inactive = false,
}: MainWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    show: false,
    title: APP_NAME,
    backgroundColor: '#08080a',
    webPreferences: {
      preload,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  // Audio always stays in Spotify. The player is muted through the IFrame API as well; this
  // makes silence a property of the window rather than of a script behaving.
  window.webContents.setAudioMuted(true);

  window.once('ready-to-show', () => {
    if (inactive) window.showInactive();
    else window.show();
  });

  void window.loadURL(url);
  return window;
}

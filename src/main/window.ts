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
 * in src/renderer/src/styles.css: under the player there are 30 px that name YouTube, below the
 * stage 193 px of fixed rows (the strip and the gaps around it, two control rows, the debug
 * panel) and above it a 40 px title bar, so 200 + 30 + 193 + 40 = 463. The mini player has a minimum of its own
 * (src/main/view.ts).
 */
export const WINDOW_MINIMUM = { width: 520, height: 463 } as const;

export function createMainWindow({
  preload,
  url,
  inactive = false,
}: MainWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: WINDOW_MINIMUM.width,
    minHeight: WINDOW_MINIMUM.height,
    show: false,
    title: APP_NAME,
    // The page draws the title bar's row itself, so that the mini player can do without one: a
    // window cannot gain or lose its frame later, and a second window would load the player anew.
    titleBarStyle: 'hidden',
    // In the middle of that row, which is 40 px high.
    trafficLightPosition: { x: 16, y: 14 },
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

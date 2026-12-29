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
 * in src/renderer/src/styles.css: the title bar, the line under the player and the strip with the
 * gaps around it take 164 px, so 364 is the least. 63 more show part of the strip's drawer while it
 * is open; it scrolls. The debug panel takes another 53 while it shows. src/main/view.ts gives the
 * window its minimum; the mini player has one of its own there.
 */
export function windowMinimum(debugPanel: boolean): { width: number; height: number } {
  return { width: 520, height: debugPanel ? 480 : 427 };
}

/** The three buttons, in the middle of the title bar's row, which is 40 px high. */
export const WINDOW_BUTTONS = { x: 16, y: 14 } as const;

export function createMainWindow({
  preload,
  url,
  inactive = false,
}: MainWindowOptions): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    title: APP_NAME,
    // The page draws the title bar's row itself, so that the mini player can do without one: a
    // window cannot gain or lose its frame later, and a second window would load the player anew.
    titleBarStyle: 'hidden',
    trafficLightPosition: WINDOW_BUTTONS,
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

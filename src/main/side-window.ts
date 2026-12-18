/**
 * A window beside the main one, with the same page, preload and bridge: the page draws what its
 * address asks for (src/renderer/src/Root.tsx). It has no player, so there is still one. Opening
 * it again brings the one there is to the front; closing it closes it.
 */
import { BrowserWindow } from 'electron';

export interface SideWindowOptions {
  preload: string;
  /** URL of the UI page. */
  url: string;
  /** The part of the address after the `#` that says which page this is. */
  hash: string;
  title: string;
  width: number;
  height: number;
  /** A window that can be resized has a smallest size; one without this cannot be. */
  minimum?: { width: number; height: number };
  onClosed?: () => void;
}

export interface SideWindow {
  open: () => void;
}

export function createSideWindow(options: SideWindowOptions): SideWindow {
  const { preload, url, hash, title, width, height, minimum, onClosed } = options;
  let window: BrowserWindow | null = null;
  return {
    open() {
      if (window !== null && !window.isDestroyed()) {
        window.show();
        window.focus();
        return;
      }
      const next = new BrowserWindow({
        width,
        height,
        useContentSize: true,
        resizable: minimum !== undefined,
        ...(minimum === undefined ? {} : { minWidth: minimum.width, minHeight: minimum.height }),
        maximizable: minimum !== undefined,
        fullscreenable: false,
        show: false,
        title,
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
        onClosed?.();
      });
      void next.loadURL(`${url}#${hash}`);
    },
  };
}

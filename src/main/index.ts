import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, BrowserWindow, session } from 'electron';
import { APP_NAME, APP_UI_ORIGIN, originOf } from '@shared/app-identity';
import { IPC } from '@shared/ipc';
import { registerAppScheme, serveAppProtocol } from './app-protocol';
import { registerIpc } from './ipc';
import { denyAllPermissions, hardenApp } from './security/guards';
import { uiCsp } from './security/csp';
import { installYoutubeReferer } from './security/youtube-referer';
import { createSmoke, smokeOutputPath } from './smoke';
import { createMainWindow } from './window';
import { watchWindowShown, type WindowShownWatcher } from './window-shown';

app.setName(APP_NAME);
registerAppScheme();

const smokeOut = smokeOutputPath();
const smoke = smokeOut === undefined ? undefined : createSmoke(smokeOut);
// A smoke run must not collide with (or be swallowed by) a copy of the app the user has open.
if (smoke) app.setPath('userData', join(tmpdir(), 'klip-smoke-userdata'));

// In `npm run dev` electron-vite serves the UI from its dev server and tells us where.
const devServerUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const devServerOrigin =
  devServerUrl === undefined ? undefined : (originOf(devServerUrl) ?? undefined);
const uiOrigin = devServerOrigin ?? APP_UI_ORIGIN;
const uiUrl = devServerUrl ?? `${APP_UI_ORIGIN}/index.html`;

/** Per window (by web contents id): is it shown and not minimized? The UI plays only if so. */
const shownWatchers = new Map<number, WindowShownWatcher>();

function openMainWindow(): BrowserWindow {
  const window = createMainWindow({
    preload: join(__dirname, '../preload/index.js'),
    url: uiUrl,
    inactive: smoke !== undefined,
  });

  const { webContents } = window;
  const contentsId = webContents.id;
  const watcher = watchWindowShown(window, (shown) => {
    if (!webContents.isDestroyed()) webContents.send(IPC.windowShown, shown);
  });
  shownWatchers.set(contentsId, watcher);
  window.once('closed', () => {
    shownWatchers.delete(contentsId);
  });

  smoke?.attach(window);
  return window;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  hardenApp(app, uiOrigin);

  app.on('second-instance', () => {
    const [window] = BrowserWindow.getAllWindows();
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });

  void app.whenReady().then(() => {
    const defaultSession = session.defaultSession;
    denyAllPermissions(defaultSession);
    installYoutubeReferer(defaultSession);
    serveAppProtocol(defaultSession, {
      rendererRoot: join(__dirname, '../renderer'),
      playerHostScript: join(__dirname, '../preload/player-host.js'),
      uiOrigin,
    });

    if (devServerOrigin !== undefined) {
      // The dev server knows nothing about our policy, so attach it to the page it serves.
      // (Built apps get the same header from the klip:// handler.)
      const policy = uiCsp({ devServerOrigin });
      defaultSession.webRequest.onHeadersReceived(
        { urls: [`${devServerOrigin}/*`] },
        (details, callback) => {
          if (details.resourceType !== 'mainFrame') {
            callback({});
            return;
          }
          callback({
            responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [policy] },
          });
        },
      );
    }

    registerIpc({
      uiOrigin,
      onPlayerReport: (report) => smoke?.onPlayerReport(report),
      isWindowShown: (webContentsId) => shownWatchers.get(webContentsId)?.current() ?? false,
    });
    openMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) openMainWindow();
    });
  });

  // macOS convention: closing the window does not quit the app.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

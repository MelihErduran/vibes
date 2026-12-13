/**
 * Locks down every web contents the app creates: no navigating away, no new windows, no
 * permissions. Follows Electron's security checklist.
 */
import { shell, type App, type Session } from 'electron';
import { originOf } from '@shared/app-identity';

/** Hosts a link inside the YouTube player may open in the user's browser. */
const EXTERNAL_HOSTS = new Set([
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'support.google.com',
]);

/**
 * The YouTube player contains links ("Watch on YouTube", the video title, the error page's
 * "Learn more"). They must keep working, but not inside the app: they open in the default
 * browser, and only if they are https links to YouTube/Google help. Returns the URL to open,
 * or null to drop the request.
 */
export function externalUrlToOpen(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') return null;
  return EXTERNAL_HOSTS.has(parsed.hostname) ? parsed.toString() : null;
}

/** May the top-level page navigate to `url`? Only within the UI's own origin. */
export function isAllowedNavigation(url: string, uiOrigin: string): boolean {
  return originOf(url) === uiOrigin;
}

export function hardenApp(app: App, uiOrigin: string): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.setWindowOpenHandler(({ url }) => {
      const external = externalUrlToOpen(url);
      if (external !== null) void shell.openExternal(external);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (event, url) => {
      if (!isAllowedNavigation(url, uiOrigin)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });
}

/** The app needs no web permissions (camera, notifications, geolocation, ...): refuse them all. */
export function denyAllPermissions(session: Session): void {
  session.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });
}

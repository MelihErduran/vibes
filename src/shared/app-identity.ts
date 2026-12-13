/**
 * Who the app is, in one place.
 *
 * The bundle id is a placeholder until the app has a final name (docs/DECISIONS.md, D-004).
 * It is sent to YouTube as the Referer of every embed request, so it must never contain
 * anything personal. `appId` in electron-builder.yml has to match it; a test checks that.
 */
export const APP_NAME = 'Klip';
export const APP_BUNDLE_ID = 'dev.placeholder.klip';

/** Scheme the app's own pages are served from. */
export const APP_SCHEME = 'klip';
/** The UI. It has the IPC bridge and loads no remote code. */
export const APP_UI_ORIGIN = `${APP_SCHEME}://app`;
/** The player host. It loads YouTube's IFrame API and has no IPC bridge. */
export const PLAYER_HOST_ORIGIN = `${APP_SCHEME}://player`;
export const PLAYER_HOST_URL = `${PLAYER_HOST_ORIGIN}/`;

/**
 * The Referer YouTube asks desktop apps to identify themselves with: `https://<app id>/`,
 * lowercased. See "API Client Identity and Credentials" in YouTube's Required Minimum
 * Functionality.
 */
export function appReferer(bundleId: string = APP_BUNDLE_ID): string {
  return `https://${bundleId.toLowerCase()}/`;
}

/**
 * Origin of a URL as browsers compute it for our pages: `scheme://host[:port]`.
 *
 * `new URL(...).origin` is the string "null" for custom schemes such as klip://, so it cannot
 * be used to compare origins in the main process.
 */
export function originOf(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.host === '') return null;
  return `${parsed.protocol}//${parsed.host}`;
}

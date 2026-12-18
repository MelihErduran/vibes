/**
 * Who the app is, in one place.
 *
 * Melih chose the name and the bundle id on 2026-12-13 (docs/DECISIONS.md, D-028). By his
 * choice the bundle id contains his GitHub username. It is sent to YouTube as the Referer of
 * every embed request: changing it changes what YouTube sees, and makes macOS treat the app
 * as a new one. `appId` in electron-builder.yml has to match it; a test checks that.
 */
export const APP_NAME = 'vibes';
export const APP_BUNDLE_ID = 'io.github.meliherduran.vibes';

/** Scheme the app's own pages are served from. */
export const APP_SCHEME = 'vibes';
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
 * Where the people behind MusicBrainz, Wikidata and the other free services can reach whoever
 * runs this app. Each of them asks clients for a contact in the User-Agent. Melih chose his
 * GitHub profile for it (docs/DECISIONS.md, D-029); it goes to those services and nowhere else.
 */
export const APP_CONTACT_URL = 'https://github.com/MelihErduran';

/**
 * The public repository: the source, the license and the privacy policy (PRIVACY.md) are read
 * there, from the About window and the setup. A fork changes it with the two above.
 */
export const APP_REPOSITORY_URL = 'https://github.com/MelihErduran/vibes';

/**
 * The User-Agent for the app's own requests to those services: name, version, contact. Never
 * sent to YouTube's player, which gets the browser's own.
 */
export function appUserAgent(version: string): string {
  return `${APP_NAME}/${version} (${APP_CONTACT_URL})`;
}

/**
 * Origin of a URL as browsers compute it for our pages: `scheme://host[:port]`.
 *
 * `new URL(...).origin` is the string "null" for custom schemes such as vibes://, so it cannot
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

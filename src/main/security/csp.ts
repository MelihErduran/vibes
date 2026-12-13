/**
 * Content Security Policies for the app's two pages. Pure: strings in, strings out.
 *
 * The rule (CLAUDE.md): allowlist only hosts we actually use. Adding a host here needs a
 * reason in docs/DECISIONS.md.
 */
import { PLAYER_HOST_ORIGIN } from '@shared/app-identity';

type Directives = Record<string, readonly string[]>;

function serialize(directives: Directives): string {
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ');
}

/** The only remote origin any page of ours loads script or frames from. */
const YOUTUBE = 'https://www.youtube.com';

export interface UiCspOptions {
  /** Origin of the Vite dev server when running `npm run dev`; undefined in built apps. */
  devServerOrigin?: string | undefined;
}

/**
 * Policy of the UI page. It runs only our own bundled script and may frame only the player
 * host. It makes no network requests itself: the main process does all I/O.
 */
export function uiCsp({ devServerOrigin }: UiCspOptions = {}): string {
  const dev = devServerOrigin !== undefined;
  return serialize({
    'default-src': ["'none'"],
    // Dev only: Vite's React refresh preamble is an inline script, and HMR injects <style> tags
    // and talks to the dev server over a websocket.
    'script-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'style-src': dev ? ["'self'", "'unsafe-inline'"] : ["'self'"],
    'img-src': ["'self'", 'data:'],
    'font-src': ["'self'"],
    'connect-src': dev ? ["'self'", devServerOrigin.replace(/^http/, 'ws')] : ["'none'"],
    'frame-src': [PLAYER_HOST_ORIGIN],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
    'frame-ancestors': ["'none'"],
  });
}

export interface PlayerHostCspOptions {
  /** Origin of the UI page, the only page allowed to frame the player host. */
  uiOrigin: string;
}

/**
 * Policy of the player host page: our one script, YouTube's IFrame API script, and YouTube's
 * player frame. Identical in dev and in built apps apart from who may frame it.
 */
export function playerHostCsp({ uiOrigin }: PlayerHostCspOptions): string {
  return serialize({
    'default-src': ["'none'"],
    'script-src': ["'self'", YOUTUBE],
    'frame-src': [YOUTUBE],
    'style-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'none'"],
    'frame-ancestors': [uiOrigin],
  });
}

/**
 * Serves the app's own pages on the vibes:// scheme:
 *
 *   vibes://app/...     the UI, from the built renderer files (built apps only; in dev the UI
 *                       comes from the Vite dev server)
 *   vibes://player/...  the player host page, in dev and built apps alike
 *
 * Each page gets its Content-Security-Policy as a response header.
 */
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { protocol, type Session } from 'electron';
import { APP_SCHEME } from '@shared/app-identity';
import playerHostHtml from '../player-host/index.html?raw';
import playerHostCss from '../player-host/host.css?raw';
import { playerHostCsp, uiCsp } from './security/csp';

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Must run before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/**
 * Maps a URL path to a file inside `root`, or null if it would escape it.
 * Pure, so the traversal cases can be tested without a filesystem.
 */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0')) return null;
  const base = resolve(root);
  const candidate = resolve(base, `.${sep}${decoded}`);
  return candidate === base || candidate.startsWith(base + sep) ? candidate : null;
}

function respond(
  body: string | Uint8Array<ArrayBuffer>,
  contentType: string,
  csp?: string,
): Response {
  const headers = new Headers({
    'content-type': contentType,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  });
  if (csp !== undefined) headers.set('content-security-policy', csp);
  return new Response(body, { headers });
}

const notFound = (): Response => new Response('not found', { status: 404 });

export interface AppProtocolOptions {
  /** Directory of the built UI (index.html and assets). */
  rendererRoot: string;
  /** Built script of the player host page. */
  playerHostScript: string;
  /** Origin of the UI page: vibes://app in built apps, the dev server in dev. */
  uiOrigin: string;
}

export function serveAppProtocol(session: Session, options: AppProtocolOptions): void {
  const { rendererRoot, playerHostScript, uiOrigin } = options;

  async function servePlayerHost(path: string): Promise<Response> {
    switch (path) {
      case '/':
      case '/index.html':
        return respond(playerHostHtml, CONTENT_TYPES['.html'] ?? '', playerHostCsp({ uiOrigin }));
      case '/host.js':
        return respond(await readFile(playerHostScript), CONTENT_TYPES['.js'] ?? '');
      case '/host.css':
        return respond(playerHostCss, CONTENT_TYPES['.css'] ?? '');
      default:
        return notFound();
    }
  }

  async function serveUi(path: string): Promise<Response> {
    const file = resolveInside(rendererRoot, path === '/' ? '/index.html' : path);
    if (file === null) return notFound();
    const contentType = CONTENT_TYPES[extname(file).toLowerCase()];
    if (contentType === undefined) return notFound();
    try {
      const body = await readFile(file);
      return respond(body, contentType, contentType.startsWith('text/html') ? uiCsp() : undefined);
    } catch {
      return notFound();
    }
  }

  session.protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (request.method !== 'GET') return new Response(null, { status: 405 });
    if (url.host === 'player') return servePlayerHost(url.pathname);
    if (url.host === 'app') return serveUi(url.pathname);
    return notFound();
  });
}

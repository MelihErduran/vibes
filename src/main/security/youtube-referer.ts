/**
 * YouTube requires embeds to identify the embedding app through the HTTP Referer header, and
 * answers with player error 153 otherwise. Pages on a custom scheme (or file://) send no
 * Referer at all, so the app adds one: `https://<bundle id>/`, the form YouTube documents for
 * desktop apps ("API Client Identity and Credentials", Required Minimum Functionality).
 *
 * Measured in M0 (docs/DECISIONS.md, D-008): without this header both file:// and custom-scheme
 * pages get error 153, in dev and packaged alike; with it they play.
 *
 * Only the embed document itself is touched. Requests made from inside YouTube's own frame
 * already carry the Referer the browser gave them and must keep it.
 */
import type { Session } from 'electron';
import { appReferer } from '@shared/app-identity';

/** URL patterns the request hook listens on. Kept as narrow as the decision below. */
export const EMBED_URL_PATTERNS = ['https://www.youtube.com/embed/*'];

export interface RequestLike {
  url: string;
  resourceType: string;
}

/** Is this the navigation of a frame to a YouTube embed page? */
export function isEmbedDocumentRequest({ url, resourceType }: RequestLike): boolean {
  if (resourceType !== 'subFrame') return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === 'https:' &&
    parsed.hostname === 'www.youtube.com' &&
    parsed.pathname.startsWith('/embed/')
  );
}

/** Returns a copy of `headers` whose only Referer is `referer`. Header names are case-insensitive. */
export function withReferer(
  headers: Readonly<Record<string, string>>,
  referer: string,
): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'referer') next[name] = value;
  }
  next.Referer = referer;
  return next;
}

/**
 * Installs the hook on a session.
 *
 * Electron keeps one `onBeforeSendHeaders` listener per session: registering another one
 * anywhere else would silently replace this one and bring error 153 back.
 */
export function installYoutubeReferer(session: Session, referer: string = appReferer()): void {
  session.webRequest.onBeforeSendHeaders({ urls: EMBED_URL_PATTERNS }, (details, callback) => {
    callback({
      requestHeaders: isEmbedDocumentRequest(details)
        ? withReferer(details.requestHeaders, referer)
        : details.requestHeaders,
    });
  });
}

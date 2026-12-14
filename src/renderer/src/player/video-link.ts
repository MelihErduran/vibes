/**
 * Turns what someone typed or pasted into a YouTube video id.
 *
 * Used by "paste a link to pin a match" (src/renderer/src/match/MatchControls.tsx), to answer
 * at once when the text names no video; the main process checks again. Only the id leaves this
 * function, and only after `isVideoId` accepts it: the rest of the link (timestamps, playlist,
 * tracking parameters) is dropped, because only an id is ever sent on.
 *
 * Pure (video-link.test.ts).
 */
import { isVideoId } from '@shared/player-protocol';

/** Hosts whose `/watch?v=<id>` and `/embed/<id>` links name a video. */
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
const ONE_SEGMENT = /^\/([^/]+)\/?$/;
const EMBED_PATH = /^\/embed\/([^/]+)\/?$/;

function parseUrl(text: string): URL | null {
  try {
    return new URL(HAS_SCHEME.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
}

/**
 * The video id in `input`: a bare id, or a link of the form `youtube.com/watch?v=<id>`,
 * `youtu.be/<id>` or `youtube.com/embed/<id>`, with or without `https://` and on the www, m
 * and music subdomains. Null if there is none.
 */
export function videoIdFromInput(input: string): string | null {
  const text = input.trim();
  if (isVideoId(text)) return text;

  const url = parseUrl(text);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;

  let candidate: string | null | undefined;
  if (url.hostname === 'youtu.be') {
    candidate = ONE_SEGMENT.exec(url.pathname)?.[1];
  } else if (YOUTUBE_HOSTS.has(url.hostname)) {
    candidate =
      url.pathname === '/watch' ? url.searchParams.get('v') : EMBED_PATH.exec(url.pathname)?.[1];
  }
  return isVideoId(candidate) ? candidate : null;
}

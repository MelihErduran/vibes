/**
 * Video ids and channel references in the YouTube links free sources hold (docs/BRIEF.md,
 * "Resolver", item 2): TheAudioDB's music-video field, MusicBrainz URL relationships, Wikidata.
 * Those links come in every shape YouTube has ever used, often without `https://`.
 *
 * Overlaps with `src/renderer/src/player/video-link.ts`, which reads what the user pastes in the
 * UI. This one accepts more shapes (`/shorts/`, `/live/`, `/v/`, youtube-nocookie.com) and also
 * reads channels; the two can become one once the paste moves to the main process.
 */
import { isVideoId } from '@shared/player-protocol';

const VIDEO_HOSTS: ReadonlySet<string> = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

/** Paths of the form `/<prefix>/<id>` that name a video. */
const VIDEO_PATH = /^\/(?:embed|shorts|live|v|e)\/([^/]+)\/?$/u;

const HAS_SCHEME = /^[a-z][a-z\d+.-]*:\/\//iu;

function parseUrl(text: string): URL | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  try {
    const url = new URL(HAS_SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** The video id a link points to, or null. A bare id is accepted too. */
export function videoIdFromUrl(text: string): string | null {
  const trimmed = text.trim();
  if (isVideoId(trimmed)) return trimmed;
  const url = parseUrl(trimmed);
  if (url === null) return null;
  const host = url.hostname.toLowerCase();

  let candidate: string | null | undefined;
  if (host === 'youtu.be' || host === 'www.youtu.be') {
    candidate = /^\/([^/]+)\/?$/u.exec(url.pathname)?.[1];
  } else if (VIDEO_HOSTS.has(host)) {
    candidate =
      url.pathname === '/watch' || url.pathname === '/watch/'
        ? url.searchParams.get('v')
        : VIDEO_PATH.exec(url.pathname)?.[1];
  }
  return isVideoId(candidate) ? candidate : null;
}

/**
 * A channel as a link names it. Only an `id` can be compared with a video's channel directly;
 * the others have to be looked up first (`channels.list` takes a handle or a legacy username;
 * a custom URL has no lookup and needs a search).
 */
export type ChannelRef =
  | { readonly type: 'id'; readonly id: string }
  | { readonly type: 'handle'; readonly handle: string }
  | { readonly type: 'user'; readonly name: string }
  | { readonly type: 'custom'; readonly name: string };

const CHANNEL_HOSTS: ReadonlySet<string> = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
]);

/** `UC` and 22 more characters of YouTube's base64 alphabet. */
const CHANNEL_ID = /^UC[\w-]{22}$/u;
/** Handles are 3 to 30 letters, digits, `.`, `_` or `-`, in any script. */
const HANDLE = /^@[\p{L}\p{N}._-]{3,30}$/u;
const NAME = /^[\p{L}\p{N}._-]{1,100}$/u;

/**
 * First path segments that are YouTube's own pages, never a legacy `youtube.com/<name>` channel
 * link.
 */
const RESERVED: ReadonlySet<string> = new Set([
  'watch',
  'embed',
  'shorts',
  'live',
  'v',
  'e',
  'results',
  'playlist',
  'feed',
  'channel',
  'user',
  'c',
  'redirect',
  'account',
  'premium',
  'about',
  'hashtag',
  'gaming',
  'kids',
  'signin',
  'logout',
  'upload',
  't',
  'attribution_link',
  'browse',
]);

/** The channel a link points to, or null. A bare channel id or `@handle` is accepted too. */
export function channelRefFromUrl(text: string): ChannelRef | null {
  const trimmed = text.trim();
  if (CHANNEL_ID.test(trimmed)) return { type: 'id', id: trimmed };
  if (HANDLE.test(trimmed)) return { type: 'handle', handle: trimmed };

  const url = parseUrl(trimmed);
  if (url === null || !CHANNEL_HOSTS.has(url.hostname.toLowerCase())) return null;
  const segments = url.pathname.split('/').filter((segment) => segment !== '');
  const [first, second] = segments.map(decodeSegment);
  if (first === undefined || first === null) return null;

  if (first.startsWith('@')) return HANDLE.test(first) ? { type: 'handle', handle: first } : null;
  switch (first) {
    case 'channel':
      return second !== undefined && second !== null && CHANNEL_ID.test(second)
        ? { type: 'id', id: second }
        : null;
    case 'user':
      return second !== undefined && second !== null && NAME.test(second)
        ? { type: 'user', name: second }
        : null;
    case 'c':
      return second !== undefined && second !== null && NAME.test(second)
        ? { type: 'custom', name: second }
        : null;
  }
  // An old `youtube.com/<name>` link, which YouTube resolves as a custom URL or a username.
  return segments.length === 1 && !RESERVED.has(first.toLowerCase()) && NAME.test(first)
    ? { type: 'custom', name: first }
    : null;
}

/** A path segment with its percent-escapes undone; null if they are malformed. */
function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

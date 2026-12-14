/**
 * What a request from the resolver's sources means, read from its URL, and its answer as a
 * `Response`, for the fixture recorder and its replay (record-fetch.ts, replay-fetch.ts).
 *
 * A recording stores YouTube's answers by meaning rather than by URL, because a replay does not
 * ask exactly what the recording run asked: everything answers at once in a replay, so the
 * pipeline groups its `videos.list` calls differently, and a tuned scorer may send a query the
 * recording run did not need. So:
 *
 * - a search is its query and region, plus the other parameters (its "shape": `maxResults`,
 *   `fields` and the rest), which must be the same in a replay for the answer to fit;
 * - a `videos.list` call is the ids it asks about, plus its shape (`part` and `fields`);
 * - a free source's request is its URL: those are the same for a track on every run.
 *
 * Only the URL is read, never the headers: the API key travels in a header and is never looked
 * at here. Pure: no I/O.
 */
import type { FreeSourceName } from '../sources/types';

/** The YouTube Data API's two methods as the resolver calls them (sources/youtube.ts). */
const YOUTUBE_HOST = 'www.googleapis.com';
const SEARCH_PATH = '/youtube/v3/search';
const VIDEOS_PATH = '/youtube/v3/videos';

/** The free sources, by host (sources/http.ts lists the same hosts). */
const FREE_HOSTS: Readonly<Record<string, FreeSourceName>> = {
  'www.theaudiodb.com': 'theaudiodb',
  'musicbrainz.org': 'musicbrainz',
  'www.wikidata.org': 'wikidata',
};

/** Parameters other than the ones a request is looked up by, sorted by name. */
export type Shape = Readonly<Record<string, string>>;

export type RequestMeaning =
  | { kind: 'search'; q: string; regionCode: string | null; shape: Shape }
  | { kind: 'videos'; videoIds: string[]; shape: Shape }
  | { kind: 'free'; source: FreeSourceName; url: string }
  /** Anything else. The sources never ask such a thing (http.ts refuses it before asking). */
  | { kind: 'other'; host: string };

/** What `url` asks for. */
export function requestMeaning(url: string): RequestMeaning {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { kind: 'other', host: '' };
  }
  const free = FREE_HOSTS[parsed.hostname];
  if (free !== undefined) return { kind: 'free', source: free, url: parsed.href };
  if (parsed.hostname !== YOUTUBE_HOST) return { kind: 'other', host: parsed.hostname };

  const params = parsed.searchParams;
  if (parsed.pathname === SEARCH_PATH) {
    return {
      kind: 'search',
      q: params.get('q') ?? '',
      regionCode: params.get('regionCode'),
      shape: shapeOf(params, ['q', 'regionCode']),
    };
  }
  if (parsed.pathname === VIDEOS_PATH) {
    const ids = params.get('id') ?? '';
    return {
      kind: 'videos',
      videoIds: ids === '' ? [] : ids.split(','),
      shape: shapeOf(params, ['id']),
    };
  }
  return { kind: 'other', host: parsed.hostname };
}

/** The parameters of `params` but `except`, sorted by name, as a plain object. */
function shapeOf(params: URLSearchParams, except: readonly string[]): Shape {
  const entries = [...params.entries()].filter(([name]) => !except.includes(name));
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

/** The names of the parameters whose values differ between two shapes, sorted. */
export function shapeDifference(a: Shape, b: Shape): string[] {
  const names = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...names].filter((name) => a[name] !== b[name]).sort();
}

// ---- Answers --------------------------------------------------------------------------------------

/** The only response headers the HTTP client reads (sources/http.ts), and so the only ones kept. */
export const KEPT_HEADERS = ['location', 'retry-after'] as const;

/** Statuses whose response cannot have a body (the Fetch standard's "null body status"). */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 103, 204, 205, 304]);

/** An answer as a `Response`, with only the headers the client reads. */
export function answerResponse(
  status: number,
  body: string,
  headers: { location: string | null; retryAfter: string | null },
): Response {
  const kept = new Headers();
  if (headers.location !== null) kept.set('location', headers.location);
  if (headers.retryAfter !== null) kept.set('retry-after', headers.retryAfter);
  return new Response(NULL_BODY_STATUSES.has(status) ? null : body, { status, headers: kept });
}

/** A body as JSON, or undefined when it is not JSON (as sources/http.ts reads it). */
export function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** What a request is called in messages: `search.list`, `videos.list` or the free source. */
export function requestKind(meaning: RequestMeaning): string {
  switch (meaning.kind) {
    case 'search':
      return 'search.list';
    case 'videos':
      return 'videos.list';
    case 'free':
      return meaning.source;
    case 'other':
      return 'other';
  }
}

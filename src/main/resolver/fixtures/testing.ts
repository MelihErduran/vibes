/**
 * A made-up world for the fixture recorder's and replay's tests: a `fetch` that answers like
 * YouTube's Data API and the free sources, from what a test says they know, with delays on a
 * virtual clock when a test wants a source to be slow. Test support only; nothing in the app
 * imports it, and it never touches the network.
 *
 * Every track, artist, title, channel and id in it is invented (CLAUDE.md keeps listening data
 * out of tests). Bodies follow the shapes the adapters read (sources/*.ts): YouTube's written by
 * hand in the documented shape, the free sources' trimmed from the spike's.
 */
import type { FetchLike } from '../sources';
import { recordingQuery } from '../sources/musicbrainz';
import type { VirtualClock } from './virtual-clock';

export interface WorldAnswer {
  status: number;
  body?: unknown;
  retryAfter?: string;
  location?: string;
}

/** An answer, or no answer at all (the request fails as with no network). */
export type WorldReply = WorldAnswer | 'no-answer';

export interface WorldOptions {
  /** `videos.list` items as YouTube sends them (`videoItem`). Other ids are not returned. */
  videos?: readonly ReturnType<typeof videoItem>[];
  /** `search.list` hits by query text. Other queries find nothing. */
  searches?: Readonly<Record<string, readonly string[]>>;
  /**
   * The free sources' answers by URL, given out in turn, the last one again and again. Other URLs
   * find nothing (`{"track": null}`, no recordings, a 404, no claims).
   */
  free?: Readonly<Record<string, readonly WorldReply[]>>;
  /** What YouTube answers every request with instead (a spent quota, say). */
  youtube?: WorldReply;
  /** How long each host takes to answer, in milliseconds of `clock`. */
  delays?: { clock: VirtualClock; ms: Readonly<Record<string, number>> };
}

export interface World {
  readonly fetch: FetchLike;
  /** Every request, in order, with the API key header it carried (null when none). */
  readonly requests: { url: string; key: string | null }[];
  /** The URLs asked of `host`, in order. */
  asked(host: string): string[];
}

export function fakeWorld(options: WorldOptions = {}): World {
  const videos = new Map((options.videos ?? []).map((item) => [item.id, item]));
  const free = new Map(
    Object.entries(options.free ?? {}).map(([url, replies]) => [new URL(url).href, replies]),
  );
  const turns = new Map<string, number>();
  const requests: World['requests'] = [];

  const fetch: FetchLike = async (url, init) => {
    const parsed = new URL(url);
    requests.push({ url: parsed.href, key: new Headers(init.headers).get('x-goog-api-key') });
    const delay = options.delays?.ms[parsed.hostname] ?? 0;
    if (delay > 0 && options.delays !== undefined) {
      await options.delays.clock.sleep(delay, init.signal ?? undefined);
      if (init.signal?.aborted === true) throw new DOMException('aborted', 'AbortError');
    }
    const reply = answer(parsed);
    if (reply === 'no-answer') throw new TypeError('fetch failed');
    const headers = new Headers();
    if (reply.retryAfter !== undefined) headers.set('retry-after', reply.retryAfter);
    if (reply.location !== undefined) headers.set('location', reply.location);
    const body = reply.body === undefined ? '' : JSON.stringify(reply.body);
    return new Response(body, { status: reply.status, headers });
  };

  function answer(url: URL): WorldReply {
    if (url.hostname === 'www.googleapis.com') {
      if (options.youtube !== undefined) return options.youtube;
      if (url.pathname.endsWith('/search')) {
        const ids = options.searches?.[url.searchParams.get('q') ?? ''] ?? [];
        return ok({ items: ids.map((videoId) => ({ id: { videoId } })) });
      }
      const ids = (url.searchParams.get('id') ?? '').split(',');
      return ok({ items: ids.flatMap((id) => videos.get(id) ?? []) });
    }
    const replies = free.get(url.href);
    if (replies !== undefined && replies.length > 0) {
      const turn = turns.get(url.href) ?? 0;
      turns.set(url.href, turn + 1);
      return replies[Math.min(turn, replies.length - 1)] ?? 'no-answer';
    }
    switch (url.hostname) {
      case 'www.theaudiodb.com':
        return ok({ track: null });
      case 'musicbrainz.org':
        return url.pathname === '/ws/2/recording'
          ? ok({ recordings: [] })
          : { status: 404, body: { error: 'Not Found' } };
      case 'www.wikidata.org':
        return ok({ claims: {} });
      default:
        return 'no-answer';
    }
  }

  return {
    fetch,
    requests,
    asked: (host) => requests.filter((r) => new URL(r.url).hostname === host).map((r) => r.url),
  };
}

export function ok(body: unknown): WorldAnswer {
  return { status: 200, body };
}

// ---- Bodies -----------------------------------------------------------------------------------

/** One `videos.list` item in the documented shape (trimmed by the resolver's `fields`). */
export function videoItem(
  id: string,
  video: {
    title: string;
    channelTitle: string;
    channelId: string;
    duration?: string;
    licensed?: boolean;
    views?: string;
  },
) {
  return {
    id,
    snippet: {
      publishedAt: '2024-05-01T12:00:00Z',
      channelId: video.channelId,
      title: video.title,
      description: 'An invented description.',
      channelTitle: video.channelTitle,
      categoryId: '10',
      liveBroadcastContent: 'none',
    },
    contentDetails: {
      duration: video.duration ?? 'PT3M34S',
      licensedContent: video.licensed ?? true,
      contentRating: {},
    },
    status: { embeddable: true, madeForKids: false },
    statistics: { viewCount: video.views ?? '1000' },
  };
}

/** TheAudioDB's track search, as sources/theaudiodb.ts asks it. */
export function audioDbUrl(artist: string, title: string): string {
  return `https://www.theaudiodb.com/api/v1/json/123/searchtrack.php?s=${encodeURIComponent(artist)}&t=${encodeURIComponent(title)}`;
}

export function audioDbTrack(artist: string, videoId: string | null): unknown {
  return {
    track: [
      {
        strArtist: artist,
        idArtist: '111111',
        strMusicVid: videoId === null ? null : `https://www.youtube.com/watch?v=${videoId}`,
      },
    ],
  };
}

/** MusicBrainz's recording search by title and artist name, as sources/musicbrainz.ts asks it. */
export function mbSearchUrl(title: string, artist: string): string {
  const query = encodeURIComponent(recordingQuery(title, { name: artist }));
  return `https://musicbrainz.org/ws/2/recording?query=${query}&limit=25&fmt=json`;
}

export function mbArtistUrl(artistId: string): string {
  return `https://musicbrainz.org/ws/2/artist/${artistId}?inc=url-rels&fmt=json`;
}

export function mbRecordingUrl(recordingId: string): string {
  return `https://musicbrainz.org/ws/2/recording/${recordingId}?inc=url-rels+recording-rels&fmt=json`;
}

export function mbSearch(
  recordings: readonly {
    id: string;
    title: string;
    lengthMs: number;
    artistId: string;
    artistName: string;
  }[],
): unknown {
  return {
    recordings: recordings.map((r) => ({
      id: r.id,
      title: r.title,
      length: r.lengthMs,
      'artist-credit': [{ name: r.artistName, artist: { id: r.artistId, name: r.artistName } }],
    })),
  };
}

/** An artist's links: their official channels. */
export function mbArtist(channelIds: readonly string[]): unknown {
  return {
    relations: channelIds.map((id) => ({
      type: 'youtube',
      url: { resource: `https://www.youtube.com/channel/${id}` },
    })),
  };
}

/** A recording's links: the videos it is streamed as. */
export function mbRecording(videoIds: readonly string[]): unknown {
  return {
    relations: videoIds.map((id) => ({
      type: 'free streaming',
      url: { resource: `https://www.youtube.com/watch?v=${id}` },
    })),
  };
}

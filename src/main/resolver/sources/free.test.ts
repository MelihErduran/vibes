import { describe, expect, it } from 'vitest';
import type { ArtistRecord } from '../../store/store';
import { track } from '../core/testing';
import type { HttpAnswer, HttpRequest } from './http';
import {
  ARTIST_EMPTY_MAX_AGE_MS,
  ARTIST_FOUND_MAX_AGE_MS,
  createFreeSources,
  isFresh,
  type ArtistCache,
} from './free';
import { channelId, fakeHttp, mbid, noReply, reply, type FakeHttp } from './testing';
import type { FreeFindings, SourceResult } from './types';

const NOW = Date.UTC(2026, 11, 14, 20);
const DAY = 24 * 60 * 60 * 1_000;

const GOLGE = mbid(1);
const AUDIO = mbid(3);
const VIDEO_FROM_SEARCH = mbid(4);
const VIDEO_LINKED = mbid(5);
const OFFICIAL = channelId('golgeofficial');
const VEVO = channelId('golgevevo');
const TOPIC = channelId('golgetopic');

const SONG = track('Sokak Lambası', 'Gölge', 214);

// ---- A small world of invented answers, in the shapes the spike recorded ----------------------

type Answer = SourceResult<HttpAnswer> | Promise<SourceResult<HttpAnswer>>;

interface World {
  theAudioDb: (title: string, request: HttpRequest) => Answer;
  search: (query: string, request: HttpRequest) => Answer;
  artist: (id: string, request: HttpRequest) => Answer;
  recording: (id: string, request: HttpRequest) => Answer;
  wikidata: (item: string, request: HttpRequest) => Answer;
}

const audioDbTrack = (artist = 'Gölge', video: string | null = 'testvid0001') =>
  reply({
    track: [
      {
        idTrack: '30000001',
        idArtist: '110001',
        strTrack: 'Sokak Lambası',
        strArtist: artist,
        strArtistAlternate: null,
        strMusicVid: video === null ? null : `https://www.youtube.com/watch?v=${video}`,
      },
    ],
  });

const recording = (id: string, title: string, video: boolean, artistId = GOLGE) => ({
  id,
  score: 100,
  title,
  length: 214_000,
  video: video ? true : null,
  'artist-credit': [{ name: 'Gölge', artist: { id: artistId, name: 'Gölge' } }],
});

const urlRel = (type: string, resource: string) => ({
  type,
  ended: false,
  'target-type': 'url',
  url: { resource },
});

const claim = (value: string, name: string | null = null) => ({
  mainsnak: { snaktype: 'value', datavalue: { value, type: 'string' } },
  rank: 'normal',
  qualifiers: name === null ? {} : { P1810: [{ snaktype: 'value', datavalue: { value: name } }] },
});

const DEFAULT_WORLD: World = {
  theAudioDb: () => audioDbTrack(),
  search: () =>
    reply({
      recordings: [
        recording(AUDIO, 'Sokak Lambası', false),
        recording(VIDEO_FROM_SEARCH, 'Sokak Lambası', true),
      ],
    }),
  artist: () =>
    reply({
      id: GOLGE,
      relations: [
        urlRel('youtube', `https://www.youtube.com/channel/${OFFICIAL}`),
        urlRel('youtube music', `https://music.youtube.com/channel/${TOPIC}`),
        urlRel('wikidata', 'https://www.wikidata.org/wiki/Q123456'),
      ],
    }),
  recording: (id) =>
    id === AUDIO
      ? reply({
          relations: [
            urlRel('free streaming', 'https://www.youtube.com/watch?v=testvid0002'),
            {
              type: 'music video',
              direction: 'forward',
              'target-type': 'recording',
              recording: { id: VIDEO_LINKED, video: true },
            },
          ],
        })
      : reply({
          relations: [
            urlRel(
              'free streaming',
              `https://www.youtube.com/watch?v=testvid000${id === VIDEO_LINKED ? '3' : '4'}`,
            ),
          ],
        }),
  wikidata: () =>
    reply({
      claims: { P2397: [claim(OFFICIAL, 'Gölge'), claim(VEVO, 'GölgeVEVO'), claim(TOPIC)] },
    }),
};

function world(changes: Partial<World> = {}): FakeHttp {
  const w = { ...DEFAULT_WORLD, ...changes };
  return fakeHttp((url, request) => {
    if (url.hostname === 'www.theaudiodb.com')
      return w.theAudioDb(url.searchParams.get('t') ?? '', request);
    if (url.hostname === 'www.wikidata.org')
      return w.wikidata(url.searchParams.get('entity') ?? '', request);
    const [, , , kind, id] = url.pathname.split('/');
    if (kind === 'recording' && id === undefined)
      return w.search(url.searchParams.get('query') ?? '', request);
    if (kind === 'recording') return w.recording(id ?? '', request);
    if (kind === 'artist') return w.artist(id ?? '', request);
    throw new Error(`no route for ${url.pathname}`);
  });
}

/** The artist cache, in memory. */
function cache(
  ...initial: ArtistRecord[]
): ArtistCache & { records: Map<string, ArtistRecord>; writes: ArtistRecord[] } {
  const records = new Map(initial.map((record) => [record.key, record]));
  const writes: ArtistRecord[] = [];
  return {
    records,
    writes,
    getArtist: (key) => records.get(key) ?? null,
    putArtist: (record) => {
      writes.push(record);
      records.set(record.key, record);
    },
  };
}

function record(more: Partial<ArtistRecord> = {}): ArtistRecord {
  return {
    key: 'golge',
    channels: [{ channelId: OFFICIAL, source: 'musicbrainz' }],
    musicbrainzId: GOLGE,
    wikidataId: 'Q123456',
    theAudioDbId: '110001',
    fetchedAt: NOW - 10 * DAY,
    ...more,
  };
}

function sources(http: FakeHttp, artists: ArtistCache = cache()) {
  return createFreeSources({ http, artists, now: () => NOW });
}

/** Everything handed to onFindings, and the final answer. */
async function lookUp(
  free: ReturnType<typeof sources>,
  song = SONG,
  signal?: AbortSignal,
): Promise<{ final: FreeFindings; seen: FreeFindings[] }> {
  const seen: FreeFindings[] = [];
  const final = await free.lookup(song, {
    onFindings: (findings) => seen.push(findings),
    ...(signal ? { signal } : {}),
  });
  return { final, seen };
}

const hosts = (http: FakeHttp) => http.urls().map((url) => url.hostname + url.pathname);
const sortedCandidates = (findings: FreeFindings) =>
  [...findings.candidates].sort((a, b) => a.videoId.localeCompare(b.videoId));

// ---- Tests --------------------------------------------------------------------------------------

describe('a lookup for an artist not seen before', () => {
  it('gathers candidates and channels from all three sources', async () => {
    const http = world();
    const { final } = await lookUp(sources(http));
    expect(sortedCandidates(final)).toEqual([
      { videoId: 'testvid0001', source: 'theaudiodb' },
      { videoId: 'testvid0002', source: 'musicbrainz' },
      { videoId: 'testvid0003', source: 'musicbrainz' },
    ]);
    expect(final.channels).toEqual([
      { channelId: OFFICIAL, source: 'musicbrainz' },
      { channelId: OFFICIAL, source: 'wikidata' },
      { channelId: VEVO, source: 'wikidata' },
    ]);
    expect(final).toMatchObject({ complete: true, failures: [] });
  });

  it('never takes the Topic channel as official, even when Wikidata does not say it is one', async () => {
    const { final } = await lookUp(sources(world()));
    expect(final.channels.map((channel) => channel.channelId)).not.toContain(TOPIC);
  });

  it('follows the audio recording to its music video rather than the search’s video', async () => {
    const http = world();
    await lookUp(sources(http));
    const looked = hosts(http).filter((path) => path.startsWith('musicbrainz.org/ws/2/recording/'));
    expect(looked).toEqual([
      `musicbrainz.org/ws/2/recording/${AUDIO}`,
      `musicbrainz.org/ws/2/recording/${VIDEO_LINKED}`,
    ]);
  });

  it('takes the search’s video recording when the audio one links none', async () => {
    const http = world({
      recording: (id) =>
        reply({
          relations:
            id === VIDEO_FROM_SEARCH
              ? [urlRel('free streaming', 'https://www.youtube.com/watch?v=testvid0004')]
              : [],
        }),
    });
    const { final } = await lookUp(sources(http));
    expect(final.candidates).toContainEqual({ videoId: 'testvid0004', source: 'musicbrainz' });
  });

  it('searches MusicBrainz by the primary artist and the title without decorations', async () => {
    const http = world();
    await lookUp(
      sources(http),
      track('Sokak Lambası (feat. Ayaz) - Remastered 2021', 'Gölge, Ayaz', 214),
    );
    const search = http.urls().find((url) => url.pathname === '/ws/2/recording');
    expect(search?.searchParams.get('query')).toBe('recording:"Sokak Lambası" AND artist:"Gölge"');
  });

  it('keeps what it learned about the artist for 30 days', async () => {
    const artists = cache();
    await lookUp(sources(world(), artists));
    expect(artists.writes).toEqual([
      {
        key: 'golge',
        channels: [
          { channelId: OFFICIAL, source: 'musicbrainz' },
          { channelId: OFFICIAL, source: 'wikidata' },
          { channelId: VEVO, source: 'wikidata' },
        ],
        musicbrainzId: GOLGE,
        wikidataId: 'Q123456',
        theAudioDbId: '110001',
        fetchedAt: NOW,
      },
    ]);
  });

  it('keeps an artist with no channel too (for 7 days), but not one MusicBrainz does not know', async () => {
    const quiet = cache();
    await lookUp(sources(world({ artist: () => reply({ id: GOLGE, relations: [] }) }), quiet));
    expect(quiet.writes).toEqual([
      {
        key: 'golge',
        channels: [],
        musicbrainzId: GOLGE,
        wikidataId: null,
        theAudioDbId: '110001',
        fetchedAt: NOW,
      },
    ]);

    const unknown = cache();
    const stranger = {
      ...recording(AUDIO, 'Sokak Lambası', false),
      'artist-credit': [{ name: 'Someone Else', artist: { id: mbid(2), name: 'Someone Else' } }],
    };
    const http = world({ search: () => reply({ recordings: [stranger] }) });
    const { final } = await lookUp(sources(http, unknown));
    expect(unknown.writes).toEqual([]);
    expect(final.failures).toEqual([]);
    expect(hosts(http).some((path) => path.includes('/ws/2/artist/'))).toBe(false);
  });
});

describe('progressive findings', () => {
  it('hands out cumulative findings as answers arrive, the last one complete', async () => {
    const { final, seen } = await lookUp(sources(world()));
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.at(-1)).toEqual(final);
    expect(seen.filter((findings) => findings.complete)).toHaveLength(1);
    for (const [index, findings] of seen.entries()) {
      const before = seen[index - 1];
      if (before === undefined) continue;
      expect(findings.candidates).toEqual(expect.arrayContaining([...before.candidates]));
      expect(findings.channels).toEqual(expect.arrayContaining([...before.channels]));
      expect(findings.candidates.length + findings.channels.length).toBeGreaterThanOrEqual(
        before.candidates.length + before.channels.length,
      );
    }
  });

  it('says so when nothing at all is known', async () => {
    const empty = world({
      theAudioDb: () => reply({ track: null }),
      search: () => reply({ recordings: [] }),
    });
    const { final, seen } = await lookUp(sources(empty));
    expect(seen).toEqual([{ ...final, complete: false }, final]);
    expect(final).toEqual({
      candidates: [],
      channels: [],
      complete: true,
      quickAnswered: true,
      failures: [],
    });
  });

  it('survives a listener that throws', async () => {
    const free = sources(world());
    const final = await free.lookup(SONG, {
      onFindings: () => {
        throw new Error('listener bug');
      },
    });
    expect(final.complete).toBe(true);
    expect(final.candidates).toHaveLength(3);
  });
});

describe('the quick answers', () => {
  /** MusicBrainz's search, held back until the test lets it answer. */
  function slowMusicBrainz(): { search: World['search']; answer: () => void } {
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    return {
      search: async (query, request) => {
        await held;
        return DEFAULT_WORLD.search(query, request);
      },
      answer: () => {
        answer();
      },
    };
  }

  /** Starts a lookup and lets every answer that is not held back arrive. */
  async function started(free: ReturnType<typeof sources>, song = SONG) {
    const seen: FreeFindings[] = [];
    const final = free.lookup(song, { onFindings: (findings) => seen.push(findings) });
    for (let i = 0; i < 3; i += 1) {
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
    return { seen, final };
  }

  it('are in once TheAudioDB has answered, while MusicBrainz is still being asked', async () => {
    const musicBrainz = slowMusicBrainz();
    const { seen, final } = await started(sources(world({ search: musicBrainz.search })));
    expect(seen).toEqual([
      {
        candidates: [{ videoId: 'testvid0001', source: 'theaudiodb' }],
        channels: [],
        complete: false,
        quickAnswered: false,
        failures: [],
      },
      {
        candidates: [{ videoId: 'testvid0001', source: 'theaudiodb' }],
        channels: [],
        complete: false,
        quickAnswered: true,
        failures: [],
      },
    ]);

    musicBrainz.answer();
    expect(await final).toMatchObject({ complete: true, quickAnswered: true });
    expect(seen.filter((findings) => findings.quickAnswered)).toHaveLength(seen.length - 1);
  });

  it('wait for TheAudioDB’s second try, without decorations', async () => {
    let answer = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const http = world({
      theAudioDb: async (title) => {
        if (title !== 'Sokak Lambası') return reply({ track: null });
        await held;
        return audioDbTrack('Gölge', null);
      },
    });
    const { seen, final } = await started(
      sources(http),
      track('Sokak Lambası (feat. Ayaz)', 'Gölge', 214),
    );
    expect(seen.some((findings) => findings.quickAnswered)).toBe(false);

    answer();
    await final;
    expect(seen.some((findings) => findings.quickAnswered && !findings.complete)).toBe(true);
  });

  it.each<[string, Partial<World>]>([
    ['could not answer', { theAudioDb: () => noReply({ kind: 'offline' }) }],
    [
      'broke',
      {
        theAudioDb: () => {
          throw new Error('a bug');
        },
      },
    ],
  ])('are in when TheAudioDB %s, with its failure listed', async (_name, changes) => {
    const musicBrainz = slowMusicBrainz();
    const { seen, final } = await started(
      sources(world({ ...changes, search: musicBrainz.search })),
    );
    expect(seen.at(-1)).toMatchObject({
      candidates: [],
      complete: false,
      quickAnswered: true,
      failures: [{ source: 'theaudiodb' }],
    });
    musicBrainz.answer();
    await final;
  });

  it('are in at once for a version TheAudioDB is not asked about', async () => {
    const musicBrainz = slowMusicBrainz();
    const { seen, final } = await started(
      sources(world({ search: musicBrainz.search })),
      track('Sokak Lambası - Live at Harbiye', 'Gölge', 230),
    );
    expect(seen).toEqual([
      { candidates: [], channels: [], complete: false, quickAnswered: true, failures: [] },
    ]);
    musicBrainz.answer();
    await final;
  });

  it('include a cached artist’s channels, which are in before anything is asked', async () => {
    const musicBrainz = slowMusicBrainz();
    const { seen, final } = await started(
      sources(world({ search: musicBrainz.search }), cache(record())),
    );
    expect(seen.map((findings) => findings.quickAnswered)).toEqual([false, false, true]);
    expect(seen.at(-1)).toMatchObject({
      candidates: [{ videoId: 'testvid0001', source: 'theaudiodb' }],
      channels: [{ channelId: OFFICIAL, source: 'musicbrainz' }],
      complete: false,
    });
    musicBrainz.answer();
    await final;
  });
});

describe('the artist cache', () => {
  it('makes a known artist’s channels the first thing known, and skips their lookups', async () => {
    const http = world();
    const artists = cache(record());
    const { seen, final } = await lookUp(sources(http, artists));
    expect(seen[0]).toEqual({
      candidates: [],
      channels: [{ channelId: OFFICIAL, source: 'musicbrainz' }],
      complete: false,
      quickAnswered: false,
      failures: [],
    });
    expect(hosts(http).some((path) => path.includes('/ws/2/artist/'))).toBe(false);
    expect(hosts(http).some((path) => path.startsWith('www.wikidata.org'))).toBe(false);
    expect(final.candidates).toHaveLength(3);
    expect(artists.writes).toEqual([]);
  });

  it('searches by the cached artist id', async () => {
    const http = world();
    await lookUp(sources(http, cache(record())));
    const search = http.urls().find((url) => url.pathname === '/ws/2/recording');
    expect(search?.searchParams.get('query')).toBe(`recording:"Sokak Lambası" AND arid:${GOLGE}`);
  });

  it.each([
    ['channels found 31 days ago', record({ fetchedAt: NOW - 31 * DAY }), true],
    ['channels found 29 days ago', record({ fetchedAt: NOW - 29 * DAY }), false],
    ['nothing found 8 days ago', record({ channels: [], fetchedAt: NOW - 8 * DAY }), true],
    ['nothing found 6 days ago', record({ channels: [], fetchedAt: NOW - 6 * DAY }), false],
  ])('with %s, asks again: %s', async (_name, cached, asks) => {
    const http = world();
    const artists = cache(cached);
    await lookUp(sources(http, artists));
    expect(hosts(http).some((path) => path.includes('/ws/2/artist/'))).toBe(asks);
    expect(artists.writes).toHaveLength(asks ? 1 : 0);
  });

  it('works on when the store cannot be read or written', async () => {
    const broken: ArtistCache = {
      getArtist: () => {
        throw new Error('database is locked');
      },
      putArtist: () => {
        throw new Error('database is locked');
      },
    };
    const { final } = await lookUp(sources(world(), broken));
    expect(final.channels).toHaveLength(3);
    expect(final.failures).toEqual([]);
  });
});

describe('isFresh', () => {
  it('trusts channels for 30 days and nothing for 7', () => {
    expect(isFresh(record({ fetchedAt: NOW - ARTIST_FOUND_MAX_AGE_MS + 1 }), NOW)).toBe(true);
    expect(isFresh(record({ fetchedAt: NOW - ARTIST_FOUND_MAX_AGE_MS }), NOW)).toBe(false);
    expect(
      isFresh(record({ channels: [], fetchedAt: NOW - ARTIST_EMPTY_MAX_AGE_MS + 1 }), NOW),
    ).toBe(true);
    expect(isFresh(record({ channels: [], fetchedAt: NOW - ARTIST_EMPTY_MAX_AGE_MS }), NOW)).toBe(
      false,
    );
  });

  it('does not trust a record from the future', () => {
    expect(isFresh(record({ fetchedAt: NOW + DAY }), NOW)).toBe(false);
  });
});

describe('failures', () => {
  it('lists a source that could not answer, keeps the rest, and caches nothing', async () => {
    const artists = cache();
    const http = world({ artist: () => reply(undefined, 503, 1_000) });
    const { final } = await lookUp(sources(http, artists));
    expect(final.failures).toEqual([
      { source: 'musicbrainz', failure: { kind: 'busy', retryAfterMs: 1_000 } },
    ]);
    // The recordings were still asked; Wikidata could not be, without the artist's item.
    expect(sortedCandidates(final).map((c) => c.videoId)).toEqual([
      'testvid0001',
      'testvid0002',
      'testvid0003',
    ]);
    expect(hosts(http).some((path) => path.startsWith('www.wikidata.org'))).toBe(false);
    expect(artists.writes).toEqual([]);
  });

  it('does not cache the artist when Wikidata could not answer', async () => {
    const artists = cache();
    const { final } = await lookUp(
      sources(world({ wikidata: () => noReply({ kind: 'offline' }) }), artists),
    );
    expect(final.failures).toEqual([{ source: 'wikidata', failure: { kind: 'offline' } }]);
    expect(final.channels).toEqual([{ channelId: OFFICIAL, source: 'musicbrainz' }]);
    expect(artists.writes).toEqual([]);
  });

  it('does not cache the artist when the search could not answer, and asks nothing more of MusicBrainz', async () => {
    const artists = cache();
    const http = world({ search: () => noReply({ kind: 'offline' }) });
    const { final } = await lookUp(sources(http, artists));
    expect(final.failures).toEqual([{ source: 'musicbrainz', failure: { kind: 'offline' } }]);
    expect(hosts(http).filter((path) => path.startsWith('musicbrainz.org'))).toHaveLength(1);
    expect(artists.writes).toEqual([]);
  });

  it('still caches the artist when only TheAudioDB failed', async () => {
    const artists = cache();
    const { final } = await lookUp(
      sources(world({ theAudioDb: () => reply(undefined, 404) }), artists),
    );
    expect(final.failures).toEqual([
      {
        source: 'theaudiodb',
        failure: { kind: 'unexpected', detail: 'theaudiodb searchtrack: HTTP 404' },
      },
    ]);
    expect(artists.writes).toMatchObject([{ key: 'golge', theAudioDbId: null }]);
  });

  it('lists a source once, with its first failure', async () => {
    const http = world({
      recording: () => noReply({ kind: 'offline' }),
      artist: () => noReply({ kind: 'busy', retryAfterMs: null }),
    });
    const { final } = await lookUp(sources(http));
    expect(final.failures).toEqual([
      { source: 'musicbrainz', failure: { kind: 'busy', retryAfterMs: null } },
    ]);
  });

  it('never rejects, even when something underneath throws', async () => {
    const http = fakeHttp(() => {
      throw new Error('a bug');
    });
    const { final } = await lookUp(sources(http));
    expect(final.complete).toBe(true);
    expect(final.failures.map((entry) => entry.source).sort()).toEqual([
      'musicbrainz',
      'theaudiodb',
    ]);
  });
});

describe('TheAudioDB', () => {
  it('asks with the title as Spotify gives it, then without decorations', async () => {
    const asked: string[] = [];
    const http = world({
      theAudioDb: (title) => {
        asked.push(title);
        return title === 'Sokak Lambası' ? audioDbTrack() : reply({ track: null });
      },
    });
    const { final } = await lookUp(
      sources(http),
      track('Sokak Lambası (feat. Ayaz)', 'Gölge', 214),
    );
    expect(asked).toEqual(['Sokak Lambası (feat. Ayaz)', 'Sokak Lambası']);
    expect(final.candidates).toContainEqual({ videoId: 'testvid0001', source: 'theaudiodb' });
  });

  it('asks once when there is nothing to strip, and stops at the first track found', async () => {
    const asked: string[] = [];
    const http = world({
      theAudioDb: (title) => {
        asked.push(title);
        return audioDbTrack('Gölge', null);
      },
    });
    await lookUp(sources(http), track('Sokak Lambası - Remastered', 'Gölge', 214));
    expect(asked).toEqual(['Sokak Lambası - Remastered']);
    await lookUp(sources(http));
    expect(asked).toEqual(['Sokak Lambası - Remastered', 'Sokak Lambası']);
  });

  it('ignores a track filed under another artist', async () => {
    const { final } = await lookUp(sources(world({ theAudioDb: () => audioDbTrack('Gölgeler') })));
    expect(final.candidates.filter((c) => c.source === 'theaudiodb')).toEqual([]);
  });

  it.each([
    ['live', 'Sokak Lambası - Live at Harbiye'],
    ['remix', 'Sokak Lambası (Kuzey Remix)'],
  ])('is not asked about a %s version', async (_name, name) => {
    const http = world();
    await lookUp(sources(http), track(name, 'Gölge', 230));
    expect(hosts(http).some((path) => path.startsWith('www.theaudiodb.com'))).toBe(false);
  });
});

describe('aborting', () => {
  it('stops asking and resolves with what was found, complete', async () => {
    const controller = new AbortController();
    const http = world({
      search: (_query, request) =>
        new Promise((resolve) => {
          request.signal?.addEventListener('abort', () => {
            resolve(noReply({ kind: 'aborted' }));
          });
          setTimeout(() => {
            controller.abort();
          }, 0);
        }),
    });
    const { final } = await lookUp(sources(http), SONG, controller.signal);
    expect(final).toEqual({
      candidates: [{ videoId: 'testvid0001', source: 'theaudiodb' }],
      channels: [],
      complete: true,
      quickAnswered: true,
      failures: [{ source: 'musicbrainz', failure: { kind: 'aborted' } }],
    });
    expect(hosts(http).filter((path) => path.startsWith('musicbrainz.org'))).toHaveLength(1);
  });

  it('passes the signal to every request', async () => {
    const controller = new AbortController();
    const http = world();
    await lookUp(sources(http), SONG, controller.signal);
    expect(http.requests.every((request) => request.signal === controller.signal)).toBe(true);
  });
});

describe('tracks with nothing to ask about', () => {
  it('asks nothing when nobody is credited', async () => {
    const http = world();
    const { final } = await lookUp(
      sources(http),
      track('Sokak Lambası', '', 214, { albumArtist: '' }),
    );
    expect(final).toEqual({
      candidates: [],
      channels: [],
      complete: true,
      quickAnswered: true,
      failures: [],
    });
    expect(http.requests).toHaveLength(0);
  });
});

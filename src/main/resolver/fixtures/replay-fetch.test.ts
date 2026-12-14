/**
 * The replay's `fetch`: recordings are made here the way the recorder makes them (the real
 * sources over the recording fetch, against a made-up world), then asked for things in other
 * ways than they were recorded, through the same real sources. Never the network.
 */
import { describe, expect, it } from 'vitest';
import { createHttp, type Http } from '../sources/http';
import { createYouTubeSource } from '../sources/youtube';
import type { SourceResult, YouTubeSource, YouTubeVideosAnswer } from '../sources/types';
import { song } from '../test-support';
import { createRecordingFetch } from './record-fetch';
import { createRecordingBook, type Recording } from './recording';
import { createReplayFetch, type ReplayFetch } from './replay-fetch';
import { fakeWorld, mbArtistUrl, mbSearchUrl, ok, videoItem, type WorldOptions } from './testing';
import { runUntil, VirtualClock } from './virtual-clock';

const KEY = 'AIzaTESTreplayKEYnotREAL000000000000000';
const T0 = Date.UTC(2026, 11, 14, 18);
const TRACK = song(1, 'Sokak Lambası', 'Gölge', 214);
const CHANNEL = 'UCgolgeofficial000000000';
const [A, B, C, GONE, UNKNOWN] = [
  'videoAAAAAA',
  'videoBBBBBB',
  'videoCCCCCC',
  'goneVideo01',
  'neverSeen01',
];
const QUERY = 'Gölge Sokak Lambası';

interface Clients {
  youtube: YouTubeSource;
  http: Http;
}

function clients(fetch: Parameters<typeof createHttp>[0]['fetch'], clock: VirtualClock): Clients {
  const http = createHttp({ fetch, now: clock.read, sleep: clock.sleep, userAgent: 'vibes test' });
  return { youtube: createYouTubeSource(http), http };
}

/** Drives the clock (the sources pace and retry on it) until `work` is done. */
async function drive<T>(clock: VirtualClock, work: Promise<T>): Promise<T> {
  const driven = await runUntil(clock, work, 10 * 60_000);
  if (driven.status !== 'done') throw new Error(driven.status);
  return driven.value;
}

/** A recording made by asking a made-up world what `ask` asks, through the real sources. */
async function recordFrom(
  options: WorldOptions,
  ask: (sources: Clients) => Promise<unknown>,
): Promise<Recording> {
  const clock = new VirtualClock(T0);
  const recorder = createRecordingFetch({
    fetch: fakeWorld(options).fetch,
    now: clock.read,
    caps: { searches: 10, units: 10 },
  });
  const book = createRecordingBook();
  recorder.recordInto(book);
  await drive(clock, ask(clients(recorder.fetch, clock)));
  return book.finish({
    fixtureId: 'golge-sokak-lambasi',
    track: TRACK,
    recordedAt: T0,
    region: 'TR',
    spent: recorder.spent(),
  });
}

function replaying(recording: Recording): Clients & { replay: ReplayFetch; clock: VirtualClock } {
  const clock = new VirtualClock(T0);
  const replay = createReplayFetch(recording);
  return { ...clients(replay.fetch, clock), replay, clock };
}

const WORLD: WorldOptions = {
  videos: [A, B, C].map((id) =>
    videoItem(id, { title: `Gölge - ${id}`, channelTitle: 'Gölge', channelId: CHANNEL }),
  ),
  searches: { [QUERY]: [A, B, GONE] },
};

function videos(
  youtube: YouTubeSource,
  videoIds: string[],
): Promise<SourceResult<YouTubeVideosAnswer>> {
  return youtube.videos({ key: KEY, videoIds, regionCode: 'TR', at: T0 });
}

describe('videos.list from a recording', () => {
  it('answers any grouping of the ids it has seen, in the order asked, without the gone ones', async () => {
    const recording = await recordFrom(WORLD, async ({ youtube }) => {
      await videos(youtube, [A, GONE]);
      await videos(youtube, [B, C]);
    });
    expect(recording.videos.missing).toEqual([GONE]);
    const { youtube, replay } = replaying(recording);

    const first = await videos(youtube, [C, A]);
    expect(first.ok && first.value.facts.map((f) => f.videoId)).toEqual([C, A]);
    const second = await videos(youtube, [GONE, B]);
    expect(second.ok && second.value).toMatchObject({ missing: [GONE] });
    expect(second.ok && second.value.facts.map((f) => f.videoId)).toEqual([B]);
    expect(replay.misses()).toEqual([]);
    expect(replay.requests()).toEqual({ searches: 0, videos: 2, free: 0 });
  });

  it('fails a call with an id it has no answer for, and says which', async () => {
    const recording = await recordFrom(WORLD, ({ youtube }) => videos(youtube, [A]));
    const { youtube, replay } = replaying(recording);
    const result = await videos(youtube, [A, UNKNOWN]);
    expect(result).toEqual({ ok: false, failure: { kind: 'offline' } });
    expect(replay.misses()).toEqual([
      { kind: 'videos.list', detail: `1 of 2 ids not in the recording: ${UNKNOWN}` },
    ]);
  });

  it('refuses a call with other parts or fields than were recorded', async () => {
    const recording = await recordFrom(WORLD, ({ youtube }) => videos(youtube, [A]));
    const { replay } = replaying(recording);
    const url = `https://www.googleapis.com/youtube/v3/videos?part=snippet&id=${A}&fields=items(id)`;
    await expect(replay.fetch(url, {})).rejects.toThrow();
    expect(replay.misses()).toEqual([
      { kind: 'videos.list', detail: 'asked with other parameters than recorded: fields, part' },
    ]);
  });

  it('has nothing to say when nothing was recorded', async () => {
    const recording = await recordFrom(WORLD, () => Promise.resolve());
    const { youtube, replay } = replaying(recording);
    expect((await videos(youtube, [A])).ok).toBe(false);
    expect(replay.misses()[0]?.detail).toBe('the recording has no videos.list answer');
  });
});

describe('search.list from a recording', () => {
  const search = (youtube: YouTubeSource, regionCode: string | null) =>
    youtube.search({ key: KEY, q: QUERY, regionCode });

  it('answers the same query and region, whatever order the parameters come in', async () => {
    const recording = await recordFrom(WORLD, ({ youtube }) => search(youtube, 'tr'));
    expect(recording.searches.map((s) => [s.q, s.regionCode])).toEqual([[QUERY, 'TR']]);
    const { youtube, replay } = replaying(recording);
    const hits = await search(youtube, 'TR');
    expect(hits.ok && hits.value.map((h) => h.videoId)).toEqual([A, B, GONE]);

    const shuffled = new URL('https://www.googleapis.com/youtube/v3/search');
    const recorded = recording.searches[0];
    if (recorded === undefined) throw new Error('no search recorded');
    for (const [name, value] of Object.entries(recorded.shape).reverse()) {
      shuffled.searchParams.set(name, value);
    }
    shuffled.searchParams.set('regionCode', 'TR');
    shuffled.searchParams.set('q', QUERY);
    expect((await replay.fetch(shuffled.href, {})).status).toBe(200);
    expect(replay.misses()).toEqual([]);
  });

  it('misses another region, another query, or other parameters, and never repeats the key', async () => {
    const recording = await recordFrom(WORLD, ({ youtube }) => search(youtube, 'TR'));
    const { youtube, replay } = replaying(recording);
    expect((await search(youtube, null)).ok).toBe(false);
    expect((await youtube.search({ key: KEY, q: 'Gölge Gece Yarısı', regionCode: 'TR' })).ok).toBe(
      false,
    );
    const changed = new URL('https://www.googleapis.com/youtube/v3/search');
    for (const [name, value] of Object.entries(recording.searches[0]?.shape ?? {})) {
      changed.searchParams.set(name, value);
    }
    changed.searchParams.set('maxResults', '50');
    changed.searchParams.set('q', QUERY);
    changed.searchParams.set('regionCode', 'TR');
    await expect(
      replay.fetch(changed.href, { headers: { 'X-Goog-Api-Key': KEY } }),
    ).rejects.toThrow();

    expect(replay.misses()).toEqual([
      { kind: 'search.list', detail: `no answer for the query "${QUERY}"` },
      { kind: 'search.list', detail: 'no answer for the query "Gölge Gece Yarısı" in region TR' },
      { kind: 'search.list', detail: 'asked with other parameters than recorded: maxResults' },
    ]);
    expect(JSON.stringify(replay.misses())).not.toContain(KEY);
  });
});

describe('the free sources from a recording', () => {
  const searchUrl = mbSearchUrl('Sokak Lambası', 'Gölge');
  const artistUrl = mbArtistUrl('22222222-2222-4222-8222-222222222222');

  it("serves a URL's last answer: a 503 that was asked again replays as the 200", async () => {
    const recording = await recordFrom(
      {
        free: {
          [searchUrl]: [{ status: 503, retryAfter: '1' }, ok({ recordings: [] })],
          [artistUrl]: ['no-answer'],
        },
      },
      async ({ http }) => {
        await http.get({ url: searchUrl });
        await http.get({ url: artistUrl });
      },
    );
    const entry = recording.free.find((f) => f.url === new URL(searchUrl).href);
    expect(entry?.attempts).toEqual([503, 200]);
    expect(recording.free.find((f) => f.url === new URL(artistUrl).href)).toMatchObject({
      attempts: ['error'],
      answer: null,
    });

    const { http, replay, clock } = replaying(recording);
    expect(await drive(clock, http.get({ url: searchUrl }))).toEqual({
      ok: true,
      value: { status: 200, body: { recordings: [] }, retryAfterMs: null },
    });
    // No answer then, none now: a failure like the one recorded, not a gap in the recording.
    expect(await drive(clock, http.get({ url: artistUrl }))).toEqual({
      ok: false,
      failure: { kind: 'offline' },
    });
    expect(replay.misses()).toEqual([]);
    expect(replay.requests().free).toBe(2);
  });

  it('keeps a redirect and a final 503 as they were, headers included', async () => {
    const merged = mbArtistUrl('33333333-3333-4333-8333-333333333333');
    const recording = await recordFrom(
      {
        free: {
          [artistUrl]: [{ status: 301, location: merged }],
          [merged]: [ok({ relations: [] })],
          [searchUrl]: [{ status: 503, retryAfter: '1', body: { error: 'busy' } }],
        },
      },
      async ({ http }) => {
        await http.get({ url: artistUrl });
        await http.get({ url: searchUrl });
      },
    );
    const { http, replay, clock } = replaying(recording);
    expect(await drive(clock, http.get({ url: artistUrl }))).toMatchObject({
      ok: true,
      value: { status: 200, body: { relations: [] } },
    });
    // Asked again after each 503, as live, and answered 503 each time.
    expect(await drive(clock, http.get({ url: searchUrl }))).toMatchObject({
      ok: true,
      value: { status: 503 },
    });
    expect(replay.misses()).toEqual([]);
  });

  it('misses a URL it does not have, and anything that is no source of the resolver', async () => {
    const recording = await recordFrom({}, () => Promise.resolve());
    const { replay } = replaying(recording);
    await expect(replay.fetch(searchUrl, {})).rejects.toThrow();
    await expect(replay.fetch('https://example.com/x', {})).rejects.toThrow();
    expect(replay.misses()).toEqual([
      { kind: 'musicbrainz', detail: `no answer for ${new URL(searchUrl).href}` },
      { kind: 'other', detail: 'a request to example.com' },
    ]);
  });
});

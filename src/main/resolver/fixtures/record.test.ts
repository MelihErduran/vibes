/**
 * The fixture recorder against a made-up world (testing.ts), in virtual time: what it records,
 * that a replay of it gives the live run's answer, its plan, and what stops it. Never the network.
 */
import { describe, expect, it } from 'vitest';
import { searchQueries } from '../core';
import { channelId, mbid } from '../sources/testing';
import { song } from '../test-support';
import type { TrackQuery } from '../types';
import type { FixtureEntry } from './fixtures';
import {
  DEFAULT_MAX_AGE_MS,
  planRecording,
  progressLine,
  recordFixtures,
  searchesFor,
  stopMessage,
  type RecorderSummary,
} from './record';
import { CapReached, createRecordingFetch, type RunCaps } from './record-fetch';
import { createRecordingBook, unansweredFree, type Recording } from './recording';
import type { LoadedRecording } from './recordings';
import { replayRecording } from './replay';
import {
  audioDbTrack,
  audioDbUrl,
  fakeWorld,
  mbArtist,
  mbArtistUrl,
  mbRecording,
  mbRecordingUrl,
  mbSearch,
  mbSearchUrl,
  ok,
  videoItem,
  type World,
  type WorldOptions,
} from './testing';
import { runUntil, VirtualClock } from './virtual-clock';

const KEY = 'AIzaTESTrecorderKEYnotREAL0000000000000';
const T0 = Date.UTC(2026, 11, 14, 18);
const DAY = 24 * 60 * 60 * 1_000;

// An invented artist with two songs, and the channels and videos of an invented YouTube.
const SOKAK = song(1, 'Sokak Lambası', 'Gölge', 214);
const GECE = song(2, 'Gece Yarısı', 'Gölge', 190);
const GOLGE = channelId('golgeofficial');
const LABEL = channelId('kuzeyplak');
const FAN = channelId('muzikarsivi2024');
const ARTIST_MBID = mbid(2);

const V = {
  official: 'officialMV1',
  mbLinked: 'mbLinked001',
  label: 'labelUpld01',
  reupload: 'reupload001',
  gone: 'goneVideo01',
  geceOfficial: 'officialGY1',
  geceLabel: 'labelGY0001',
} as const;

function fixture(id: string, track: TrackQuery): FixtureEntry {
  return { id, kinds: [], track, expect: null, note: null };
}

const SOKAK_FIXTURE = fixture('golge-sokak-lambasi', SOKAK);
const FIXTURES = [SOKAK_FIXTURE, fixture('golge-gece-yarisi', GECE)];

function theOnly<T>(list: readonly T[]): T {
  const [first] = list;
  if (first === undefined || list.length !== 1)
    throw new Error(`expected one, got ${String(list.length)}`);
  return first;
}

/**
 * TheAudioDB links Sokak Lambası's official video at once; MusicBrainz is slow (four seconds an
 * answer, longer than the free sources' head start), answers its first search with a 503, and
 * links one more video to the recording; YouTube's searches find label copies, a fan's copy and
 * a video that has since gone.
 */
function worldOptions(clock: VirtualClock): WorldOptions {
  const [sokak1, sokak2] = searchQueries(SOKAK).map((q) => q.q);
  const [gece1, gece2] = searchQueries(GECE).map((q) => q.q);
  return {
    videos: [
      videoItem(V.official, {
        title: 'Gölge - Sokak Lambası (Official Video)',
        channelTitle: 'Gölge',
        channelId: GOLGE,
        duration: 'PT3M41S',
      }),
      videoItem(V.mbLinked, {
        title: 'Gölge - Sokak Lambası (Official Video) [HD]',
        channelTitle: 'Gölge',
        channelId: GOLGE,
        duration: 'PT3M40S',
        views: '10',
      }),
      videoItem(V.label, {
        title: 'Gölge - Sokak Lambası (Official Video)',
        channelTitle: 'Kuzey Plak',
        channelId: LABEL,
        duration: 'PT3M42S',
      }),
      videoItem(V.reupload, {
        title: 'Gölge - Sokak Lambası',
        channelTitle: 'Müzik Arşivi 2024',
        channelId: FAN,
        licensed: false,
      }),
      videoItem(V.geceOfficial, {
        title: 'Gölge - Gece Yarısı (Official Video)',
        channelTitle: 'Gölge Resmi',
        channelId: GOLGE,
        duration: 'PT3M15S',
      }),
      videoItem(V.geceLabel, {
        title: 'Gölge - Gece Yarısı',
        channelTitle: 'Kuzey Plak',
        channelId: LABEL,
        duration: 'PT3M12S',
      }),
    ],
    searches: {
      [sokak1 ?? '']: [V.label, V.official, V.reupload, V.gone],
      [sokak2 ?? '']: [V.official, V.label],
      [gece1 ?? '']: [V.geceLabel, V.geceOfficial, V.gone],
      [gece2 ?? '']: [V.geceOfficial],
    },
    free: {
      [audioDbUrl('Gölge', 'Sokak Lambası')]: [ok(audioDbTrack('Gölge', V.official))],
      [mbSearchUrl('Sokak Lambası', 'Gölge')]: [
        { status: 503, retryAfter: '1', body: { error: 'busy' } },
        ok(
          mbSearch([
            {
              id: mbid(1),
              title: 'Sokak Lambası',
              lengthMs: 214_000,
              artistId: ARTIST_MBID,
              artistName: 'Gölge',
            },
          ]),
        ),
      ],
      [mbSearchUrl('Gece Yarısı', 'Gölge')]: [
        ok(
          mbSearch([
            {
              id: mbid(3),
              title: 'Gece Yarısı',
              lengthMs: 190_000,
              artistId: ARTIST_MBID,
              artistName: 'Gölge',
            },
          ]),
        ),
      ],
      [mbArtistUrl(ARTIST_MBID)]: [ok(mbArtist([GOLGE]))],
      [mbRecordingUrl(mbid(1))]: [ok(mbRecording([V.mbLinked]))],
      [mbRecordingUrl(mbid(3))]: [ok(mbRecording([]))],
    },
    delays: { clock, ms: { 'musicbrainz.org': 4_000 } },
  };
}

interface Recorded {
  summary: RecorderSummary;
  saved: Recording[];
  lines: string[];
  world: World;
}

async function record(
  options: {
    fixtures?: readonly FixtureEntry[];
    caps?: RunCaps;
    world?: (clock: VirtualClock) => WorldOptions;
    save?: (recording: Recording) => void;
  } = {},
): Promise<Recorded> {
  const clock = new VirtualClock(T0);
  const world = fakeWorld((options.world ?? worldOptions)(clock));
  const saved: Recording[] = [];
  const lines: string[] = [];
  const running = recordFixtures({
    fixtures: options.fixtures ?? FIXTURES,
    key: KEY,
    region: 'TR',
    userAgent: 'vibes/0.0.0 (test)',
    caps: options.caps ?? { searches: 20, units: 40 },
    fetch: world.fetch,
    now: clock.read,
    timers: clock.timers,
    sleep: clock.sleep,
    save: options.save ?? ((recording) => saved.push(recording)),
    progress: (line) => lines.push(line),
  });
  const driven = await runUntil(clock, running, 60 * 60_000);
  if (driven.status !== 'done') throw new Error(`the recorder did not finish: ${driven.status}`);
  return { summary: driven.value, saved, lines, world };
}

function searchesSent(world: World): string[] {
  return world
    .asked('www.googleapis.com')
    .filter((url) => new URL(url).pathname.endsWith('/search'))
    .map((url) => new URL(url).searchParams.get('q') ?? '');
}

describe('recordFixtures', () => {
  it('records what each track needs, and what a tuned scorer might ask for', async () => {
    const { summary, saved, lines, world } = await record();
    expect(summary.stopped).toBeNull();
    expect(saved.map((r) => r.fixtureId)).toEqual(['golge-sokak-lambasi', 'golge-gece-yarisi']);
    const [sokak, gece] = saved;
    if (sokak === undefined || gece === undefined) throw new Error('two recordings expected');

    // The free link was clearly right, so the live run searched nothing for Sokak Lambası: both
    // queries for its video were sent afterwards, for the replay's sake, and every id they found was looked up.
    expect(sokak.searches.map((s) => s.q)).toEqual(
      searchQueries(SOKAK)
        .filter((q) => q.wants === 'video')
        .map((q) => q.q),
    );
    expect(sokak.searches.every((s) => s.regionCode === 'TR')).toBe(true);
    expect(Object.keys(sokak.videos.items).sort()).toEqual(
      [V.label, V.mbLinked, V.official, V.reupload].sort(),
    );
    expect(sokak.videos.missing).toEqual([V.gone]);
    expect(sokak.track).toEqual(SOKAK);
    expect(sokak.region).toBe('TR');
    expect(sokak.recordedAt).toBeGreaterThanOrEqual(T0);

    // MusicBrainz's 503 is kept as history; its 200 is what a replay serves.
    const search = sokak.free.find(
      (f) => f.url === new URL(mbSearchUrl('Sokak Lambası', 'Gölge')).href,
    );
    expect(search?.attempts).toEqual([503, 200]);
    expect(search?.answer?.status).toBe(200);

    // Each track's store is its own: the second song by the artist asked for the artist again.
    expect(gece.free.map((f) => f.url)).toContain(new URL(mbArtistUrl(ARTIST_MBID)).href);

    // The search for a clip was never needed, so two searches a track; the run counted what it sent.
    expect(searchesSent(world)).toHaveLength(4);
    expect(summary.spent.searches).toBe(4);
    expect(sokak.spent.searches + gece.spent.searches).toBe(4);
    expect(summary.spent.units).toBe(sokak.spent.units + gece.spent.units);

    // The key went to YouTube in a header, and nowhere else.
    const youtube = world.requests.filter((r) => r.url.startsWith('https://www.googleapis.com/'));
    expect(youtube.every((r) => r.key === KEY && !r.url.includes(KEY))).toBe(true);
    expect(
      world.requests
        .filter((r) => !r.url.startsWith('https://www.googleapis.com/'))
        .every((r) => r.key === null),
    ).toBe(true);
    expect(JSON.stringify(saved)).not.toContain(KEY);
    expect(JSON.stringify(saved)).not.toMatch(/api-key|user-agent/iu);

    // Progress: the fixture id and counts, nothing from the services.
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      /^\[1\/2\] golge-sokak-lambasi: 2 searches, \d+ units?, \d+ free requests, \d+ s; saved$/u,
    );
    expect(lines.join('\n')).not.toMatch(/Gölge|Lambası|Yarısı|Official|youtu|spotify:/u);
  });

  it('records what a replay can answer in full, and the replay picks what the live run picked', async () => {
    const { summary, saved } = await record();
    // One of the artist's own uploads; which of the two is the scorer's business.
    expect([V.official, V.mbLinked]).toContain(summary.tracks[0]?.pick);
    expect(summary.tracks[1]?.pick).toBe(V.geceOfficial);
    for (const [index, recording] of saved.entries()) {
      const first = await replayRecording(recording);
      expect(first.misses).toEqual([]);
      expect(first.verdict).toEqual({
        status: 'video',
        videoId: summary.tracks[index]?.pick,
      });
      // The same on every run.
      expect(await replayRecording(recording)).toEqual(first);
    }
  });

  it('answers a grouping of ids the live run never asked for', async () => {
    // Live, TheAudioDB answered after the head start: the search went out, and its link was
    // looked up together with what the search found. In a replay it answers at once, its link is
    // looked up on its own and taken without a search: a call the live run never made, answered
    // by id.
    const slowAudioDb = (clock: VirtualClock): WorldOptions => ({
      ...worldOptions(clock),
      delays: { clock, ms: { 'musicbrainz.org': 4_000, 'www.theaudiodb.com': 2_000 } },
    });
    const { saved, world } = await record({ fixtures: [SOKAK_FIXTURE], world: slowAudioDb });
    const liveCalls = world
      .asked('www.googleapis.com')
      .filter((url) => new URL(url).pathname.endsWith('/videos'))
      .map((url) => (new URL(url).searchParams.get('id') ?? '').split(','));
    expect(liveCalls).toContainEqual(expect.arrayContaining([V.official, V.label]));
    expect(liveCalls).not.toContainEqual([V.official]);
    const outcome = await replayRecording(theOnly(saved));
    expect(outcome.misses).toEqual([]);
    expect(outcome.verdict.status).toBe('video');
    expect(outcome.requests.searches).toBe(0);
    const facts = outcome.ranking.filter((line) => line.title !== null).map((line) => line.videoId);
    expect(facts).toEqual(expect.arrayContaining([V.official, V.mbLinked]));
  });

  it('stops at the cap, before a request would go over it, and saves nothing it could not finish', async () => {
    const { summary, saved, world, lines } = await record({ caps: { searches: 1, units: 40 } });
    expect(searchesSent(world)).toHaveLength(1);
    expect(saved).toEqual([]);
    expect(summary.tracks).toHaveLength(1);
    expect(summary.tracks[0]?.notSaved).toContain('cap');
    expect(summary.stopped).toContain('cap');
    expect(lines[0]).toContain('NOT saved');
  });

  it("stops at YouTube's first failure, such as a spent quota", async () => {
    const { summary, saved } = await record({
      world: (clock) => ({
        ...worldOptions(clock),
        youtube: {
          status: 403,
          body: { error: { code: 403, errors: [{ reason: 'quotaExceeded' }] } },
        },
      }),
    });
    expect(saved).toEqual([]);
    expect(summary.tracks).toHaveLength(1);
    expect(summary.stopped).toContain('quota');
  });

  it('stops when a recording cannot be written', async () => {
    const { summary } = await record({
      save: () => {
        throw new Error('disk full');
      },
    });
    expect(summary.tracks).toHaveLength(1);
    expect(summary.tracks[0]?.notSaved).toContain('disk full');
    expect(summary.stopped).not.toBeNull();
  });
});

describe('the recording fetch', () => {
  it('does not send a search past the cap, and says why', async () => {
    const world = fakeWorld();
    const recorder = createRecordingFetch({
      fetch: world.fetch,
      now: () => T0,
      caps: { searches: 1, units: 0 },
    });
    recorder.recordInto(createRecordingBook());
    const search = 'https://www.googleapis.com/youtube/v3/search?part=snippet&q=a';
    await recorder.fetch(search, { headers: { 'X-Goog-Api-Key': KEY } });
    await expect(recorder.fetch(search, {})).rejects.toBeInstanceOf(CapReached);
    await expect(
      recorder.fetch('https://www.googleapis.com/youtube/v3/videos?part=id&id=abcdefghijk', {}),
    ).rejects.toBeInstanceOf(CapReached);
    expect(world.requests).toHaveLength(1);
    expect(recorder.spent()).toEqual({ searches: 1, units: 0, freeRequests: 0 });
    expect(recorder.problems().map((p) => [p.method, p.kind])).toEqual([
      ['search.list', 'cap'],
      ['videos.list', 'cap'],
    ]);
  });

  it('hands the sources the answer as it came, with only the headers they read', async () => {
    const url = mbSearchUrl('X', 'Y');
    const world = fakeWorld({
      free: { [url]: [{ status: 503, retryAfter: '1', location: '/elsewhere', body: { a: 1 } }] },
    });
    const recorder = createRecordingFetch({
      fetch: world.fetch,
      now: () => T0,
      caps: { searches: 0, units: 0 },
    });
    const book = createRecordingBook();
    recorder.recordInto(book);
    const response = await recorder.fetch(url, {});
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('1');
    expect(response.headers.get('location')).toBe('/elsewhere');
    expect(await response.json()).toEqual({ a: 1 });
    const recording = book.finish({
      fixtureId: 'x',
      track: SOKAK,
      recordedAt: T0,
      region: null,
      spent: recorder.spent(),
    });
    expect(recording.free[0]).toMatchObject({
      attempts: [503],
      answer: { status: 503, json: { a: 1 }, retryAfter: '1', location: '/elsewhere' },
    });
  });

  it('records a free request that got no answer, and lists YouTube failures without recording them', async () => {
    const url = mbSearchUrl('X', 'Y');
    const world = fakeWorld({
      free: { [url]: ['no-answer'] },
      youtube: {
        status: 500,
        body: { error: { code: 500, errors: [{ reason: 'backendError' }] } },
      },
    });
    const recorder = createRecordingFetch({
      fetch: world.fetch,
      now: () => T0,
      caps: { searches: 5, units: 5 },
    });
    const book = createRecordingBook();
    recorder.recordInto(book);
    await expect(recorder.fetch(url, {})).rejects.toThrow();
    const failed = await recorder.fetch('https://www.googleapis.com/youtube/v3/search?q=a', {});
    expect(failed.status).toBe(500);
    expect(recorder.problems()).toEqual([{ method: 'search.list', kind: 'busy', status: 500 }]);
    const recording = book.finish({
      fixtureId: 'x',
      track: SOKAK,
      recordedAt: T0,
      region: null,
      spent: recorder.spent(),
    });
    expect(recording.searches).toEqual([]);
    expect(recording.free[0]).toMatchObject({ attempts: ['error'], answer: null });
  });
});

describe('planRecording', () => {
  const AYNA = song(3, 'Ayna', 'Mavi Duman', 205);
  const fixtures = [fixture('a', SOKAK), fixture('b', GECE), fixture('c', AYNA)];
  const usable = (ageMs: number): LoadedRecording => ({
    status: 'usable',
    ageMs,
    recording: {} as Recording,
  });
  const selection = { only: null, force: false, maxAgeMs: DEFAULT_MAX_AGE_MS };

  it('records what has no usable recording or an old one, and keeps the rest', () => {
    const loaded = new Map<string, LoadedRecording>([
      ['a', usable(DAY)],
      ['b', usable(8 * DAY)],
      [
        'c',
        {
          status: 'unusable',
          why: 'the fixture track has changed since it was recorded',
          recording: null,
        },
      ],
    ]);
    const plan = planRecording(fixtures, loaded, selection);
    expect(plan.keep.map((k) => k.fixture.id)).toEqual(['a']);
    expect(plan.record.map((r) => [r.fixture.id, r.why])).toEqual([
      ['b', 'the recording is 8 days old'],
      ['c', 'the recording cannot be used: the fixture track has changed since it was recorded'],
    ]);
    expect(plan.searches).toBe(searchesFor([GECE, AYNA]));
  });

  it('records the fixtures named with --only whatever their age, and every one with --force', () => {
    const loaded = new Map<string, LoadedRecording>(fixtures.map((f) => [f.id, usable(DAY)]));
    const only = planRecording(fixtures, loaded, { ...selection, only: ['b', 'nope'] });
    expect(only.record.map((r) => [r.fixture.id, r.why])).toEqual([['b', 'named with --only']]);
    expect(only.keep).toEqual([]);
    expect(only.unknown).toEqual(['nope']);
    const forced = planRecording(fixtures, loaded, { ...selection, force: true });
    expect(forced.record.map((r) => r.fixture.id)).toEqual(['a', 'b', 'c']);
  });

  it('counts every query of every track as the worst case', () => {
    expect(searchesFor([SOKAK, GECE])).toBe(
      searchQueries(SOKAK).length + searchQueries(GECE).length,
    );
    expect(searchesFor([SOKAK])).toBe(3);
  });
});

describe('messages', () => {
  it('prints the fixture id and counts only', () => {
    const line = {
      number: 3,
      total: 10,
      fixtureId: 'some-id',
      spent: { searches: 1, units: 2, freeRequests: 1 },
      unanswered: 0,
      seconds: 38,
      notSaved: null,
    };
    expect(progressLine(line)).toBe(
      '[3/10] some-id: 1 search, 2 units, 1 free request, 38 s; saved',
    );
    expect(
      progressLine({ ...line, spent: { ...line.spent, freeRequests: 14 }, unanswered: 2 }),
    ).toBe('[3/10] some-id: 1 search, 2 units, 14 free requests (2 never answered), 38 s; saved');
    expect(progressLine({ ...line, notSaved: 'YouTube search.list: quota (HTTP 403)' })).toBe(
      '[3/10] some-id: 1 search, 2 units, 1 free request, 38 s; NOT saved: YouTube search.list: quota (HTTP 403)',
    );
  });

  it('counts the free URLs that never got a usable answer', () => {
    const free = (answer: { status: number } | null) => ({
      url: 'https://musicbrainz.org/ws/2/x',
      source: 'musicbrainz' as const,
      attempts: [],
      answer: answer === null ? null : { ...answer, retryAfter: null, location: null },
      at: T0,
    });
    expect(
      unansweredFree({
        free: [
          free(null),
          free({ status: 503 }),
          free({ status: 429 }),
          free({ status: 404 }),
          free({ status: 200 }),
        ],
      }),
    ).toBe(3);
  });

  it('says what to do when YouTube stops the run', () => {
    const caps = { searches: 20, units: 40 };
    const message = (kind: 'quota' | 'key-rejected' | 'invalid-region' | 'offline') =>
      stopMessage([{ method: 'search.list', kind, status: null }], caps);
    expect(message('quota')).toContain('midnight Pacific');
    expect(message('key-rejected')).toContain('.env.local');
    expect(message('invalid-region')).toContain('--region');
    expect(message('offline')).toContain('could not be reached');
    expect(stopMessage([{ method: 'search.list', kind: 'cap', status: null }], caps)).toContain(
      '20 searches',
    );
  });
});

import { describe, expect, it } from 'vitest';
import type { VideoFacts } from '../types';
import { channelId, fakeHttp, noReply, reply } from './testing';
import type { SourceFailure, SourceResult, YouTubeVideosAnswer } from './types';
import {
  DESCRIPTION_HEAD,
  DESCRIPTION_TAIL,
  SEARCH_RESULTS,
  createYouTubeSource,
  isRegionBlocked,
  parseSearchResponse,
  parseVideosResponse,
  shortenDescription,
  youTubeFailure,
} from './youtube';

/** An invented key in the shape of a real one. */
const KEY = 'AIzaTESTtestTESTtestTESTtestTESTtest123';
const AT = Date.UTC(2026, 11, 14, 20);

/** Made-up video ids, 11 characters of YouTube's alphabet. */
const A = 'testvid0001';
const B = 'testvid0002';
const C = 'testvid0003';

/** One `videos.list` item in the documented shape, invented throughout. */
function item(
  id: string,
  more: Partial<Record<'snippet' | 'contentDetails' | 'status' | 'statistics', object>> = {},
) {
  return {
    id,
    snippet: {
      publishedAt: '2024-05-01T12:00:00Z',
      channelId: channelId('golgeofficial'),
      title: 'Gölge - Sokak Lambası (Official Video)',
      description: 'Directed by Nobody In Particular',
      channelTitle: 'Gölge',
      categoryId: '10',
      liveBroadcastContent: 'none',
      ...more.snippet,
    },
    contentDetails: {
      duration: 'PT3M33S',
      licensedContent: true,
      contentRating: {},
      ...more.contentDetails,
    },
    status: { embeddable: true, madeForKids: false, ...more.status },
    statistics: { viewCount: '1234567', ...more.statistics },
  };
}

function value<T>(result: SourceResult<T>): T {
  if (!result.ok) throw new Error(`expected a value, got ${JSON.stringify(result.failure)}`);
  return result.value;
}

function failureOf<T>(result: SourceResult<T>): SourceFailure {
  if (result.ok) throw new Error('expected a failure');
  return result.failure;
}

function facts(answer: YouTubeVideosAnswer, id: string): VideoFacts {
  const found = answer.facts.find((fact) => fact.videoId === id);
  if (found === undefined) throw new Error(`no facts for ${id}`);
  return found;
}

const context = { videoIds: [A], regionCode: 'TR', at: AT };

describe('search', () => {
  it('asks search.list for embeddable videos, unfiltered, with the key in a header', async () => {
    const http = fakeHttp(() => reply({ items: [] }));
    await createYouTubeSource(http).search({
      key: KEY,
      q: 'Gölge Sokak Lambası',
      regionCode: 'tr',
    });

    const [url] = http.urls();
    expect(url?.href.split('?')[0]).toBe('https://www.googleapis.com/youtube/v3/search');
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      part: 'snippet',
      type: 'video',
      videoEmbeddable: 'true',
      safeSearch: 'none',
      maxResults: String(SEARCH_RESULTS),
      q: 'Gölge Sokak Lambası',
      regionCode: 'TR',
      fields: 'items/id/videoId',
    });
    expect(http.requests[0]?.headers).toEqual({ 'X-Goog-Api-Key': KEY });
    expect(http.requests[0]?.url).not.toContain(KEY);
  });

  it('leaves the region to YouTube when there is none', async () => {
    const http = fakeHttp(() => reply({ items: [] }));
    await createYouTubeSource(http).search({ key: KEY, q: 'x', regionCode: null });
    expect(http.urls()[0]?.searchParams.has('regionCode')).toBe(false);
  });

  it('hands back the hits in order', async () => {
    const http = fakeHttp(() => reply({ items: [{ id: { videoId: A } }, { id: { videoId: B } }] }));
    const result = await createYouTubeSource(http).search({ key: KEY, q: 'x', regionCode: null });
    expect(value(result)).toEqual([
      { videoId: A, rank: 0 },
      { videoId: B, rank: 1 },
    ]);
  });

  it.each([
    [
      'a key that cannot be one',
      { key: 'has spaces in it' },
      { kind: 'key-rejected', why: 'invalid' },
    ],
    ['an empty key', { key: '' }, { kind: 'key-rejected', why: 'invalid' }],
    ['a region that cannot be one', { regionCode: 'Türkiye' }, { kind: 'invalid-region' }],
    ['an empty query', { q: '  ' }, { kind: 'unexpected', detail: 'search.list: empty query' }],
  ])('refuses %s without asking', async (_name, change, expected) => {
    const http = fakeHttp(() => reply({ items: [] }));
    const request = { key: KEY, q: 'x', regionCode: null, ...change };
    expect(failureOf(await createYouTubeSource(http).search(request))).toEqual(expected);
    expect(http.requests).toHaveLength(0);
  });

  it('passes the signal on, and a failure without an answer back', async () => {
    const http = fakeHttp(() => noReply({ kind: 'offline' }));
    const signal = new AbortController().signal;
    const result = await createYouTubeSource(http).search({
      key: KEY,
      q: 'x',
      regionCode: null,
      signal,
    });
    expect(failureOf(result)).toEqual({ kind: 'offline' });
    expect(http.requests[0]?.signal).toBe(signal);
  });

  it('reads an error answer by D-030', async () => {
    const http = fakeHttp(() =>
      reply(
        { error: { code: 403, errors: [{ reason: 'quotaExceeded', domain: 'youtube.quota' }] } },
        403,
      ),
    );
    const result = await createYouTubeSource(http).search({ key: KEY, q: 'x', regionCode: null });
    expect(failureOf(result)).toEqual({ kind: 'quota' });
  });
});

describe('parseSearchResponse', () => {
  it('keeps YouTube positions when an odd item is left out, and drops repeats', () => {
    const body = {
      items: [
        { id: { videoId: A } },
        { id: { channelId: channelId('somechannel') } },
        { id: { videoId: B } },
        { id: { videoId: A } },
      ],
    };
    expect(value(parseSearchResponse(body))).toEqual([
      { videoId: A, rank: 0 },
      { videoId: B, rank: 2 },
    ]);
  });

  it('is an empty answer for no items', () => {
    expect(value(parseSearchResponse({ items: [] }))).toEqual([]);
  });

  it('is unexpected when no item is a video, or there is no list', () => {
    expect(failureOf(parseSearchResponse({ items: [{ id: { videoId: 'short' } }] }))).toEqual({
      kind: 'unexpected',
      detail: 'search.list: items[0].id.videoId',
    });
    expect(failureOf(parseSearchResponse({}))).toEqual({
      kind: 'unexpected',
      detail: 'search.list: items',
    });
    expect(failureOf(parseSearchResponse(undefined))).toMatchObject({ kind: 'unexpected' });
  });
});

describe('videos', () => {
  it('asks videos.list for every part VideoFacts needs, trimmed with fields', async () => {
    const http = fakeHttp(() => reply({ items: [item(A), item(B)] }));
    const result = await createYouTubeSource(http).videos({
      key: KEY,
      videoIds: [A, B],
      regionCode: 'tr',
      at: AT,
    });
    const url = http.urls()[0];
    expect(url?.pathname).toBe('/youtube/v3/videos');
    expect(url?.searchParams.get('part')).toBe('snippet,contentDetails,status,statistics');
    expect(url?.searchParams.get('id')).toBe(`${A},${B}`);
    expect(url?.searchParams.get('fields')).toMatch(
      /^items\(id,snippet\(.*\),statistics\/viewCount\)$/u,
    );
    expect(http.requests[0]?.headers).toEqual({ 'X-Goog-Api-Key': KEY });
    expect(value(result).facts.map((fact) => fact.videoId)).toEqual([A, B]);
  });

  it.each([
    ['no ids', []],
    ['51 ids', Array.from({ length: 51 }, (_, n) => `testvid${String(n).padStart(4, '0')}`)],
    ['a repeated id', [A, A]],
    ['something that is not an id', [A, 'not-an-id']],
  ])('refuses %s without asking', async (_name, videoIds) => {
    const http = fakeHttp(() => reply({ items: [] }));
    const result = await createYouTubeSource(http).videos({
      key: KEY,
      videoIds,
      regionCode: null,
      at: AT,
    });
    expect(failureOf(result)).toMatchObject({ kind: 'unexpected' });
    expect(http.requests).toHaveLength(0);
  });

  it('refuses a key that cannot be one without asking', async () => {
    const http = fakeHttp(() => reply({ items: [] }));
    const result = await createYouTubeSource(http).videos({
      key: 'line\nbreak',
      videoIds: [A],
      regionCode: null,
      at: AT,
    });
    expect(failureOf(result)).toEqual({ kind: 'key-rejected', why: 'invalid' });
    expect(http.requests).toHaveLength(0);
  });

  it('takes an unreadable region as unknown, which blocks nothing', async () => {
    const restricted = item(A, { contentDetails: { regionRestriction: { blocked: ['TR'] } } });
    const http = fakeHttp(() => reply({ items: [restricted] }));
    const result = await createYouTubeSource(http).videos({
      key: KEY,
      videoIds: [A],
      regionCode: 'Türkiye',
      at: AT,
    });
    expect(facts(value(result), A).regionBlocked).toBe(false);
  });
});

describe('parseVideosResponse', () => {
  it('fills every field of VideoFacts', () => {
    const answer = value(parseVideosResponse({ items: [item(A)] }, context));
    expect(answer).toEqual({
      facts: [
        {
          videoId: A,
          title: 'Gölge - Sokak Lambası (Official Video)',
          channelId: channelId('golgeofficial'),
          channelTitle: 'Gölge',
          description: 'Directed by Nobody In Particular',
          durationSeconds: 213,
          viewCount: 1_234_567,
          categoryId: '10',
          publishedAt: '2024-05-01T12:00:00Z',
          embeddable: true,
          ageRestricted: false,
          regionBlocked: false,
          live: false,
          licensedContent: true,
          madeForKids: false,
          fetchedAt: AT,
        },
      ],
      missing: [],
    });
  });

  it('says which ids did not come back: deleted or private', () => {
    const answer = value(
      parseVideosResponse({ items: [item(B)] }, { ...context, videoIds: [A, B, C] }),
    );
    expect(answer.facts.map((fact) => fact.videoId)).toEqual([B]);
    expect(answer.missing).toEqual([A, C]);
  });

  it('reads an empty list as every id missing', () => {
    expect(value(parseVideosResponse({ items: [] }, { ...context, videoIds: [A, B] }))).toEqual({
      facts: [],
      missing: [A, B],
    });
  });

  it('ignores videos it did not ask about, and repeats', () => {
    const answer = value(parseVideosResponse({ items: [item(A), item(B), item(A)] }, context));
    expect(answer.facts.map((fact) => fact.videoId)).toEqual([A]);
  });

  it('leaves out a malformed video, which is then neither known nor missing', () => {
    const broken = item(B, { status: { embeddable: 'yes' } });
    const answer = value(
      parseVideosResponse({ items: [item(A), broken] }, { ...context, videoIds: [A, B] }),
    );
    expect(answer.facts.map((fact) => fact.videoId)).toEqual([A]);
    expect(answer.missing).toEqual([]);
  });

  it('is unexpected when every video is malformed, naming the first field', () => {
    const broken = item(A, { snippet: { title: 42 } });
    expect(failureOf(parseVideosResponse({ items: [broken] }, context))).toEqual({
      kind: 'unexpected',
      detail: 'videos.list: items[0].snippet.title',
    });
    expect(failureOf(parseVideosResponse({ kind: 'youtube#videoListResponse' }, context))).toEqual({
      kind: 'unexpected',
      detail: 'videos.list: items',
    });
  });

  it.each([
    [
      'a missing madeForKids',
      { status: { embeddable: true, madeForKids: undefined } },
      'status.madeForKids',
    ],
    [
      'a duration that is not one',
      { contentDetails: { duration: '3:33' } },
      'contentDetails.duration',
    ],
    [
      'a view count that is not a count',
      { statistics: { viewCount: '-5' } },
      'statistics.viewCount',
    ],
    ['a missing channel', { snippet: { channelId: undefined } }, 'snippet.channelId'],
  ])('reads %s as malformed', (_name, change, field) => {
    expect(failureOf(parseVideosResponse({ items: [item(A, change)] }, context))).toEqual({
      kind: 'unexpected',
      detail: `videos.list: items[0].${field}`,
    });
  });

  it('takes absent optional fields as empty', () => {
    const sparse = item(A, {
      snippet: { description: undefined, categoryId: undefined, publishedAt: undefined },
      contentDetails: { contentRating: undefined },
    });
    delete (sparse as { statistics?: unknown }).statistics;
    const fact = facts(value(parseVideosResponse({ items: [sparse] }, context)), A);
    expect(fact).toMatchObject({
      description: '',
      categoryId: null,
      publishedAt: null,
      viewCount: null,
      ageRestricted: false,
    });
  });

  it('reads the age restriction', () => {
    const restricted = item(A, {
      contentDetails: { contentRating: { ytRating: 'ytAgeRestricted' } },
    });
    expect(
      facts(value(parseVideosResponse({ items: [restricted] }, context)), A).ageRestricted,
    ).toBe(true);
  });

  it('reads the made-for-kids designation and embeddability', () => {
    const kids = item(A, { status: { embeddable: false, madeForKids: true } });
    expect(facts(value(parseVideosResponse({ items: [kids] }, context)), A)).toMatchObject({
      embeddable: false,
      madeForKids: true,
    });
  });

  it.each([
    [
      'live now',
      { snippet: { liveBroadcastContent: 'live' }, contentDetails: { duration: 'P0D' } },
      null,
    ],
    [
      'a premiere to come, with no duration',
      { snippet: { liveBroadcastContent: 'upcoming' }, contentDetails: { duration: undefined } },
      null,
    ],
    ['a broadcast saying P0D', { contentDetails: { duration: 'P0D' } }, null],
  ])('reads %s as live', (_name, change, duration) => {
    const fact = facts(value(parseVideosResponse({ items: [item(A, change)] }, context)), A);
    expect(fact.live).toBe(true);
    expect(fact.durationSeconds).toBe(duration);
  });

  it('reads a finished video, even a long one, as not live', () => {
    const long = item(A, { contentDetails: { duration: 'PT1H2M3S' } });
    const fact = facts(value(parseVideosResponse({ items: [long] }, context)), A);
    expect(fact).toMatchObject({ live: false, durationSeconds: 3_723 });
  });

  it('works out region blocking for the region asked', () => {
    const body = {
      items: [
        item(A, { contentDetails: { regionRestriction: { allowed: ['DE', 'US'] } } }),
        item(B, { contentDetails: { regionRestriction: { blocked: ['DE'] } } }),
      ],
    };
    const inTurkey = value(parseVideosResponse(body, { ...context, videoIds: [A, B] }));
    expect(facts(inTurkey, A).regionBlocked).toBe(true);
    expect(facts(inTurkey, B).regionBlocked).toBe(false);
    const nowhere = value(
      parseVideosResponse(body, { ...context, videoIds: [A, B], regionCode: null }),
    );
    expect(nowhere.facts.every((fact) => !fact.regionBlocked)).toBe(true);
  });

  it('keeps a long description to its start and its end', () => {
    const middle = 'lyrics line\n'.repeat(1_000);
    const long = item(A, {
      snippet: { description: `Directed by X\n${middle}Auto-generated by YouTube.` },
    });
    const description = facts(
      value(parseVideosResponse({ items: [long] }, context)),
      A,
    ).description;
    expect(description.startsWith('Directed by X')).toBe(true);
    expect(description.endsWith('Auto-generated by YouTube.')).toBe(true);
    expect(description.length).toBeLessThan(DESCRIPTION_HEAD + DESCRIPTION_TAIL + 5);
  });
});

describe('isRegionBlocked', () => {
  it.each([
    ['no restriction', null, null, 'TR', false],
    ['an unknown region', ['DE'], null, null, false],
    ['a region on the allowed list', ['DE', 'TR'], null, 'TR', false],
    ['a region off the allowed list', ['DE'], null, 'TR', true],
    ['an empty allowed list', [], null, 'TR', true],
    ['a region on the blocked list', null, ['TR'], 'TR', true],
    ['a region off the blocked list', null, ['DE'], 'TR', false],
    ['an empty blocked list', null, [], 'TR', false],
    ['both lists, blocked by either', ['TR'], ['TR'], 'TR', true],
    ['lower case', ['tr'], null, 'TR', false],
  ])('%s', (_name, allowed, blocked, region, expected) => {
    expect(isRegionBlocked({ allowed, blocked }, region)).toBe(expected);
  });
});

describe('shortenDescription', () => {
  it('leaves a description that fits as it is', () => {
    const text = 'x'.repeat(DESCRIPTION_HEAD + DESCRIPTION_TAIL);
    expect(shortenDescription(text)).toBe(text);
  });

  it('never cuts a character in half', () => {
    const text = '🎶'.repeat(DESCRIPTION_HEAD + DESCRIPTION_TAIL + 10);
    const short = shortenDescription(text);
    expect(short).toBe(`${'🎶'.repeat(DESCRIPTION_HEAD)}\n…\n${'🎶'.repeat(DESCRIPTION_TAIL)}`);
  });
});

describe('youTubeFailure (D-030)', () => {
  const error = (status: number, reasons: string[], details: object[] = []) => ({
    status,
    retryAfterMs: null,
    body: {
      error: {
        code: status,
        message: 'A message that might name something private.',
        errors: reasons.map((reason) => ({ reason, domain: 'global', message: 'x' })),
        details,
      },
    },
  });
  const errorInfo = (reason: string) => ({
    '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
    reason,
    domain: 'googleapis.com',
  });

  it.each([
    ['quotaExceeded', error(403, ['quotaExceeded']), { kind: 'quota' }],
    ['dailyLimitExceeded', error(403, ['dailyLimitExceeded']), { kind: 'quota' }],
    ['keyInvalid', error(400, ['keyInvalid']), { kind: 'key-rejected', why: 'invalid' }],
    ['keyExpired', error(400, ['keyExpired']), { kind: 'key-rejected', why: 'invalid' }],
    [
      'a rejected key as the live API words it',
      error(400, ['badRequest'], [errorInfo('API_KEY_INVALID')]),
      { kind: 'key-rejected', why: 'invalid' },
    ],
    [
      'accessNotConfigured',
      error(403, ['accessNotConfigured']),
      { kind: 'key-rejected', why: 'api-disabled' },
    ],
    [
      'SERVICE_DISABLED',
      error(403, ['forbidden'], [errorInfo('SERVICE_DISABLED')]),
      { kind: 'key-rejected', why: 'api-disabled' },
    ],
    [
      'a key restricted to other APIs',
      error(403, ['forbidden'], [errorInfo('API_KEY_SERVICE_BLOCKED')]),
      { kind: 'key-rejected', why: 'restricted' },
    ],
    [
      'a key restricted to websites',
      error(403, ['forbidden'], [errorInfo('API_KEY_HTTP_REFERRER_BLOCKED')]),
      { kind: 'key-rejected', why: 'restricted' },
    ],
    [
      'forbidden on a plain read',
      error(403, ['forbidden']),
      { kind: 'key-rejected', why: 'restricted' },
    ],
    ['rateLimitExceeded', error(403, ['rateLimitExceeded']), { kind: 'busy', retryAfterMs: null }],
    [
      'userRateLimitExceeded',
      error(403, ['userRateLimitExceeded']),
      { kind: 'busy', retryAfterMs: null },
    ],
    ['invalidRegionCode', error(400, ['invalidRegionCode']), { kind: 'invalid-region' }],
    [
      'another 400',
      error(400, ['invalidParameter']),
      { kind: 'unexpected', detail: 'videos.list: HTTP 400 invalidParameter' },
    ],
    [
      'a 404 without a body',
      { status: 404, body: undefined, retryAfterMs: null },
      { kind: 'unexpected', detail: 'videos.list: HTTP 404' },
    ],
  ])('%s', (_name, answer, expected) => {
    expect(youTubeFailure('videos.list', answer)).toEqual(expected);
  });

  it('is busy for 429 and 5xx, with Retry-After, whatever the body', () => {
    expect(
      youTubeFailure('search.list', { status: 429, body: undefined, retryAfterMs: 5_000 }),
    ).toEqual({
      kind: 'busy',
      retryAfterMs: 5_000,
    });
    expect(
      youTubeFailure('search.list', { status: 503, body: '<html>', retryAfterMs: null }),
    ).toEqual({
      kind: 'busy',
      retryAfterMs: null,
    });
  });

  it('puts the quota before anything else in the same answer', () => {
    expect(youTubeFailure('x', error(403, ['forbidden', 'quotaExceeded']))).toEqual({
      kind: 'quota',
    });
  });

  it('never repeats a message, and repeats only a reason that is an identifier', () => {
    const failure = youTubeFailure('x', error(400, ['has spaces: secret'], []));
    expect(failure).toEqual({ kind: 'unexpected', detail: 'x: HTTP 400' });
  });
});

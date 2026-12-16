import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_HOSTS,
  DEFAULT_RETRY_AFTER_MS,
  FREE_RETRIES,
  MAX_WAIT_MS,
  REQUEST_TIMEOUT_MS,
  createHttp,
  failureForStatus,
  parseRetryAfter,
  retryDelayMs,
  timerSleep,
  type FetchLike,
  type Http,
  type HttpAnswer,
} from './http';
import type { SourceFailure, SourceResult } from './types';

const UA = 'vibes/0.0.0-test (https://example.invalid/contact)';
const MB = 'https://musicbrainz.org/ws/2/recording/11111111-1111-4111-8111-111111111111?fmt=json';
const TADB = 'https://www.theaudiodb.com/api/v1/json/123/searchtrack.php?s=a&t=b';
const WD = 'https://www.wikidata.org/w/api.php?action=wbgetclaims&entity=Q1&format=json';
const YT = 'https://www.googleapis.com/youtube/v3/videos?part=status&id=testvid0001';

interface Call {
  url: string;
  init: RequestInit;
  /** When the request was sent, by the fake clock. */
  at: number;
}

/** A fetch that answers with `answer`, and remembers what it was asked and when. */
function fakeFetch(
  answer: (url: string, index: number, init: RequestInit) => Response | Promise<Response>,
): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (url, init) => {
    calls.push({ url, init, at: Date.now() });
    return Promise.resolve(answer(url, calls.length - 1, init));
  };
  return { fetch, calls };
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** A fetch that never answers, but gives up as a real one does when its signal aborts. */
const hangingFetch: FetchLike = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => {
      reject(new DOMException('aborted', 'AbortError'));
    });
  });

function http(fetch: FetchLike): Http {
  return createHttp({ fetch, now: () => Date.now(), sleep: timerSleep, userAgent: UA });
}

/** Runs the fake clock until nothing is waiting, then hands back the answer. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return promise;
}

function answer(result: SourceResult<HttpAnswer>): HttpAnswer {
  if (!result.ok) throw new Error(`expected an answer, got ${result.failure.kind}`);
  return result.value;
}

function failure(result: SourceResult<HttpAnswer>): SourceFailure {
  if (result.ok) throw new Error(`expected a failure, got HTTP ${String(result.value.status)}`);
  return result.failure;
}

function headersOf(call: Call | undefined): Record<string, string> {
  return (call?.init.headers ?? {}) as Record<string, string>;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 14, 12) });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the allowlist', () => {
  it('is exactly the four hosts of D-032 and LRCLIB (D-048)', () => {
    expect([...ALLOWED_HOSTS].sort()).toEqual([
      'lrclib.net',
      'musicbrainz.org',
      'www.googleapis.com',
      'www.theaudiodb.com',
      'www.wikidata.org',
    ]);
  });

  it.each([
    ['another host', 'https://example.com/api'],
    ['a look-alike host', 'https://musicbrainz.org.example.com/ws/2'],
    ['a host without www', 'https://theaudiodb.com/api/v1/json/123/searchtrack.php'],
    ['plain HTTP', 'http://musicbrainz.org/ws/2/recording'],
    ['a port', 'https://musicbrainz.org:8443/ws/2/recording'],
    ['credentials', 'https://user:secret@musicbrainz.org/ws/2/recording'],
    ['a key in the URL', 'https://www.googleapis.com/youtube/v3/videos?key=AIzaFAKE&id=x'],
    ['not a URL', 'musicbrainz.org/ws/2'],
  ])('refuses %s before asking', async (_name, url) => {
    const { fetch, calls } = fakeFetch(() => json({}));
    const result = await http(fetch).get({ url });
    expect(failure(result)).toEqual({ kind: 'unexpected', detail: expect.any(String) as string });
    expect(calls).toHaveLength(0);
  });

  it('never repeats the URL in a refusal', async () => {
    const { fetch } = fakeFetch(() => json({}));
    const result = await http(fetch).get({ url: 'https://secret-host.example/Artist%20Name' });
    expect(JSON.stringify(failure(result))).not.toMatch(/secret|Artist|example/u);
  });
});

describe('what is sent', () => {
  it('tells the free sources who is asking, and asks for JSON', async () => {
    const { fetch, calls } = fakeFetch(() => json({}));
    const client = http(fetch);
    for (const url of [MB, TADB, WD]) await settle(client.get({ url }));
    for (const call of calls) {
      expect(headersOf(call)).toMatchObject({ 'User-Agent': UA, Accept: 'application/json' });
      expect(call.init.redirect).toBe('manual');
    }
  });

  it('sends YouTube no User-Agent of its own, and passes headers through', async () => {
    const { fetch, calls } = fakeFetch(() => json({ items: [] }));
    await settle(http(fetch).get({ url: YT, headers: { 'X-Goog-Api-Key': 'AIzaFAKE' } }));
    expect(headersOf(calls[0])).toEqual({
      Accept: 'application/json',
      'X-Goog-Api-Key': 'AIzaFAKE',
    });
  });
});

describe('answers', () => {
  it('hands back the status, the JSON body and Retry-After', async () => {
    const { fetch } = fakeFetch(() => json({ error: 'nope' }, 404, { 'retry-after': '7' }));
    const result = await settle(http(fetch).get({ url: TADB }));
    expect(answer(result)).toEqual({ status: 404, body: { error: 'nope' }, retryAfterMs: 7_000 });
  });

  it('gives an undefined body when it is not JSON', async () => {
    const { fetch } = fakeFetch(() => new Response('<html>busy</html>', { status: 502 }));
    const result = await settle(http(fetch).get({ url: YT }));
    expect(answer(result)).toEqual({ status: 502, body: undefined, retryAfterMs: null });
  });

  it('is offline when the network fails', async () => {
    const fetch: FetchLike = () => Promise.reject(new TypeError('fetch failed: https://x/y'));
    const result = await settle(http(fetch).get({ url: MB }));
    expect(failure(result)).toEqual({ kind: 'offline' });
  });
});

describe('pacing', () => {
  it('asks MusicBrainz one at a time, 1.1 s after the last answer', async () => {
    let inFlight = 0;
    let most = 0;
    const { fetch, calls } = fakeFetch(async () => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 300));
      inFlight--;
      return json({});
    });
    const client = http(fetch);
    const started = Date.now();
    const results = Promise.all([1, 2, 3].map(() => client.get({ url: MB })));
    await settle(results);

    expect(most).toBe(1);
    expect(calls.map((call) => call.at - started)).toEqual([0, 1_400, 2_800]);
  });

  it('does not make one host wait for another', async () => {
    const { fetch, calls } = fakeFetch(() => json({}));
    const client = http(fetch);
    const started = Date.now();
    await settle(
      Promise.all([client.get({ url: MB }), client.get({ url: MB }), client.get({ url: WD })]),
    );
    const at = (host: string) =>
      calls.filter((call) => call.url.includes(host)).map((call) => call.at - started);
    expect(at('musicbrainz.org')).toEqual([0, 1_100]);
    expect(at('wikidata.org')).toEqual([0]);
  });

  it('lets TheAudioDB have 30 requests a minute, and says busy rather than wait for the 31st', async () => {
    const { fetch, calls } = fakeFetch(() => json({ track: null }));
    const client = http(fetch);
    const results = await settle(
      Promise.all(Array.from({ length: 31 }, () => client.get({ url: TADB }))),
    );
    expect(calls).toHaveLength(30);
    expect(results.slice(0, 30).every((result) => result.ok)).toBe(true);
    const last = failure(results[30] ?? { ok: false, failure: { kind: 'offline' } });
    expect(last).toMatchObject({ kind: 'busy' });
    expect((last as { retryAfterMs: number }).retryAfterMs).toBeGreaterThan(MAX_WAIT_MS);
  });

  it('asks YouTube and Wikidata as soon as the previous answer is in', async () => {
    const { fetch, calls } = fakeFetch(() => json({}));
    const client = http(fetch);
    const started = Date.now();
    await settle(Promise.all([client.get({ url: YT }), client.get({ url: YT })]));
    expect(calls.map((call) => call.at - started)).toEqual([0, 0]);
  });
});

describe('retries', () => {
  it('asks a free source again after Retry-After plus a backoff', async () => {
    const { fetch, calls } = fakeFetch((_url, index) =>
      index < 2 ? json({ error: 'busy' }, 503, { 'retry-after': '1' }) : json({ ok: 1 }),
    );
    const started = Date.now();
    const result = await settle(http(fetch).get({ url: MB }));
    expect(answer(result)).toMatchObject({ status: 200, body: { ok: 1 } });
    expect(calls.map((call) => call.at - started)).toEqual([0, 2_000, 5_000]);
  });

  it('treats a 429 the same way', async () => {
    const { fetch, calls } = fakeFetch((_url, index) =>
      index === 0 ? json({}, 429) : json({ track: null }),
    );
    const result = await settle(http(fetch).get({ url: TADB }));
    expect(answer(result).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it('gives up after FREE_RETRIES, handing back the last answer', async () => {
    const { fetch, calls } = fakeFetch(() => json({ error: 'busy' }, 503, { 'retry-after': '1' }));
    const started = Date.now();
    const result = await settle(http(fetch).get({ url: MB }));
    expect(answer(result)).toMatchObject({ status: 503, retryAfterMs: 1_000 });
    expect(calls).toHaveLength(FREE_RETRIES + 1);
    // 2 + 3 + 5 + 9 + 9 seconds: under half a minute (D-032).
    expect((calls.at(-1)?.at ?? 0) - started).toBe(28_000);
  });

  it('never asks YouTube again', async () => {
    const { fetch, calls } = fakeFetch(() => json({}, 503, { 'retry-after': '3' }));
    const result = await settle(http(fetch).get({ url: YT }));
    expect(answer(result)).toMatchObject({ status: 503, retryAfterMs: 3_000 });
    expect(calls).toHaveLength(1);
  });

  it('does not retry other errors', async () => {
    const { fetch, calls } = fakeFetch(() => json({}, 500));
    expect(answer(await settle(http(fetch).get({ url: MB }))).status).toBe(500);
    expect(calls).toHaveLength(1);
  });

  it('holds the whole host while it is busy, and says busy when the wait is too long', async () => {
    const { fetch, calls } = fakeFetch(() => json({}, 503, { 'retry-after': '120' }));
    const client = http(fetch);
    const first = await settle(client.get({ url: MB }));
    expect(failure(first)).toEqual({ kind: 'busy', retryAfterMs: 121_000 });
    // Another request a moment later is not sent either.
    const second = await settle(client.get({ url: MB }));
    expect(failure(second)).toMatchObject({ kind: 'busy' });
    expect(calls).toHaveLength(1);
  });

  it('waits out Retry-After as an HTTP date', async () => {
    const at = new Date(Date.now() + 4_000).toUTCString();
    const { fetch, calls } = fakeFetch((_url, index) =>
      index === 0 ? json({}, 503, { 'retry-after': at }) : json({}),
    );
    const started = Date.now();
    await settle(http(fetch).get({ url: WD }));
    // The date has a resolution of seconds; then the first backoff.
    expect((calls[1]?.at ?? 0) - started).toBeGreaterThanOrEqual(4_000);
    expect((calls[1]?.at ?? 0) - started).toBeLessThanOrEqual(5_000);
  });
});

describe('the timeout', () => {
  it('is offline when no answer comes in time', async () => {
    let done = false;
    const result = http(hangingFetch)
      .get({ url: MB })
      .finally(() => {
        done = true;
      });
    await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(failure(await result)).toEqual({ kind: 'offline' });
  });

  it('holds even for a fetch that ignores its signal', async () => {
    const deaf: FetchLike = () => new Promise<Response>(() => undefined);
    const result = await settle(http(deaf).get({ url: TADB }));
    expect(failure(result)).toEqual({ kind: 'offline' });
  });

  it('lets the next request go after a timeout', async () => {
    let first = true;
    const fetch: FetchLike = (url, init) => {
      if (first) {
        first = false;
        return hangingFetch(url, init);
      }
      return Promise.resolve(json({ ok: 1 }));
    };
    const client = http(fetch);
    const results = await settle(Promise.all([client.get({ url: MB }), client.get({ url: MB })]));
    expect(
      results.map((result) => (result.ok ? result.value.status : result.failure.kind)),
    ).toEqual(['offline', 200]);
  });
});

describe('aborting', () => {
  it('does not ask when the signal has already aborted', async () => {
    const { fetch, calls } = fakeFetch(() => json({}));
    const result = await http(fetch).get({ url: MB, signal: AbortSignal.abort() });
    expect(failure(result)).toEqual({ kind: 'aborted' });
    expect(calls).toHaveLength(0);
  });

  it('stops an exchange in progress', async () => {
    const controller = new AbortController();
    const result = http(hangingFetch).get({ url: MB, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    expect(failure(await result)).toEqual({ kind: 'aborted' });
  });

  it('stops waiting for its turn, without holding up the requests behind it', async () => {
    const { fetch, calls } = fakeFetch(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      return json({});
    });
    const client = http(fetch);
    const controller = new AbortController();
    const started = Date.now();
    const first = client.get({ url: MB });
    const second = client.get({ url: MB, signal: controller.signal });
    const third = client.get({ url: MB });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    expect(failure(await second)).toEqual({ kind: 'aborted' });
    expect(Date.now() - started).toBe(100);
    await settle(Promise.all([first, third]));
    expect(calls.map((call) => call.at - started)).toEqual([0, 6_100]);
  });

  it('stops waiting for the pace', async () => {
    const { fetch, calls } = fakeFetch(() => json({}));
    const client = http(fetch);
    const controller = new AbortController();
    await settle(client.get({ url: MB }));
    const second = client.get({ url: MB, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    expect(failure(await second)).toEqual({ kind: 'aborted' });
    expect(calls).toHaveLength(1);
  });

  it('stops sleeping before a retry', async () => {
    const { fetch, calls } = fakeFetch(() => json({}, 503, { 'retry-after': '5' }));
    const controller = new AbortController();
    const result = http(fetch).get({ url: MB, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    expect(failure(await result)).toEqual({ kind: 'aborted' });
    expect(calls).toHaveLength(1);
  });
});

describe('redirects', () => {
  const merged =
    'https://musicbrainz.org/ws/2/recording/22222222-2222-4222-8222-222222222222?fmt=json';

  it('follows one to the same host, paced like any request', async () => {
    const { fetch, calls } = fakeFetch((_url, index) =>
      index === 0 ? json({}, 301, { location: merged }) : json({ id: 'merged' }),
    );
    const started = Date.now();
    const result = await settle(http(fetch).get({ url: MB }));
    expect(answer(result)).toMatchObject({ status: 200, body: { id: 'merged' } });
    expect(calls.map((call) => [call.url, call.at - started])).toEqual([
      [MB, 0],
      [merged, 1_100],
    ]);
  });

  it('follows a relative Location', async () => {
    const { fetch, calls } = fakeFetch((_url, index) =>
      index === 0 ? json({}, 302, { location: '/w/api.php?moved=1' }) : json({}),
    );
    await settle(http(fetch).get({ url: WD }));
    expect(calls[1]?.url).toBe('https://www.wikidata.org/w/api.php?moved=1');
  });

  it.each([
    ['another host', 'https://example.com/elsewhere'],
    ['plain HTTP', 'http://musicbrainz.org/ws/2/recording/x'],
  ])('does not follow one to %s', async (_name, location) => {
    const { fetch, calls } = fakeFetch(() => json({}, 301, { location }));
    const result = await settle(http(fetch).get({ url: MB }));
    expect(failure(result)).toEqual({ kind: 'unexpected', detail: 'redirected elsewhere' });
    expect(calls).toHaveLength(1);
  });

  it('does not follow one from YouTube', async () => {
    const { fetch, calls } = fakeFetch(() =>
      json({}, 302, { location: 'https://www.googleapis.com/youtube/v3/other' }),
    );
    expect(failure(await settle(http(fetch).get({ url: YT })))).toEqual({
      kind: 'unexpected',
      detail: 'redirected',
    });
    expect(calls).toHaveLength(1);
  });

  it('stops after two', async () => {
    const { fetch, calls } = fakeFetch(() => json({}, 301, { location: merged }));
    const result = await settle(http(fetch).get({ url: MB }));
    expect(failure(result)).toEqual({ kind: 'unexpected', detail: 'too many redirects' });
    expect(calls).toHaveLength(3);
  });
});

describe('parseRetryAfter', () => {
  const now = Date.UTC(2026, 11, 14, 12);

  it('reads seconds', () => {
    expect(parseRetryAfter('1', now)).toBe(1_000);
    expect(parseRetryAfter(' 30 ', now)).toBe(30_000);
  });

  it('reads an HTTP date, never in the past', () => {
    expect(parseRetryAfter('Mon, 14 Dec 2026 12:00:10 GMT', now)).toBe(10_000);
    expect(parseRetryAfter('Mon, 14 Dec 2026 11:00:00 GMT', now)).toBe(0);
  });

  it('is null for nothing or anything else', () => {
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter('soon', now)).toBeNull();
    expect(parseRetryAfter('-1', now)).toBeNull();
    expect(parseRetryAfter('2026-12-14', now)).toBeNull();
  });
});

describe('retryDelayMs', () => {
  it('adds 1, 2, 4, 8, 8 s to Retry-After, or to one second without it', () => {
    expect([0, 1, 2, 3, 4].map((retry) => retryDelayMs(retry, 1_000))).toEqual([
      2_000, 3_000, 5_000, 9_000, 9_000,
    ]);
    expect(retryDelayMs(0, null)).toBe(DEFAULT_RETRY_AFTER_MS + 1_000);
  });
});

describe('failureForStatus', () => {
  const at = (status: number, retryAfterMs: number | null = null): HttpAnswer => ({
    status,
    body: undefined,
    retryAfterMs,
  });

  it('is busy for 429 and 5xx, with Retry-After', () => {
    expect(failureForStatus('x', at(429, 2_000))).toEqual({ kind: 'busy', retryAfterMs: 2_000 });
    expect(failureForStatus('x', at(502))).toEqual({ kind: 'busy', retryAfterMs: null });
  });

  it('is unexpected for anything else, saying what and which status', () => {
    expect(failureForStatus('musicbrainz artist', at(404))).toEqual({
      kind: 'unexpected',
      detail: 'musicbrainz artist: HTTP 404',
    });
  });
});

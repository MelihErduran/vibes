/**
 * The one place the main process makes HTTP requests: the resolver's sources and the lyrics (docs/DECISIONS.md, D-030 and D-032).
 * Everything the outside world is owed is kept here, once, for every adapter:
 *
 * - Only five hosts, over HTTPS, and nothing else: a request for any other URL is refused before
 *   it is made. A redirect is followed only on the same host (MusicBrainz answers a merged id
 *   with a 301 to the id it became), and never for YouTube.
 * - One request at a time per host, and per-host pacing: MusicBrainz allows one request a
 *   second, TheAudioDB's free key thirty a minute, Wikidata asks for requests one after another.
 * - The free sources are told who is asking (the User-Agent with a contact, D-029), and a 503 or
 *   429 from them is asked again after `Retry-After` plus a backoff, a bounded number of times:
 *   during the spike about half of all MusicBrainz attempts were answered 503 and every request
 *   got through within four attempts. YouTube is never asked again: every request costs quota,
 *   so the caller decides.
 * - A timeout, and the caller's `AbortSignal`, honoured while waiting for the host's turn, while
 *   sleeping before a retry, and during the exchange.
 *
 * What comes back is the HTTP answer (status, parsed JSON, `Retry-After`) or a `SourceFailure`
 * when there was none. What a status means is the adapter's business. Nothing here logs, and no
 * failure's `detail` ever holds a URL, a header value, a key, or anything from a response.
 *
 * The fetch, the clock and the sleep are passed in, so tests (and a fixture recorder) can
 * substitute them. One instance per process: the pacing lives in it.
 */
import type { SourceFailure, SourceResult } from './types';

// ---- Rules per host ---------------------------------------------------------------------------

interface HostRule {
  /**
   * At most `requests` requests in any `perMs`, counted from when each one finished: stricter
   * than counting from when it started. Null: no pacing beyond one at a time.
   */
  readonly limit: { readonly requests: number; readonly perMs: number } | null;
  /** How many times a 503 or 429 is asked again. */
  readonly retries: number;
  /** Sends the app's User-Agent (D-029). */
  readonly identify: boolean;
  /** Follows a redirect to the same host. */
  readonly followRedirects: boolean;
}

/**
 * How many times a free source's 503 or 429 is asked again: five, as in the spike, which saw
 * every request through within four attempts. With MusicBrainz's `Retry-After: 1` the waits add
 * up to under half a minute (2 + 3 + 5 + 9 + 9 s, see `retryDelayMs`), which is how long D-032
 * expects a whole lookup may take.
 */
export const FREE_RETRIES = 5;

/**
 * The hosts the main process may call, and how (D-032, and D-048 for LRCLIB). The renderer's CSP is
 * separate and does not list them: the UI makes none of these requests.
 */
const HOST_RULES: Readonly<Record<string, HostRule>> = {
  // YouTube Data API v3. Each request costs quota, failed ones too (D-030): never retried.
  'www.googleapis.com': { limit: null, retries: 0, identify: false, followRedirects: false },
  // Free key "123": 30 requests a minute. With a 10 % margin, as MusicBrainz's 1.1 s has.
  'www.theaudiodb.com': {
    limit: { requests: 30, perMs: 66_000 },
    retries: FREE_RETRIES,
    identify: true,
    followRedirects: true,
  },
  // One request a second per client; 1.1 s, the spike's margin.
  'musicbrainz.org': {
    limit: { requests: 1, perMs: 1_100 },
    retries: FREE_RETRIES,
    identify: true,
    followRedirects: true,
  },
  // Wikimedia asks for requests in series, from a client that says who it is. The resolver
  // makes at most one per artist it has not seen, so no pacing beyond that.
  'www.wikidata.org': { limit: null, retries: FREE_RETRIES, identify: true, followRedirects: true },
  // Lyrics. No published limit, so a modest one of our own: the app asks once per new song. The
  // adapter sends its own User-Agent, without the contact (src/main/lyrics/lrclib.ts).
  'lrclib.net': {
    limit: { requests: 1, perMs: 500 },
    retries: 2,
    identify: false,
    followRedirects: true,
  },
};

/** Every host that may be asked. Anything else is refused before it is asked. */
export const ALLOWED_HOSTS: readonly string[] = Object.freeze(Object.keys(HOST_RULES));

/**
 * How long one attempt may take, answer and body included: the spike's 10 s. MusicBrainz's
 * slowest answer in the spike took under a second; past ten, the network is the problem.
 */
export const REQUEST_TIMEOUT_MS = 10_000;

/** What a 503 or 429 without a usable `Retry-After` is taken to mean: MusicBrainz sends `1`. */
export const DEFAULT_RETRY_AFTER_MS = 1_000;

/** Added to `Retry-After` before each retry: 1, 2, 4, 8, 8 seconds. */
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 8_000;

/**
 * A request that would have to wait longer than this for its host (a long `Retry-After`, or a
 * full TheAudioDB minute) is not made: the answer is `busy`. Half a minute is as long as a
 * whole free lookup is expected to take (D-032); an answer later than that is for a song that
 * has probably moved on.
 */
export const MAX_WAIT_MS = 30_000;

/** Same-host redirects followed for one request. A merged MusicBrainz id needs one. */
const MAX_REDIRECTS = 2;

// ---- Types --------------------------------------------------------------------------------------

/** WHATWG `fetch`, as far as this module uses it. `globalThis.fetch` in the app. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Resolves after `ms`. When `signal` aborts first it may settle early, either way: the caller
 * checks the signal itself.
 */
export type Sleep = (ms: number, signal?: AbortSignal) => Promise<void>;

export interface HttpOptions {
  fetch: FetchLike;
  /** Epoch milliseconds. */
  now: () => number;
  sleep: Sleep;
  /** `appUserAgent(version)`: sent to the free sources, never to YouTube. */
  userAgent: string;
}

export interface HttpRequest {
  /** HTTPS, on one of `ALLOWED_HOSTS`, without a `key` parameter. */
  url: string;
  headers?: Readonly<Record<string, string>>;
  signal?: AbortSignal | undefined;
}

/** An answer from the host, whatever its status. */
export interface HttpAnswer {
  status: number;
  /** The body as JSON; undefined when it is not JSON. */
  body: unknown;
  /** `Retry-After`, in milliseconds from now; null when there is none or it cannot be read. */
  retryAfterMs: number | null;
}

export interface Http {
  /** A GET. Resolves with the host's final answer, or a failure if there was none; never rejects. */
  get(request: HttpRequest): Promise<SourceResult<HttpAnswer>>;
}

// ---- The client ---------------------------------------------------------------------------------

export function createHttp(options: HttpOptions): Http {
  const lanes = new Map<string, Lane>();
  const laneFor = (host: string, rule: HostRule): Lane => {
    let lane = lanes.get(host);
    if (lane === undefined) {
      lane = createLane(rule, options);
      lanes.set(host, lane);
    }
    return lane;
  };

  return {
    async get(request) {
      const url = allowedUrl(request.url);
      const rule = url === null ? undefined : HOST_RULES[url.hostname];
      if (url === null || rule === undefined) {
        return failed({ kind: 'unexpected', detail: 'request refused: not an allowed URL' });
      }
      const { signal } = request;
      if (signal?.aborted === true) return failed({ kind: 'aborted' });

      const headers: Record<string, string> = { Accept: 'application/json', ...request.headers };
      if (rule.identify) headers['User-Agent'] = options.userAgent;

      const lane = laneFor(url.hostname, rule);
      const outcome = await lane.inTurn(
        () => exchange(url, headers, rule, lane, options, signal),
        signal,
      );
      return outcome ?? failed({ kind: 'aborted' });
    },
  };
}

/**
 * Resolves after `ms` with a timer, or as soon as `signal` aborts. The `sleep` the app passes
 * in; tests pass their own or fake the timers.
 */
export const timerSleep: Sleep = (ms, signal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const stop = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });

/** What an answer means when the adapter has nothing more specific to say about its status. */
export function failureForStatus(what: string, answer: HttpAnswer): SourceFailure {
  if (answer.status === 429 || answer.status >= 500) {
    return { kind: 'busy', retryAfterMs: answer.retryAfterMs };
  }
  return { kind: 'unexpected', detail: `${what}: HTTP ${String(answer.status)}` };
}

/**
 * `Retry-After` as milliseconds from `now`: delay-seconds or an HTTP date (RFC 9110, 10.2.3).
 * Null when absent or unreadable; never negative.
 */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (value === null) return null;
  const text = value.trim();
  if (/^\d+$/u.test(text)) return Number(text) * 1_000;
  // Only a date with a weekday and a zone, as HTTP dates have, not anything Date.parse takes.
  if (!/^[A-Za-z]{3},\s/u.test(text)) return null;
  const at = Date.parse(text);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

/** How long to wait before asking again after the `retry`th 503 or 429 (from 0). */
export function retryDelayMs(retry: number, retryAfterMs: number | null): number {
  return (
    (retryAfterMs ?? DEFAULT_RETRY_AFTER_MS) +
    Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** retry)
  );
}

// ---- One host -----------------------------------------------------------------------------------

interface Lane {
  /** Runs `task` when every earlier request to the host is done; undefined if aborted first. */
  inTurn<T>(task: () => Promise<T>, signal: AbortSignal | undefined): Promise<T | undefined>;
  /** Waits until the host may be asked again. */
  pace(signal: AbortSignal | undefined): Promise<'go' | 'aborted' | { busyForMs: number }>;
  /** A request has finished, answered or not. */
  finished(): void;
  /** The host said to come back later: nothing goes to it before `at`. */
  holdUntil(at: number): void;
}

function createLane(rule: HostRule, { now, sleep }: Pick<HttpOptions, 'now' | 'sleep'>): Lane {
  let tail: Promise<void> = Promise.resolve();
  /** When recent requests finished, oldest first: at most `limit.requests` of them. */
  const recent: number[] = [];
  let notBefore = 0;

  return {
    async inTurn(task, signal) {
      const previous = tail;
      let release!: () => void;
      const mine = new Promise<void>((resolve) => {
        release = resolve;
      });
      tail = previous.then(() => mine);
      try {
        if (await abortedBefore(previous, signal)) return undefined;
        return await task();
      } finally {
        release();
      }
    },

    async pace(signal) {
      const limit = rule.limit;
      const windowStart =
        limit !== null && recent.length >= limit.requests
          ? (recent[recent.length - limit.requests] ?? 0) + limit.perMs
          : 0;
      const delay = Math.max(notBefore, windowStart) - now();
      if (delay <= 0) return 'go';
      if (delay > MAX_WAIT_MS) return { busyForMs: delay };
      return (await abortedBefore(sleep(delay, signal), signal)) ? 'aborted' : 'go';
    },

    finished() {
      if (rule.limit === null) return;
      recent.push(now());
      if (recent.length > rule.limit.requests) recent.shift();
    },

    holdUntil(at) {
      notBefore = Math.max(notBefore, at);
    },
  };
}

// ---- One request, with its retries and redirects ------------------------------------------------

async function exchange(
  first: URL,
  headers: Readonly<Record<string, string>>,
  rule: HostRule,
  lane: Lane,
  { fetch, now, sleep }: HttpOptions,
  signal: AbortSignal | undefined,
): Promise<SourceResult<HttpAnswer>> {
  let url = first;
  let redirects = 0;
  let retries = 0;
  for (;;) {
    const turn = await lane.pace(signal);
    if (turn === 'aborted') return failed({ kind: 'aborted' });
    if (turn !== 'go') return failed({ kind: 'busy', retryAfterMs: turn.busyForMs });

    const reply = await attempt(url, headers, fetch, sleep, signal);
    lane.finished();
    if (!reply.ok) return reply;
    const { status, location, retryAfter, body } = reply.value;
    const retryAfterMs = parseRetryAfter(retryAfter, now());

    if (status >= 300 && status < 400) {
      const next = redirectTarget(rule, url, location, redirects);
      if (typeof next === 'string') return failed({ kind: 'unexpected', detail: next });
      redirects++;
      url = next;
      continue;
    }
    if ((status === 503 || status === 429) && retries < rule.retries) {
      lane.holdUntil(now() + retryDelayMs(retries, retryAfterMs));
      retries++;
      continue;
    }
    return { ok: true, value: { status, body, retryAfterMs } };
  }
}

interface RawReply {
  status: number;
  location: string | null;
  retryAfter: string | null;
  body: unknown;
}

/** One request and its body, under the timeout. */
async function attempt(
  url: URL,
  headers: Readonly<Record<string, string>>,
  fetch: FetchLike,
  sleep: Sleep,
  signal: AbortSignal | undefined,
): Promise<SourceResult<RawReply>> {
  const expired = new AbortController();
  const timer = new AbortController();
  void sleep(REQUEST_TIMEOUT_MS, timer.signal).then(
    () => {
      if (!timer.signal.aborted) expired.abort();
    },
    () => undefined,
  );
  const either = AbortSignal.any(
    signal === undefined ? [expired.signal] : [expired.signal, signal],
  );
  const gaveUp = (): { ok: false; failure: SourceFailure } =>
    // The error itself is not looked at: its message can hold the URL.
    failed(signal?.aborted === true ? { kind: 'aborted' } : { kind: 'offline' });

  const exchange = (async (): Promise<RawReply> => {
    const response = await fetch(url.href, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: either,
    });
    const text = await response.text();
    return {
      status: response.status,
      location: response.headers.get('location'),
      retryAfter: response.headers.get('retry-after'),
      body: parseJson(text),
    };
  })();
  try {
    // A fetch that does not honour its signal must not hold the host's lane for ever.
    if (await abortedBefore(exchange, either)) {
      exchange.catch(() => undefined);
      return gaveUp();
    }
    return { ok: true, value: await exchange };
  } catch {
    return gaveUp();
  } finally {
    timer.abort();
  }
}

// ---- Helpers ------------------------------------------------------------------------------------

/** The URL, if it may be asked at all: HTTPS, an allowed host, no credentials, port or key. */
function allowedUrl(text: string): URL | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  const plain =
    url.protocol === 'https:' && url.username === '' && url.password === '' && url.port === '';
  // A key belongs in a header, where it stays out of URLs and logs (D-030).
  if (!plain || url.searchParams.has('key')) return null;
  return Object.hasOwn(HOST_RULES, url.hostname) ? url : null;
}

/** Where to go after a redirect, or why not to (a detail without the URL). */
function redirectTarget(
  rule: HostRule,
  from: URL,
  location: string | null,
  redirects: number,
): URL | string {
  if (!rule.followRedirects) return 'redirected';
  const next = location === null ? null : sameHostRedirect(from, location);
  if (next === null) return 'redirected elsewhere';
  return redirects >= MAX_REDIRECTS ? 'too many redirects' : next;
}

/** Where a redirect leads, if it stays on the same host; null otherwise. */
function sameHostRedirect(from: URL, location: string): URL | null {
  let next: URL;
  try {
    next = new URL(location, from);
  } catch {
    return null;
  }
  const target = allowedUrl(next.href);
  return target !== null && target.hostname === from.hostname ? target : null;
}

/** Resolves when `promise` settles or `signal` aborts: true if the signal came first. */
function abortedBefore(
  promise: Promise<unknown>,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve(true);
      return;
    }
    const onAbort = (): void => {
      resolve(true);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const settle = (): void => {
      signal?.removeEventListener('abort', onAbort);
      resolve(false);
    };
    promise.then(settle, settle);
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

export function failed(failure: SourceFailure): { ok: false; failure: SourceFailure } {
  return { ok: false, failure };
}

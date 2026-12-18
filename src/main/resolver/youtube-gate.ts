/**
 * Every request to YouTube's Data API passes through here, so its rules are kept in one place
 * (docs/BRIEF.md, "Resolver", item 3; D-030):
 *
 * - The quota guard. Before each request the day's count (`Store.getQuota` for the Pacific day)
 *   is checked with core/quota.ts, and the request is recorded with `Store.addQuota` before it
 *   is sent, because YouTube counts failed requests too. Each call to a `YouTubeSource` method
 *   is exactly one request, so the stored count is exact.
 * - When YouTube says a bucket is used up whatever our count says, the count is raised to the
 *   limit, so the guard stops as well.
 * - The key is read when the first request needs it (key-holder.ts). A refused key is not sent
 *   again, and the service is told so the UI can say it.
 * - A region YouTube refuses is dropped: the request is sent once more without it (another
 *   request, counted like any other), and no region is sent for the rest of the session.
 * - While YouTube cannot be reached, a search is not sent blind. It is preceded by a probe, a
 *   `videos.list` for one public video: one unit of the 9,800 a day instead of one of the 95
 *   searches. An outage of an hour, with the tracks that change during it and their retries,
 *   would otherwise use up most of the day's searches on requests that never arrive.
 *
 * What comes back is checked (answers.ts) before anyone else sees it.
 */
import type { ResolverTraceEvent } from './controller';
import { cleanHits, cleanResult, cleanVideosAnswer } from './answers';
import {
  canSearch,
  canSpendUnits,
  pacificDay,
  SEARCHES_PER_DAY,
  SEARCH_MARGIN,
  UNITS_PER_DAY,
  type QuotaUsage,
} from './core';
import { SMOKE_VIDEO_ID } from './fixed';
import type { KeyHolder } from './key-holder';
import {
  MAX_VIDEO_IDS_PER_REQUEST,
  type SearchHit,
  type SourceFailure,
  type YouTubeSource,
  type YouTubeVideosAnswer,
} from './sources/types';
import { isVideoId } from '@shared/player-protocol';
import type { Store } from '../store/store';

/** What a trace event may carry besides its step: numbers, booleans and short codes. */
export type TraceDetail = NonNullable<ResolverTraceEvent['detail']>;
export type TraceFn = (step: string, trackUri: string | null, detail?: TraceDetail) => void;

/** Why the gate gave no answer: the source's reasons, or no usable key. */
export type GateFailure = SourceFailure | { kind: 'no-key' };
export type GateResult<T> = { ok: true; value: T } | { ok: false; failure: GateFailure };

/**
 * A public, embeddable video that is not going anywhere: the sample from YouTube's own IFrame
 * API documentation, also what the smoke check plays (fixed.ts). Asked about only to learn
 * whether YouTube can be reached; the answer is not kept.
 */
export const PROBE_VIDEO_ID = SMOKE_VIDEO_ID;

export interface GateRequest {
  signal: AbortSignal;
  /** The track the request is for, for the trace only. */
  trackUri: string | null;
}

export interface YouTubeGate {
  /** There is a key YouTube has not refused. Does not decrypt it. */
  usable(): boolean;
  /** Searches the guard still allows today. */
  searchesLeft(): number;
  search(request: GateRequest & { q: string }): Promise<GateResult<SearchHit[]>>;
  /** Up to MAX_VIDEO_IDS_PER_REQUEST ids; invalid ones and duplicates are dropped first. */
  videos(
    request: GateRequest & { videoIds: readonly string[] },
  ): Promise<GateResult<YouTubeVideosAnswer>>;
}

export interface YouTubeGateOptions {
  store: Store;
  keys: KeyHolder;
  youtube: YouTubeSource;
  regionCode: string | null;
  now: () => number;
  trace: TraceFn;
  /** The day's count changed. */
  onQuotaChange: () => void;
  /** What YouTube said of the key changed: it refused it, or answered a request made with it. */
  onKeyChange: () => void;
}

type Bucket = 'search' | 'units';

const ABORTED: GateResult<never> = { ok: false, failure: { kind: 'aborted' } };
const MALFORMED: GateFailure = { kind: 'unexpected', detail: 'malformed answer' };
const STORE_FAILED: GateFailure = { kind: 'unexpected', detail: 'quota count unavailable' };

export function createYouTubeGate(options: YouTubeGateOptions): YouTubeGate {
  const { store, keys, youtube, now, trace } = options;
  let region = options.regionCode;
  /** YouTube's last answer was no answer at all. */
  let unreachable = false;

  const usageOn = (day: string): QuotaUsage => {
    const use = store.getQuota(day);
    return { day, searchesUsed: use.searches, unitsUsed: use.units };
  };

  /** Checks the guard and records one request; or says why it may not be sent. */
  const spend = (bucket: Bucket, trackUri: string | null): GateFailure | null => {
    const at = now();
    const day = pacificDay(at);
    try {
      const today = usageOn(day);
      const allowed = bucket === 'search' ? canSearch(today, at) : canSpendUnits(today, at, 1);
      if (!allowed) {
        trace('quota-guard', trackUri, {
          bucket,
          searchesUsed: today.searchesUsed,
          unitsUsed: today.unitsUsed,
        });
        return { kind: 'quota' };
      }
      const total = store.addQuota(day, bucket === 'search' ? { searches: 1 } : { units: 1 });
      trace('quota', trackUri, { bucket, searchesUsed: total.searches, unitsUsed: total.units });
    } catch {
      trace('store-failed', trackUri, { during: 'quota' });
      return STORE_FAILED;
    }
    options.onQuotaChange();
    return null;
  };

  /** YouTube says `bucket` is spent: make our count say so too. */
  const markSpent = (bucket: Bucket, trackUri: string | null): void => {
    const day = pacificDay(now());
    try {
      const use = store.getQuota(day);
      const short =
        bucket === 'search' ? SEARCHES_PER_DAY - use.searches : UNITS_PER_DAY - use.units;
      if (short > 0)
        store.addQuota(day, bucket === 'search' ? { searches: short } : { units: short });
      trace('quota-spent', trackUri, { bucket, added: Math.max(0, short) });
    } catch {
      trace('store-failed', trackUri, { during: 'quota' });
    }
    options.onQuotaChange();
  };

  /** One request, with everything above; again without a region if YouTube refuses it. */
  async function send<T>(
    method: 'search' | 'videos',
    request: GateRequest,
    call: (key: string, regionCode: string | null) => Promise<unknown>,
    clean: (value: unknown) => T | null,
  ): Promise<GateResult<T>> {
    const bucket: Bucket = method === 'search' ? 'search' : 'units';
    let regionRetried = false;
    for (;;) {
      if (request.signal.aborted) return ABORTED;
      const key = keys.key();
      if (key === null) return { ok: false, failure: { kind: 'no-key' } };
      const refused = spend(bucket, request.trackUri);
      if (refused !== null) return { ok: false, failure: refused };

      let raw: unknown;
      try {
        raw = await call(key, region);
      } catch {
        raw = null;
      }
      const result = cleanResult(raw);
      if (result?.ok === true) {
        const value = clean(result.value);
        unreachable = false;
        if (keys.confirm(key)) options.onKeyChange();
        if (value !== null) return { ok: true, value };
      }
      const failure: GateFailure = result === null || result.ok ? MALFORMED : result.failure;
      if (failure.kind !== 'aborted') unreachable = failure.kind === 'offline';
      trace('youtube-failed', request.trackUri, { method, kind: failure.kind });

      if (failure.kind === 'quota') markSpent(bucket, request.trackUri);
      if (failure.kind === 'key-rejected') {
        keys.reject(key, failure.why);
        options.onKeyChange();
      }
      if (failure.kind === 'invalid-region' && region !== null && !regionRetried) {
        region = null;
        regionRetried = true;
        trace('region-dropped', request.trackUri);
        continue;
      }
      return { ok: false, failure };
    }
  }

  const videos: YouTubeGate['videos'] = async (request) => {
    const ids = [...new Set(request.videoIds)]
      .filter((id) => isVideoId(id))
      .slice(0, MAX_VIDEO_IDS_PER_REQUEST);
    if (ids.length === 0) return { ok: true, value: { facts: [], missing: [] } };
    return send(
      'videos',
      request,
      (key, regionCode) =>
        youtube.videos({ key, videoIds: ids, regionCode, at: now(), signal: request.signal }),
      (value) => cleanVideosAnswer(value, ids),
    );
  };

  return {
    usable: () => keys.available(),

    searchesLeft() {
      const at = now();
      try {
        const used = usageOn(pacificDay(at)).searchesUsed;
        return Math.max(0, SEARCHES_PER_DAY - SEARCH_MARGIN - used);
      } catch {
        return 0;
      }
    },

    async search(request) {
      if (unreachable) {
        const probe = await videos({ ...request, videoIds: [PROBE_VIDEO_ID] });
        if (!probe.ok && (probe.failure.kind === 'offline' || probe.failure.kind === 'aborted')) {
          trace('probe', request.trackUri, { reachable: false });
          return probe;
        }
        trace('probe', request.trackUri, { reachable: true });
      }
      return send(
        'search',
        request,
        (key, regionCode) =>
          youtube.search({ key, q: request.q, regionCode, signal: request.signal }),
        cleanHits,
      );
    },

    videos,
  };
}

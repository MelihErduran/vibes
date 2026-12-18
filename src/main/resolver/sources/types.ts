/**
 * What the resolver service asks of the outside world, as interfaces (docs/BRIEF.md, "Resolver:
 * finding the right video", items 2 and 3). The adapters in this directory implement them over
 * HTTP; the service and its tests see only these types, so a test hands the service fakes and
 * the fixture replay hands the real adapters a recorded `fetch`.
 *
 * Two kinds of source, with different rules:
 *
 * - YouTube's Data API costs quota, and YouTube counts every request sent, failed ones
 *   included. So each method here is exactly one HTTP request and never retries: the service
 *   records the cost before it calls, and decides itself whether to ask again.
 * - The free sources (TheAudioDB, MusicBrainz, Wikidata) cost nothing but must be asked slowly
 *   (D-032). Pacing and retries are the adapters' business; the service only says which track
 *   it wants to know about and may give up waiting.
 *
 * Types only: no I/O, no clock.
 */
import type { ApiKeyRefusal } from '@shared/match';
import type { OfficialChannel, TrackQuery, VideoFacts } from '../types';

// ---- Results ----------------------------------------------------------------------------------

/**
 * Why a source gave no answer. "Nothing found" is not a failure: it is an answer, and an empty
 * one. `detail` never holds a track name, an artist, a video title, a URL or a key.
 */
export type SourceFailure =
  /** No answer at all: no network, a DNS or connection error, a timeout. */
  | { kind: 'offline' }
  /** The service said to come back later (429, 5xx, a rate limit). */
  | { kind: 'busy'; retryAfterMs: number | null }
  /** YouTube says the day's quota is used up, whatever our own count says. */
  | { kind: 'quota' }
  /** YouTube refused the key or its project, for `why`: only the user can fix that. */
  | { kind: 'key-rejected'; why: ApiKeyRefusal }
  /** YouTube refused the region code. Asking again without one is worth one more request. */
  | { kind: 'invalid-region' }
  /** Anything else: a refusal we did not expect, or a body that is not what the API documents. */
  | { kind: 'unexpected'; detail: string }
  /** The caller gave up (`signal`). */
  | { kind: 'aborted' };

export type SourceResult<T> = { ok: true; value: T } | { ok: false; failure: SourceFailure };

// ---- YouTube Data API ---------------------------------------------------------------------------

/** One video of a search result. Only the id is used: everything else comes from `videos`. */
export interface SearchHit {
  videoId: string;
  /** Position in YouTube's results, from 0. */
  rank: number;
}

export interface YouTubeSearchRequest {
  /** The user's API key. It goes into a request header and nowhere else. */
  key: string;
  /** The `q` parameter, as `searchQueries` (core/queries.ts) built it. */
  q: string;
  /** ISO 3166-1 alpha-2, or null to leave the region to YouTube. */
  regionCode: string | null;
  signal?: AbortSignal;
}

export interface YouTubeVideosRequest {
  key: string;
  /** At most `MAX_VIDEO_IDS_PER_REQUEST`, without duplicates. */
  videoIds: readonly string[];
  /** The user's country, to work out `VideoFacts.regionBlocked`; null if unknown (never blocked). */
  regionCode: string | null;
  /** Epoch milliseconds, for `VideoFacts.fetchedAt`: when the request was sent. */
  at: number;
  signal?: AbortSignal;
}

export interface YouTubeVideosAnswer {
  facts: VideoFacts[];
  /**
   * Ids that were asked about and not returned. YouTube leaves out videos that are deleted or
   * private (D-030), so these are gone: `Store.forgetVideos` is what to do with them.
   *
   * A video that was returned but could not be read (its item is not what the API documents)
   * is in neither list: nothing is known about it, and that is no reason to forget it.
   */
  missing: string[];
}

/** `videos.list` takes up to 50 ids for one unit. */
export const MAX_VIDEO_IDS_PER_REQUEST = 50;

/**
 * The two Data API methods the resolver uses. Each call is one request: one search from the
 * search bucket, or one unit from the general one (core/quota.ts).
 */
export interface YouTubeSource {
  /** `search.list` with `type=video` and `videoEmbeddable=true`. Hits in YouTube's order. */
  search(request: YouTubeSearchRequest): Promise<SourceResult<SearchHit[]>>;
  /** `videos.list` for facts about known ids. */
  videos(request: YouTubeVideosRequest): Promise<SourceResult<YouTubeVideosAnswer>>;
}

// ---- The free sources -------------------------------------------------------------------------

export type FreeSourceName = 'theaudiodb' | 'musicbrainz' | 'wikidata';

/** A video a free source links to the track. A candidate like any other: it is still scored. */
export interface FreeCandidate {
  videoId: string;
  source: 'theaudiodb' | 'musicbrainz';
}

/**
 * What the free sources have said about a track so far. Cumulative: each one handed out
 * contains everything in the one before.
 */
export interface FreeFindings {
  /** Without duplicates of the same video from the same source. */
  candidates: readonly FreeCandidate[];
  /** The artist's official channels, from this lookup or from the artist cache. */
  channels: readonly OfficialChannel[];
  /** False while a source is still being asked. */
  complete: boolean;
  /**
   * The quick answers are in: TheAudioDB has answered (a link, nothing, or a failure), or was not
   * asked, and the artist's channels from the cache, read before anything is asked, are in
   * `channels`. Whatever is still being asked then is MusicBrainz and Wikidata: a link from
   * MusicBrainz takes at least two requests paced 1.1 s apart, and in D-032 about half of its
   * attempts were answered 503 and asked again, so it comes seconds to half a minute later.
   * True whenever `complete` is; once true, it stays true for the lookup.
   */
  quickAnswered: boolean;
  /**
   * Sources that could not answer, as opposed to answering "nothing": the first failure of
   * each. A lookup that ends with failures says less than it might have, so its "nothing" must
   * not be remembered for long.
   */
  failures: readonly { source: FreeSourceName; failure: SourceFailure }[];
}

export const NO_FREE_FINDINGS: FreeFindings = {
  candidates: [],
  channels: [],
  complete: true,
  quickAnswered: true,
  failures: [],
};

export interface FreeLookupOptions {
  /** Aborting stops asking. The promise then resolves with what was found so far, complete. */
  signal?: AbortSignal;
  /**
   * Called each time something new is known (`quickAnswered` turning true included), the last
   * time with `complete: true`. The quick answers (TheAudioDB's, a cached artist's channels) are
   * in within half a second as a rule; MusicBrainz can take half a minute (D-032), which is why
   * the service does not wait for the end.
   */
  onFindings?: (findings: FreeFindings) => void;
}

/**
 * TheAudioDB, MusicBrainz and Wikidata as one thing to ask. It keeps what it learns about an
 * artist in the artist cache it was created with (30 days when something was found, 7 when
 * nothing was, never after a failure; D-032), so a second track by the same artist is quick.
 */
export interface FreeSources {
  /** Never rejects. Resolves with the final findings (`complete: true`). */
  lookup(track: TrackQuery, options?: FreeLookupOptions): Promise<FreeFindings>;
}

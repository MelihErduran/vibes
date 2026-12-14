/**
 * One fixture track through the real resolver, from `setTrack` until everything has settled: the
 * recorder (record.ts) runs it over the real network in real time, the replay (replay.ts) over a
 * recording in virtual time. Both get the same code path the app runs: `createSources` over the
 * `fetch` they are given, the resolver service with its waits and its late rescore, and a store
 * (SQLite in memory, fresh for each track).
 *
 * A fresh store per track matters: the free sources keep what they learn about an artist in it,
 * so with a shared store the second track by an artist would skip MusicBrainz's artist lookup and
 * Wikidata, and its recording could not be replayed on its own. The sources themselves are shared
 * by the runs of one runner, so the pacing per host carries over from one track to the next.
 *
 * Settled means all of these at once, checked every SETTLE_POLL_MS:
 * - the service has a verdict for the track (matched, or no match), not a stage;
 * - the free lookup has finished (it can take half a minute, D-032), so its last answer has been
 *   scored in;
 * - no request is in flight (the rescore that follows the lookup asks `videos.list`);
 * - nothing has happened for SETTLE_QUIET_MS: no request began or ended, no snapshot changed.
 *
 * The service is stopped at that point, before the retry it schedules after a failure (30 s,
 * decisions.ts) could start a second resolution.
 *
 * Besides the verdict, a run reports the store's kept candidates and the whole ranking: every
 * candidate the resolution saw, scored with what the free sources had said by the end, which is
 * what the scorer is tuned against.
 */
import type { CandidateSource, Match, MatchReason, MatchSnapshot, VideoKind } from '@shared/match';
import type { ApiKeyStore } from '../../store/api-key';
import { MEMORY } from '../../store/database';
import { openSqliteStore } from '../../store/sqlite-store';
import type { ResolverService, ResolverTimers } from '../controller';
import { mergeCandidates, rankCandidates } from '../core';
import { createResolverService } from '../service';
import {
  createSources,
  type ArtistCache,
  type FetchLike,
  type Sleep,
  type Sources,
} from '../sources';
import type { FreeFindings, FreeSources, SearchHit, YouTubeSource } from '../sources/types';
import type { Candidate, RejectCode, ScoredCandidate, TrackQuery, VideoFacts } from '../types';

/**
 * How long nothing may happen before a track counts as settled. Everything that follows an event
 * in the service (a rescore after the last free answer, its `videos.list`) starts at once, so a
 * quiet moment means it is over; two seconds leaves room for a slow machine in a real run.
 */
export const SETTLE_QUIET_MS = 2_000;

/** How often "settled?" is asked. */
export const SETTLE_POLL_MS = 250;

/**
 * Longest a track may take. MusicBrainz's slowest lookup in the spike took 35 s and the HTTP
 * client gives up on a host after 30 s of waiting (D-032, sources/http.ts): five minutes means
 * something is stuck.
 */
export const SETTLE_LIMIT_MS = 5 * 60_000;

export interface RunnerEnv {
  /** The real `fetch` wrapped by the recorder, or a recording's replay. */
  fetch: FetchLike;
  /** Epoch milliseconds. */
  now: () => number;
  timers: ResolverTimers;
  sleep: Sleep;
  /** Sent to the free sources (D-029). */
  userAgent: string;
  /** The YouTube key, as the app's fallback key: it goes into a header and nowhere else. */
  key: string;
  /** The region the resolver is told the user is in, or null. */
  region: string | null;
}

/** One candidate as the replay reports it. */
export interface CandidateLine {
  videoId: string;
  title: string | null;
  channelTitle: string | null;
  durationSeconds: number | null;
  kind: VideoKind;
  score: number;
  confidence: number;
  rejected: RejectCode | null;
  reasons: MatchReason[];
  sources: CandidateSource[];
  /** Position in the search results, from 0, when a search found it. */
  searchRank: number | null;
}

export interface TrackRun {
  /** False when SETTLE_LIMIT_MS passed first. */
  settled: boolean;
  /** The service's match at the end. */
  match: Match;
  /** The candidates the store kept for the track, best first, the pick included. */
  kept: CandidateLine[];
  /** Every candidate the resolution saw, as the scorer ranks them at the end, best first. */
  ranking: CandidateLine[];
  /** What the free sources said in the end; null when they never finished. */
  findings: FreeFindings | null;
}

export interface TrackRunner {
  /** The sources every run shares. The recorder asks them for what the pipeline did not need. */
  readonly sources: Sources;
  /** Resolves `track` and reports what happened. One at a time. Never rejects for the service's sake. */
  run(track: TrackQuery): Promise<TrackRun>;
}

/** No key is stored: the service uses its fallback key, the one given to the runner. */
const NO_STORED_KEY: ApiKeyStore = {
  set: () => 'encryption-unavailable',
  has: () => false,
  get: () => ({ status: 'missing' }),
  clear: () => undefined,
};

const NO_ARTISTS: ArtistCache = { getArtist: () => null, putArtist: () => undefined };

export function createTrackRunner(env: RunnerEnv): TrackRunner {
  const activity = { inFlight: 0, last: env.now() };
  const touch = (): void => {
    activity.last = env.now();
  };
  const fetch: FetchLike = async (url, init) => {
    activity.inFlight += 1;
    touch();
    try {
      return await env.fetch(url, init);
    } finally {
      activity.inFlight -= 1;
      touch();
    }
  };
  // The artist cache of the track being run: its own store.
  let artists: ArtistCache = NO_ARTISTS;
  const sources = createSources({
    fetch,
    now: env.now,
    sleep: env.sleep,
    userAgent: env.userAgent,
    artists: {
      getArtist: (key) => artists.getArtist(key),
      putArtist: (record) => {
        artists.putArtist(record);
      },
    },
  });

  async function run(track: TrackQuery): Promise<TrackRun> {
    const store = openSqliteStore(MEMORY);
    artists = store;
    touch();
    const seen = {
      lookupsStarted: 0,
      lookupsDone: 0,
      findings: null as FreeFindings | null,
      hits: [] as SearchHit[],
      facts: new Map<string, VideoFacts>(),
      gone: new Set<string>(),
      match: { status: 'none' } as Match,
    };

    const free: FreeSources = {
      async lookup(query, options) {
        seen.lookupsStarted += 1;
        touch();
        try {
          const final = await sources.free.lookup(query, options);
          seen.findings = final;
          return final;
        } finally {
          seen.lookupsDone += 1;
          touch();
        }
      },
    };
    const youtube: YouTubeSource = {
      async search(request) {
        const result = await sources.youtube.search(request);
        if (result.ok) seen.hits.push(...result.value);
        return result;
      },
      async videos(request) {
        const result = await sources.youtube.videos(request);
        if (result.ok) {
          for (const facts of result.value.facts) seen.facts.set(facts.videoId, facts);
          for (const id of result.value.missing) seen.gone.add(id);
        }
        return result;
      },
    };

    let service: ResolverService | null = null;
    try {
      service = createResolverService({
        store,
        apiKeys: NO_STORED_KEY,
        fallbackApiKey: env.key,
        youtube,
        free,
        regionCode: env.region,
        now: env.now,
        timers: env.timers,
        onSnapshot: (snapshot: MatchSnapshot) => {
          seen.match = snapshot.match;
          touch();
        },
      });
      service.setTrack(track);
      const settled = await waitUntil(
        env,
        () =>
          isVerdictFor(seen.match, track.uri) &&
          seen.lookupsStarted > 0 &&
          seen.lookupsDone === seen.lookupsStarted &&
          activity.inFlight === 0 &&
          env.now() - activity.last >= SETTLE_QUIET_MS,
        SETTLE_LIMIT_MS,
      );

      const stored = store.getTrack(track.uri)?.candidates ?? [];
      const storedFacts =
        stored.length === 0
          ? new Map<string, VideoFacts>()
          : store.getVideoFacts(stored.map((c) => c.videoId));
      const kept = stored.map((candidate) =>
        lineOf(
          candidate,
          storedFacts.get(candidate.videoId) ?? seen.facts.get(candidate.videoId) ?? null,
          candidate.sources,
          candidate.searchRank,
        ),
      );
      return {
        settled,
        match: seen.match,
        kept,
        ranking: rankingOf(track, seen),
        findings: seen.findings,
      };
    } finally {
      service?.stop();
      store.close();
      artists = NO_ARTISTS;
    }
  }

  return { sources, run };
}

function isVerdictFor(match: Match, uri: string): boolean {
  return (match.status === 'matched' || match.status === 'no-match') && match.trackUri === uri;
}

/** Resolves true once `ready()`, false once `limitMs` have passed: polled on the env's timers. */
function waitUntil(
  env: Pick<RunnerEnv, 'now' | 'timers'>,
  ready: () => boolean,
  limitMs: number,
): Promise<boolean> {
  const deadline = env.now() + limitMs;
  return new Promise((resolve) => {
    const check = (): void => {
      if (ready()) resolve(true);
      else if (env.now() >= deadline) resolve(false);
      else env.timers.set(check, SETTLE_POLL_MS);
    };
    env.timers.set(check, SETTLE_POLL_MS);
  });
}

/**
 * Every candidate the resolution saw, ranked as the pipeline ranks them (pipeline.ts, `rank`):
 * the free sources' links and every search hit, without the videos YouTube says are gone, with
 * the facts it gave and the channels the free sources named by the end.
 */
function rankingOf(
  track: TrackQuery,
  seen: {
    findings: FreeFindings | null;
    hits: readonly SearchHit[];
    facts: ReadonlyMap<string, VideoFacts>;
    gone: ReadonlySet<string>;
  },
): CandidateLine[] {
  const free: Candidate[] = (seen.findings?.candidates ?? []).map((c) => ({
    videoId: c.videoId,
    sources: [c.source],
    searchRank: null,
    facts: null,
  }));
  const found: Candidate[] = seen.hits.map((hit) => ({
    videoId: hit.videoId,
    sources: ['youtube-search'],
    searchRank: hit.rank,
    facts: null,
  }));
  const pool = [...free, ...found]
    .filter((c) => !seen.gone.has(c.videoId))
    .map((c) => ({ ...c, facts: seen.facts.get(c.videoId) ?? null }));
  const merged = new Map(mergeCandidates(pool).map((c) => [c.videoId, c]));
  const ranking = rankCandidates(track, pool, {
    officialChannels: seen.findings?.channels ?? [],
  });
  return ranking.map((scored) => {
    const candidate = merged.get(scored.videoId);
    return lineOf(
      scored,
      seen.facts.get(scored.videoId) ?? null,
      candidate?.sources ?? [],
      candidate?.searchRank ?? null,
    );
  });
}

function lineOf(
  scored: ScoredCandidate,
  facts: VideoFacts | null,
  sources: readonly CandidateSource[],
  searchRank: number | null,
): CandidateLine {
  return {
    videoId: scored.videoId,
    title: facts?.title ?? null,
    channelTitle: facts?.channelTitle ?? null,
    durationSeconds: facts?.durationSeconds ?? null,
    kind: scored.kind,
    score: scored.score,
    confidence: scored.confidence,
    rejected: scored.rejected,
    reasons: scored.reasons.map((reason) => ({ ...reason })),
    sources: [...sources],
    searchRank,
  };
}

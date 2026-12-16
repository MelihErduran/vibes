/**
 * Housekeeping for YouTube's 30-day rule (CLAUDE.md: "Stored API data must be refreshed or
 * deleted within 30 days"; D-031; the header of store.ts).
 *
 * One run, some minutes after start and then every few hours:
 *
 * 1. The backstop. Whatever is already past 30 days is deleted first: facts, the candidates
 *    scored with them, artist records, and old quota days. Data that old may not be kept, so it
 *    is not refreshed either; a track that loses its candidates this way is resolved afresh the
 *    next time it plays.
 * 2. The refresh. Facts older than FACTS_REFRESH_AGE_MS are asked for again with `videos.list`,
 *    up to 50 ids per call, within the unit guard and leaving a reserve for the tracks being
 *    played. What YouTube no longer returns is gone (deleted or private): `forgetVideos`.
 * 3. The re-scoring. Tracks with candidates scored on old facts are scored again with the new
 *    facts, and saved with `how: 'rescored'`. Their candidates' scores and kinds were worked out
 *    from YouTube's data, so they are as old as those facts and must be renewed with them.
 *    They are scored with the official channels stored with them (what the free sources said,
 *    which the 30-day rule does not touch). A video YouTube has moved to another channel
 *    (D-030) loses that channel's standing, as it should.
 *
 * The user's own decisions (pins, "wrong video", sync offsets) and vibes's own observations
 * (player failures) are never touched.
 */
import type { Store, StoredTrack } from '../store/store';
import { YOUTUBE_DATA_MAX_AGE_MS } from '../store/store';
import { candidatesFromStored, storedCandidates } from './candidates';
import { canSpendUnits, candidatesToKeep, pacificDay, rankCandidates } from './core';
import { FACTS_REFRESH_AGE_MS } from './decisions';
import { MAX_VIDEO_IDS_PER_REQUEST } from './sources/types';
import { throwIfAborted } from './timing';
import type { VideoFacts } from './types';
import type { TraceFn, YouTubeGate } from './youtube-gate';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * The first run waits this long after start: the app's first minutes belong to the track that
 * is playing, and an app that is opened and closed again at once has nothing to tidy.
 */
export const MAINTENANCE_START_DELAY_MS = 5 * MINUTE_MS;

/**
 * Then every six hours. Facts are refreshed at three weeks, nine days before the limit, so the
 * cadence hardly matters for the rule; six hours keeps each run small.
 */
export const MAINTENANCE_INTERVAL_MS = 6 * HOUR_MS;

/** Ids refreshed per run at most: ten `videos.list` calls. */
export const REFRESH_IDS_PER_RUN = 10 * MAX_VIDEO_IDS_PER_REQUEST;

/** Tracks scored again per run at most. Local work only; the cap keeps a run short. */
export const RESCORE_TRACKS_PER_RUN = 200;

/**
 * Units a refresh leaves for the tracks being played: a resolution takes one to three, so this
 * is a long day of listening. The refresh needs ten at most.
 */
export const MAINTENANCE_UNIT_RESERVE = 500;

export interface MaintenanceEnv {
  store: Store;
  gate: YouTubeGate;
  now: () => number;
  signal: AbortSignal;
  trace: TraceFn;
}

export interface MaintenanceReport {
  /** Facts and candidates deleted by the backstop. */
  expiredFacts: number;
  expiredCandidates: number;
  expiredArtists: number;
  expiredQuotaDays: number;
  /** Ids asked about again, and of those, how many YouTube no longer has. */
  refreshed: number;
  gone: number;
  rescored: number;
  /** Why the refresh stopped early (a failure kind, `reserve`), or null. */
  stoppedBy: string | null;
}

/** One maintenance run. Throws `Aborted` when `signal` aborts, and whatever the store throws. */
export async function runMaintenance(env: MaintenanceEnv): Promise<MaintenanceReport> {
  const { store, gate, trace } = env;
  const startedAt = env.now();
  const expiry = startedAt - YOUTUBE_DATA_MAX_AGE_MS;

  const expired = store.deleteVideoFactsFetchedBefore(expiry);
  const expiredArtists = store.deleteArtistsFetchedBefore(expiry);
  const expiredQuotaDays = store.deleteQuotaBefore(pacificDay(expiry));
  trace('backstop', null, {
    facts: expired.facts,
    candidates: expired.candidates,
    artists: expiredArtists,
    quotaDays: expiredQuotaDays,
  });

  const refreshBefore = startedAt - FACTS_REFRESH_AGE_MS;
  const staleIds = store.listVideoIdsFetchedBefore(refreshBefore, REFRESH_IDS_PER_RUN);
  const trackUris = store.listTracksScoredBefore(refreshBefore, RESCORE_TRACKS_PER_RUN);

  const fresh: VideoFacts[] = [];
  const gone: string[] = [];
  let stoppedBy: string | null = null;
  for (let start = 0; start < staleIds.length; start += MAX_VIDEO_IDS_PER_REQUEST) {
    if (!unitsToSpare(store, env.now())) {
      stoppedBy = 'reserve';
      break;
    }
    const videoIds = staleIds.slice(start, start + MAX_VIDEO_IDS_PER_REQUEST);
    const result = await gate.videos({ videoIds, signal: env.signal, trackUri: null });
    throwIfAborted(env.signal);
    if (!result.ok) {
      stoppedBy = result.failure.kind;
      break;
    }
    fresh.push(...result.value.facts);
    gone.push(...result.value.missing);
  }

  const touched = new Set([...fresh.map((facts) => facts.videoId), ...gone]);
  const at = env.now();
  let rescored = 0;
  store.transaction(() => {
    store.upsertVideoFacts(fresh);
    store.forgetVideos(gone);
    for (const uri of trackUris) {
      const stored = store.getTrack(uri);
      if (stored === null) continue;
      if (!stored.candidates.some((candidate) => touched.has(candidate.videoId))) continue;
      rescoreTrack(store, stored, at);
      rescored += 1;
    }
  });

  const report: MaintenanceReport = {
    expiredFacts: expired.facts,
    expiredCandidates: expired.candidates,
    expiredArtists,
    expiredQuotaDays,
    refreshed: fresh.length + gone.length,
    gone: gone.length,
    rescored,
    stoppedBy,
  };
  trace('refresh', null, {
    stale: staleIds.length,
    refreshed: report.refreshed,
    gone: report.gone,
    rescored,
    stoppedBy,
  });
  return report;
}

function unitsToSpare(store: Store, at: number): boolean {
  const day = pacificDay(at);
  const used = store.getQuota(day);
  return canSpendUnits(
    { day, searchesUsed: used.searches, unitsUsed: used.units },
    at,
    1 + MAINTENANCE_UNIT_RESERVE,
  );
}

/**
 * Scores a track's stored candidates again with the facts the store has now and the official
 * channels stored with them, and saves the result as a re-scoring (which keeps the channels, the
 * count of queries, and a "no video" verdict if it is left with nothing). Candidates the user
 * turned down or the player failed on are dropped, as a fresh resolution would drop them.
 */
export function rescoreTrack(store: Store, stored: StoredTrack, at: number): void {
  const ids = stored.candidates.map((candidate) => candidate.videoId);
  const facts = ids.length === 0 ? new Map<string, VideoFacts>() : store.getVideoFacts(ids);
  const candidates = candidatesFromStored(stored.candidates, facts);
  const ranking = rankCandidates(stored.track, candidates, {
    officialChannels: stored.officialChannels,
  });
  const excluded = new Set(stored.rejections.map((rejection) => rejection.videoId));
  if (ids.length > 0) for (const id of store.getUnplayable(ids).keys()) excluded.add(id);
  const kept = candidatesToKeep(ranking.filter((c) => !excluded.has(c.videoId)));
  store.saveResolution({
    track: stored.track,
    candidates: storedCandidates(kept, candidates),
    chosenVideoId: kept[0]?.videoId ?? null,
    at,
    how: 'rescored',
  });
}

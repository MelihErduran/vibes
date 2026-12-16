/**
 * The fixture recorder's logic (`npm run fixtures:record`, scripts/fixtures-record.mjs): resolve
 * each fixture track for real, against the real services, and keep what they answered as a
 * recording (recording.ts) that the replay can answer from later, offline.
 *
 * For each track, one after another:
 *
 * 1. The real resolution, through the service, as the app runs it (runner.ts), with a `fetch`
 *    that writes every answer into the track's recording (record-fetch.ts), until it has settled:
 *    a verdict, and the free lookup finished and scored in. Real time: the service's waits and
 *    MusicBrainz's pacing are real, so a track takes from about ten seconds to most of a minute.
 * 2. What the pipeline did not need, so that a tuned scorer's path can be replayed too: every
 *    query of `searchQueries(track)` not sent yet, and `videos.list` for every id those searches
 *    and the free sources found that has no answer yet. At most two searches a track, then.
 * 3. The recording is saved, unless YouTube failed along the way (not worth keeping: the replay
 *    would replay the failure), or the track did not settle.
 *
 * Spending. Every YouTube request is counted before it is sent. The plan's worst case (two
 * searches a track at most) must fit the budget before anything starts, and the run's caps stop
 * it before a request would go over (record-fetch.ts). Any failure from YouTube ends the run: a
 * spent quota, a refused key or region, or an outage would only fail again, and failures cost
 * quota too. The quota used here is not known to the app's own count: the run uses a throwaway
 * store, and the day's 100 searches are shared with the app (D-030).
 *
 * Not tested against the network: the tests give it a made-up world (testing.ts).
 */
import type { ResolverTimers } from '../controller';
import { searchQueries } from '../core';
import type { FetchLike, Sleep } from '../sources';
import { MAX_VIDEO_IDS_PER_REQUEST } from '../sources/types';
import type { TrackQuery } from '../types';
import type { FixtureEntry } from './fixtures';
import { createRecordingFetch, type RunCaps, type YouTubeProblem } from './record-fetch';
import {
  createRecordingBook,
  unansweredFree,
  type Recording,
  type RecordingCost,
} from './recording';
import type { LoadedRecording } from './recordings';
import { createTrackRunner } from './runner';

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * A recording younger than this is kept, and its track skipped, unless told otherwise: a run
 * that stopped half way (the day's quota, a closed lid) goes on where it stopped, and a week-old
 * recording still has three weeks before the 30-day rule removes it.
 */
export const DEFAULT_MAX_AGE_MS = 7 * DAY_MS;

/**
 * `videos.list` calls a track may need at most, with a margin: one after the free sources' head
 * start, one per search, a few as late free answers are scored again, a probe after an outage,
 * and the recorder's own one or two afterwards come to about ten. Units are plentiful (10,000 a
 * day, D-030); the cap is there to stop a loop, not to save them.
 */
export const UNITS_PER_TRACK_CAP = 20;

// ---- The plan -----------------------------------------------------------------------------------

export interface Selection {
  /** Ids named with `--only`: only these, recorded whatever the age of their recordings. */
  only: readonly string[] | null;
  /** Record every selected fixture, whatever the age of its recording. */
  force: boolean;
  /** A recording younger than this is kept (and its track skipped). */
  maxAgeMs: number;
}

export interface Plan {
  /** In the order of the fixture file. */
  record: { fixture: FixtureEntry; why: string }[];
  /** Kept as they are: a usable recording younger than `maxAgeMs`. */
  keep: { fixture: FixtureEntry; ageMs: number }[];
  /** Ids given with `--only` that no fixture has. */
  unknown: string[];
  /** The most searches recording `record` can take: every query of every track. */
  searches: number;
}

/** What to record, given the recordings there are now (`loaded`, by fixture id). */
export function planRecording(
  fixtures: readonly FixtureEntry[],
  loaded: ReadonlyMap<string, LoadedRecording>,
  selection: Selection,
): Plan {
  const only = selection.only === null ? null : new Set(selection.only);
  const plan: Plan = {
    record: [],
    keep: [],
    unknown: only === null ? [] : [...only].filter((id) => !fixtures.some((f) => f.id === id)),
    searches: 0,
  };
  for (const fixture of fixtures) {
    if (only !== null && !only.has(fixture.id)) continue;
    const found = loaded.get(fixture.id) ?? { status: 'missing' };
    let why: string | null;
    if (found.status === 'missing') why = 'no recording yet';
    else if (found.status === 'unusable') why = `the recording cannot be used: ${found.why}`;
    else if (only !== null) why = 'named with --only';
    else if (selection.force) why = '--force';
    else if (found.ageMs >= selection.maxAgeMs) why = `the recording is ${days(found.ageMs)} old`;
    else why = null;
    if (why === null && found.status === 'usable') {
      plan.keep.push({ fixture, ageMs: found.ageMs });
    } else {
      plan.record.push({ fixture, why: why ?? 'no recording yet' });
    }
  }
  plan.searches = searchesFor(plan.record.map((entry) => entry.fixture.track));
  return plan;
}

/** The most searches resolving `tracks` can take: all of each one's queries. */
export function searchesFor(tracks: readonly TrackQuery[]): number {
  return tracks.reduce((sum, track) => sum + searchQueries(track).length, 0);
}

/** `3 days`, `1 day`, `5 hours`, `less than an hour`: an age, roughly. */
export function days(ms: number): string {
  const whole = Math.floor(ms / DAY_MS);
  if (whole >= 1) return whole === 1 ? '1 day' : `${String(whole)} days`;
  const hours = Math.floor(ms / (60 * 60 * 1_000));
  if (hours < 1) return 'less than an hour';
  return hours === 1 ? '1 hour' : `${String(hours)} hours`;
}

// ---- The run ------------------------------------------------------------------------------------

export interface RecorderOptions {
  /** The fixtures to record, in order. */
  fixtures: readonly FixtureEntry[];
  /** The YouTube key. It goes into a header and nowhere else. */
  key: string;
  /** Upper case, or null. */
  region: string | null;
  userAgent: string;
  caps: RunCaps;
  /** The real `fetch`; tests pass a made-up world. */
  fetch: FetchLike;
  now: () => number;
  timers: ResolverTimers;
  sleep: Sleep;
  /** Keeps a finished recording. May throw: the run then stops. */
  save: (recording: Recording) => void;
  /** One line per track, as it finishes: the fixture id and counts, nothing from the services. */
  progress: (line: string) => void;
}

export interface TrackRecording {
  fixtureId: string;
  /** Null when it was saved; otherwise why not. */
  notSaved: string | null;
  /**
   * The video the live run ended on, or null. For tests, which compare it with the replay's:
   * the recorder prints only counts while it runs.
   */
  pick: string | null;
  spent: RecordingCost;
  /** Free sources' URLs that got no usable answer in the end (`unansweredFree`). */
  unanswered: number;
  seconds: number;
}

export interface RecorderSummary {
  tracks: TrackRecording[];
  /** What the whole run sent, failed requests included. */
  spent: RecordingCost;
  /** Why the run ended before the last track; null when it did not. */
  stopped: string | null;
  /** The recordings saved, in order. */
  saved: Recording[];
}

export async function recordFixtures(options: RecorderOptions): Promise<RecorderSummary> {
  const { key, region, now } = options;
  const recorder = createRecordingFetch({ fetch: options.fetch, now, caps: options.caps });
  const runner = createTrackRunner({
    fetch: recorder.fetch,
    now,
    timers: options.timers,
    sleep: options.sleep,
    userAgent: options.userAgent,
    key,
    region,
  });
  const summary: RecorderSummary = {
    tracks: [],
    spent: recorder.spent(),
    stopped: null,
    saved: [],
  };

  for (const [index, fixture] of options.fixtures.entries()) {
    const { track } = fixture;
    const before = recorder.spent();
    const startedAt = now();
    const book = createRecordingBook();
    recorder.recordInto(book);

    const run = await runner.run(track);
    let problems = recorder.problems();
    if (run.settled && problems.length === 0) {
      // What a tuned scorer might ask for that this run did not need. Not the search for a live or
      // studio clip: only a track with no video needs that one, and it would cost every other
      // track a search.
      for (const { q, wants } of searchQueries(track)) {
        if (wants === 'clip' || book.hasSearch(q, region)) continue;
        await runner.sources.youtube.search({ key, q, regionCode: region });
      }
      const freeIds = (run.findings?.candidates ?? []).map((c) => c.videoId);
      const unknown = [...new Set([...book.searchedIds(), ...freeIds])].filter(
        (id) => !book.knowsVideo(id),
      );
      for (let at = 0; at < unknown.length; at += MAX_VIDEO_IDS_PER_REQUEST) {
        await runner.sources.youtube.videos({
          key,
          videoIds: unknown.slice(at, at + MAX_VIDEO_IDS_PER_REQUEST),
          regionCode: region,
          at: now(),
        });
      }
      problems = recorder.problems();
    }
    recorder.recordInto(null);

    const spent = difference(recorder.spent(), before);
    const recording = book.finish({
      fixtureId: fixture.id,
      track,
      recordedAt: startedAt,
      region,
      spent,
    });
    let notSaved: string | null = null;
    if (problems.length > 0) {
      notSaved = describeProblem(
        problems[0] ?? { method: 'search.list', kind: 'offline', status: null },
      );
      summary.stopped = stopMessage(problems, options.caps);
    } else if (!run.settled) {
      notSaved = 'the resolution did not settle within 5 minutes';
    } else {
      try {
        options.save(recording);
        summary.saved.push(recording);
      } catch (error) {
        notSaved = `it could not be written (${error instanceof Error ? error.message : 'unknown error'})`;
        summary.stopped = 'A recording could not be written; nothing more was recorded.';
      }
    }
    const seconds = Math.round((now() - startedAt) / 1_000);
    const pick = run.match.status === 'matched' ? run.match.video.videoId : null;
    const unanswered = unansweredFree(recording);
    summary.tracks.push({ fixtureId: fixture.id, notSaved, pick, spent, unanswered, seconds });
    options.progress(
      progressLine({
        number: index + 1,
        total: options.fixtures.length,
        fixtureId: fixture.id,
        spent,
        unanswered,
        seconds,
        notSaved,
      }),
    );
    if (summary.stopped !== null) break;
  }
  summary.spent = recorder.spent();
  return summary;
}

function difference(after: RecordingCost, before: RecordingCost): RecordingCost {
  return {
    searches: after.searches - before.searches,
    units: after.units - before.units,
    freeRequests: after.freeRequests - before.freeRequests,
  };
}

/**
 * `[3/10] some-id: 2 searches, 3 units, 14 free requests, 38 s; saved`. When a free source's URL
 * got no answer in the end (MusicBrainz busy five times over, a timeout), it says so: the replay
 * then lacks what that source would have said, and the track is worth recording again later.
 */
export function progressLine(line: {
  number: number;
  total: number;
  fixtureId: string;
  spent: RecordingCost;
  unanswered: number;
  seconds: number;
  notSaved: string | null;
}): string {
  const { spent } = line;
  const free =
    plural(spent.freeRequests, 'free request') +
    (line.unanswered === 0 ? '' : ` (${String(line.unanswered)} never answered)`);
  const counts = `${plural(spent.searches, 'search', 'searches')}, ${plural(spent.units, 'unit')}, ${free}, ${String(line.seconds)} s`;
  const outcome = line.notSaved === null ? 'saved' : `NOT saved: ${line.notSaved}`;
  return `[${String(line.number)}/${String(line.total)}] ${line.fixtureId}: ${counts}; ${outcome}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function describeProblem(problem: YouTubeProblem): string {
  const status = problem.status === null ? '' : ` (HTTP ${String(problem.status)})`;
  return `YouTube ${problem.method}: ${problem.kind}${status}`;
}

/** Why a run ends after YouTube failed, and what to do about it. */
export function stopMessage(problems: readonly YouTubeProblem[], caps: RunCaps): string {
  const kinds = new Set(problems.map((problem) => problem.kind));
  if (kinds.has('cap')) {
    return `The run reached its cap (${plural(caps.searches, 'search', 'searches')}, ${plural(caps.units, 'unit')}) and stopped before going over it.`;
  }
  if (kinds.has('quota')) {
    return "YouTube says today's quota is used up; it comes back at midnight Pacific time. Run this again then: what was saved is kept and skipped.";
  }
  if (kinds.has('key-rejected')) {
    return 'YouTube refused the key. Check VIBES_YOUTUBE_API_KEY in .env.local (D-029).';
  }
  if (kinds.has('invalid-region')) {
    return 'YouTube refused the region code. Run again with another --region, or without one.';
  }
  if (kinds.has('offline')) return 'YouTube could not be reached. Run this again later.';
  if (kinds.has('busy')) return 'YouTube asked to come back later. Run this again later.';
  return 'YouTube gave an answer the recorder did not expect, so the run stopped.';
}

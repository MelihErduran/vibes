/**
 * One track's resolution (docs/BRIEF.md, "Resolver: finding the right video", items 2 to 5).
 *
 * 1. The free sources (TheAudioDB, MusicBrainz, Wikidata) are asked, and get a head start.
 * 2. What they linked is checked with `videos.list`. If the best of it is clearly the right
 *    video (decisions.ts, `isClearlyRight`), it is taken and no search is spent: that is the
 *    point of "free sources before quota".
 * 3. Otherwise YouTube is searched with the first of `searchQueries`, with the second only if no
 *    video of the song has turned up, and with the third, for a live or studio clip, only if
 *    nothing has (`isWorthSending`). One `videos.list` call checks what each search found.
 * 4. Everything is ranked by the scorer with the official channels known so far; the best few
 *    are saved, with their facts, in one transaction. The pick is the core's `chooseVideo`.
 *
 * When searches are used up, or there is no key, the free sources are all there is and they
 * get the time they need. A network failure ends the YouTube part, and what is known by then is
 * used. The free sources go on answering after the verdict (MusicBrainz is slow, D-032): those
 * later answers are scored again with `rescore`.
 *
 * `TrackWork` is what one play of a track has learnt, so that an automatic retry resumes where
 * the failure happened instead of searching again. The service owns it and calls these
 * functions one at a time; the store is written here, the UI is the service's business.
 */
import type { NoMatchReason, ResolveStage } from '@shared/match';
import type { Store, StoredTrack } from '../store/store';
import { findingsSignature, mergeFindings } from './answers';
import { candidatesFromStored, isStillValid, storedCandidates } from './candidates';
import {
  candidatesToKeep,
  chooseVideo,
  LOOSE_KINDS,
  rankCandidates,
  searchQueries,
  type Choice,
  type SearchQuery,
} from './core';
import {
  FACTS_REFRESH_AGE_MS,
  FREE_MAX_WAIT_MS,
  failureVerdict,
  isClearlyRight,
  isTransient,
  type FailureVerdict,
} from './decisions';
import {
  MAX_VIDEO_IDS_PER_REQUEST,
  NO_FREE_FINDINGS,
  type FreeFindings,
  type FreeSources,
} from './sources/types';
import { Aborted, throwIfAborted, waitFor, type TimerSet, type WaitEnd } from './timing';
import type { Candidate, OfficialChannel, ScoredCandidate, TrackQuery, VideoFacts } from './types';
import type { GateFailure, TraceFn, YouTubeGate } from './youtube-gate';

export interface PipelineEnv {
  store: Store;
  gate: YouTubeGate;
  free: FreeSources;
  now: () => number;
  timers: TimerSet;
  trace: TraceFn;
  /** The resolution reached `stage`. For the UI; does nothing when no one is looking. */
  stage: (stage: ResolveStage) => void;
}

/** What one play of a track has learnt so far. */
export interface TrackWork {
  readonly track: TrackQuery;
  readonly signal: AbortSignal;
  /** What the free sources have said, all of it. */
  findings: FreeFindings;
  lookup: 'idle' | 'running' | 'done';
  /** Called whenever `findings` changes. */
  onFindings: () => void;
  /** Videos the searches found, every query so far. Facts are kept apart, in `facts`. */
  readonly hits: Candidate[];
  /** Candidates the store already had, when looking further after "wrong video". */
  readonly seeded: Candidate[];
  readonly seededChannels: OfficialChannel[];
  /** How many of `searchQueries(track)` have been answered. */
  queriesRun: number;
  readonly facts: Map<string, VideoFacts>;
  /** Ids YouTube did not return when asked: deleted or private. */
  readonly gone: Set<string>;
  /** The findings the last verdict was ranked with (`findingsSignature`). */
  rankedWith: string | null;
  /** A first verdict is in, so later findings are for `rescore`. */
  settled: boolean;
  /** A `rescore` is running: a second one would only ask YouTube the same thing again. */
  rescoring: boolean;
  readonly wakers: Set<() => void>;
}

export function createTrackWork(track: TrackQuery, signal: AbortSignal): TrackWork {
  return {
    track,
    signal,
    findings: { ...NO_FREE_FINDINGS, complete: false, quickAnswered: false },
    lookup: 'idle',
    onFindings: () => undefined,
    hits: [],
    seeded: [],
    seededChannels: [],
    queriesRun: 0,
    facts: new Map(),
    gone: new Set(),
    rankedWith: null,
    settled: false,
    rescoring: false,
    wakers: new Set(),
  };
}

/**
 * How a resolution ended. `chosen`: a resolution with a pick was saved. `none`: a "no video"
 * verdict was recorded (and, for `quota`, the track queued).
 */
export type Verdict =
  | { kind: 'chosen' }
  | { kind: 'none'; reason: NoMatchReason; detail: string | null; retryAfterMs: number | null };

export interface ResolveOptions {
  /** How long the free sources are given, at most, before YouTube is asked. */
  headStartMs: number;
  /**
   * What ends the head start before `headStartMs` is up, besides the end of the lookup.
   *
   * - `quick`: the quick answers are in (`FreeFindings.quickAnswered`). What is still being
   *   asked then cannot bring a link within `headStartMs` (decisions.ts, FREE_HEAD_START_MS), so
   *   waiting for it would only hold the search back; it is scored when it comes (`rescore`).
   * - `complete`: nothing else. For when every link may save a search and nobody is watching.
   */
  headStartUntil: 'quick' | 'complete';
  /** A free link that is clearly right may be taken without searching. */
  allowShortcut: boolean;
  /** The first of `searchQueries` to send (the ones before it were sent on an earlier play). */
  firstQuery: number;
}

/** Resolves `work.track`. Throws `Aborted` when the work is called off. */
export async function resolveTrack(
  work: TrackWork,
  env: PipelineEnv,
  options: ResolveOptions,
): Promise<Verdict> {
  const uri = work.track.uri;
  startLookup(work, env);
  env.stage('free-sources');
  const startedAt = env.now();
  const end = await waitForFindings(work, env, options.headStartMs, options.headStartUntil);
  throwIfAborted(work.signal);
  env.trace('head-start', uri, {
    waitedMs: env.now() - startedAt,
    ended: headStartEnd(end, work.findings),
    candidates: work.findings.candidates.length,
    channels: work.findings.channels.length,
    complete: work.findings.complete,
  });

  if (!env.gate.usable()) return freeSourcesOnly(work, env, 'no-api-key');

  // What is already in hand first: the free links, and whatever an earlier try could not check.
  let failure = await verify(work, env, idsOf(pool(work)));
  if (failure !== null) return afterFailure(work, env, failure);

  if (options.allowShortcut && work.queriesRun === 0) {
    const ranked = rank(work);
    const { choice, excluded } = choose(work, env, ranked);
    if (choice.status === 'chosen' && isClearlyRight(choice.candidate)) {
      env.trace('free-taken', uri, { score: choice.candidate.score });
      return save(work, env, ranked, excluded);
    }
  }

  const queries = searchQueries(work.track);
  for (let index = Math.max(options.firstQuery, work.queriesRun); ; index += 1) {
    const query = queries[index];
    if (query === undefined) break;
    if (index > 0 && !isWorthSending(query, choose(work, env, rank(work)).choice)) continue;
    env.stage('search');
    const result = await env.gate.search({ q: query.q, signal: work.signal, trackUri: uri });
    throwIfAborted(work.signal);
    if (!result.ok) return afterFailure(work, env, result.failure);
    work.queriesRun = index + 1;
    for (const hit of result.value) {
      work.hits.push({
        videoId: hit.videoId,
        sources: ['youtube-search'],
        searchRank: hit.rank,
        facts: null,
      });
    }
    env.trace('search', uri, { query: index + 1, hits: result.value.length });
    failure = await verify(work, env, idsOf(pool(work)));
    if (failure !== null) return afterFailure(work, env, failure);
  }
  return finish(work, env, null);
}

/**
 * Whether a query after the first may still improve on `choice`. A live or studio clip is worth
 * showing, but it must not end the search for the song's own video; only a video does that.
 */
function isWorthSending(query: SearchQuery, choice: Choice): boolean {
  if (choice.status !== 'chosen') return true;
  return query.wants === 'video' && LOOSE_KINDS.has(choice.candidate.kind);
}

/**
 * Scores a settled track again with what the free sources said since its verdict, and saves
 * the result if it has a pick. Null when there was nothing new, still nothing to show, or a
 * rescore of the same work is already running (it ranks after its own wait, so it takes in
 * whatever arrives meanwhile). `videos.list` is asked about new links only within the guard.
 */
export async function rescore(work: TrackWork, env: PipelineEnv): Promise<Verdict | null> {
  if (!work.settled || work.rescoring || !hasNews(work)) return null;
  work.rescoring = true;
  try {
    return await rescoreNow(work, env);
  } finally {
    work.rescoring = false;
  }
}

async function rescoreNow(work: TrackWork, env: PipelineEnv): Promise<Verdict | null> {
  if (env.gate.usable()) {
    const failure = await verify(work, env, freeIds(work));
    throwIfAborted(work.signal);
    if (failure?.kind === 'aborted') throw new Aborted();
  }
  const ranked = rank(work);
  const { choice, excluded } = choose(work, env, ranked);
  env.trace('rescored', work.track.uri, {
    channels: work.findings.channels.length,
    candidates: ranked.ranking.length,
    chosen: choice.status === 'chosen',
  });
  if (choice.status !== 'chosen') {
    work.rankedWith = findingsSignature(work.findings);
    return null;
  }
  return save(work, env, ranked, excluded);
}

/** The free sources have said something the last verdict did not take into account. */
export function hasNews(work: TrackWork): boolean {
  return findingsSignature(work.findings) !== work.rankedWith;
}

/**
 * Adds what the store has for the track to `work`, so that looking further after "wrong video"
 * ranks the new finds together with the old ones and the channels they were scored with.
 */
export function seedFromStore(
  work: TrackWork,
  stored: StoredTrack,
  facts: ReadonlyMap<string, VideoFacts>,
  now: number,
  keyAvailable: boolean,
): void {
  const valid = stored.candidates.filter((c) => isStillValid(c, now, keyAvailable));
  for (const candidate of candidatesFromStored(valid, facts)) {
    if (work.seeded.some((seeded) => seeded.videoId === candidate.videoId)) continue;
    work.seeded.push({ ...candidate, facts: null });
    if (candidate.facts !== null) work.facts.set(candidate.videoId, candidate.facts);
  }
  for (const channel of stored.officialChannels) {
    const known = work.seededChannels.some(
      (c) => c.channelId === channel.channelId && c.source === channel.source,
    );
    if (!known) work.seededChannels.push(channel);
  }
  // The queries sent for these candidates were sent: looking further starts after them.
  work.queriesRun = Math.max(work.queriesRun, stored.queriesRun);
}

// ---- The free sources -------------------------------------------------------------------------

/**
 * Starts the lookup, unless it is running or has answered in full already. A lookup that
 * ended with failures is started again: its "nothing" says less than it might have.
 */
function startLookup(work: TrackWork, env: PipelineEnv): void {
  if (work.lookup === 'running') return;
  if (work.lookup === 'done' && work.findings.failures.length === 0) return;
  work.lookup = 'running';
  work.findings = { ...work.findings, complete: false, quickAnswered: false, failures: [] };

  const update = (value: unknown): void => {
    if (work.signal.aborted) return;
    const before = findingsSignature(work.findings);
    const { complete: wasComplete, quickAnswered: wasQuick } = work.findings;
    work.findings = mergeFindings(work.findings, value);
    if (
      findingsSignature(work.findings) === before &&
      work.findings.complete === wasComplete &&
      work.findings.quickAnswered === wasQuick
    ) {
      return;
    }
    env.trace('free-findings', work.track.uri, {
      candidates: work.findings.candidates.length,
      channels: work.findings.channels.length,
      quickAnswered: work.findings.quickAnswered,
      complete: work.findings.complete,
      failures: work.findings.failures.length,
    });
    for (const wake of [...work.wakers]) wake();
    work.onFindings();
  };
  const done = (): void => {
    work.lookup = 'done';
    update({ complete: true });
  };

  let lookup: Promise<FreeFindings>;
  try {
    lookup = env.free.lookup(work.track, { signal: work.signal, onFindings: update });
  } catch {
    done();
    return;
  }
  Promise.resolve(lookup)
    .then((final) => {
      update(final);
      done();
    }, done)
    // Nothing here should throw; if the trace did, the lookup is over all the same.
    .catch(() => undefined);
}

/** Waits at most `ms` for the free sources: for their quick answers, or for all of them. */
function waitForFindings(
  work: TrackWork,
  env: PipelineEnv,
  ms: number,
  until: ResolveOptions['headStartUntil'],
): Promise<WaitEnd> {
  return waitFor(env.timers, ms, work.signal, {
    ready: () => work.findings.complete || (until === 'quick' && work.findings.quickAnswered),
    subscribe: (wake) => {
      work.wakers.add(wake);
      return () => work.wakers.delete(wake);
    },
  });
}

/**
 * Why the head start ended, for the trace: `complete`, the lookup was over; `quick`, its quick
 * answers were in and only slow ones were still being asked; `cap`, time was up first.
 */
function headStartEnd(end: WaitEnd, findings: FreeFindings): 'complete' | 'quick' | 'cap' {
  if (end !== 'ready') return 'cap';
  return findings.complete ? 'complete' : 'quick';
}

/**
 * When the free sources are all there is: what they have linked so far is shown if it is good
 * enough, otherwise they get the time they need. Nothing at the end is a `reason` verdict, or a
 * failure if the sources could not answer (so it is not believed for long).
 */
async function freeSourcesOnly(
  work: TrackWork,
  env: PipelineEnv,
  reason: 'quota' | 'no-api-key',
): Promise<Verdict> {
  const early = chooseAndSave(work, env);
  if (early !== null) return early;
  if (!work.findings.complete) {
    env.stage('free-sources');
    await waitForFindings(work, env, FREE_MAX_WAIT_MS, 'complete');
    throwIfAborted(work.signal);
    if (env.gate.usable()) {
      const failure = await verify(work, env, freeIds(work));
      if (failure?.kind === 'aborted') throw new Aborted();
    }
    const late = chooseAndSave(work, env);
    if (late !== null) return late;
  }
  env.trace('free-only', work.track.uri, {
    reason,
    complete: work.findings.complete,
    failures: work.findings.failures.length,
  });
  const failed = work.findings.failures[0];
  if (reason === 'no-api-key' && failed !== undefined) {
    const verdict = failureVerdict(failed.failure, 'free');
    return recordNone(work, env, verdict.reason, verdict.detail, verdict.retryAfterMs);
  }
  return recordNone(work, env, reason, null, null);
}

// ---- YouTube --------------------------------------------------------------------------------

/**
 * Fetches facts for the ids in `ids` that have none: from the store when it has recent ones,
 * otherwise with one `videos.list` call. Returns the failure that stopped it, if one did.
 */
async function verify(
  work: TrackWork,
  env: PipelineEnv,
  ids: readonly string[],
): Promise<GateFailure | null> {
  const wanted = [...new Set(ids)].filter((id) => !work.facts.has(id) && !work.gone.has(id));
  if (wanted.length === 0) return null;
  const freshAfter = env.now() - FACTS_REFRESH_AGE_MS;
  for (const [id, facts] of env.store.getVideoFacts(wanted)) {
    if (facts.fetchedAt > freshAfter) work.facts.set(id, facts);
  }
  const ask = wanted.filter((id) => !work.facts.has(id)).slice(0, MAX_VIDEO_IDS_PER_REQUEST);
  if (ask.length === 0) return null;

  env.stage('details');
  const result = await env.gate.videos({
    videoIds: ask,
    signal: work.signal,
    trackUri: work.track.uri,
  });
  throwIfAborted(work.signal);
  if (!result.ok) return result.failure;
  for (const facts of result.value.facts) work.facts.set(facts.videoId, facts);
  for (const id of result.value.missing) work.gone.add(id);
  env.trace('details', work.track.uri, {
    asked: ask.length,
    facts: result.value.facts.length,
    missing: result.value.missing.length,
  });
  return null;
}

/** What a failure on the way to YouTube leads to. */
async function afterFailure(
  work: TrackWork,
  env: PipelineEnv,
  failure: GateFailure,
): Promise<Verdict> {
  switch (failure.kind) {
    case 'aborted':
      throw new Aborted();
    case 'quota':
      return freeSourcesOnly(work, env, 'quota');
    case 'no-key':
    case 'key-rejected':
      // A refused key is no key: the snapshot's `apiKey` says which it is.
      return freeSourcesOnly(work, env, 'no-api-key');
    default:
      return finish(work, env, failureVerdict(failure, 'youtube'));
  }
}

// ---- Ranking and saving -----------------------------------------------------------------------

interface Ranked {
  /** The candidates as ranked, facts attached. */
  candidates: Candidate[];
  ranking: ScoredCandidate[];
}

function freeIds(work: TrackWork): string[] {
  return work.findings.candidates.map((c) => c.videoId);
}

function idsOf(candidates: readonly Candidate[]): string[] {
  return candidates.map((c) => c.videoId);
}

/** Every candidate known, minus the ones YouTube says are gone, with the facts known for them. */
function pool(work: TrackWork): Candidate[] {
  const free: Candidate[] = work.findings.candidates.map((c) => ({
    videoId: c.videoId,
    sources: [c.source],
    searchRank: null,
    facts: null,
  }));
  return [...work.seeded, ...free, ...work.hits]
    .filter((c) => !work.gone.has(c.videoId))
    .map((c) => ({ ...c, facts: work.facts.get(c.videoId) ?? null }));
}

/** The artist's official channels known to this play: from the store, and from the free sources. */
function officialChannels(work: TrackWork): OfficialChannel[] {
  const channels = new Map<string, OfficialChannel>();
  for (const channel of [...work.seededChannels, ...work.findings.channels]) {
    channels.set(`${channel.channelId} ${channel.source}`, channel);
  }
  return [...channels.values()];
}

function rank(work: TrackWork): Ranked {
  const candidates = pool(work);
  const context = { officialChannels: officialChannels(work) };
  return { candidates, ranking: rankCandidates(work.track, candidates, context) };
}

/** The core's pick, with the user's rejections and the player's failures left out. */
function choose(
  work: TrackWork,
  env: PipelineEnv,
  ranked: Ranked,
): { choice: Choice; excluded: Set<string> } {
  const stored = env.store.getTrack(work.track.uri);
  const excluded = new Set(stored?.rejections.map((rejection) => rejection.videoId) ?? []);
  const ids = idsOf(ranked.candidates);
  if (ids.length > 0) for (const id of env.store.getUnplayable(ids).keys()) excluded.add(id);
  return { choice: chooseVideo(ranked.ranking, { excluded, pinned: null }), excluded };
}

function chooseAndSave(work: TrackWork, env: PipelineEnv): Verdict | null {
  const ranked = rank(work);
  const { choice, excluded } = choose(work, env, ranked);
  return choice.status === 'chosen' ? save(work, env, ranked, excluded) : null;
}

/** The end of the line: the pick if there is one, otherwise why there is none. */
function finish(work: TrackWork, env: PipelineEnv, failure: FailureVerdict | null): Verdict {
  const ranked = rank(work);
  const { choice, excluded } = choose(work, env, ranked);
  if (choice.status === 'chosen') return save(work, env, ranked, excluded);
  // A failure says more than "nothing found": what was not asked may still be there.
  if (failure !== null) {
    return recordNone(work, env, failure.reason, failure.detail, failure.retryAfterMs);
  }
  return recordNone(work, env, choice.reason, null, null);
}

/**
 * Saves the best few that the user has not turned down and the player can play, with their
 * facts, in one transaction. The track leaves the queue: it no longer waits for a search.
 */
function save(work: TrackWork, env: PipelineEnv, ranked: Ranked, excluded: Set<string>): Verdict {
  const kept = candidatesToKeep(ranked.ranking.filter((c) => !excluded.has(c.videoId)));
  const stored = storedCandidates(kept, ranked.candidates);
  const facts = kept.flatMap((c) => {
    const known = work.facts.get(c.videoId);
    return known === undefined ? [] : [known];
  });
  const at = env.now();
  env.store.transaction(() => {
    env.store.upsertVideoFacts(facts);
    env.store.saveResolution({
      track: work.track,
      candidates: stored,
      chosenVideoId: kept[0]?.videoId ?? null,
      at,
      how: 'found',
      officialChannels: officialChannels(work),
      queriesRun: work.queriesRun,
    });
    env.store.removePending(work.track.uri);
  });
  work.rankedWith = findingsSignature(work.findings);
  env.trace('saved', work.track.uri, {
    candidates: ranked.ranking.length,
    acceptable: kept.length,
    facts: facts.length,
    score: kept[0]?.score ?? null,
  });
  return { kind: 'chosen' };
}

function recordNone(
  work: TrackWork,
  env: PipelineEnv,
  reason: NoMatchReason,
  detail: string | null,
  retryAfterMs: number | null,
): Verdict {
  const at = env.now();
  env.store.transaction(() => {
    if (!isTransient(reason)) {
      // A verdict that stands: what was asked is recorded with it (the channels, and the
      // queries sent, so a later look further does not send one again). The candidates it
      // replaces could not be shown, or the track would not have been resolved.
      env.store.saveResolution({
        track: work.track,
        candidates: [],
        chosenVideoId: null,
        at,
        how: 'found',
        officialChannels: officialChannels(work),
        queriesRun: work.queriesRun,
      });
    }
    env.store.recordNoMatch(work.track, { reason, detail, at });
    if (reason === 'quota') {
      env.trace('queued', work.track.uri, { result: env.store.enqueue(work.track, at) });
    } else if (reason === 'nothing-found' || reason === 'none-left') {
      // The sources were asked and had nothing: the track no longer waits for a search.
      env.store.removePending(work.track.uri);
    }
  });
  work.rankedWith = findingsSignature(work.findings);
  env.trace('no-match', work.track.uri, { reason });
  return { kind: 'none', reason, detail, retryAfterMs };
}

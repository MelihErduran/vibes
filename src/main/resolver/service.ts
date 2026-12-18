/**
 * The resolver service: told which track is playing, it decides which video goes with it, keeps
 * the `MatchSnapshot` the UI is sent (src/shared/match.ts), and carries out the user's say in it
 * (controller.ts). docs/BRIEF.md, "Resolver: finding the right video", is the plan; this is the
 * part that decides when each step happens.
 *
 * A new track goes through, in order:
 *
 * 1. its pinned video, shown at once if it can play;
 * 2. its stored candidates, if any are still valid: the pick is shown with `cached: true`,
 *    synchronously, with no network and no waiting (the brief's target is a cached video on
 *    screen within about 1.5 s of a track change);
 * 3. a stored "no video" verdict that is still believed (decisions.ts, `isNoMatchFresh`);
 * 4. otherwise a resolution (pipeline.ts), after a short wait so that skipping through tracks
 *    costs nothing. The stage is pushed as it changes.
 *
 * Steps 1 and 2 are one function of the store (candidates.ts, `pickFromStored`). Everything the
 * user does afterwards (a pin, "wrong video", a retry) and everything that arrives late (the
 * free sources' slow answers, a player failure, a refresh) ends the same way: the store is
 * written, and the video to show is worked out from it again. Whichever video that is, it is
 * shown with its sync offset (offsets.ts); changing the offset changes nothing else.
 *
 * Work for a track runs one job at a time, in order. When the track changes, everything in
 * flight for the old one is aborted and its timers cleared, with one exception: the free lookup
 * of a track that already has a verdict finishes in the background (a few at most), so the
 * artist's channel still arrives and is scored into what is stored (D-032). Nothing in here
 * throws into the caller: a store that throws or a source that misbehaves ends in a `failed`
 * verdict, or is skipped. No track name, artist, URI, title, video id or key reaches a trace
 * event.
 *
 * Housekeeping (the 30-day refresh, the queue for tomorrow, the midnight reset) is started here
 * and done in maintenance.ts and queue.ts.
 */
import {
  isTrackUri,
  type ApiKeyCheck,
  type Match,
  type MatchSnapshot,
  type PinResult,
  type QuotaStatus,
  type ResolveStage,
} from '@shared/match';
import { isVideoId, isVideoUnplayable } from '@shared/player-protocol';
import type { VideoOffset } from '@shared/sync';
import type { StoredTrack } from '../store/store';
import { pickFromStored, videoIdsOf, type StoredPick } from './candidates';
import type { ResolverService, ResolverServiceOptions, VideoCheck } from './controller';
import {
  nextPacificMidnight,
  pacificDay,
  quotaStatus,
  searchQueries,
  videoIdFromUrl,
} from './core';
import {
  FAILURE_DETAILS,
  FREE_HEAD_START_MS,
  isNoMatchFresh,
  isTransient,
  queueMayProceed,
  retryDelay,
  START_WAIT_MS,
} from './decisions';
import { createKeyHolder } from './key-holder';
import { MAINTENANCE_INTERVAL_MS, MAINTENANCE_START_DELAY_MS, runMaintenance } from './maintenance';
import {
  applyOffsetAction,
  firstGuess,
  isOffsetAction,
  offsetInForce,
  offsetTraceDetail,
  type MatchedMatch,
  type OffsetAction,
} from './offsets';
import {
  createTrackWork,
  hasNews,
  rescore,
  resolveTrack,
  seedFromStore,
  type PipelineEnv,
  type ResolveOptions,
  type TrackWork,
  type Verdict,
} from './pipeline';
import {
  QUEUE_AFTER_MIDNIGHT_MS,
  QUEUE_PACE_MS,
  QUEUE_RESOLVE_OPTIONS,
  QUEUE_START_DELAY_MS,
  nextDue,
  queueOutcome,
} from './queue';
import { pinInStore, TAKEN_ON_TRUST, videoCheck } from './pinning';
import { Aborted, createTimerSet, waitFor, type TimerSet } from './timing';
import type { TrackQuery, VideoFacts } from './types';
import { createYouTubeGate, PROBE_VIDEO_ID, type TraceFn } from './youtube-gate';

/**
 * The day watcher wakes at least this often, as well as just after each midnight Pacific. A
 * timer set for midnight can come late: while the Mac sleeps, timers stand still. Waking every
 * quarter of an hour puts the new day's quota on screen soon after waking, whatever the timers did.
 */
export const DAY_CHECK_MAX_MS = 15 * 60_000;

/**
 * Free lookups kept running after their track changed, so that the artist's channel still
 * arrives, is cached by the free sources and is scored into the stored ranking (D-032). Three:
 * enough for a few tracks played for a moment and skipped, while the lookups for the track
 * playing never queue behind more than a few others at MusicBrainz's one request a second (a new
 * artist takes half a minute). Past three, the oldest is called off: it has had the longest.
 */
export const BACKGROUND_LOOKUPS_MAX = 3;

/** The day watcher runs this long after midnight, so the Pacific date has surely turned. */
const DAY_CHANGE_GRACE_MS = 1_000;

/** A track that is playing is resolved like this; a look further starts at a later query. */
const FOREGROUND: ResolveOptions = {
  headStartMs: FREE_HEAD_START_MS,
  headStartUntil: 'quick',
  allowShortcut: true,
  firstQuery: 0,
};

const TRACK_CHANGED: PinResult = { ok: false, reason: 'track-changed' };
const PIN_FAILED: PinResult = { ok: false, reason: 'failed' };

/** Everything the service keeps about the track that is playing, for this play of it. */
interface Current {
  readonly track: TrackQuery;
  /** Aborted when the track changes or the service stops. */
  readonly abort: AbortController;
  readonly timers: TimerSet;
  /** What this play has learnt (pipeline.ts). Replaced when the user asks to look afresh. */
  work: TrackWork;
  workAbort: AbortController;
  /** Jobs for this track run one after another, in the order they were asked for. */
  queue: Promise<void>;
  /** A resolution is waiting to start or running. */
  resolving: boolean;
  /** The last stage it reported. */
  stage: ResolveStage;
  /** This play's answer came from the store without asking anyone. */
  cached: boolean;
  /** The user has had a say in this track during this play. */
  userActed: boolean;
  /** Automatic retries made so far after failures. */
  retries: number;
  cancelRetry: () => void;
}

/** A settled track's free lookup, still running after the track changed. */
interface Background {
  readonly track: TrackQuery;
  readonly work: TrackWork;
  readonly abort: AbortController;
  /** Stops listening for `stop()`, once the lookup is over or handed back. */
  readonly release: () => void;
}

/** The background work through the queue for tomorrow, while it runs. */
interface QueueItem {
  readonly abort: AbortController;
  stage: ResolveStage | null;
}

export function createResolverService(options: ResolverServiceOptions): ResolverService {
  const { store, free, now } = options;
  let stopped = false;
  /** `stopped`, read afresh: after an await it may have changed. */
  const isStopped = (): boolean => stopped;
  /** Aborted by `stop()`: the background work listens to it. */
  const life = new AbortController();
  const timers = createTimerSet(options.timers);
  const keys = createKeyHolder(options.apiKeys, options.fallbackApiKey);

  const trace: TraceFn = (step, trackUri, detail) => {
    if (stopped || options.trace === undefined) return;
    options.trace(detail === undefined ? { step, trackUri } : { step, trackUri, detail });
  };

  const gate = createYouTubeGate({
    store,
    keys,
    youtube: options.youtube,
    regionCode: options.regionCode,
    now,
    trace,
    onQuotaChange: () => {
      refreshQuota();
    },
    onKeyChange: () => {
      publish();
    },
  });

  let quota: QuotaStatus | null = readQuota(null);
  let queued = readQueued(0);
  let snapshot: MatchSnapshot = {
    match: { status: 'none' },
    quota,
    apiKey: keys.status(),
    apiKeyRefusal: keys.refusal(),
    queued,
  };
  let current: Current | null = null;
  let day = pacificDay(now());
  let maintaining = false;
  let backgroundStarted = false;
  let draining = false;
  let queueItem: QueueItem | null = null;
  /** Lookups running for tracks no longer playing, oldest first. */
  const lookingOn = new Map<string, Background>();

  // ---- The snapshot -------------------------------------------------------------------------

  function readQuota(fallback: QuotaStatus | null): QuotaStatus | null {
    try {
      const at = now();
      const today = pacificDay(at);
      const use = store.getQuota(today);
      return quotaStatus({ day: today, searchesUsed: use.searches, unitsUsed: use.units }, at);
    } catch {
      return fallback;
    }
  }

  function readQueued(fallback: number): number {
    try {
      return store.countPending();
    } catch {
      return fallback;
    }
  }

  /** Sends a new snapshot, if anything in it changed. */
  function publish(match: Match = snapshot.match): void {
    if (stopped) return;
    const next: MatchSnapshot = {
      match,
      quota,
      apiKey: keys.status(),
      apiKeyRefusal: keys.refusal(),
      queued,
    };
    if (sameJson(next, snapshot)) return;
    snapshot = next;
    options.onSnapshot(snapshot);
  }

  /**
   * Asks YouTube about one public video with the key in use, a refused one included: one unit of
   * the day's 10,000, never a search (D-069). What YouTube says is kept by the gate. A song left
   * without a video for want of a key is looked up again unless the key was refused.
   */
  async function checkKey(): Promise<ApiKeyCheck> {
    if (stopped || keys.status() === 'missing') return 'not-checked';
    keys.forgetRefusal();
    const answer = await gate.videos({
      videoIds: [PROBE_VIDEO_ID],
      trackUri: null,
      signal: life.signal,
    });
    const check: ApiKeyCheck = answer.ok
      ? 'works'
      : answer.failure.kind === 'key-rejected'
        ? 'refused'
        : answer.failure.kind === 'offline'
          ? 'offline'
          : 'not-checked';
    trace('api-key-check', null, { check });
    publish();
    const cur = current;
    const { match } = snapshot;
    if (
      check !== 'refused' &&
      !isStopped() &&
      cur !== null &&
      !cur.resolving &&
      match.status === 'no-match' &&
      match.reason === 'no-api-key' &&
      keys.available()
    ) {
      cur.retries = 0;
      startResolution(cur, false, 'fresh');
    }
    return check;
  }

  function refreshQuota(): void {
    quota = readQuota(quota);
    publish();
  }

  function refreshQueued(): void {
    queued = readQueued(queued);
    publish();
  }

  // ---- The track that is playing --------------------------------------------------------------

  const isLive = (cur: Current): boolean => !stopped && current === cur;

  /** The current track, if it is the one an action names. */
  function currentFor(trackUri: string): Current | null {
    const cur = current;
    return cur !== null && !stopped && cur.track.uri === trackUri ? cur : null;
  }

  function isShowing(cur: Current, videoId: string): boolean {
    const { match } = snapshot;
    return (
      match.status === 'matched' &&
      match.trackUri === cur.track.uri &&
      match.video.videoId === videoId
    );
  }

  function shownVideo(cur: Current): string | null {
    const { match } = snapshot;
    return match.status === 'matched' && match.trackUri === cur.track.uri
      ? match.video.videoId
      : null;
  }

  function startTrack(track: TrackQuery): Current {
    const abort = new AbortController();
    const workAbort = new AbortController();
    const cur: Current = {
      track,
      abort,
      timers: createTimerSet(options.timers),
      work: createTrackWork(track, workAbort.signal),
      workAbort,
      queue: Promise.resolve(),
      resolving: false,
      stage: 'waiting',
      cached: false,
      userActed: false,
      retries: 0,
      cancelRetry: () => undefined,
    };
    watchFindings(cur);
    return cur;
  }

  function endTrack(): void {
    const cur = current;
    if (cur === null) return;
    current = null;
    cur.abort.abort();
    cur.timers.clearAll();
    handOff(cur);
  }

  /**
   * What becomes of the free lookup of a track that is no longer playing. One that has reached
   * a verdict goes on in the background (D-032: the channel lookup finishes and the track is
   * scored again when it arrives). One that has not is called off: nothing was saved for it,
   * and the next play resolves it anyway.
   */
  function handOff(cur: Current): void {
    const { work, workAbort } = cur;
    if (stopped || !work.settled || cur.resolving || workAbort.signal.aborted) {
      workAbort.abort();
      return;
    }
    const background = inTheBackground(cur.track, work, workAbort);
    if (!work.findings.complete) {
      keepLooking(background);
    } else if (hasNews(work)) {
      // It has finished, and what it said since the verdict was not scored yet.
      inBackground(() => finishInBackground(background));
    } else {
      background.release();
      workAbort.abort();
    }
  }

  function inTheBackground(track: TrackQuery, work: TrackWork, abort: AbortController): Background {
    const onStop = (): void => {
      abort.abort();
    };
    life.signal.addEventListener('abort', onStop, { once: true });
    return {
      track,
      work,
      abort,
      release: () => {
        life.signal.removeEventListener('abort', onStop);
      },
    };
  }

  function keepLooking(background: Background): void {
    const { track, work } = background;
    lookingOn.set(track.uri, background);
    work.onFindings = () => {
      if (!work.findings.complete || lookingOn.get(track.uri) !== background) return;
      lookingOn.delete(track.uri);
      inBackground(() => finishInBackground(background));
    };
    trace('background-lookup', track.uri, { running: lookingOn.size });
    for (const [uri, oldest] of lookingOn) {
      if (lookingOn.size <= BACKGROUND_LOOKUPS_MAX) break;
      lookingOn.delete(uri);
      oldest.release();
      oldest.abort.abort();
      trace('background-dropped', uri, { running: lookingOn.size });
    }
  }

  /**
   * Scores a track no longer playing with what its lookup said, and saves it if there is news,
   * without a snapshot or a stage. If the track is playing again by now, what it shows is
   * worked out again, as for any late answer.
   */
  async function finishInBackground(background: Background): Promise<void> {
    const { track, work } = background;
    try {
      const env: PipelineEnv = { store, gate, free, now, timers, trace, stage: () => undefined };
      const verdict = await rescore(work, env);
      trace('background-rescored', track.uri, { saved: verdict !== null });
      const cur = current;
      if (verdict !== null && cur !== null && cur.track.uri === track.uri && !cur.resolving) {
        showVerdict(cur, verdict);
      }
    } catch (error) {
      if (!(error instanceof Aborted)) {
        trace('error', track.uri, { during: 'background', name: errorName(error) });
      }
    } finally {
      background.release();
    }
  }

  /** The track is playing again while its lookup runs: the lookup is this play's once more. */
  function takeBack(cur: Current): boolean {
    const background = lookingOn.get(cur.track.uri);
    if (background === undefined) return false;
    lookingOn.delete(cur.track.uri);
    background.release();
    cur.workAbort.abort();
    cur.work = background.work;
    cur.workAbort = background.abort;
    watchFindings(cur);
    trace('background-taken-back', cur.track.uri, { running: lookingOn.size });
    return true;
  }

  /** A fresh start for what this play knows: the old work is called off. */
  function freshWork(cur: Current): void {
    cur.workAbort.abort();
    cur.workAbort = new AbortController();
    cur.work = createTrackWork(cur.track, cur.workAbort.signal);
    watchFindings(cur);
  }

  function watchFindings(cur: Current): void {
    const work = cur.work;
    work.onFindings = () => {
      if (isLive(cur) && cur.work === work && work.settled) {
        runJob(cur, () => rescoreJob(cur, work));
      }
    };
  }

  /** Runs `job` after every job asked for before it. Its failures end here. */
  function runJob(cur: Current, job: () => Promise<void>): void {
    cur.queue = cur.queue
      .then(async () => {
        if (!isLive(cur)) return;
        try {
          await job();
        } catch (error) {
          if (error instanceof Aborted || !isLive(cur)) return;
          trace('error', cur.track.uri, { name: errorName(error) });
          cur.resolving = false;
          showNoMatch(cur, 'failed', FAILURE_DETAILS.internal);
          scheduleRetry(cur, null);
        }
      })
      // Whatever the handler above throws (the owner's `onSnapshot`, say) must not stop the
      // jobs after it: a rejected chain would skip them all.
      .catch(() => undefined);
  }

  /** Starts background work whose own failures must not become unhandled rejections. */
  function inBackground(task: () => Promise<void>): void {
    task().catch(() => undefined);
  }

  function envFor(cur: Current, showStages: boolean): PipelineEnv {
    return {
      store,
      gate,
      free,
      now,
      timers: cur.timers,
      trace,
      stage: showStages
        ? (stage) => {
            onStage(cur, stage);
          }
        : () => undefined,
    };
  }

  function showPick(cur: Current, pick: Extract<StoredPick, { status: 'chosen' }>): void {
    let offset: VideoOffset;
    try {
      offset = offsetInForce(store, cur.track, pick.video);
    } catch (error) {
      // The video can still be shown, with the first guess.
      trace('store-failed', cur.track.uri, { during: 'read', name: errorName(error) });
      offset = firstGuess(cur.track, pick.video);
    }
    publish({
      status: 'matched',
      trackUri: cur.track.uri,
      video: pick.video,
      index: pick.index,
      count: pick.count,
      pinned: pick.pinned,
      cached: cur.cached,
      offset,
    });
  }

  function showNoMatch(
    cur: Current,
    reason: Extract<Match, { status: 'no-match' }>['reason'],
    detail: string | null,
  ): void {
    publish({ status: 'no-match', trackUri: cur.track.uri, reason, detail });
  }

  function showStage(cur: Current, stage: ResolveStage): void {
    cur.stage = stage;
    publish({ status: 'resolving', trackUri: cur.track.uri, stage });
  }

  /** A stage reported by the pipeline. Not shown over a video that is showing (a pin, say). */
  function onStage(cur: Current, stage: ResolveStage): void {
    cur.stage = stage;
    if (!isLive(cur) || snapshot.match.status === 'matched') return;
    showStage(cur, stage);
  }

  /** The store's pick for a stored track. Reads the store: may throw. */
  function pickOf(stored: StoredTrack, keep: string | null): StoredPick {
    const ids = videoIdsOf(stored);
    const facts = ids.length === 0 ? new Map<string, VideoFacts>() : store.getVideoFacts(ids);
    const unplayable = new Set(ids.length === 0 ? [] : store.getUnplayable(ids).keys());
    return pickFromStored({
      stored,
      facts,
      unplayable,
      now: now(),
      keyAvailable: keys.available(),
      keep,
    });
  }

  /** Steps 1 to 4 for the current track. */
  function begin(cur: Current, wait: boolean): void {
    const uri = cur.track.uri;
    let stored: StoredTrack | null;
    let pick: StoredPick | null = null;
    try {
      stored = store.getTrack(uri);
      if (stored !== null) pick = pickOf(stored, null);
    } catch (error) {
      trace('store-failed', uri, { during: 'read', name: errorName(error) });
      showNoMatch(cur, 'failed', FAILURE_DETAILS.store);
      scheduleRetry(cur, null);
      return;
    }
    if (pick?.status === 'chosen') {
      cur.cached = true;
      trace('cache-hit', uri, { pinned: pick.pinned, index: pick.index, count: pick.count });
      showPick(cur, pick);
      return;
    }
    const noMatch = stored?.noMatch ?? null;
    if (noMatch !== null && isNoMatchFresh(noMatch, now(), keys.available())) {
      trace('remembered', uri, { reason: noMatch.reason, ageMs: now() - noMatch.at });
      showNoMatch(cur, noMatch.reason, noMatch.detail);
      if (isTransient(noMatch.reason)) scheduleRetry(cur, null);
      return;
    }
    startResolution(cur, wait, 'fresh');
  }

  /**
   * Starts resolving the current track. `fresh` forgets what this play knew; `resume` keeps it,
   * so a retry after a failure picks up where it stopped.
   */
  function startResolution(cur: Current, wait: boolean, mode: 'fresh' | 'resume'): void {
    if (cur.resolving) return;
    cur.cancelRetry();
    cur.resolving = true;
    yieldQueue();
    if (mode === 'fresh') freshWork(cur);
    const work = cur.work;
    const run = (): void => {
      runJob(cur, () => resolveJob(cur, work, FOREGROUND));
    };
    if (wait) {
      showStage(cur, 'waiting');
      trace('wait', cur.track.uri, { ms: START_WAIT_MS });
      cur.timers.after(START_WAIT_MS, run);
    } else {
      showStage(cur, 'free-sources');
      run();
    }
  }

  async function resolveJob(cur: Current, work: TrackWork, how: ResolveOptions): Promise<void> {
    try {
      if (cur.work !== work) return;
      cur.cached = false;
      const verdict = await resolveTrack(work, envFor(cur, true), how);
      work.settled = true;
      cur.resolving = false;
      refreshQueued();
      showVerdict(cur, verdict);
      // Findings that came in while the verdict was being saved are scored now.
      if (hasNews(work)) runJob(cur, () => rescoreJob(cur, work));
    } finally {
      if (cur.work === work) cur.resolving = false;
    }
  }

  /** The free sources said more after the verdict (D-032): score again with it. */
  async function rescoreJob(cur: Current, work: TrackWork): Promise<void> {
    if (cur.work !== work || cur.resolving) return;
    const verdict = await rescore(work, envFor(cur, false));
    if (verdict === null || !isLive(cur)) return;
    refreshQueued();
    showVerdict(cur, verdict);
  }

  /**
   * Shows what the store says now, after `verdict`. Once the user has had a say in this track,
   * the video they are looking at stays as long as it may still be shown.
   */
  function showVerdict(cur: Current, verdict: Verdict): void {
    let pick: StoredPick;
    try {
      const stored = store.getTrack(cur.track.uri);
      pick =
        stored === null
          ? { status: 'none', reason: 'nothing-found' }
          : pickOf(stored, cur.userActed ? shownVideo(cur) : null);
    } catch (error) {
      trace('store-failed', cur.track.uri, { during: 'read', name: errorName(error) });
      showNoMatch(cur, 'failed', FAILURE_DETAILS.store);
      return;
    }
    if (pick.status === 'chosen') {
      cur.retries = 0;
      showPick(cur, pick);
      trace('matched', cur.track.uri, {
        index: pick.index,
        count: pick.count,
        pinned: pick.pinned,
        kind: pick.video.kind,
        score: pick.video.score,
      });
      return;
    }
    if (verdict.kind === 'none') {
      showNoMatch(cur, verdict.reason, verdict.detail);
      if (isTransient(verdict.reason)) scheduleRetry(cur, verdict.retryAfterMs);
      return;
    }
    // A pick was saved that cannot be shown: the user turned it down in the meantime.
    showNoMatch(cur, pick.reason, null);
  }

  function scheduleRetry(cur: Current, retryAfterMs: number | null): void {
    cur.cancelRetry();
    const delay = retryDelay(cur.retries, retryAfterMs);
    if (delay === null) {
      trace('retry-exhausted', cur.track.uri, { tries: cur.retries });
      return;
    }
    cur.retries += 1;
    trace('retry-scheduled', cur.track.uri, { attempt: cur.retries, inMs: delay });
    cur.cancelRetry = cur.timers.after(delay, () => {
      cur.cancelRetry = () => undefined;
      if (!isLive(cur) || snapshot.match.status !== 'no-match') return;
      trace('retry', cur.track.uri, { attempt: cur.retries, by: 'timer' });
      startResolution(cur, false, 'resume');
    });
  }

  /**
   * Something the current track could show was taken away ("wrong video", a player failure):
   * show the next candidate; with none left, look further if a search is worth it and allowed.
   */
  function stepOn(cur: Current): void {
    const uri = cur.track.uri;
    let stored: StoredTrack | null;
    let pick: StoredPick | null = null;
    try {
      stored = store.getTrack(uri);
      if (stored !== null) pick = pickOf(stored, null);
    } catch (error) {
      trace('store-failed', uri, { during: 'read', name: errorName(error) });
      showNoMatch(cur, 'failed', FAILURE_DETAILS.store);
      return;
    }
    if (pick?.status === 'chosen') {
      trace('stepped', uri, { index: pick.index, count: pick.count });
      showPick(cur, pick);
      return;
    }
    if (cur.resolving) {
      // The resolution under way reads the rejections and failures when it saves; until then
      // the video turned down is not shown.
      showStage(cur, cur.stage);
      return;
    }
    // A search that was skipped (a free link looked right), or the second query, may still find
    // something. The store says how many queries were sent for the candidates it has.
    const nextQuery = Math.max(cur.work.queriesRun, stored?.queriesRun ?? 0);
    const worthIt =
      nextQuery < searchQueries(cur.track).length && gate.usable() && gate.searchesLeft() > 0;
    if (worthIt) {
      lookFurther(cur, stored, nextQuery);
      return;
    }
    trace('none-left', uri, { nextQuery: nextQuery + 1 });
    try {
      store.recordNoMatch(cur.track, { reason: 'none-left', detail: null, at: now() });
    } catch (error) {
      trace('store-failed', uri, { during: 'write', name: errorName(error) });
    }
    showNoMatch(cur, 'none-left', null);
  }

  function lookFurther(cur: Current, stored: StoredTrack | null, firstQuery: number): void {
    cur.cancelRetry();
    cur.resolving = true;
    yieldQueue();
    const work = cur.work;
    if (stored !== null) {
      try {
        const ids = videoIdsOf(stored);
        const facts = ids.length === 0 ? new Map<string, VideoFacts>() : store.getVideoFacts(ids);
        seedFromStore(work, stored, facts, now(), keys.available());
      } catch (error) {
        trace('store-failed', cur.track.uri, { during: 'read', name: errorName(error) });
      }
    }
    trace('look-further', cur.track.uri, { query: firstQuery + 1 });
    showStage(cur, 'search');
    runJob(cur, () => resolveJob(cur, work, { ...FOREGROUND, allowShortcut: false, firstQuery }));
  }

  /** After a pin or an unpin: the store's pick, or the regular steps if it has none. */
  function showCurrent(cur: Current): void {
    let pick: StoredPick | null = null;
    try {
      const stored = store.getTrack(cur.track.uri);
      if (stored !== null) pick = pickOf(stored, null);
    } catch (error) {
      trace('store-failed', cur.track.uri, { during: 'read', name: errorName(error) });
    }
    if (pick?.status === 'chosen') {
      showPick(cur, pick);
    } else if (cur.resolving) {
      showStage(cur, cur.stage);
    } else {
      begin(cur, false);
    }
  }

  /** The current match no longer fits the store (a refresh forgot a video): show it again. */
  function reshow(cur: Current): void {
    if (cur.resolving || snapshot.match.status !== 'matched') return;
    let pick: StoredPick | null = null;
    try {
      const stored = store.getTrack(cur.track.uri);
      if (stored !== null) pick = pickOf(stored, shownVideo(cur));
    } catch (error) {
      trace('store-failed', cur.track.uri, { during: 'read', name: errorName(error) });
      return;
    }
    if (pick?.status === 'chosen') showPick(cur, pick);
    else stepOn(cur);
  }

  /**
   * After the library changed a video's standing or an offset: the video on screen stays while
   * it may still be shown, with the offset now in force. When it may not, the next candidate
   * shows, or the search goes on, as after "wrong video". A track that showed nothing shows a
   * video the change made available, and is otherwise left as it is.
   */
  function showKept(cur: Current): void {
    let pick: StoredPick | null = null;
    try {
      const stored = store.getTrack(cur.track.uri);
      if (stored !== null) pick = pickOf(stored, shownVideo(cur));
    } catch (error) {
      trace('store-failed', cur.track.uri, { during: 'read', name: errorName(error) });
      return;
    }
    if (pick?.status === 'chosen') showPick(cur, pick);
    else if (snapshot.match.status === 'matched') stepOn(cur);
  }

  // ---- Housekeeping -----------------------------------------------------------------------------

  function scheduleDayCheck(): void {
    const at = now();
    const untilMidnight = nextPacificMidnight(at) - at + DAY_CHANGE_GRACE_MS;
    timers.after(Math.min(untilMidnight, DAY_CHECK_MAX_MS), () => {
      dayCheck();
      scheduleDayCheck();
    });
  }

  function dayCheck(): void {
    refreshQuota();
    const today = pacificDay(now());
    if (today === day) return;
    day = today;
    trace('new-day', null);
    if (backgroundStarted) {
      timers.after(QUEUE_AFTER_MIDNIGHT_MS, () => {
        inBackground(workThroughQueue);
      });
    }
    // The track on screen waited for today's searches: it need not wait for the queue.
    const cur = current;
    const { match } = snapshot;
    if (cur !== null && match.status === 'no-match' && match.reason === 'quota') {
      cur.retries = 0;
      startResolution(cur, false, 'fresh');
    }
  }

  async function maintain(): Promise<void> {
    if (stopped || maintaining) return;
    maintaining = true;
    try {
      await runMaintenance({ store, gate, now, signal: life.signal, trace });
    } catch (error) {
      if (!(error instanceof Aborted)) {
        trace('error', null, { during: 'maintenance', name: errorName(error) });
      }
    } finally {
      maintaining = false;
    }
    if (isStopped()) return;
    refreshQuota();
    if (current !== null) reshow(current);
    timers.after(MAINTENANCE_INTERVAL_MS, () => {
      inBackground(maintain);
    });
  }

  /** A track that is playing goes first: a queued track still asking the free sources stops. */
  function yieldQueue(): void {
    const item = queueItem;
    if (item !== null && (item.stage === null || item.stage === 'free-sources')) {
      trace('queue-yield', null);
      item.abort.abort();
    }
  }

  async function workThroughQueue(): Promise<void> {
    if (stopped || draining) return;
    draining = true;
    try {
      for (;;) {
        if (isStopped()) return;
        if (!gate.usable()) {
          trace('queue', null, { stop: 'no-key' });
          return;
        }
        if (!queueMayProceed(gate.searchesLeft())) {
          trace('queue', null, { stop: 'reserve', searchesLeft: gate.searchesLeft() });
          return;
        }
        if (current?.resolving === true) {
          await waitFor(timers, QUEUE_PACE_MS, life.signal);
          continue;
        }
        const entry = nextDue(store, now(), current?.track.uri ?? null);
        if (entry === null) {
          trace('queue', null, { stop: 'done' });
          return;
        }
        const outcome = await resolveQueued(entry.track);
        refreshQueued();
        trace('queue-item', entry.track.uri, { outcome });
        if (outcome === 'stop' || outcome === 'offline') return;
        await waitFor(timers, QUEUE_PACE_MS, life.signal);
      }
    } catch (error) {
      trace('error', null, { during: 'queue', name: errorName(error) });
    } finally {
      draining = false;
      queueItem = null;
    }
  }

  async function resolveQueued(
    track: TrackQuery,
  ): Promise<ReturnType<typeof queueOutcome> | 'yielded'> {
    const item: QueueItem = { abort: new AbortController(), stage: null };
    const onStop = (): void => {
      item.abort.abort();
    };
    life.signal.addEventListener('abort', onStop, { once: true });
    queueItem = item;
    try {
      const stored = store.getTrack(track.uri);
      if (stored !== null && pickOf(stored, null).status === 'chosen') {
        // Resolved since it was queued (played again, say).
        store.removePending(track.uri);
        return 'done';
      }
      const work = createTrackWork(track, item.abort.signal);
      const env: PipelineEnv = {
        store,
        gate,
        free,
        now,
        timers,
        trace,
        stage: (stage) => {
          item.stage = stage;
        },
      };
      const outcome = queueOutcome(await resolveTrack(work, env, QUEUE_RESOLVE_OPTIONS));
      if (outcome === 'failed' || outcome === 'offline') store.notePendingAttempt(track.uri, now());
      return outcome;
    } catch (error) {
      if (error instanceof Aborted) return 'yielded';
      throw error;
    } finally {
      life.signal.removeEventListener('abort', onStop);
      queueItem = null;
    }
  }

  /**
   * One of the four offset actions, for the video the current track shows. It is not a say in
   * which video that is (`userActed` stays as it was), and it starts nothing.
   */
  function changeOffset(trackUri: string, videoId: string, action: OffsetAction): void {
    const cur = currentFor(trackUri);
    const { match } = snapshot;
    if (
      cur === null ||
      match.status !== 'matched' ||
      !isShowing(cur, videoId) ||
      !isOffsetAction(action)
    ) {
      trace('ignored', null, { action: `${action.kind}-offset` });
      return;
    }
    let next: MatchedMatch;
    try {
      next = applyOffsetAction(store, cur.track, match, action, now());
    } catch (error) {
      trace('store-failed', trackUri, { during: 'write', name: errorName(error) });
      return;
    }
    trace('offset', trackUri, offsetTraceDetail(action, next.offset));
    publish(next);
  }

  /**
   * What YouTube says about pinning `videoId` to `track`: one request when there is a key it
   * has not refused. When it cannot be asked, the video is taken on trust, as without a key.
   */
  async function check(
    track: TrackQuery,
    videoId: string,
    signal: AbortSignal,
  ): Promise<VideoCheck> {
    if (!gate.usable()) return TAKEN_ON_TRUST;
    const result = await gate.videos({ videoIds: [videoId], signal, trackUri: track.uri });
    return videoCheck(track, videoId, result.ok ? result.value : null);
  }

  /** Pins the video `input` names, checked with YouTube when there is a key. */
  async function pin(trackUri: string, input: string): Promise<PinResult> {
    const cur = currentFor(trackUri);
    if (cur === null) return TRACK_CHANGED;
    // Typed as a string, but it came from the UI: checked all the same.
    const text: unknown = input;
    const videoId = typeof text === 'string' ? videoIdFromUrl(text) : null;
    if (videoId === null) {
      trace('pin', trackUri, { result: 'not-a-video' });
      return { ok: false, reason: 'not-a-video' };
    }
    const checked = await check(cur.track, videoId, cur.abort.signal);
    if (!isLive(cur)) return TRACK_CHANGED;
    if (checked.status === 'not-found') {
      trace('pin', trackUri, { result: 'not-found' });
      return { ok: false, reason: 'not-found' };
    }
    if (checked.status === 'not-playable') {
      trace('pin', trackUri, { result: 'not-playable', rejected: checked.rejected });
      return { ok: false, reason: 'not-playable' };
    }
    try {
      pinInStore(store, cur.track, videoId, checked.facts, now());
    } catch (error) {
      trace('store-failed', trackUri, { during: 'write', name: errorName(error) });
      return PIN_FAILED;
    }
    cur.userActed = true;
    trace('pin', trackUri, { result: 'pinned', verified: checked.facts !== null });
    showCurrent(cur);
    return { ok: true };
  }

  /** The work with no song asking for it: not before the terms are accepted (D-068). */
  function startBackground(): void {
    if (backgroundStarted || stopped) return;
    backgroundStarted = true;
    timers.after(MAINTENANCE_START_DELAY_MS, () => {
      inBackground(maintain);
    });
    timers.after(QUEUE_START_DELAY_MS, () => {
      inBackground(workThroughQueue);
    });
  }

  scheduleDayCheck();
  if (options.waitToStart !== true) startBackground();

  // ---- The controller -------------------------------------------------------------------------

  return {
    current: () => snapshot,
    startBackground,

    setTrack(track) {
      if (stopped) return;
      const next = track !== null && isTrackUri(track.uri) ? track : null;
      if (next === null) {
        if (current !== null) trace('track', null, { none: true });
        endTrack();
        publish({ status: 'none' });
        return;
      }
      if (current?.track.uri === next.uri) return;
      endTrack();
      const cur = startTrack(next);
      current = cur;
      trace('track', next.uri, { kind: next.kind, durationSeconds: next.durationSeconds });
      const tookBack = takeBack(cur);
      begin(cur, true);
      // What the lookup said while the track was away, scored now (the cached pick is up).
      const { work } = cur;
      if (tookBack && cur.work === work && work.settled && hasNews(work)) {
        runJob(cur, () => rescoreJob(cur, work));
      }
    },

    wrongVideo(trackUri, videoId) {
      const cur = currentFor(trackUri);
      if (cur === null || !isVideoId(videoId)) {
        trace('ignored', null, { action: 'wrong-video' });
        return;
      }
      try {
        store.transaction(() => {
          store.rejectVideo(cur.track, videoId, now());
          if (store.getTrack(trackUri)?.pin?.videoId === videoId) store.unpinVideo(trackUri);
        });
      } catch (error) {
        trace('store-failed', trackUri, { during: 'write', name: errorName(error) });
        return;
      }
      cur.userActed = true;
      trace('wrong-video', trackUri, { showing: isShowing(cur, videoId) });
      stepOn(cur);
    },

    pinVideo(trackUri, input) {
      return pin(trackUri, input).catch((error: unknown) => {
        trace('error', null, { during: 'pin', name: errorName(error) });
        return PIN_FAILED;
      });
    },

    unpinVideo(trackUri) {
      const cur = currentFor(trackUri);
      if (cur === null) {
        trace('ignored', null, { action: 'unpin' });
        return;
      }
      try {
        store.unpinVideo(trackUri);
      } catch (error) {
        trace('store-failed', trackUri, { during: 'write', name: errorName(error) });
        return;
      }
      cur.userActed = true;
      trace('unpinned', trackUri);
      showCurrent(cur);
    },

    retry(trackUri) {
      const cur = currentFor(trackUri);
      const { match } = snapshot;
      if (cur === null || match.status !== 'no-match' || cur.resolving) {
        trace('ignored', null, { action: 'retry' });
        return;
      }
      cur.retries = 0;
      trace('retry', trackUri, { reason: match.reason, by: 'user' });
      // After a failure, pick up where it stopped; otherwise look afresh.
      startResolution(cur, false, isTransient(match.reason) ? 'resume' : 'fresh');
    },

    async setApiKey(key) {
      const result = keys.set(typeof key === 'string' ? key : '');
      trace(
        'api-key',
        null,
        result.ok ? { stored: true } : { stored: false, reason: result.reason },
      );
      publish();
      if (!result.ok) return result;
      return { ok: true, check: await checkKey() };
    },

    checkApiKey() {
      return checkKey();
    },

    clearApiKey() {
      keys.clear();
      trace('api-key', null, { cleared: true });
      publish();
    },

    playerFailed(videoId, code) {
      if (stopped || !isVideoId(videoId) || !Number.isSafeInteger(code)) return;
      const cur = current;
      if (!isVideoUnplayable(code)) {
        trace('player-error', cur?.track.uri ?? null, { code, counted: false });
        return;
      }
      try {
        store.markUnplayable(videoId, code, now());
      } catch (error) {
        trace('store-failed', null, { during: 'write', name: errorName(error) });
        return;
      }
      const showing = cur !== null && isShowing(cur, videoId);
      trace('player-failed', cur?.track.uri ?? null, { code, showing });
      if (cur !== null && showing) stepOn(cur);
    },

    nudgeOffset(trackUri, videoId, deltaSeconds) {
      changeOffset(trackUri, videoId, { kind: 'nudge', deltaSeconds });
    },

    setOffset(trackUri, videoId, seconds) {
      changeOffset(trackUri, videoId, { kind: 'set', seconds });
    },

    confirmOffset(trackUri, videoId) {
      changeOffset(trackUri, videoId, { kind: 'confirm' });
    },

    resetOffset(trackUri, videoId) {
      changeOffset(trackUri, videoId, { kind: 'reset' });
    },

    async checkVideo(track, videoId) {
      if (stopped || !isVideoId(videoId)) return TAKEN_ON_TRUST;
      try {
        return await check(track, videoId, life.signal);
      } catch (error) {
        trace('error', null, { during: 'check', name: errorName(error) });
        return TAKEN_ON_TRUST;
      }
    },

    storeChanged(trackUri, change) {
      const cur = currentFor(trackUri);
      if (cur === null) return;
      trace('store-changed', trackUri, { change });
      if (change !== 'offset') cur.userActed = true;
      if (change === 'pin') showCurrent(cur);
      else showKept(cur);
    },

    stop() {
      if (stopped) return;
      stopped = true;
      endTrack();
      // Background lookups and their rescoring listen to this.
      life.abort();
      lookingOn.clear();
      timers.clearAll();
    },
  };
}

/** An error's class name for the trace: never its message, which may quote data. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name.slice(0, 40) : typeof error;
}

/** Deep equality of JSON-like values (snapshots are plain data). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every(
    (key) =>
      Object.hasOwn(b, key) &&
      sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]),
  );
}

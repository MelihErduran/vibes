/**
 * Fakes and a harness for the resolver service's tests: a clock and timers moved by hand, a
 * YouTube and free sources that answer what a test scripts (late, failing, or not at all), a key
 * store in memory, and the real SQLite store on a memory database. Test support only; nothing in
 * the app imports it.
 *
 * Every track, artist, title and channel is invented (CLAUDE.md keeps listening data out of
 * tests). Video ids are made up, eleven characters of YouTube's alphabet.
 */
import { expect } from 'vitest';
import { parseMatchSnapshot, type CandidateSource, type MatchSnapshot } from '@shared/match';
import { isVideoId } from '@shared/player-protocol';
import type { ApiKeyStore, ApiKeyRead, SetApiKeyResult } from '../store/api-key';
import { MEMORY } from '../store/database';
import { openSqliteStore, type OpenedStore } from '../store/sqlite-store';
import type { Store } from '../store/store';
import type { ResolverService, ResolverTimers, ResolverTraceEvent } from './controller';
import { storedCandidates } from './candidates';
import { candidatesToKeep, pacificDay, rankCandidates } from './core';
import { channelIdOf, facts as factsOf } from './core/testing';
import { createResolverService } from './service';
import type {
  FreeCandidate,
  FreeFindings,
  FreeLookupOptions,
  FreeSources,
  SourceFailure,
  SourceResult,
  SearchHit,
  YouTubeSearchRequest,
  YouTubeSource,
  YouTubeVideosAnswer,
  YouTubeVideosRequest,
} from './sources/types';
import type { Candidate, OfficialChannel, TrackQuery, VideoFacts } from './types';

/** 18:00 UTC on 14 December 2026: ten in the morning, Pacific time. */
export const T0 = Date.UTC(2026, 11, 14, 18);
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** The API key the tests use. A test checks it never leaves the service. */
export const TEST_KEY = 'test-key-AIzaNotARealKey000';

/** Lets every promise that can settle settle. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

// ---- Time -------------------------------------------------------------------------------------

/** A clock and timers that move only when the test says. */
export class ManualClock {
  now = T0;
  private nextId = 1;
  private readonly pending = new Map<number, { at: number; run: () => void }>();

  readonly timers: ResolverTimers = {
    set: (run, delayMs) => {
      const id = this.nextId;
      this.nextId += 1;
      this.pending.set(id, { at: this.now + delayMs, run });
      return id;
    },
    clear: (handle) => {
      this.pending.delete(handle as number);
    },
  };

  /** Timers not yet run. */
  get pendingCount(): number {
    return this.pending.size;
  }

  /**
   * Moves the clock forward by `ms`, running each timer when its time comes (in order), and
   * letting promises settle after each one.
   */
  async advance(ms: number): Promise<void> {
    const target = this.now + ms;
    await settle();
    for (;;) {
      let next: [number, { at: number; run: () => void }] | null = null;
      for (const entry of this.pending) {
        if (entry[1].at <= target && (next === null || entry[1].at < next[1].at)) next = entry;
      }
      if (next === null) break;
      this.pending.delete(next[0]);
      this.now = Math.max(this.now, next[1].at);
      next[1].run();
      await settle();
    }
    this.now = target;
    await settle();
  }
}

// ---- Data -------------------------------------------------------------------------------------

/** An eleven-character video id; throws if the test wrote a bad one. */
export function vid(id: string): string {
  if (!isVideoId(id)) throw new Error('not a video id: ' + JSON.stringify(id));
  return id;
}

export function song(n: number, name: string, artist: string, durationSeconds: number): TrackQuery {
  return {
    uri: `spotify:track:${String(n).padStart(22, '0')}`,
    kind: 'track',
    name,
    artist,
    album: 'Invented Album',
    albumArtist: artist,
    durationSeconds,
  };
}

/** The track most tests play: an invented Turkish song. */
export const SOKAK = song(1, 'Sokak Lambası', 'Gölge', 214);
export const OTHER = song(2, 'Gece Yarısı', 'Gölge', 190);
export const THIRD = song(3, 'Ayna', 'Mavi Duman', 205);

/** The artist's own channel, as a free source would name it. */
export const GOLGE_CHANNEL: OfficialChannel = {
  channelId: channelIdOf('Gölge'),
  source: 'musicbrainz',
};

export const IDS = {
  official: vid('officialMV1'),
  label: vid('labelUpld01'),
  reupload: vid('reupload001'),
  lyricsFan: vid('lyricsFan01'),
  cover: vid('coverVid001'),
  otherSong: vid('otherSong01'),
  live: vid('liveVideo01'),
  gone: vid('goneVideo01'),
  pasted: vid('pastedVid01'),
  blocked: vid('blockedVid1'),
} as const;

/** What YouTube says about each video in these tests, for SOKAK unless said otherwise. */
export const CATALOG: Readonly<Record<string, VideoFacts>> = {
  // The official video on the artist's channel: clearly right.
  [IDS.official]: factsOf(IDS.official, 'Gölge - Sokak Lambası (Official Video)', 'Gölge', 261, {
    licensedContent: true,
  }),
  // The same video uploaded by a label whose name says nothing: acceptable, not clearly right.
  [IDS.label]: factsOf(IDS.label, 'Gölge - Sokak Lambası (Official Video)', 'Kuzey Plak', 262),
  // A fan's re-upload: the song, named, on nobody's channel.
  [IDS.reupload]: factsOf(IDS.reupload, 'Gölge - Sokak Lambası', 'Müzik Arşivi 2024', 214),
  // A lyrics channel: never acceptable.
  [IDS.lyricsFan]: factsOf(IDS.lyricsFan, 'Gölge - Sokak Lambası (Sözleri)', 'Rap Sözleri TR', 216),
  [IDS.cover]: factsOf(IDS.cover, 'Sokak Lambası - Gölge (Akustik Cover)', 'Elif Kaya', 205),
  [IDS.otherSong]: factsOf(IDS.otherSong, 'Gölge - Gece Yarısı (Official Video)', 'Gölge', 200),
  [IDS.live]: factsOf(IDS.live, 'Gölge - Sokak Lambası (Live at Harbiye)', 'Gölge', 240),
  [IDS.pasted]: factsOf(IDS.pasted, 'Some Clip I Like', 'Somebody', 230),
  [IDS.blocked]: factsOf(IDS.blocked, 'Gölge - Sokak Lambası (Official Video)', 'Gölge', 261, {
    embeddable: false,
  }),
};

/** The catalog's facts for `id`; throws if the test asked for one it does not have. */
export function known(id: string): VideoFacts {
  const found = CATALOG[id];
  if (found === undefined) throw new Error('not in the catalog: ' + JSON.stringify(id));
  return found;
}

// ---- YouTube ----------------------------------------------------------------------------------

type Scripted<T> = T | SourceFailure | 'malformed' | 'reject';

/**
 * A YouTube that records every request. Searches answer from `searchAnswers`, one per call in
 * order (then nothing); `videos.list` answers from the catalog, with every other id missing.
 * `latencyMs` makes answers come later on the manual clock; an aborted request answers `aborted`.
 */
export class FakeYouTube implements YouTubeSource {
  readonly searches: YouTubeSearchRequest[] = [];
  readonly videoCalls: YouTubeVideosRequest[] = [];
  readonly searchAnswers: Scripted<string[]>[] = [];
  readonly videoAnswers: Scripted<null>[] = [];
  catalog = new Map<string, VideoFacts>(Object.entries(CATALOG));
  latencyMs = 0;

  constructor(private readonly clock: ManualClock) {}

  search(request: YouTubeSearchRequest): Promise<SourceResult<SearchHit[]>> {
    this.searches.push(request);
    const script = this.searchAnswers.shift() ?? [];
    return this.answer(request.signal, script, (ids) =>
      ids.map((videoId, rank) => ({ videoId, rank })),
    );
  }

  videos(request: YouTubeVideosRequest): Promise<SourceResult<YouTubeVideosAnswer>> {
    this.videoCalls.push(request);
    const script = this.videoAnswers.shift() ?? null;
    return this.answer(request.signal, script, () => {
      const facts: VideoFacts[] = [];
      const missing: string[] = [];
      for (const id of request.videoIds) {
        const known = this.catalog.get(id);
        if (known === undefined) missing.push(id);
        else facts.push({ ...known, fetchedAt: request.at });
      }
      return { facts, missing };
    });
  }

  /** How many requests were sent, by bucket: what the store's count must say. */
  get requests(): { searches: number; units: number } {
    return { searches: this.searches.length, units: this.videoCalls.length };
  }

  private answer<S, T>(
    signal: AbortSignal | undefined,
    script: Scripted<S>,
    make: (value: S) => T,
  ): Promise<SourceResult<T>> {
    const result = (): SourceResult<T> => {
      if (signal?.aborted === true) return { ok: false, failure: { kind: 'aborted' } };
      if (script === 'malformed') return { ok: true, value: 'nonsense' as unknown as T };
      if (isFailure(script)) return { ok: false, failure: script };
      return { ok: true, value: make(script as S) };
    };
    if (script === 'reject') return Promise.reject(new Error('the adapter broke'));
    if (this.latencyMs === 0) return Promise.resolve(result());
    return new Promise((resolve) => {
      const handle = this.clock.timers.set(() => {
        resolve(result());
      }, this.latencyMs);
      signal?.addEventListener('abort', () => {
        this.clock.timers.clear(handle);
        resolve({ ok: false, failure: { kind: 'aborted' } });
      });
    });
  }
}

function isFailure(value: unknown): value is SourceFailure {
  return typeof value === 'object' && value !== null && 'kind' in value;
}

// ---- The free sources -------------------------------------------------------------------------

/** One report of a free lookup, `afterMs` from its start. Additive: it adds to what came before. */
export interface FreeStep {
  afterMs: number;
  candidates?: FreeCandidate[];
  channels?: OfficialChannel[];
  failures?: FreeFindings['failures'];
  /** The quick answers are in from this report on. Implied by `complete`. */
  quickAnswered?: boolean;
  complete?: boolean;
}

/**
 * Free sources that report what a test plans for each track (by URI), on the manual clock. With
 * no plan a lookup finds nothing and is complete at once. Abort resolves with what was found.
 */
export class FakeFree implements FreeSources {
  readonly lookups: { uri: string; signal: AbortSignal | undefined }[] = [];
  readonly plans = new Map<string, FreeStep[]>();

  constructor(private readonly clock: ManualClock) {}

  plan(uri: string, ...steps: FreeStep[]): void {
    this.plans.set(uri, steps);
  }

  lookup(track: TrackQuery, options: FreeLookupOptions = {}): Promise<FreeFindings> {
    this.lookups.push({ uri: track.uri, signal: options.signal });
    const steps = this.plans.get(track.uri) ?? [{ afterMs: 0, complete: true }];
    return new Promise((resolve) => {
      let findings: FreeFindings = {
        candidates: [],
        channels: [],
        complete: false,
        quickAnswered: false,
        failures: [],
      };
      const handles: unknown[] = [];
      let finished = false;
      const finish = (): void => {
        if (finished) return;
        finished = true;
        for (const handle of handles) this.clock.timers.clear(handle);
        resolve({ ...findings, complete: true, quickAnswered: true });
      };
      options.signal?.addEventListener('abort', finish, { once: true });
      for (const step of steps) {
        handles.push(
          this.clock.timers.set(() => {
            const complete = step.complete ?? false;
            findings = {
              candidates: [...findings.candidates, ...(step.candidates ?? [])],
              channels: [...findings.channels, ...(step.channels ?? [])],
              failures: [...findings.failures, ...(step.failures ?? [])],
              complete,
              quickAnswered: findings.quickAnswered || step.quickAnswered === true || complete,
            };
            options.onFindings?.(findings);
            if (findings.complete) finish();
          }, step.afterMs),
        );
      }
    });
  }
}

// ---- The key store ----------------------------------------------------------------------------

export function memoryKeyStore(initial: string | null) {
  let key = initial;
  const calls = { get: 0, has: 0, set: 0 };
  let setAnswer: SetApiKeyResult | null = null;
  const store: ApiKeyStore = {
    set(text) {
      calls.set += 1;
      if (setAnswer !== null) return setAnswer;
      if (text.trim() === '') return 'empty';
      key = text.trim();
      return 'stored';
    },
    has() {
      calls.has += 1;
      return key !== null;
    },
    get(): ApiKeyRead {
      calls.get += 1;
      return key === null ? { status: 'missing' } : { status: 'present', key };
    },
    clear() {
      key = null;
    },
  };
  return {
    store,
    calls,
    answerSetWith: (result: SetApiKeyResult | null) => {
      setAnswer = result;
    },
  };
}

// ---- The harness ------------------------------------------------------------------------------

export interface HarnessOptions {
  /** The stored key; null for none. Default TEST_KEY. */
  key?: string | null;
  fallback?: string | null;
  region?: string | null;
  /** Wraps the store, to make it misbehave. */
  wrapStore?: (store: Store) => Store;
  /** Runs before the service is created, on the real store. */
  prepare?: (store: OpenedStore, clock: ManualClock) => void;
  /** The free sources the service asks instead of `free`, which then sees no lookups. */
  freeSources?: (clock: ManualClock, store: OpenedStore) => FreeSources;
  /** No background work until `startBackground()`, as in the app. */
  waitToStart?: boolean;
}

export interface Harness {
  clock: ManualClock;
  store: OpenedStore;
  youtube: FakeYouTube;
  free: FakeFree;
  keys: ReturnType<typeof memoryKeyStore>;
  service: ResolverService;
  snapshots: MatchSnapshot[];
  events: ResolverTraceEvent[];
  /** The match now. */
  match: () => MatchSnapshot['match'];
  /** The matched video's id now, or null. */
  shown: () => string | null;
  /** The resolve stages pushed so far, in order, each once in a row. */
  stages: () => string[];
}

const open: OpenedStore[] = [];

/** Closes the stores the harnesses opened. For `afterEach`. */
export function closeHarnesses(): void {
  for (const store of open.splice(0)) store.close();
}

export function harness(options: HarnessOptions = {}): Harness {
  const clock = new ManualClock();
  const store = openSqliteStore(MEMORY);
  open.push(store);
  options.prepare?.(store, clock);
  const youtube = new FakeYouTube(clock);
  const free = new FakeFree(clock);
  const keys = memoryKeyStore(options.key === undefined ? TEST_KEY : options.key);
  const snapshots: MatchSnapshot[] = [];
  const events: ResolverTraceEvent[] = [];
  const service = createResolverService({
    store: options.wrapStore?.(store) ?? store,
    apiKeys: keys.store,
    fallbackApiKey: options.fallback ?? null,
    youtube,
    free: options.freeSources?.(clock, store) ?? free,
    regionCode: options.region === undefined ? 'TR' : options.region,
    now: () => clock.now,
    timers: clock.timers,
    onSnapshot: (snapshot) => {
      // What the preload does with every pushed snapshot: one that fails is dropped whole.
      expect(parseMatchSnapshot(snapshot)).toEqual(snapshot);
      snapshots.push(snapshot);
    },
    trace: (event) => events.push(event),
    waitToStart: options.waitToStart === true,
  });
  const match = (): MatchSnapshot['match'] => service.current().match;
  return {
    clock,
    store,
    youtube,
    free,
    keys,
    service,
    snapshots,
    events,
    match,
    shown: () => {
      const now = match();
      return now.status === 'matched' ? now.video.videoId : null;
    },
    // A snapshot is pushed again when the quota changes; a stage is counted once in a row.
    stages: () =>
      snapshots
        .flatMap((s) => (s.match.status === 'resolving' ? [s.match.stage] : []))
        .filter((stage, i, all) => i === 0 || all[i - 1] !== stage),
  };
}

/** A free link to `videoId` from TheAudioDB, reported `afterMs` into the lookup. */
export function freeLink(
  videoId: string,
  afterMs = 500,
  source: FreeCandidate['source'] = 'theaudiodb',
): FreeStep {
  return { afterMs, candidates: [{ videoId, source }] };
}

/**
 * Stores a resolution for `track` as the pipeline would have: `ids` scored from the catalog
 * with facts fetched at `at`, the acceptable ones kept, facts saved with them, with the official
 * channels they were scored with. `queriesRun` is 1 when they came from a search, unless given.
 */
export function seedResolved(
  store: Store,
  track: TrackQuery,
  ids: readonly string[],
  at: number,
  options: { sources?: CandidateSource[]; channels?: OfficialChannel[]; queriesRun?: number } = {},
): void {
  const sources = options.sources ?? ['youtube-search'];
  const candidates: Candidate[] = ids.map((videoId, rank) => {
    const known = CATALOG[videoId];
    if (known === undefined) throw new Error(`not in the catalog: ${videoId}`);
    return {
      videoId,
      sources,
      searchRank: rank,
      facts: { ...known, fetchedAt: at },
    };
  });
  const kept = candidatesToKeep(
    rankCandidates(track, candidates, { officialChannels: options.channels ?? [] }),
  );
  store.transaction(() => {
    store.upsertVideoFacts(candidates.flatMap((c) => (c.facts === null ? [] : [c.facts])));
    store.saveResolution({
      track,
      candidates: storedCandidates(kept, candidates),
      chosenVideoId: kept[0]?.videoId ?? null,
      at,
      how: 'found',
      officialChannels: options.channels ?? [],
      queriesRun: options.queriesRun ?? (sources.includes('youtube-search') ? 1 : 0),
    });
  });
}

/** The Pacific day of the test's start. */
export const TODAY = pacificDay(T0);

/**
 * The resolver service and YouTube's limits: the quota guard and its exact count, what happens
 * when searches run out (the queue for tomorrow, the midnight reset), the API key (missing,
 * from the environment, refused), and failures (offline, busy, broken sources, a broken store),
 * with the automatic retry while the track plays.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { nextPacificMidnight, pacificDay, SEARCHES_PER_DAY } from './core';
import { FREE_HEAD_START_MS, FREE_MAX_WAIT_MS, RETRY_DELAYS_MS, START_WAIT_MS } from './decisions';
import { QUEUE_AFTER_MIDNIGHT_MS, QUEUE_START_DELAY_MS } from './queue';
import {
  closeHarnesses,
  DAY,
  freeLink,
  harness,
  HOUR,
  IDS,
  MINUTE,
  OTHER,
  SOKAK,
  T0,
  TEST_KEY,
  THIRD,
  TODAY,
  type Harness,
} from './test-support';
import type { Store } from '../store/store';
import type { FreeSources } from './sources/types';
import { PROBE_VIDEO_ID } from './youtube-gate';

afterEach(closeHarnesses);

const [FIRST_RETRY_MS = 0, SECOND_RETRY_MS = 0] = RETRY_DELAYS_MS;

/** Plays `track` until it settles. */
async function play(h: Harness, track = SOKAK): Promise<void> {
  h.service.setTrack(track);
  await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
}

describe('the quota count', () => {
  it('counts every request YouTube was sent, failed ones and repeats included', async () => {
    const h = harness();
    // SOKAK: a free link that needs checking, then a search.
    h.free.plan(SOKAK.uri, freeLink(IDS.reupload, 300), { afterMs: 600, complete: true });
    h.youtube.searchAnswers.push([IDS.official]);
    await play(h);
    // OTHER: the region is refused and the search sent again without it; then a failure.
    h.youtube.searchAnswers.push({ kind: 'invalid-region' }, [IDS.lyricsFan], {
      kind: 'busy',
      retryAfterMs: null,
    });
    await play(h, OTHER);
    // THIRD: offline, then a retry that probes first.
    h.youtube.searchAnswers.push({ kind: 'offline' }, [IDS.cover]);
    await play(h, THIRD);
    await h.clock.advance(FIRST_RETRY_MS);
    // A pin, checked with YouTube.
    await h.service.pinVideo(THIRD.uri, IDS.pasted);

    const sent = h.youtube.requests;
    // SOKAK 1; OTHER 3 (refused region, again without it, then the second query, busy);
    // THIRD 4 (offline; after the probe, all three queries).
    expect(sent.searches).toBe(8);
    expect(h.youtube.videoCalls.map((call) => call.videoIds.length)).toContain(1);
    expect(h.store.getQuota(TODAY)).toEqual(sent);
    expect(h.service.current().quota).toMatchObject({
      day: TODAY,
      searchesUsed: sent.searches,
      unitsUsed: sent.units,
    });
  });

  it('stops searching at the guard: the free sources are all there is, and the track is queued', async () => {
    const h = harness({
      prepare: (store) => {
        store.addQuota(TODAY, { searches: 94 });
      },
    });
    h.youtube.searchAnswers.push([IDS.lyricsFan], [IDS.official]);
    h.free.plan(SOKAK.uri, { afterMs: 20_000, complete: true });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
    // One search was allowed (the 95th); the second query waits for the free sources instead.
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'free-sources' });

    await h.clock.advance(20_000);
    expect(h.service.current()).toMatchObject({
      match: { status: 'no-match', reason: 'quota' },
      queued: 1,
      quota: { searchesUsed: 95, searchLimit: 95 },
    });
    expect(h.store.listPending(10).map((entry) => entry.track.uri)).toEqual([SOKAK.uri]);
    expect(h.store.getQuota(TODAY).searches).toBe(95);
  });

  it('shows a free link when searches are used up', async () => {
    const h = harness({
      prepare: (store) => {
        store.addQuota(TODAY, { searches: 95 });
      },
    });
    h.free.plan(SOKAK.uri, freeLink(IDS.reupload, 10_000), { afterMs: 12_000, complete: true });
    await play(h);
    await h.clock.advance(12_000);
    expect(h.shown()).toBe(IDS.reupload);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 1 });
    expect(h.service.current().queued).toBe(0);
  });

  it('waits for the whole lookup when searches are used up, not only for the quick answers', async () => {
    const h = harness({
      prepare: (store) => {
        store.addQuota(TODAY, { searches: 95 });
      },
    });
    h.free.plan(SOKAK.uri, { afterMs: 200, quickAnswered: true }, freeLink(IDS.reupload, 10_000), {
      afterMs: 12_000,
      complete: true,
    });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 12_000 - 1);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'free-sources' });
    await h.clock.advance(1);
    expect(h.shown()).toBe(IDS.reupload);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 1 });
  });

  it('believes YouTube when it says the quota is used up, whatever the count says', async () => {
    const h = harness();
    h.youtube.searchAnswers.push({ kind: 'quota' });
    await play(h);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'quota' });
    expect(h.store.getQuota(TODAY).searches).toBe(SEARCHES_PER_DAY);

    await play(h, OTHER);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'quota' });
    expect(h.service.current().queued).toBe(2);
  });

  it('shows the new day on the snapshot at midnight Pacific, with no request', async () => {
    const h = harness({
      prepare: (store) => {
        store.addQuota(TODAY, { searches: 95 });
      },
    });
    expect(h.service.current().quota).toMatchObject({ day: TODAY, searchesUsed: 95 });
    const midnight = nextPacificMidnight(T0);
    await h.clock.advance(midnight - T0 + 2_000);
    expect(h.service.current().quota).toMatchObject({
      day: pacificDay(midnight),
      searchesUsed: 0,
      unitsUsed: 0,
      resetsAt: nextPacificMidnight(midnight),
    });
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });

  it('notices the new day soon after waking even if the midnight timer ran late', async () => {
    const h = harness();
    // Pretend the machine slept: the clock jumps past midnight without timers running.
    h.clock.now = nextPacificMidnight(T0) + HOUR;
    await h.clock.advance(15 * MINUTE);
    expect(h.service.current().quota?.day).toBe(pacificDay(h.clock.now));
  });

  it('resolves at midnight the track that was waiting for searches', async () => {
    const h = harness({
      prepare: (store) => {
        store.addQuota(TODAY, { searches: 95 });
      },
    });
    h.youtube.searchAnswers.push([IDS.official]);
    await play(h);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'quota' });
    await h.clock.advance(nextPacificMidnight(T0) - h.clock.now + 2_000);
    await h.clock.advance(FREE_HEAD_START_MS);
    expect(h.shown()).toBe(IDS.official);
    expect(h.service.current().queued).toBe(0);
  });

  it('drops a refused region for the rest of the session', async () => {
    const h = harness({ region: 'TR' });
    h.youtube.searchAnswers.push({ kind: 'invalid-region' }, [IDS.official]);
    await play(h);
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.searches.map((s) => s.regionCode)).toEqual(['TR', null]);
    expect(h.youtube.videoCalls.every((c) => c.regionCode === null)).toBe(true);

    h.youtube.searchAnswers.push([IDS.otherSong]);
    await play(h, OTHER);
    expect(h.youtube.searches.at(-1)?.regionCode).toBeNull();
    expect(h.store.getQuota(TODAY).searches).toBe(3);
  });
});

describe('the API key', () => {
  it('without one, shows a free link as it is, unchecked', async () => {
    const h = harness({ key: null });
    h.free.plan(SOKAK.uri, freeLink(IDS.reupload, 300), { afterMs: 600, complete: true });
    await play(h);
    const match = h.match();
    expect(match).toMatchObject({ status: 'matched', cached: false });
    if (match.status !== 'matched') throw new Error('not matched');
    expect(match.video).toMatchObject({ videoId: IDS.reupload, title: null, kind: 'other' });
    expect(match.video.confidence).toBeLessThanOrEqual(0.4);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
    expect(h.service.current().apiKey).toBe('missing');
  });

  it('without one, waits for the free sources, and says there is no key when they have nothing', async () => {
    const h = harness({ key: null });
    h.free.plan(SOKAK.uri, { afterMs: 25_000, complete: true });
    await play(h);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'free-sources' });
    await h.clock.advance(25_000);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'no-api-key' });
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });

  it('without one, waits for the whole lookup, not only for the quick answers', async () => {
    const h = harness({ key: null });
    h.free.plan(
      SOKAK.uri,
      { afterMs: 200, quickAnswered: true },
      { ...freeLink(IDS.reupload, 25_000), complete: true },
    );
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 25_000 - 1);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'free-sources' });
    await h.clock.advance(1);
    expect(h.shown()).toBe(IDS.reupload);
  });

  it('gives up waiting for free sources that never finish', async () => {
    const h = harness({ key: null });
    h.free.plan(SOKAK.uri, { afterMs: 10 * FREE_MAX_WAIT_MS, complete: true });
    await play(h);
    await h.clock.advance(FREE_MAX_WAIT_MS);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'no-api-key' });
  });

  it('says the free sources failed rather than "no key" when they could not answer', async () => {
    const h = harness({ key: null });
    h.free.plan(SOKAK.uri, {
      afterMs: 300,
      failures: [{ source: 'musicbrainz', failure: { kind: 'offline' } }],
      complete: true,
    });
    await play(h);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'offline' });
  });

  it('uses the key from the environment only while none is stored', async () => {
    const fallback = harness({ key: null, fallback: 'env-key' });
    fallback.youtube.searchAnswers.push([IDS.official]);
    await play(fallback);
    expect(fallback.youtube.searches[0]?.key).toBe('env-key');
    expect(fallback.service.current().apiKey).toBe('works');

    const stored = harness({ fallback: 'env-key' });
    stored.youtube.searchAnswers.push([IDS.official]);
    await play(stored);
    expect(stored.youtube.searches[0]?.key).toBe(TEST_KEY);
  });

  it('decrypts the stored key once, when the first request needs it', async () => {
    const h = harness();
    expect(h.keys.calls.get).toBe(0);
    h.youtube.searchAnswers.push([IDS.official], [IDS.otherSong]);
    await play(h);
    await play(h, OTHER);
    expect(h.keys.calls.get).toBe(1);
  });

  it('stops using a key YouTube refused, until a new one is set', async () => {
    const h = harness();
    h.youtube.searchAnswers.push({ kind: 'key-rejected', why: 'invalid' });
    await play(h);
    expect(h.service.current()).toMatchObject({
      apiKey: 'rejected',
      match: { status: 'no-match', reason: 'no-api-key' },
    });

    await play(h, OTHER);
    expect(h.youtube.requests).toEqual({ searches: 1, units: 0 });
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'no-api-key' });

    h.youtube.searchAnswers.push([IDS.otherSong]);
    expect(await h.service.setApiKey('a-better-key')).toEqual({ ok: true, check: 'works' });
    expect(h.service.current().apiKey).toBe('works');
    await h.clock.advance(FREE_HEAD_START_MS);
    expect(h.shown()).toBe(IDS.otherSong);
    expect(h.youtube.searches.at(-1)?.key).toBe('a-better-key');
  });
});

describe('failures', () => {
  it('shows "offline", tries again while the track plays, and probes before searching blind', async () => {
    const h = harness();
    h.youtube.searchAnswers.push({ kind: 'offline' }, [IDS.official]);
    h.youtube.videoAnswers.push({ kind: 'offline' });
    await play(h);
    expect(h.match()).toEqual({
      status: 'no-match',
      trackUri: SOKAK.uri,
      reason: 'offline',
      detail: null,
    });

    // First retry: the probe finds YouTube still unreachable, so no search is sent.
    await h.clock.advance(FIRST_RETRY_MS);
    expect(h.youtube.requests).toEqual({ searches: 1, units: 1 });
    expect(h.youtube.videoCalls[0]?.videoIds).toEqual([PROBE_VIDEO_ID]);
    expect(h.match()).toMatchObject({ reason: 'offline' });

    // Second retry: the probe gets through, and so does the search.
    await h.clock.advance(SECOND_RETRY_MS);
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.requests).toEqual({ searches: 2, units: 3 });
    expect(h.store.getQuota(TODAY)).toEqual(h.youtube.requests);
  });

  it('resumes where it failed: a search that was answered is not sent again', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.official]);
    h.youtube.videoAnswers.push({ kind: 'offline' });
    await play(h);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'offline' });

    await h.clock.advance(FIRST_RETRY_MS);
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.requests).toEqual({ searches: 1, units: 2 });
  });

  it('gives up after a few tries, and does not remember the failure for long', async () => {
    const h = harness();
    for (let i = 0; i < 10; i += 1)
      h.youtube.searchAnswers.push({ kind: 'busy', retryAfterMs: null });
    await play(h);
    expect(h.match()).toMatchObject({
      status: 'no-match',
      reason: 'failed',
      detail: 'YouTube asked to come back later',
    });
    await h.clock.advance(HOUR);
    expect(h.youtube.requests.searches).toBe(1 + RETRY_DELAYS_MS.length);

    h.service.setTrack(OTHER);
    h.service.setTrack(SOKAK);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'waiting' });
  });

  it('waits as long as YouTube asks before trying again', async () => {
    const h = harness();
    h.youtube.searchAnswers.push({ kind: 'busy', retryAfterMs: 10 * MINUTE }, [IDS.official]);
    await play(h);
    await h.clock.advance(9 * MINUTE);
    expect(h.youtube.requests.searches).toBe(1);
    await h.clock.advance(2 * MINUTE);
    expect(h.shown()).toBe(IDS.official);
  });

  it('survives a source that rejects or answers nonsense', async () => {
    const rejects = harness();
    rejects.youtube.searchAnswers.push('reject');
    await play(rejects);
    expect(rejects.match()).toMatchObject({ status: 'no-match', reason: 'failed' });

    const nonsense = harness();
    nonsense.youtube.searchAnswers.push('malformed');
    await play(nonsense);
    expect(nonsense.match()).toMatchObject({ status: 'no-match', reason: 'failed' });
  });

  it('survives free sources that throw, and searches without them', async () => {
    const h = harness();
    const broken: FreeSources['lookup'] = () => {
      throw new Error('the free sources broke');
    };
    Object.assign(h.free, { lookup: broken });
    h.youtube.searchAnswers.push([IDS.official]);
    await play(h);
    expect(h.shown()).toBe(IDS.official);
  });

  it('survives a store that throws, and says so without a name in it', () => {
    const h = harness({
      wrapStore: (store) =>
        new Proxy(store, {
          get(target, property, receiver) {
            if (property === 'getTrack') {
              return () => {
                throw new Error(`no such table, near "${SOKAK.name}"`);
              };
            }
            return Reflect.get(target, property, receiver) as unknown;
          },
        }),
    });
    expect(() => {
      h.service.setTrack(SOKAK);
    }).not.toThrow();
    expect(h.match()).toEqual({
      status: 'no-match',
      trackUri: SOKAK.uri,
      reason: 'failed',
      detail: 'the local database could not be used',
    });
    expect(JSON.stringify(h.events)).not.toContain(SOKAK.name);
  });

  it('survives a store that throws while saving', async () => {
    const h = harness({
      wrapStore: (store) =>
        new Proxy(store, {
          get(target, property, receiver) {
            if (property === 'saveResolution') {
              return () => {
                throw new TypeError('store: candidates[0].score');
              };
            }
            return Reflect.get(target, property, receiver) as unknown;
          },
        }),
    });
    h.youtube.searchAnswers.push([IDS.official]);
    await play(h);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'failed' });
  });
});

describe('the queue for tomorrow', () => {
  function queuedYesterday(store: Store): void {
    store.enqueue(OTHER, T0 - DAY);
    store.enqueue(THIRD, T0 - DAY + 1);
  }

  it('works through tracks queued on an earlier day, in the background', async () => {
    const h = harness({ prepare: queuedYesterday });
    expect(h.service.current().queued).toBe(2);
    h.youtube.searchAnswers.push([IDS.otherSong], [IDS.lyricsFan], []);
    await h.clock.advance(QUEUE_START_DELAY_MS + 5 * MINUTE);

    expect(h.youtube.requests.searches).toBe(4);
    expect(h.service.current().queued).toBe(0);
    expect(h.store.getTrack(OTHER.uri)?.chosenVideoId).toBe(IDS.otherSong);
    expect(h.store.getTrack(THIRD.uri)?.noMatch?.reason).toBe('nothing-found');
    // Nothing was shown: the queue works without the UI.
    expect(h.service.current().match).toEqual({ status: 'none' });
  });

  it('does nothing in the background before it is started, as before the terms are accepted', async () => {
    const h = harness({ prepare: queuedYesterday, waitToStart: true });
    h.youtube.searchAnswers.push([IDS.otherSong], [IDS.lyricsFan], []);
    await h.clock.advance(DAY);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
    expect(h.free.lookups).toHaveLength(0);
    expect(h.service.current().queued).toBe(2);

    h.service.startBackground();
    h.service.startBackground();
    await h.clock.advance(QUEUE_START_DELAY_MS + 5 * MINUTE);
    expect(h.youtube.requests.searches).toBeGreaterThan(0);
    expect(h.service.current().queued).toBe(0);
  });

  it("leaves a reserve of the day's searches for what is being played", async () => {
    const h = harness({
      prepare: (store) => {
        queuedYesterday(store);
        store.addQuota(TODAY, { searches: 45 });
      },
    });
    await h.clock.advance(QUEUE_START_DELAY_MS + 5 * MINUTE);
    expect(h.youtube.requests.searches).toBe(0);
    expect(h.service.current().queued).toBe(2);
  });

  it('waits for a new day for tracks queued today', async () => {
    const h = harness({
      prepare: (store) => {
        store.enqueue(OTHER, T0 - MINUTE);
      },
    });
    h.youtube.searchAnswers.push([IDS.otherSong]);
    await h.clock.advance(QUEUE_START_DELAY_MS + 5 * MINUTE);
    expect(h.youtube.requests.searches).toBe(0);

    const midnight = nextPacificMidnight(T0);
    await h.clock.advance(midnight - h.clock.now + QUEUE_AFTER_MIDNIGHT_MS + 2 * MINUTE);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.service.current().queued).toBe(0);
  });

  it('counts a failed try and keeps the track', async () => {
    const h = harness({
      prepare: (store) => {
        store.enqueue(OTHER, T0 - DAY);
      },
    });
    h.youtube.searchAnswers.push({ kind: 'unexpected', detail: 'x' });
    await h.clock.advance(QUEUE_START_DELAY_MS + 5 * MINUTE);
    expect(h.store.listPending(10)).toMatchObject([{ attempts: 1 }]);
  });

  it('gives a queued track’s free sources all their time, quick answers or not', async () => {
    const h = harness({
      prepare: (store) => {
        store.enqueue(OTHER, T0 - DAY);
      },
    });
    h.free.plan(
      OTHER.uri,
      { afterMs: 200, quickAnswered: true },
      { afterMs: 40_000, complete: true },
    );
    h.youtube.searchAnswers.push([IDS.otherSong]);
    await h.clock.advance(QUEUE_START_DELAY_MS + 40_000 - 1);
    expect(h.free.lookups.map((lookup) => lookup.uri)).toEqual([OTHER.uri]);
    expect(h.youtube.requests.searches).toBe(0);
    await h.clock.advance(1);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.store.getTrack(OTHER.uri)?.chosenVideoId).toBe(IDS.otherSong);
  });

  it('gives way to the track that is playing', async () => {
    const h = harness({
      prepare: (store) => {
        store.enqueue(OTHER, T0 - DAY);
      },
    });
    h.free.plan(OTHER.uri, { afterMs: 50_000, complete: true });
    h.youtube.searchAnswers.push([IDS.official]);
    await h.clock.advance(QUEUE_START_DELAY_MS + 1_000);
    const queued = h.free.lookups[0];
    expect(queued?.uri).toBe(OTHER.uri);

    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(queued?.signal?.aborted).toBe(true);
    await h.clock.advance(FREE_HEAD_START_MS);
    expect(h.shown()).toBe(IDS.official);
    // The queued track was not counted as tried.
    expect(h.store.listPending(10)).toMatchObject([{ attempts: 0 }]);
  });
});

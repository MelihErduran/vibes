/**
 * The resolver service, driven end to end with fakes: a manual clock, a scripted YouTube and
 * free sources, and the real store on a memory database. These cover a track's life: the
 * cached path, the wait, the free sources, the search, late answers, `stop()`, and what the
 * trace may say. The user's actions, quota and failures have files of their own.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { channelIdOf } from './core/testing';
import { FREE_HEAD_START_MS, START_WAIT_MS } from './decisions';
import { createFreeSources } from './sources/free';
import { fakeHttp, mbid, reply } from './sources/testing';
import {
  closeHarnesses,
  DAY,
  freeLink,
  GOLGE_CHANNEL,
  harness,
  HOUR,
  type Harness,
  IDS,
  known,
  OTHER,
  seedResolved,
  SOKAK,
  T0,
  TEST_KEY,
  THIRD,
  TODAY,
  CATALOG,
} from './test-support';

afterEach(closeHarnesses);

const KUZEY_CHANNEL = { channelId: channelIdOf('Kuzey Plak'), source: 'musicbrainz' } as const;

/** What the service traced when the head start ended. */
function headStart(h: Harness) {
  return h.events.find((event) => event.step === 'head-start')?.detail;
}

/**
 * The real free sources (sources/free.ts) over requests answered on the manual clock: TheAudioDB
 * after `audioDbMs`, with a link to `videoId`; MusicBrainz after 20 s, knowing nothing.
 */
function realFreeSources(audioDbMs: number, videoId: string) {
  return (clock: Harness['clock'], store: Harness['store']) =>
    createFreeSources({
      http: fakeHttp(
        (url) =>
          new Promise((resolve) => {
            const audioDb = url.hostname === 'www.theaudiodb.com';
            const answer = audioDb
              ? reply({
                  track: [
                    {
                      idTrack: '30000001',
                      idArtist: '110001',
                      strTrack: 'Sokak Lambası',
                      strArtist: 'Gölge',
                      strArtistAlternate: null,
                      strMusicVid: `https://www.youtube.com/watch?v=${videoId}`,
                    },
                  ],
                })
              : reply({ recordings: [] });
            clock.timers.set(
              () => {
                resolve(answer);
              },
              audioDb ? audioDbMs : 20_000,
            );
          }),
      ),
      artists: store,
      now: () => clock.now,
    });
}

describe('a track with something stored', () => {
  it('shows the stored pick at once, from the store alone', () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official, IDS.label], T0 - HOUR);
      },
    });
    h.service.setTrack(SOKAK);
    // No await: the cached path is synchronous.
    expect(h.match()).toMatchObject({
      status: 'matched',
      trackUri: SOKAK.uri,
      index: 0,
      count: 2,
      pinned: false,
      cached: true,
    });
    expect(h.shown()).toBe(IDS.official);
    expect(h.free.lookups).toEqual([]);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
    // Nothing was decrypted: the key is read only when a request needs it.
    expect(h.keys.calls.get).toBe(0);
    expect(h.events.map((e) => e.step)).toContain('cache-hit');
  });

  it('shows a pinned video whatever it scores, even with nothing known about it', () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], T0 - HOUR);
        store.pinVideo(SOKAK, IDS.pasted, T0 - HOUR);
      },
    });
    h.service.setTrack(SOKAK);
    const match = h.match();
    expect(match).toMatchObject({ status: 'matched', pinned: true, cached: true, index: 0 });
    if (match.status !== 'matched') throw new Error('not matched');
    expect(match.video).toMatchObject({ videoId: IDS.pasted, title: null, sources: ['pasted'] });
    expect(match.count).toBeGreaterThan(match.index);
  });

  it('passes over a pin that cannot play, or that the player failed on', () => {
    const blocked = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], T0 - HOUR);
        store.upsertVideoFacts([{ ...known(IDS.blocked), fetchedAt: T0 - HOUR }]);
        store.pinVideo(SOKAK, IDS.blocked, T0 - HOUR);
      },
    });
    blocked.service.setTrack(SOKAK);
    expect(blocked.match()).toMatchObject({ status: 'matched', pinned: false });
    expect(blocked.shown()).toBe(IDS.official);

    const failed = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], T0 - HOUR);
        store.pinVideo(SOKAK, IDS.pasted, T0 - HOUR);
        store.markUnplayable(IDS.pasted, 150, T0 - HOUR);
      },
    });
    failed.service.setTrack(SOKAK);
    expect(failed.shown()).toBe(IDS.official);
  });

  it('believes a recent "nothing found" without asking anyone', async () => {
    const h = harness({
      prepare: (store) => {
        store.recordNoMatch(SOKAK, { reason: 'nothing-found', detail: null, at: T0 - DAY });
      },
    });
    h.service.setTrack(SOKAK);
    expect(h.match()).toEqual({
      status: 'no-match',
      trackUri: SOKAK.uri,
      reason: 'nothing-found',
      detail: null,
    });
    await h.clock.advance(HOUR);
    expect(h.free.lookups).toEqual([]);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });

  it('looks again once "nothing found" is a week old', () => {
    const h = harness({
      prepare: (store) => {
        store.recordNoMatch(SOKAK, { reason: 'nothing-found', detail: null, at: T0 - 8 * DAY });
      },
    });
    h.service.setTrack(SOKAK);
    expect(h.match()).toEqual({ status: 'resolving', trackUri: SOKAK.uri, stage: 'waiting' });
  });

  it('does not use candidates past the 30-day limit', () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], T0 - 31 * DAY);
      },
    });
    h.service.setTrack(SOKAK);
    expect(h.match()).toMatchObject({ status: 'resolving', stage: 'waiting' });
  });
});

describe('a new track', () => {
  it('waits a moment, then resolves, pushing each stage', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.official, IDS.label]);
    h.service.setTrack(SOKAK);
    expect(h.match()).toEqual({ status: 'resolving', trackUri: SOKAK.uri, stage: 'waiting' });

    await h.clock.advance(START_WAIT_MS - 1);
    expect(h.free.lookups).toEqual([]);
    await h.clock.advance(1);

    expect(h.stages()).toEqual(['waiting', 'free-sources', 'search', 'details']);
    expect(h.match()).toMatchObject({ status: 'matched', cached: false, index: 0, count: 2 });
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.requests).toEqual({ searches: 1, units: 1 });
    expect(h.youtube.searches[0]).toMatchObject({
      q: 'Gölge Sokak Lambası',
      key: TEST_KEY,
      regionCode: 'TR',
    });

    const stored = h.store.getTrack(SOKAK.uri);
    expect(stored?.candidates.map((c) => c.videoId)).toEqual([IDS.official, IDS.label]);
    expect(stored?.chosenVideoId).toBe(IDS.official);
    expect(stored?.resolvedAt).toBe(T0 + START_WAIT_MS);
    // The facts of what was kept are stored with it.
    expect([...h.store.getVideoFacts([IDS.official, IDS.label]).keys()].sort()).toEqual(
      [IDS.label, IDS.official].sort(),
    );
  });

  it('costs nothing when it is skipped before the wait is over', async () => {
    const h = harness();
    for (const track of [SOKAK, OTHER, THIRD, SOKAK, OTHER]) {
      h.service.setTrack(track);
      await h.clock.advance(START_WAIT_MS - 500);
    }
    expect(h.free.lookups).toEqual([]);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
    expect(h.store.getQuota(TODAY)).toEqual({ searches: 0, units: 0 });

    await h.clock.advance(500);
    expect(h.free.lookups.map((l) => l.uri)).toEqual([OTHER.uri]);
  });

  it('changes nothing when the same track is reported again', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    const pushed = h.snapshots.length;
    h.service.setTrack({ ...SOKAK });
    await h.clock.advance(HOUR);
    expect(h.snapshots).toHaveLength(pushed);
    expect(h.youtube.requests.searches).toBe(1);
  });

  it('shows nothing for no track, and calls off what was in flight', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 30_000, complete: true });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS / 2);
    const lookup = h.free.lookups[0];
    expect(lookup?.signal?.aborted).toBe(false);

    h.service.setTrack(null);
    expect(h.match()).toEqual({ status: 'none' });
    expect(lookup?.signal?.aborted).toBe(true);
    await h.clock.advance(HOUR);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
    expect(h.match()).toEqual({ status: 'none' });
  });

  it('treats a URI that is not a song as no track', () => {
    const h = harness();
    h.service.setTrack({ ...SOKAK, uri: 'spotify:episode:0000000000000000000001' });
    expect(h.match()).toEqual({ status: 'none' });
  });
});

describe('the free sources first', () => {
  it('takes a link that is clearly right, without a search', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, freeLink(IDS.official, 400), { afterMs: 800, complete: true });
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 800);

    expect(h.youtube.requests).toEqual({ searches: 0, units: 1 });
    expect(h.youtube.videoCalls[0]?.videoIds).toEqual([IDS.official]);
    const match = h.match();
    expect(match).toMatchObject({ status: 'matched', cached: false });
    if (match.status !== 'matched') throw new Error('not matched');
    expect(match.video.videoId).toBe(IDS.official);
    expect(match.video.sources).toEqual(['theaudiodb']);
    expect(h.events.map((e) => e.step)).toContain('free-taken');
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.official);
  });

  it('searches when the link is acceptable but not clearly right', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, freeLink(IDS.reupload, 400), { afterMs: 800, complete: true });
    h.youtube.searchAnswers.push([IDS.official, IDS.label]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 800);

    expect(h.youtube.requests).toEqual({ searches: 1, units: 2 });
    expect(h.shown()).toBe(IDS.official);
    // One videos.list for what the search found, with nothing asked twice.
    expect(h.youtube.videoCalls[1]?.videoIds).toEqual([IDS.official, IDS.label]);
  });

  it('does not wait for a slow source beyond its head start, and scores its link when it comes', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, freeLink(IDS.official, 20_000), { afterMs: 25_000, complete: true });
    h.youtube.searchAnswers.push([IDS.label]);
    h.service.setTrack(SOKAK);

    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.shown()).toBe(IDS.label);

    await h.clock.advance(20_000);
    expect(h.shown()).toBe(IDS.official);
    expect(h.match()).toMatchObject({ status: 'matched', index: 0, count: 2 });
    expect(h.youtube.requests).toEqual({ searches: 1, units: 2 });
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.official);
  });
});

describe('the head start', () => {
  it('ends when TheAudioDB has answered with nothing, and the search goes out at once', async () => {
    const h = harness();
    h.free.plan(
      SOKAK.uri,
      { afterMs: 200, quickAnswered: true },
      { afterMs: 20_000, channels: [GOLGE_CHANNEL], complete: true },
    );
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);

    await h.clock.advance(START_WAIT_MS + 199);
    expect(h.youtube.requests.searches).toBe(0);
    await h.clock.advance(1);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.shown()).toBe(IDS.official);
    expect(headStart(h)).toMatchObject({ waitedMs: 200, ended: 'quick', complete: false });
  });

  it('takes a link TheAudioDB gives in time without a search', async () => {
    const h = harness();
    h.free.plan(
      SOKAK.uri,
      { ...freeLink(IDS.official, 200), quickAnswered: true },
      { afterMs: 20_000, complete: true },
    );
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 200);

    expect(h.youtube.requests).toEqual({ searches: 0, units: 1 });
    expect(h.shown()).toBe(IDS.official);
    expect(h.events.map((e) => e.step)).toContain('free-taken');
    expect(headStart(h)).toMatchObject({ waitedMs: 200, ended: 'quick', candidates: 1 });
  });

  it('ends when TheAudioDB could not answer, as when it has nothing', async () => {
    const h = harness();
    h.free.plan(
      SOKAK.uri,
      {
        afterMs: 300,
        failures: [{ source: 'theaudiodb', failure: { kind: 'offline' } }],
        quickAnswered: true,
      },
      { afterMs: 20_000, complete: true },
    );
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 300);

    expect(h.youtube.requests.searches).toBe(1);
    expect(h.shown()).toBe(IDS.official);
    expect(headStart(h)).toMatchObject({ waitedMs: 300, ended: 'quick' });
  });

  it('does not wait past its cap for a TheAudioDB that is slow, and scores its link when it comes', async () => {
    const h = harness();
    h.free.plan(
      SOKAK.uri,
      { ...freeLink(IDS.official, 5_000), quickAnswered: true },
      { afterMs: 20_000, complete: true },
    );
    h.youtube.searchAnswers.push([IDS.label]);
    h.service.setTrack(SOKAK);

    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS - 1);
    expect(h.youtube.requests.searches).toBe(0);
    await h.clock.advance(1);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.shown()).toBe(IDS.label);
    expect(headStart(h)).toMatchObject({ waitedMs: FREE_HEAD_START_MS, ended: 'cap' });

    await h.clock.advance(5_000);
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.requests).toEqual({ searches: 1, units: 2 });
  });

  it('ends at once when the whole lookup is over first', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 400, complete: true });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 400);
    expect(h.youtube.requests.searches).toBe(1);
    expect(headStart(h)).toMatchObject({ waitedMs: 400, ended: 'complete', complete: true });
  });

  it('with the real free sources, takes TheAudioDB’s link when a cached artist’s channel vouches for it', async () => {
    const h = harness({
      freeSources: realFreeSources(150, IDS.label),
      prepare: (store) => {
        store.putArtist({
          key: 'golge',
          channels: [KUZEY_CHANNEL],
          musicbrainzId: mbid(1),
          wikidataId: null,
          theAudioDbId: '110001',
          fetchedAt: T0 - DAY,
        });
      },
    });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 150);

    // MusicBrainz is still being asked; the cached channel was in from the start.
    expect(headStart(h)).toMatchObject({ waitedMs: 150, ended: 'quick', channels: 1 });
    expect(h.youtube.requests).toEqual({ searches: 0, units: 1 });
    expect(h.shown()).toBe(IDS.label);
  });

  it('with the real free sources and an artist not cached, searches as soon as TheAudioDB has answered', async () => {
    const h = harness({ freeSources: realFreeSources(150, IDS.label) });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 150);

    // The label's upload is acceptable but not clearly right without the artist's channel.
    expect(headStart(h)).toMatchObject({ waitedMs: 150, ended: 'quick', channels: 0 });
    expect(h.youtube.requests).toEqual({ searches: 1, units: 2 });
    expect(h.match()).toMatchObject({ status: 'matched', cached: false });
  });
});

describe('the search', () => {
  it('sends the second query only when the first found nothing acceptable', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.lyricsFan, IDS.reupload], [IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);

    expect(h.youtube.searches.map((s) => s.q)).toEqual([
      'Gölge Sokak Lambası',
      'Gölge Sokak Lambası official video',
    ]);
    expect(h.shown()).toBe(IDS.official);
    expect(h.youtube.requests).toEqual({ searches: 2, units: 2 });
  });

  it('records how many queries were answered, and the channels scored with', async () => {
    const free = harness();
    free.free.plan(SOKAK.uri, freeLink(IDS.official, 300), {
      afterMs: 600,
      channels: [GOLGE_CHANNEL],
      complete: true,
    });
    free.service.setTrack(SOKAK);
    await free.clock.advance(START_WAIT_MS + 600);
    expect(free.store.getTrack(SOKAK.uri)).toMatchObject({
      queriesRun: 0,
      officialChannels: [GOLGE_CHANNEL],
    });

    const searched = harness();
    searched.youtube.searchAnswers.push([IDS.lyricsFan], [IDS.official]);
    searched.service.setTrack(SOKAK);
    await searched.clock.advance(START_WAIT_MS);
    expect(searched.store.getTrack(SOKAK.uri)).toMatchObject({
      queriesRun: 2,
      officialChannels: [],
    });
  });

  it('sends one query when the first found something', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.label]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(h.youtube.requests.searches).toBe(1);
    expect(h.shown()).toBe(IDS.label);
  });

  it('remembers "nothing found", so the next play asks no one', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.lyricsFan], [IDS.cover]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(h.match()).toEqual({
      status: 'no-match',
      trackUri: SOKAK.uri,
      reason: 'nothing-found',
      detail: null,
    });
    expect(h.store.getTrack(SOKAK.uri)?.noMatch).toEqual({
      reason: 'nothing-found',
      detail: null,
      at: T0 + START_WAIT_MS,
    });

    h.service.setTrack(OTHER);
    h.service.setTrack(SOKAK);
    expect(h.match()).toMatchObject({ status: 'no-match', reason: 'nothing-found' });
    await h.clock.advance(HOUR);
    expect(h.youtube.requests.searches).toBe(3);
  });

  it('looks for a live or studio clip when the song has no video', async () => {
    const h = harness();
    h.youtube.catalog.set(IDS.live, {
      ...known(IDS.live),
      // The artist's own upload need not name the artist.
      title: 'Sokak Lambası (Akustik Performans)',
    });
    h.youtube.searchAnswers.push([IDS.lyricsFan], [IDS.cover], [IDS.reupload, IDS.live]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(h.youtube.searches.map((s) => s.q).at(-1)).toBe('Gölge Sokak Lambası live session');
    expect(h.shown()).toBe(IDS.live);
  });

  it('does not let a live clip end the search for the video itself', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.live], [IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(h.youtube.requests.searches).toBe(2);
    expect(h.shown()).toBe(IDS.official);

    // With no video to be found, the live clip is shown, and no third search is spent on another.
    const only = harness();
    only.youtube.searchAnswers.push([IDS.live], [IDS.lyricsFan]);
    only.service.setTrack(SOKAK);
    await only.clock.advance(START_WAIT_MS);
    expect(only.youtube.requests.searches).toBe(2);
    expect(only.shown()).toBe(IDS.live);
  });

  it('forgets a video YouTube no longer has', async () => {
    const h = harness();
    h.youtube.searchAnswers.push([IDS.gone, IDS.label]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS);
    expect(h.shown()).toBe(IDS.label);
    expect(h.store.getTrack(SOKAK.uri)?.candidates.map((c) => c.videoId)).toEqual([IDS.label]);
  });
});

describe('answers that come after the pick', () => {
  it('scores the track again when the artist channel arrives, and changes the pick', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 20_000, channels: [KUZEY_CHANNEL], complete: true });
    h.youtube.searchAnswers.push([IDS.official, IDS.label]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
    expect(h.shown()).toBe(IDS.official);

    await h.clock.advance(20_000);
    expect(h.shown()).toBe(IDS.label);
    const match = h.match();
    if (match.status !== 'matched') throw new Error('not matched');
    expect(match.video.reasons.map((r) => r.code)).toContain('official-channel');
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.label);
    // Nothing new to check: no request at all.
    expect(h.youtube.requests).toEqual({ searches: 1, units: 1 });
  });

  it('does not override a pin made in the meantime', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 20_000, channels: [KUZEY_CHANNEL], complete: true });
    h.youtube.searchAnswers.push([IDS.official, IDS.label]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
    expect(await h.service.pinVideo(SOKAK.uri, IDS.pasted)).toEqual({ ok: true });

    await h.clock.advance(20_000);
    expect(h.shown()).toBe(IDS.pasted);
    expect(h.match()).toMatchObject({ pinned: true });
    // The new ranking is saved for later all the same.
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.label);
  });

  it('keeps showing what the user stepped to after "wrong video"', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 20_000, channels: [GOLGE_CHANNEL], complete: true });
    h.youtube.searchAnswers.push([IDS.official, IDS.label, IDS.live]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS);
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    expect(h.shown()).toBe(IDS.label);

    // With the channel the live video outranks the label's upload, but the user is looking at
    // the label's.
    await h.clock.advance(20_000);
    expect(h.shown()).toBe(IDS.label);
    expect(h.store.getTrack(SOKAK.uri)?.chosenVideoId).toBe(IDS.live);
  });
});

describe('stop()', () => {
  it('calls everything off, clears every timer and sends nothing more', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, { afterMs: 30_000, complete: true });
    h.youtube.searchAnswers.push([IDS.official]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + FREE_HEAD_START_MS / 2);
    const before = h.service.current();
    const pushed = h.snapshots.length;

    h.service.stop();
    expect(h.free.lookups[0]?.signal?.aborted).toBe(true);
    expect(h.clock.pendingCount).toBe(0);
    await h.clock.advance(DAY);
    h.service.setTrack(OTHER);
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    h.service.playerFailed(IDS.official, 150);
    expect(await h.service.pinVideo(SOKAK.uri, IDS.official)).toEqual({
      ok: false,
      reason: 'track-changed',
    });
    expect(h.snapshots).toHaveLength(pushed);
    expect(h.service.current()).toBe(before);
    expect(h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });
});

describe('what the service says about itself', () => {
  it('never puts a name, a title, a video id, a URI or the key in a trace event or a snapshot', async () => {
    const h = harness();
    h.free.plan(SOKAK.uri, freeLink(IDS.reupload, 400), {
      afterMs: 9_000,
      channels: [GOLGE_CHANNEL],
      complete: true,
    });
    h.youtube.searchAnswers.push([IDS.official, IDS.label, IDS.gone], [IDS.live]);
    h.service.setTrack(SOKAK);
    await h.clock.advance(START_WAIT_MS + 10_000);
    h.service.wrongVideo(SOKAK.uri, IDS.official);
    h.service.playerFailed(IDS.label, 150);
    await h.service.pinVideo(SOKAK.uri, `https://www.youtube.com/watch?v=${IDS.pasted}`);
    h.service.unpinVideo(SOKAK.uri);
    await h.service.setApiKey('another-secret-key-123');
    h.service.setTrack(OTHER);
    await h.clock.advance(START_WAIT_MS + 10_000);

    const secrets = [
      ...[SOKAK, OTHER].flatMap((t) => [t.name, t.artist, t.album, t.uri]),
      ...Object.values(IDS),
      ...Object.values(CATALOG).flatMap((f) => [f.title, f.channelTitle, f.channelId]),
      TEST_KEY,
      'another-secret-key-123',
    ];
    expect(h.events.length).toBeGreaterThan(20);
    for (const event of h.events) {
      expect(event.step).toMatch(/^[a-z-]+$/);
      expect(event.trackUri === null || [SOKAK.uri, OTHER.uri].includes(event.trackUri)).toBe(true);
      const detail = JSON.stringify(event.detail ?? {});
      for (const secret of secrets) expect(detail).not.toContain(secret);
      for (const value of Object.values(event.detail ?? {})) {
        if (typeof value === 'string') expect(value.length).toBeLessThanOrEqual(40);
        else expect(['number', 'boolean'].includes(typeof value) || value === null).toBe(true);
      }
    }
    const pushed = JSON.stringify(h.snapshots);
    expect(pushed).not.toContain(TEST_KEY);
    expect(pushed).not.toContain('another-secret-key-123');
  });
});

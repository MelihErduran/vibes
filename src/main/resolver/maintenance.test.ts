/**
 * The 30-day rule: the backstop, the refresh with `videos.list` in batches, the re-scoring of
 * the tracks whose facts were refreshed, and the limits a run keeps to. Run against the real
 * store on a memory database, with a scripted YouTube behind the real gate.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { YOUTUBE_DATA_MAX_AGE_MS } from '../store/store';
import { pacificDay, UNITS_PER_DAY } from './core';
import { FACTS_REFRESH_AGE_MS } from './decisions';
import { createKeyHolder } from './key-holder';
import {
  MAINTENANCE_INTERVAL_MS,
  MAINTENANCE_START_DELAY_MS,
  MAINTENANCE_UNIT_RESERVE,
  runMaintenance,
  type MaintenanceEnv,
} from './maintenance';
import { MAX_VIDEO_IDS_PER_REQUEST } from './sources/types';
import {
  closeHarnesses,
  DAY,
  FakeYouTube,
  GOLGE_CHANNEL,
  harness,
  IDS,
  known,
  ManualClock,
  memoryKeyStore,
  OTHER,
  seedResolved,
  SOKAK,
  T0,
  TEST_KEY,
  TODAY,
  vid,
} from './test-support';
import { createYouTubeGate } from './youtube-gate';
import { MEMORY } from '../store/database';
import { openSqliteStore, type OpenedStore } from '../store/sqlite-store';

const stores: OpenedStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  closeHarnesses();
});

function setup(key: string | null = TEST_KEY) {
  const clock = new ManualClock();
  const store = openSqliteStore(MEMORY);
  stores.push(store);
  const youtube = new FakeYouTube(clock);
  const gate = createYouTubeGate({
    store,
    keys: createKeyHolder(memoryKeyStore(key).store, null),
    youtube,
    regionCode: 'TR',
    now: () => clock.now,
    trace: () => undefined,
    onQuotaChange: () => undefined,
    onKeyRejected: () => undefined,
  });
  const env: MaintenanceEnv = {
    store,
    gate,
    now: () => clock.now,
    signal: new AbortController().signal,
    trace: () => undefined,
  };
  return { clock, store, youtube, env };
}

const STALE = T0 - FACTS_REFRESH_AGE_MS - DAY;

describe('the backstop', () => {
  it("deletes what is past 30 days, and keeps what is the user's", async () => {
    const { store, env } = setup();
    const expired = T0 - YOUTUBE_DATA_MAX_AGE_MS - DAY;
    seedResolved(store, SOKAK, [IDS.official, IDS.label], expired);
    store.pinVideo(SOKAK, IDS.pasted, expired);
    store.rejectVideo(SOKAK, IDS.live, expired);
    store.putArtist({
      key: 'golge',
      channels: [GOLGE_CHANNEL],
      musicbrainzId: null,
      wikidataId: null,
      theAudioDbId: null,
      fetchedAt: expired,
    });
    store.addQuota(pacificDay(expired - DAY), { searches: 3 });
    store.addQuota(TODAY, { searches: 4 });

    const report = await runMaintenance(env);
    expect(report).toMatchObject({
      expiredFacts: 2,
      expiredCandidates: 2,
      expiredArtists: 1,
      expiredQuotaDays: 1,
    });
    const stored = store.getTrack(SOKAK.uri);
    expect(stored?.candidates).toEqual([]);
    expect(stored?.pin?.videoId).toBe(IDS.pasted);
    expect(stored?.rejections.map((r) => r.videoId)).toEqual([IDS.live]);
    expect(store.getVideoFacts([IDS.official, IDS.label]).size).toBe(0);
    expect(store.getQuota(TODAY).searches).toBe(4);
  });
});

describe('the refresh', () => {
  it('asks again about facts getting old, and scores their tracks again', async () => {
    const { store, youtube, env, clock } = setup();
    seedResolved(store, SOKAK, [IDS.official, IDS.label], STALE);
    const before = store.getTrack(SOKAK.uri);

    const report = await runMaintenance(env);
    expect(report).toMatchObject({ refreshed: 2, gone: 0, rescored: 1, stoppedBy: null });
    expect(youtube.videoCalls).toHaveLength(1);
    expect(store.listVideoIdsFetchedBefore(T0 - FACTS_REFRESH_AGE_MS, 10)).toEqual([]);

    const after = store.getTrack(SOKAK.uri);
    expect(after?.validatedAt).toBe(clock.now);
    expect(after?.resolvedAt).toBe(before?.resolvedAt);
    expect(after?.candidates.map((c) => [c.videoId, c.factsFetchedAt])).toEqual([
      [IDS.official, clock.now],
      [IDS.label, clock.now],
    ]);
    expect(store.listTracksScoredBefore(T0 - FACTS_REFRESH_AGE_MS, 10)).toEqual([]);
    expect(store.getQuota(TODAY).units).toBe(1);
  });

  it('forgets videos YouTube no longer has', async () => {
    const { store, youtube, env } = setup();
    seedResolved(store, SOKAK, [IDS.official, IDS.label], STALE);
    youtube.catalog.delete(IDS.official);

    const report = await runMaintenance(env);
    expect(report).toMatchObject({ gone: 1, rescored: 1 });
    const stored = store.getTrack(SOKAK.uri);
    expect(stored?.candidates.map((c) => c.videoId)).toEqual([IDS.label]);
    expect(stored?.chosenVideoId).toBe(IDS.label);
  });

  it('keeps the official-channel evidence the track was scored with', async () => {
    const { store, env } = setup();
    seedResolved(store, SOKAK, [IDS.official], STALE, { channels: [GOLGE_CHANNEL] });
    const codes = (): string[] =>
      store.getTrack(SOKAK.uri)?.candidates[0]?.reasons.map((r) => r.code) ?? [];
    expect(codes()).toContain('official-channel');

    await runMaintenance(env);
    expect(codes()).toContain('official-channel');
  });

  it('drops a candidate that can no longer be embedded', async () => {
    const { store, youtube, env } = setup();
    seedResolved(store, SOKAK, [IDS.official, IDS.label], STALE);
    youtube.catalog.set(IDS.official, { ...known(IDS.official), embeddable: false });

    await runMaintenance(env);
    expect(store.getTrack(SOKAK.uri)?.candidates.map((c) => c.videoId)).toEqual([IDS.label]);
  });

  it('keeps a "none left" verdict on a track left with nothing', async () => {
    const { store, env } = setup();
    seedResolved(store, SOKAK, [IDS.official], STALE);
    store.rejectVideo(SOKAK, IDS.official, STALE);
    store.recordNoMatch(SOKAK, { reason: 'none-left', detail: null, at: STALE });

    await runMaintenance(env);
    const stored = store.getTrack(SOKAK.uri);
    expect(stored?.candidates).toEqual([]);
    expect(stored?.noMatch?.reason).toBe('none-left');
  });

  it('asks about at most 50 ids at a time', async () => {
    const { store, youtube, env } = setup();
    const ids = Array.from({ length: 60 }, (_, i) => vid(`stale${String(i).padStart(6, '0')}`));
    for (const id of ids) youtube.catalog.set(id, { ...known(IDS.official), videoId: id });
    store.upsertVideoFacts(
      ids.map((id) => ({ ...known(IDS.official), videoId: id, fetchedAt: STALE })),
    );

    const report = await runMaintenance(env);
    expect(youtube.videoCalls.map((c) => c.videoIds.length)).toEqual([
      MAX_VIDEO_IDS_PER_REQUEST,
      10,
    ]);
    expect(report.refreshed).toBe(60);
  });

  it('leaves a reserve of units for the tracks being played', async () => {
    const { store, youtube, env } = setup();
    seedResolved(store, SOKAK, [IDS.official], STALE);
    store.addQuota(TODAY, { units: UNITS_PER_DAY - MAINTENANCE_UNIT_RESERVE - 200 });

    const report = await runMaintenance(env);
    expect(report.stoppedBy).toBe('reserve');
    expect(youtube.videoCalls).toEqual([]);
    expect(store.getTrack(SOKAK.uri)?.candidates[0]?.factsFetchedAt).toBe(STALE);
  });

  it('refreshes nothing without a key, and still runs the backstop', async () => {
    const { store, youtube, env } = setup(null);
    seedResolved(store, SOKAK, [IDS.official], STALE);
    seedResolved(store, OTHER, [IDS.otherSong], T0 - YOUTUBE_DATA_MAX_AGE_MS - DAY);

    const report = await runMaintenance(env);
    expect(report).toMatchObject({ stoppedBy: 'no-key', expiredFacts: 1 });
    expect(youtube.videoCalls).toEqual([]);
  });
});

describe('in the service', () => {
  it('runs a while after start and then every few hours', async () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official], STALE);
      },
    });
    await h.clock.advance(MAINTENANCE_START_DELAY_MS - 1);
    expect(h.youtube.videoCalls).toEqual([]);
    await h.clock.advance(1);
    expect(h.youtube.videoCalls).toHaveLength(1);
    expect(h.service.current().quota?.unitsUsed).toBe(1);

    h.store.upsertVideoFacts([
      { ...known(IDS.label), fetchedAt: h.clock.now - FACTS_REFRESH_AGE_MS - DAY },
    ]);
    await h.clock.advance(MAINTENANCE_INTERVAL_MS);
    expect(h.youtube.videoCalls).toHaveLength(2);
  });

  it('shows the next candidate when the video on screen is gone from YouTube', async () => {
    const h = harness({
      prepare: (store) => {
        seedResolved(store, SOKAK, [IDS.official, IDS.label], STALE);
      },
    });
    h.service.setTrack(SOKAK);
    expect(h.shown()).toBe(IDS.official);
    h.youtube.catalog.delete(IDS.official);
    await h.clock.advance(MAINTENANCE_START_DELAY_MS);
    expect(h.shown()).toBe(IDS.label);
  });
});

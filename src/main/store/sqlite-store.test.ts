import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_LYRICS_SHIFT_SECONDS, NO_SONG_OPTIONS } from '@shared/showing';
import { MAX_OFFSET_SECONDS } from '@shared/sync';
import { MEMORY, openDatabase } from './database';
import { SCHEMA_VERSION } from './schema';
import {
  createSqliteStore,
  PENDING_CAP,
  type SqliteStore,
  type SqliteStoreOptions,
} from './sqlite-store';
import {
  YOUTUBE_DATA_MAX_AGE_MS,
  type Damage,
  type FoundResolution,
  type RescoredResolution,
} from './store';
import { LOCAL_TRACK, testArtist, testCandidate, testFacts, testTrack, videoId } from './test-data';

const DAY_MS = 24 * 60 * 60 * 1000;

const open: { db: Database.Database; store: SqliteStore }[] = [];

/** A memory store, the raw database under it (to damage rows by hand), and what it reported. */
function memoryStore(options: SqliteStoreOptions = {}) {
  const { db } = openDatabase(MEMORY);
  const damage: Damage[] = [];
  const store = createSqliteStore(db, {
    onDamage: (report) => {
      damage.push(report);
    },
    ...options,
  });
  open.push({ db, store });
  return { db, store, damage };
}

afterEach(() => {
  for (const { store } of open.splice(0)) store.close();
});

const CHANNELS = testArtist().channels;

function resolution(overrides: Partial<FoundResolution> = {}): FoundResolution {
  return {
    track: testTrack(1),
    candidates: [
      testCandidate(videoId(1)),
      testCandidate(videoId(2), { score: 10, searchRank: 3 }),
    ],
    chosenVideoId: videoId(1),
    at: 10_000,
    how: 'found',
    officialChannels: CHANNELS,
    queriesRun: 1,
    ...overrides,
  };
}

/** The same candidates scored again; channels left out keep the stored ones. */
function rescored(overrides: Partial<RescoredResolution> = {}): RescoredResolution {
  const { track, candidates, chosenVideoId, at } = resolution();
  return { track, candidates, chosenVideoId, at, how: 'rescored', ...overrides };
}

describe('tracks and matches', () => {
  it('knows nothing about a track it was never told about', () => {
    const { store } = memoryStore();
    expect(store.getTrack(testTrack(1).uri)).toBeNull();
  });

  it('saves a resolution and reads it back exactly, best candidate first', () => {
    const { store } = memoryStore();
    const saved = resolution();
    store.saveResolution(saved);

    expect(store.getTrack(saved.track.uri)).toEqual({
      track: saved.track,
      candidates: saved.candidates,
      chosenVideoId: videoId(1),
      pin: null,
      rejections: [],
      resolvedAt: 10_000,
      validatedAt: 10_000,
      noMatch: null,
      officialChannels: CHANNELS,
      queriesRun: 1,
    });
  });

  it('keeps the order it was given, whatever the scores', () => {
    const { store } = memoryStore();
    const candidates = [
      testCandidate(videoId(3), { score: 1 }),
      testCandidate(videoId(1), { score: 99 }),
      testCandidate(videoId(2), { score: 50 }),
    ];
    store.saveResolution(resolution({ candidates }));
    expect(store.getTrack(testTrack(1).uri)?.candidates.map((c) => c.videoId)).toEqual([
      videoId(3),
      videoId(1),
      videoId(2),
    ]);
  });

  it('round-trips every field a candidate can have', () => {
    const { store } = memoryStore();
    const odd = testCandidate(videoId(9), {
      kind: 'lyric-video',
      score: -12.25,
      confidence: 0,
      rejected: 'altered-audio',
      reasons: [],
      sources: ['pasted'],
      searchRank: null,
      factsFetchedAt: null,
    });
    store.saveResolution(resolution({ candidates: [odd], chosenVideoId: null }));
    expect(store.getTrack(testTrack(1).uri)?.candidates).toEqual([odd]);
  });

  it('keeps a local track and its empty album artist', () => {
    const { store } = memoryStore();
    store.saveResolution(resolution({ track: LOCAL_TRACK }));
    expect(store.getTrack(LOCAL_TRACK.uri)?.track).toEqual(LOCAL_TRACK);
  });

  it('replaces the candidates and the track fields on the next resolution', () => {
    const { store } = memoryStore();
    store.saveResolution(resolution());
    const renamed = testTrack(1, { name: 'Renamed in Spotify', durationSeconds: 199.5 });
    store.saveResolution(
      resolution({
        track: renamed,
        candidates: [testCandidate(videoId(5))],
        chosenVideoId: videoId(5),
        at: 20_000,
      }),
    );
    const stored = store.getTrack(renamed.uri);
    expect(stored?.track).toEqual(renamed);
    expect(stored?.candidates.map((c) => c.videoId)).toEqual([videoId(5)]);
    expect(stored?.chosenVideoId).toBe(videoId(5));
    expect(stored?.resolvedAt).toBe(20_000);
  });

  it('a rescore moves validatedAt only', () => {
    const { store } = memoryStore();
    store.saveResolution(resolution());
    store.saveResolution(rescored({ at: 30_000 }));
    const stored = store.getTrack(testTrack(1).uri);
    expect(stored?.resolvedAt).toBe(10_000);
    expect(stored?.validatedAt).toBe(30_000);
  });

  it('keeps the official channels and the count of queries a resolution was made with', () => {
    const { store } = memoryStore();
    store.saveResolution(resolution({ officialChannels: [], queriesRun: 0 }));
    expect(store.getTrack(testTrack(1).uri)).toMatchObject({ officialChannels: [], queriesRun: 0 });
    store.saveResolution(resolution({ queriesRun: 2 }));
    expect(store.getTrack(testTrack(1).uri)).toMatchObject({
      officialChannels: CHANNELS,
      queriesRun: 2,
    });
  });

  it('a rescore keeps the channels and the count of queries, unless given new channels', () => {
    const { store } = memoryStore();
    store.saveResolution(resolution({ queriesRun: 2 }));
    store.saveResolution(rescored({ at: 30_000 }));
    expect(store.getTrack(testTrack(1).uri)).toMatchObject({
      officialChannels: CHANNELS,
      queriesRun: 2,
    });

    const learnt = [{ channelId: 'UCtestchannel000000000009', source: 'wikidata' as const }];
    store.saveResolution(rescored({ at: 40_000, officialChannels: learnt }));
    expect(store.getTrack(testTrack(1).uri)).toMatchObject({
      officialChannels: learnt,
      queriesRun: 2,
    });
  });

  it('a rescore with no video leaves a negative entry; one with a video clears it', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    store.saveResolution(resolution());
    store.recordNoMatch(track, { reason: 'none-left', detail: null, at: 20_000 });

    store.saveResolution(rescored({ candidates: [], chosenVideoId: null, at: 30_000 }));
    expect(store.getTrack(track.uri)?.noMatch).toEqual({
      reason: 'none-left',
      detail: null,
      at: 20_000,
    });

    store.saveResolution(rescored({ at: 40_000 }));
    const stored = store.getTrack(track.uri);
    expect(stored?.noMatch).toBeNull();
    expect(stored?.chosenVideoId).toBe(videoId(1));
  });

  it('a found resolution with no video clears a negative entry all the same', () => {
    const { store } = memoryStore();
    store.recordNoMatch(testTrack(1), { reason: 'offline', detail: null, at: 1 });
    store.saveResolution(resolution({ candidates: [], chosenVideoId: null }));
    expect(store.getTrack(testTrack(1).uri)?.noMatch).toBeNull();
  });

  it('a track it only pinned has no channels and no queries', () => {
    const { store } = memoryStore();
    store.pinVideo(testTrack(3), videoId(1), 1);
    expect(store.getTrack(testTrack(3).uri)).toMatchObject({ officialChannels: [], queriesRun: 0 });
  });

  it('a rescore of a track never resolved leaves resolvedAt empty', () => {
    const { store } = memoryStore();
    store.saveResolution(rescored());
    expect(store.getTrack(testTrack(1).uri)?.resolvedAt).toBeNull();
  });

  it('a resolution keeps the pin and the rejections, and clears a negative entry', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    store.pinVideo(track, videoId(7), 1_000);
    store.rejectVideo(track, videoId(2), 2_000);
    store.recordNoMatch(track, { reason: 'offline', detail: null, at: 3_000 });

    store.saveResolution(resolution());
    const stored = store.getTrack(track.uri);
    expect(stored?.pin).toEqual({ videoId: videoId(7), at: 1_000 });
    expect(stored?.rejections).toEqual([{ videoId: videoId(2), at: 2_000 }]);
    expect(stored?.noMatch).toBeNull();
  });

  it('records a negative entry: no chosen video, candidates and user choices kept', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    store.saveResolution(resolution());
    store.pinVideo(track, videoId(7), 1_000);
    store.rejectVideo(track, videoId(1), 2_000);
    store.recordNoMatch(track, { reason: 'failed', detail: 'invented failure', at: 40_000 });

    const stored = store.getTrack(track.uri);
    expect(stored?.noMatch).toEqual({ reason: 'failed', detail: 'invented failure', at: 40_000 });
    expect(stored?.chosenVideoId).toBeNull();
    expect(stored?.candidates).toHaveLength(2);
    expect(stored?.pin?.videoId).toBe(videoId(7));
    expect(stored?.rejections).toHaveLength(1);
  });

  it('records a negative entry for a track it had never seen', () => {
    const { store } = memoryStore();
    store.recordNoMatch(testTrack(4), { reason: 'quota', detail: null, at: 1 });
    expect(store.getTrack(testTrack(4).uri)).toMatchObject({
      track: testTrack(4),
      candidates: [],
      noMatch: { reason: 'quota', detail: null, at: 1 },
      resolvedAt: null,
    });
  });

  it('chooses a video, clearing a negative entry, and chooses none, keeping it', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    expect(store.setChosenVideo(track.uri, videoId(1))).toBe(false);

    store.recordNoMatch(track, { reason: 'none-left', detail: null, at: 1 });
    expect(store.setChosenVideo(track.uri, null)).toBe(true);
    expect(store.getTrack(track.uri)?.noMatch?.reason).toBe('none-left');

    expect(store.setChosenVideo(track.uri, videoId(3))).toBe(true);
    const stored = store.getTrack(track.uri);
    expect(stored?.chosenVideoId).toBe(videoId(3));
    expect(stored?.noMatch).toBeNull();
  });

  it('pins and unpins; a pin survives later resolutions', () => {
    const { store } = memoryStore();
    const track = testTrack(2);
    store.pinVideo(track, videoId(8), 5_000);
    expect(store.getTrack(track.uri)?.track).toEqual(track);

    store.saveResolution(resolution({ track }));
    store.saveResolution(resolution({ track, candidates: [], chosenVideoId: null, at: 11_000 }));
    expect(store.getTrack(track.uri)?.pin).toEqual({ videoId: videoId(8), at: 5_000 });

    store.pinVideo(track, videoId(9), 6_000);
    expect(store.getTrack(track.uri)?.pin).toEqual({ videoId: videoId(9), at: 6_000 });

    expect(store.unpinVideo(track.uri)).toBe(true);
    expect(store.unpinVideo(track.uri)).toBe(false);
    expect(store.unpinVideo(testTrack(99).uri)).toBe(false);
    expect(store.getTrack(track.uri)?.pin).toBeNull();
  });

  it('keeps rejections oldest first; saying it again moves the time', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    store.rejectVideo(track, videoId(1), 300);
    store.rejectVideo(track, videoId(2), 100);
    store.rejectVideo(track, videoId(3), 200);
    expect(store.getTrack(track.uri)?.rejections.map((r) => r.videoId)).toEqual([
      videoId(2),
      videoId(3),
      videoId(1),
    ]);

    store.rejectVideo(track, videoId(2), 400);
    expect(store.getTrack(track.uri)?.rejections.at(-1)).toEqual({ videoId: videoId(2), at: 400 });

    expect(store.unrejectVideo(track.uri, videoId(2))).toBe(true);
    expect(store.unrejectVideo(track.uri, videoId(2))).toBe(false);
    expect(store.getTrack(track.uri)?.rejections).toHaveLength(2);
  });

  it('keeps rejections apart per track', () => {
    const { store } = memoryStore();
    store.rejectVideo(testTrack(1), videoId(1), 1);
    store.rejectVideo(testTrack(2), videoId(1), 2);
    expect(store.unrejectVideo(testTrack(1).uri, videoId(1))).toBe(true);
    expect(store.getTrack(testTrack(2).uri)?.rejections).toEqual([{ videoId: videoId(1), at: 2 }]);
  });

  it('lists every track it has a row for, each as it reads alone, in the order of their URIs', () => {
    const { store } = memoryStore();
    expect(store.listTracks()).toEqual([]);

    // Resolved, only pinned, only turned down, only queued, only chosen for, and without a video.
    store.saveResolution(resolution({ track: testTrack(3) }));
    store.rejectVideo(testTrack(3), videoId(2), 50);
    store.pinVideo(testTrack(1), videoId(7), 20);
    store.rejectVideo(LOCAL_TRACK, videoId(8), 30);
    store.enqueue(testTrack(5), 40);
    store.setSongOptions(testTrack(4), { ...NO_SONG_OPTIONS, cover: true }, 60);
    store.recordNoMatch(testTrack(2), { reason: 'nothing-found', detail: null, at: 70 });

    const listed = store.listTracks();
    expect(listed.map(({ track }) => track.uri)).toEqual([
      LOCAL_TRACK.uri,
      testTrack(1).uri,
      testTrack(2).uri,
      testTrack(3).uri,
      testTrack(4).uri,
      testTrack(5).uri,
    ]);
    for (const track of listed) expect(track).toEqual(store.getTrack(track.track.uri));
    // Not one track's rows under another: the resolved one has its two candidates and its
    // rejection, the others have none of them.
    expect(listed[3]?.candidates.map((candidate) => candidate.videoId)).toEqual([
      videoId(1),
      videoId(2),
    ]);
    expect(listed[3]?.rejections).toEqual([{ videoId: videoId(2), at: 50 }]);
    expect(listed[0]?.rejections).toEqual([{ videoId: videoId(8), at: 30 }]);
    expect(listed[1]?.candidates).toEqual([]);
  });

  it('lists the tracks scored with old facts, oldest first', () => {
    const { store } = memoryStore();
    const scored = (n: number, factsFetchedAt: number | null) => {
      store.saveResolution(
        resolution({
          track: testTrack(n),
          candidates: [testCandidate(videoId(n), { factsFetchedAt })],
          chosenVideoId: videoId(n),
        }),
      );
    };
    scored(1, 500);
    scored(2, 100);
    scored(3, 900);
    scored(4, null);
    scored(5, 300);

    expect(store.listTracksScoredBefore(600, 10)).toEqual([
      testTrack(2).uri,
      testTrack(5).uri,
      testTrack(1).uri,
    ]);
    expect(store.listTracksScoredBefore(600, 2)).toEqual([testTrack(2).uri, testTrack(5).uri]);
    expect(store.listTracksScoredBefore(100, 10)).toEqual([]);
  });

  it('lists a track once, by its oldest candidate', () => {
    const { store } = memoryStore();
    store.saveResolution(
      resolution({
        candidates: [
          testCandidate(videoId(1), { factsFetchedAt: 400 }),
          testCandidate(videoId(2), { factsFetchedAt: 200 }),
        ],
      }),
    );
    store.saveResolution(
      resolution({
        track: testTrack(2),
        candidates: [testCandidate(videoId(3), { factsFetchedAt: 300 })],
      }),
    );
    expect(store.listTracksScoredBefore(1_000, 10)).toEqual([testTrack(1).uri, testTrack(2).uri]);
  });
});

describe('sync offsets', () => {
  it('knows none until one is set, then reads it back exactly', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    expect(store.getOffset(track.uri, videoId(1))).toBeNull();
    store.setOffset(track, videoId(1), 12.345, 5_000);
    expect(store.getOffset(track.uri, videoId(1))).toEqual({ seconds: 12.345, at: 5_000 });
    // Setting one is a say in the track: it is known from then on, like a pin.
    expect(store.getTrack(track.uri)?.track).toEqual(track);
  });

  it('keeps negative offsets, 0, and the limits', () => {
    const { store } = memoryStore();
    const values = [-30.5, 0, MAX_OFFSET_SECONDS, -MAX_OFFSET_SECONDS, 0.001];
    values.forEach((seconds, n) => {
      store.setOffset(testTrack(1), videoId(n), seconds, n);
    });
    values.forEach((seconds, n) => {
      expect(store.getOffset(testTrack(1).uri, videoId(n))).toEqual({ seconds, at: n });
    });
  });

  it('replaces an offset, and keeps them apart per track and per video', () => {
    const { store } = memoryStore();
    store.setOffset(testTrack(1), videoId(1), 1, 1);
    store.setOffset(testTrack(1), videoId(2), 2, 2);
    store.setOffset(testTrack(2), videoId(1), 3, 3);
    store.setOffset(testTrack(1), videoId(1), 4.5, 4);
    expect(store.getOffset(testTrack(1).uri, videoId(1))).toEqual({ seconds: 4.5, at: 4 });
    expect(store.getOffset(testTrack(1).uri, videoId(2))).toEqual({ seconds: 2, at: 2 });
    expect(store.getOffset(testTrack(2).uri, videoId(1))).toEqual({ seconds: 3, at: 3 });
  });

  it('clears one offset only', () => {
    const { store } = memoryStore();
    store.setOffset(testTrack(1), videoId(1), 1, 1);
    store.setOffset(testTrack(1), videoId(2), 2, 2);
    expect(store.clearOffset(testTrack(1).uri, videoId(1))).toBe(true);
    expect(store.clearOffset(testTrack(1).uri, videoId(1))).toBe(false);
    expect(store.clearOffset(testTrack(99).uri, videoId(1))).toBe(false);
    expect(store.getOffset(testTrack(1).uri, videoId(1))).toBeNull();
    expect(store.getOffset(testTrack(1).uri, videoId(2))).toEqual({ seconds: 2, at: 2 });
  });

  it('reads all of a track’s offsets at once, by video', () => {
    const { store } = memoryStore();
    expect(store.getOffsets(testTrack(1).uri)).toEqual(new Map());
    store.setOffset(testTrack(1), videoId(2), 2, 2);
    store.setOffset(testTrack(1), videoId(1), -1.5, 1);
    store.setOffset(testTrack(2), videoId(3), 3, 3);
    expect(store.getOffsets(testTrack(1).uri)).toEqual(
      new Map([
        [videoId(1), { seconds: -1.5, at: 1 }],
        [videoId(2), { seconds: 2, at: 2 }],
      ]),
    );
    expect(store.getOffsets(testTrack(2).uri)).toEqual(
      new Map([[videoId(3), { seconds: 3, at: 3 }]]),
    );
  });

  it('outlives every resolution, the pin coming and going, and "wrong video"', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    store.setOffset(track, videoId(1), 9, 1);
    store.saveResolution(resolution({ track }));
    store.saveResolution(resolution({ track, candidates: [], chosenVideoId: null, at: 11_000 }));
    store.recordNoMatch(track, { reason: 'none-left', detail: null, at: 12_000 });
    store.pinVideo(track, videoId(1), 13_000);
    store.unpinVideo(track.uri);
    store.rejectVideo(track, videoId(1), 14_000);
    expect(store.getOffset(track.uri, videoId(1))).toEqual({ seconds: 9, at: 1 });
  });

  it('refuses an offset, a video or a time that does not fit, and writes nothing', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    const bad: [string, number, number][] = [
      [videoId(1), Number.NaN, 1],
      [videoId(1), Number.POSITIVE_INFINITY, 1],
      [videoId(1), MAX_OFFSET_SECONDS + 0.001, 1],
      [videoId(1), -MAX_OFFSET_SECONDS - 0.001, 1],
      [videoId(1), '1' as unknown as number, 1],
      [videoId(1), 1, -1],
      [videoId(1), 1, 1.5],
      ['', 1, 1],
    ];
    for (const [id, seconds, at] of bad) {
      expect(() => {
        store.setOffset(track, id, seconds, at);
      }).toThrow(TypeError);
    }
    expect(() => {
      store.setOffset(testTrack(1, { uri: '' }), videoId(1), 1, 1);
    }).toThrow(/track: uri/);
    expect(store.getTrack(track.uri)).toBeNull();
    expect(() => store.getOffset('', videoId(1))).toThrow(TypeError);
    expect(() => store.clearOffset(track.uri, '')).toThrow(TypeError);
  });

  it('names the field, never the value, in what it throws', () => {
    const { store } = memoryStore();
    expect(() => {
      store.setOffset(testTrack(1), videoId(1), 1e9, 1);
    }).toThrow('store: seconds does not fit its type');
  });
});

describe('what to show with a song', () => {
  const COVER = { cover: true, lyrics: null, lyricsShiftSeconds: 0 };

  it('is nothing until something is chosen, then read back exactly', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    expect(store.getSongOptions(track.uri)).toBeNull();
    const options = { cover: false, lyrics: true, lyricsShiftSeconds: -1.25 };
    store.setSongOptions(track, options, 5_000);
    expect(store.getSongOptions(track.uri)).toEqual({ options, at: 5_000 });
    store.setSongOptions(track, COVER, 6_000);
    expect(store.getSongOptions(track.uri)).toEqual({ options: COVER, at: 6_000 });
    expect(store.getSongOptions(testTrack(2).uri)).toBeNull();
    expect(store.getTrack(track.uri)?.track).toEqual(track);
  });

  it('is forgotten when no choice is left, and leaves a song never chosen for unknown', () => {
    const { store } = memoryStore();
    store.setSongOptions(testTrack(1), COVER, 1);
    store.setSongOptions(testTrack(1), NO_SONG_OPTIONS, 2);
    expect(store.getSongOptions(testTrack(1).uri)).toBeNull();
    store.setSongOptions(testTrack(2), NO_SONG_OPTIONS, 3);
    expect(store.getTrack(testTrack(2).uri)).toBeNull();
  });

  it('outlives a resolution and the 30-day deletes', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    store.setSongOptions(track, COVER, 1);
    store.saveResolution(resolution({ track }));
    store.deleteVideoFactsFetchedBefore(1e12);
    expect(store.getSongOptions(track.uri)?.options).toEqual(COVER);
  });

  it('refuses what does not fit, and writes nothing', () => {
    const { store } = memoryStore();
    const track = testTrack(1);
    for (const bad of [
      { ...COVER, cover: 1 as unknown as boolean },
      { ...COVER, lyricsShiftSeconds: MAX_LYRICS_SHIFT_SECONDS + 1 },
      { ...COVER, lyricsShiftSeconds: Number.NaN },
    ]) {
      expect(() => {
        store.setSongOptions(track, bad, 1);
      }).toThrow(TypeError);
    }
    expect(() => {
      store.setSongOptions(track, COVER, -1);
    }).toThrow(TypeError);
    expect(store.getTrack(track.uri)).toBeNull();
  });
});

describe('what a write refuses', () => {
  it('refuses a candidate that does not fit, and writes nothing of the call', () => {
    const { store } = memoryStore();
    const bad = [
      testCandidate(videoId(2), { score: Number.NaN }),
      testCandidate(videoId(2), { confidence: 1.5 }),
      testCandidate(videoId(2), { kind: 'short' as never }),
      testCandidate(videoId(2), { rejected: 'boring' as never }),
      testCandidate(videoId(2), { sources: ['spotify' as never] }),
      testCandidate(videoId(2), { reasons: [{ code: '', points: 1, detail: null }] }),
      testCandidate(videoId(2), { searchRank: -1 }),
      testCandidate(videoId(2), { factsFetchedAt: 1.5 }),
      testCandidate(''),
    ];
    for (const candidate of bad) {
      expect(() => {
        store.saveResolution(resolution({ candidates: [testCandidate(videoId(1)), candidate] }));
      }).toThrow(TypeError);
    }
    expect(store.getTrack(testTrack(1).uri)).toBeNull();
  });

  it('refuses the same video twice in one ranking', () => {
    const { store } = memoryStore();
    expect(() => {
      store.saveResolution(
        resolution({ candidates: [testCandidate(videoId(1)), testCandidate(videoId(1))] }),
      );
    }).toThrow(/appears twice/);
  });

  it('refuses channels or a count of queries that do not fit', () => {
    const { store } = memoryStore();
    const bad: unknown[] = [
      resolution({ queriesRun: -1 }),
      resolution({ queriesRun: 1.5 }),
      { ...resolution(), officialChannels: undefined },
      resolution({ officialChannels: [{ channelId: '', source: 'musicbrainz' }] }),
      rescored({ officialChannels: [{ channelId: 'UCx', source: 'youtube' as 'wikidata' }] }),
    ];
    for (const value of bad) {
      expect(() => {
        store.saveResolution(value as FoundResolution);
      }).toThrow(TypeError);
    }
    expect(store.getTrack(testTrack(1).uri)).toBeNull();
  });

  it('refuses a track that does not fit', () => {
    const { store } = memoryStore();
    expect(() => {
      store.saveResolution(resolution({ track: testTrack(1, { uri: '' }) }));
    }).toThrow(/track: uri/);
    expect(() => {
      store.pinVideo(testTrack(1, { kind: 'episode' as never }), videoId(1), 1);
    }).toThrow(/track: kind/);
    expect(() =>
      store.enqueue(testTrack(1, { durationSeconds: Number.POSITIVE_INFINITY }), 1),
    ).toThrow(/durationSeconds/);
  });

  it('refuses times that are not whole epoch milliseconds', () => {
    const { store } = memoryStore();
    for (const at of [-1, 1.5, Number.NaN, 2 ** 53]) {
      expect(() => {
        store.pinVideo(testTrack(1), videoId(1), at);
      }).toThrow(TypeError);
      expect(() => {
        store.saveResolution(resolution({ at }));
      }).toThrow(TypeError);
    }
  });

  it('names the field, never the value, in what it throws', () => {
    const { store } = memoryStore();
    const track = testTrack(1, { durationSeconds: -5 });
    let message = '';
    try {
      store.saveResolution(resolution({ track }));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe('store: track: durationSeconds does not fit its type');
    for (const secret of [track.uri, track.name, track.artist, track.album]) {
      expect(message).not.toContain(secret);
    }
  });
});

describe('video facts', () => {
  it('reads back many at once, and only those it has', () => {
    const { store } = memoryStore();
    const facts = [testFacts(videoId(1), 100), testFacts(videoId(2), 200)];
    store.upsertVideoFacts(facts);

    const found = store.getVideoFacts([videoId(2), videoId(1), videoId(3), videoId(1)]);
    expect([...found.keys()].sort()).toEqual([videoId(1), videoId(2)]);
    expect(found.get(videoId(1))).toEqual(facts[0]);
    expect(found.get(videoId(2))).toEqual(facts[1]);
    expect(store.getVideoFacts([]).size).toBe(0);
  });

  it('round-trips nulls and every flag, both ways', () => {
    const { store } = memoryStore();
    const unusual = testFacts(videoId(1), 100, {
      durationSeconds: null,
      viewCount: null,
      categoryId: null,
      publishedAt: null,
      description: '',
      embeddable: false,
      ageRestricted: true,
      regionBlocked: true,
      live: true,
      licensedContent: false,
      madeForKids: true,
    });
    const usual = testFacts(videoId(2), 100, { viewCount: 0, durationSeconds: 0.5 });
    store.upsertVideoFacts([unusual, usual]);
    const found = store.getVideoFacts([videoId(1), videoId(2)]);
    expect(found.get(videoId(1))).toEqual(unusual);
    expect(found.get(videoId(2))).toEqual(usual);
  });

  it('replaces facts with newer ones, never with older ones', () => {
    const { store } = memoryStore();
    store.upsertVideoFacts([testFacts(videoId(1), 200, { viewCount: 2 })]);
    store.upsertVideoFacts([testFacts(videoId(1), 100, { viewCount: 1 })]);
    expect(store.getVideoFacts([videoId(1)]).get(videoId(1))?.viewCount).toBe(2);
    store.upsertVideoFacts([testFacts(videoId(1), 300, { viewCount: 3, madeForKids: true })]);
    expect(store.getVideoFacts([videoId(1)]).get(videoId(1))).toMatchObject({
      viewCount: 3,
      madeForKids: true,
      fetchedAt: 300,
    });
  });

  it('refuses a batch with one bad record, writing none of it', () => {
    const { store } = memoryStore();
    const bad = [
      testFacts(videoId(2), 100, { viewCount: 1.5 }),
      testFacts(videoId(2), 100, { embeddable: 1 as never }),
      testFacts(videoId(2), 100, { licensedContent: undefined as never }),
      testFacts(videoId(2), 100, { madeForKids: null as never }),
      testFacts(videoId(2), -1),
      testFacts(videoId(2), 100, { durationSeconds: -3 }),
    ];
    for (const facts of bad) {
      expect(() => {
        store.upsertVideoFacts([testFacts(videoId(1), 100), facts]);
      }).toThrow(TypeError);
    }
    expect(store.getVideoFacts([videoId(1), videoId(2)]).size).toBe(0);
  });

  it('lists the ids to refresh, oldest first, up to the limit', () => {
    const { store } = memoryStore();
    store.upsertVideoFacts([
      testFacts(videoId(1), 300),
      testFacts(videoId(2), 100),
      testFacts(videoId(3), 200),
      testFacts(videoId(4), 400),
    ]);
    expect(store.listVideoIdsFetchedBefore(400, 10)).toEqual([videoId(2), videoId(3), videoId(1)]);
    expect(store.listVideoIdsFetchedBefore(400, 2)).toEqual([videoId(2), videoId(3)]);
    expect(store.listVideoIdsFetchedBefore(100, 10)).toEqual([]);
    expect(() => store.listVideoIdsFetchedBefore(400, -1)).toThrow(TypeError);
  });
});

describe('the 30-day rule', () => {
  const now = 100 * DAY_MS;
  const cutoff = now - YOUTUBE_DATA_MAX_AGE_MS;
  const old = cutoff - DAY_MS;
  const fresh = cutoff + DAY_MS;

  /** Track 1 chose an old video; track 2 found nothing; every kind of row is there. */
  function populated() {
    const made = memoryStore();
    const { store } = made;
    store.upsertVideoFacts([testFacts(videoId(1), old), testFacts(videoId(2), fresh)]);
    store.saveResolution({
      track: testTrack(1),
      candidates: [
        testCandidate(videoId(1), { factsFetchedAt: old }),
        testCandidate(videoId(2), { factsFetchedAt: fresh }),
        // Found by a free source and scored without YouTube's facts: none of it is YouTube's.
        testCandidate(videoId(3), { factsFetchedAt: null, sources: ['theaudiodb'] }),
        // Facts since refreshed, but this candidate was scored with the old ones.
        testCandidate(videoId(4), { factsFetchedAt: old }),
      ],
      chosenVideoId: videoId(1),
      at: old,
      how: 'found',
      officialChannels: CHANNELS,
      queriesRun: 2,
    });
    store.upsertVideoFacts([testFacts(videoId(4), fresh)]);
    store.pinVideo(testTrack(1), videoId(5), old);
    store.rejectVideo(testTrack(1), videoId(6), old);
    store.recordNoMatch(testTrack(2), { reason: 'nothing-found', detail: null, at: old });
    store.markUnplayable(videoId(1), 150, old);
    // The user's offsets for the chosen video, which is old, and for one with no facts at all.
    store.setOffset(testTrack(1), videoId(1), 3.5, old);
    store.setOffset(testTrack(1), videoId(3), -2, old);
    return made;
  }

  it('deletes old facts and every candidate scored with them', () => {
    const { store } = populated();
    expect(store.deleteVideoFactsFetchedBefore(cutoff)).toEqual({ facts: 1, candidates: 2 });

    expect([...store.getVideoFacts([videoId(1), videoId(2), videoId(4)]).keys()].sort()).toEqual([
      videoId(2),
      videoId(4),
    ]);
    expect(store.getTrack(testTrack(1).uri)?.candidates.map((c) => c.videoId)).toEqual([
      videoId(2),
      videoId(3),
    ]);
  });

  it("keeps ids and the user's decisions: chosen video, pin, rejections, offsets, negative entry, player failures", () => {
    const { store } = populated();
    store.deleteVideoFactsFetchedBefore(cutoff);
    expect(store.getOffset(testTrack(1).uri, videoId(1))).toEqual({ seconds: 3.5, at: old });
    expect(store.getOffset(testTrack(1).uri, videoId(3))).toEqual({ seconds: -2, at: old });

    const track = store.getTrack(testTrack(1).uri);
    expect(track?.track).toEqual(testTrack(1));
    expect(track?.chosenVideoId).toBe(videoId(1));
    expect(track?.pin).toEqual({ videoId: videoId(5), at: old });
    expect(track?.rejections).toEqual([{ videoId: videoId(6), at: old }]);
    expect(track?.resolvedAt).toBe(old);
    // What the free sources said, and how many searches were sent, are not YouTube's.
    expect(track?.officialChannels).toEqual(CHANNELS);
    expect(track?.queriesRun).toBe(2);
    expect(store.getTrack(testTrack(2).uri)?.noMatch?.reason).toBe('nothing-found');
    expect(store.getUnplayable([videoId(1)]).get(videoId(1))).toEqual({ code: 150, at: old });
  });

  it('is a no-op the second time, and deletes everything with a late enough cutoff', () => {
    const { store } = populated();
    store.deleteVideoFactsFetchedBefore(cutoff);
    expect(store.deleteVideoFactsFetchedBefore(cutoff)).toEqual({ facts: 0, candidates: 0 });
    expect(store.deleteVideoFactsFetchedBefore(now)).toEqual({ facts: 2, candidates: 1 });
    expect(store.getTrack(testTrack(1).uri)?.candidates.map((c) => c.videoId)).toEqual([
      videoId(3),
    ]);
  });

  it('forgets videos YouTube no longer returns, whatever their age or source', () => {
    const { store } = populated();
    expect(store.forgetVideos([videoId(2), videoId(3), videoId(1)])).toEqual({
      facts: 2,
      candidates: 3,
      choicesCleared: 1,
    });
    const track = store.getTrack(testTrack(1).uri);
    expect(track?.candidates.map((c) => c.videoId)).toEqual([videoId(4)]);
    expect(track?.chosenVideoId).toBeNull();
    expect(track?.pin?.videoId).toBe(videoId(5));
    expect(track?.rejections).toHaveLength(1);
    expect(store.getUnplayable([videoId(1)]).size).toBe(1);
    // The user set them: if the video comes back (made public again, pinned), so do they.
    expect(store.getOffset(testTrack(1).uri, videoId(1))).toEqual({ seconds: 3.5, at: old });
    expect(store.getOffset(testTrack(1).uri, videoId(3))).toEqual({ seconds: -2, at: old });
    expect(store.forgetVideos([])).toEqual({ facts: 0, candidates: 0, choicesCleared: 0 });
  });

  it('the refresh lists point at exactly what the backstop would delete', () => {
    const { store } = populated();
    expect(store.listVideoIdsFetchedBefore(cutoff, 10)).toEqual([videoId(1)]);
    expect(store.listTracksScoredBefore(cutoff, 10)).toEqual([testTrack(1).uri]);
  });
});

describe('player failures', () => {
  it('marks, reads many, updates and clears', () => {
    const { store } = memoryStore();
    store.markUnplayable(videoId(1), 150, 1_000);
    store.markUnplayable(videoId(2), 100, 2_000);
    store.markUnplayable(videoId(1), 101, 3_000);

    const found = store.getUnplayable([videoId(1), videoId(2), videoId(3)]);
    expect(found).toEqual(
      new Map([
        [videoId(1), { code: 101, at: 3_000 }],
        [videoId(2), { code: 100, at: 2_000 }],
      ]),
    );
    expect(store.clearUnplayable(videoId(1))).toBe(true);
    expect(store.clearUnplayable(videoId(1))).toBe(false);
    expect(store.getUnplayable([videoId(1)]).size).toBe(0);
    expect(store.getUnplayable([]).size).toBe(0);
    expect(() => {
      store.markUnplayable(videoId(1), 1.5, 1);
    }).toThrow(TypeError);
  });
});

describe('artists', () => {
  it('tells "never looked up" from "looked up, found nothing"', () => {
    const { store } = memoryStore();
    expect(store.getArtist('nobody')).toBeNull();
    const nothing = testArtist('nobody', {
      channels: [],
      musicbrainzId: null,
      wikidataId: null,
      theAudioDbId: null,
    });
    store.putArtist(nothing);
    expect(store.getArtist('nobody')).toEqual(nothing);
  });

  it('round-trips a record and replaces it', () => {
    const { store } = memoryStore();
    const artist = testArtist();
    store.putArtist(artist);
    expect(store.getArtist(artist.key)).toEqual(artist);

    const later = testArtist(artist.key, {
      channels: [{ channelId: 'UCtestchannel000000000003', source: 'theaudiodb' }],
      theAudioDbId: '000001',
      fetchedAt: 9_000,
    });
    store.putArtist(later);
    expect(store.getArtist(artist.key)).toEqual(later);
  });

  it('compares keys exactly as given', () => {
    const { store } = memoryStore();
    store.putArtist(testArtist('test sanatci'));
    expect(store.getArtist('Test Sanatci')).toBeNull();
  });

  it('deletes the records fetched before a time', () => {
    const { store } = memoryStore();
    store.putArtist(testArtist('a', { fetchedAt: 100 }));
    store.putArtist(testArtist('b', { fetchedAt: 200 }));
    expect(store.deleteArtistsFetchedBefore(150)).toBe(1);
    expect(store.getArtist('a')).toBeNull();
    expect(store.getArtist('b')).not.toBeNull();
  });

  it('refuses a record that does not fit', () => {
    const { store } = memoryStore();
    expect(() => {
      store.putArtist(
        testArtist('a', { channels: [{ channelId: 'x', source: 'youtube' as never }] }),
      );
    }).toThrow(/channels/);
    expect(() => {
      store.putArtist(testArtist('', {}));
    }).toThrow(/key/);
  });
});

describe('quota', () => {
  it('starts every day at zero and adds up atomically', () => {
    const { store } = memoryStore();
    expect(store.getQuota('2026-12-13')).toEqual({ searches: 0, units: 0 });
    expect(store.addQuota('2026-12-13', { searches: 1, units: 100 })).toEqual({
      searches: 1,
      units: 100,
    });
    expect(store.addQuota('2026-12-13', { units: 1 })).toEqual({ searches: 1, units: 101 });
    expect(store.addQuota('2026-12-13', { searches: 1 })).toEqual({ searches: 2, units: 101 });
    expect(store.addQuota('2026-12-13', {})).toEqual({ searches: 2, units: 101 });
    expect(store.getQuota('2026-12-13')).toEqual({ searches: 2, units: 101 });
    expect(store.getQuota('2026-12-14')).toEqual({ searches: 0, units: 0 });
  });

  it('counts a hundred searches exactly', () => {
    const { store } = memoryStore();
    for (let i = 0; i < 100; i += 1) store.addQuota('2026-12-13', { searches: 1, units: 100 });
    expect(store.getQuota('2026-12-13')).toEqual({ searches: 100, units: 10_000 });
  });

  it('rolls an addition back with the transaction around it', () => {
    const { store } = memoryStore();
    store.addQuota('2026-12-13', { searches: 1 });
    expect(() =>
      store.transaction(() => {
        store.addQuota('2026-12-13', { searches: 5 });
        throw new Error('the request was never sent');
      }),
    ).toThrow('never sent');
    expect(store.getQuota('2026-12-13').searches).toBe(1);
  });

  it('deletes the days before a day', () => {
    const { store } = memoryStore();
    for (const day of ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13']) {
      store.addQuota(day, { searches: 1 });
    }
    expect(store.deleteQuotaBefore('2026-12-12')).toBe(2);
    expect(store.getQuota('2026-12-11').searches).toBe(0);
    expect(store.getQuota('2026-12-12').searches).toBe(1);
  });

  it('refuses days that are not YYYY-MM-DD and amounts that are not counts', () => {
    const { store } = memoryStore();
    for (const day of ['2026-1-1', '13.12.2026', '', '2026-12-13T00:00']) {
      expect(() => store.getQuota(day)).toThrow(TypeError);
    }
    expect(() => store.addQuota('2026-12-13', { searches: -1 })).toThrow(/searches/);
    expect(() => store.addQuota('2026-12-13', { units: 0.5 })).toThrow(/units/);
  });
});

describe('the queue for tomorrow', () => {
  it('adds a track once; adding it again changes only its fields', () => {
    const { store } = memoryStore();
    expect(store.enqueue(testTrack(1), 100)).toBe('added');
    store.notePendingAttempt(testTrack(1).uri, 150);
    const renamed = testTrack(1, { name: 'Renamed' });
    expect(store.enqueue(renamed, 200)).toBe('already-queued');
    expect(store.listPending(10)).toEqual([
      { track: renamed, queuedAt: 100, attempts: 1, lastAttemptAt: 150 },
    ]);
    expect(store.countPending()).toBe(1);
  });

  it('lists the untried first, then the longest waiting', () => {
    const { store } = memoryStore();
    store.enqueue(testTrack(1), 100);
    store.enqueue(testTrack(2), 300);
    store.enqueue(testTrack(3), 200);
    store.enqueue(testTrack(4), 50);
    store.notePendingAttempt(testTrack(4).uri, 400);
    store.notePendingAttempt(testTrack(4).uri, 500);
    store.notePendingAttempt(testTrack(1).uri, 400);

    expect(store.listPending(10).map((entry) => entry.track.uri)).toEqual([
      testTrack(3).uri,
      testTrack(2).uri,
      testTrack(1).uri,
      testTrack(4).uri,
    ]);
    expect(store.listPending(2).map((entry) => entry.track.uri)).toEqual([
      testTrack(3).uri,
      testTrack(2).uri,
    ]);
    expect(store.listPending(10).at(-1)).toMatchObject({ attempts: 2, lastAttemptAt: 500 });
  });

  it('removes, and counts attempts only for queued tracks', () => {
    const { store } = memoryStore();
    store.enqueue(testTrack(1), 100);
    expect(store.removePending(testTrack(1).uri)).toBe(true);
    expect(store.removePending(testTrack(1).uri)).toBe(false);
    expect(store.notePendingAttempt(testTrack(1).uri, 1)).toBe(false);
    expect(store.countPending()).toBe(0);
    // The track itself is still known.
    expect(store.getTrack(testTrack(1).uri)?.track).toEqual(testTrack(1));
  });

  it('when full, refuses a new track if nothing has failed yet', () => {
    const { store } = memoryStore({ pendingCap: 3 });
    for (let n = 1; n <= 3; n += 1) expect(store.enqueue(testTrack(n), n)).toBe('added');
    expect(store.enqueue(testTrack(4), 10)).toBe('full');
    expect(store.countPending()).toBe(3);
    expect(store.getTrack(testTrack(4).uri)).toBeNull();
    // Already queued is not "full".
    expect(store.enqueue(testTrack(2), 11)).toBe('already-queued');
  });

  it('when full, makes room by dropping the entry that failed most, oldest first', () => {
    const { store } = memoryStore({ pendingCap: 3 });
    store.enqueue(testTrack(1), 1);
    store.enqueue(testTrack(2), 2);
    store.enqueue(testTrack(3), 3);
    store.notePendingAttempt(testTrack(2).uri, 5);
    store.notePendingAttempt(testTrack(3).uri, 5);

    expect(store.enqueue(testTrack(4), 10)).toBe('added');
    expect(store.listPending(10).map((entry) => entry.track.uri)).toEqual([
      testTrack(1).uri,
      testTrack(4).uri,
      testTrack(3).uri,
    ]);
  });

  it('has a default cap of PENDING_CAP', () => {
    const { store } = memoryStore();
    store.transaction(() => {
      for (let n = 1; n <= PENDING_CAP; n += 1) store.enqueue(testTrack(n), n);
    });
    expect(store.countPending()).toBe(PENDING_CAP);
    expect(store.enqueue(testTrack(PENDING_CAP + 1), 0)).toBe('full');
  });

  it('refuses a cap below one', () => {
    expect(() => memoryStore({ pendingCap: 0 })).toThrow(/pendingCap/);
  });
});

describe('settings', () => {
  it('stores any JSON value and reads it back', () => {
    const { store } = memoryStore();
    const values = [
      null,
      true,
      0,
      -1.5,
      'text with ş and İ',
      [],
      [1, 'two', { three: 3 }],
      { window: { x: 10, y: 20 }, latencyMs: 120, displays: ['a', 'b'] },
    ];
    values.forEach((value, index) => {
      store.setSetting(`key${String(index)}`, value);
    });
    values.forEach((value, index) => {
      expect(store.getSetting(`key${String(index)}`)).toEqual(value);
    });
  });

  it('replaces, deletes, and is undefined when absent', () => {
    const { store } = memoryStore();
    expect(store.getSetting('latency')).toBeUndefined();
    store.setSetting('latency', 100);
    store.setSetting('latency', 150);
    expect(store.getSetting('latency')).toBe(150);
    expect(store.deleteSetting('latency')).toBe(true);
    expect(store.deleteSetting('latency')).toBe(false);
    expect(store.getSetting('latency')).toBeUndefined();
  });

  it('refuses an empty key and a value that is not JSON', () => {
    const { store } = memoryStore();
    expect(() => {
      store.setSetting('', 1);
    }).toThrow(TypeError);
    expect(() => {
      store.setSetting('x', undefined as never);
    }).toThrow(/not JSON/);
  });
});

describe('damaged rows', () => {
  /** A track with two good candidates, saved properly, for the tests to damage. */
  function withTrack() {
    const made = memoryStore();
    made.store.saveResolution(resolution());
    return made;
  }

  const damage = (db: Database.Database, sql: string, ...params: unknown[]): void => {
    db.prepare(sql).run(...params);
  };

  it('skips a candidate whose reasons are not JSON, and keeps the others', () => {
    const { db, store, damage: reported } = withTrack();
    damage(db, `UPDATE candidates SET reasons = '[{"code": ' WHERE video_id = ?`, videoId(1));
    expect(store.getTrack(testTrack(1).uri)?.candidates.map((c) => c.videoId)).toEqual([
      videoId(2),
    ]);
    expect(reported).toEqual([{ table: 'candidates', field: 'reasons' }]);
  });

  it('skips candidates with JSON of the wrong shape, or a kind it does not know', () => {
    const { db, store, damage: reported } = withTrack();
    damage(db, `UPDATE candidates SET sources = '["spotify"]' WHERE video_id = ?`, videoId(1));
    damage(db, `UPDATE candidates SET kind = 'short' WHERE video_id = ?`, videoId(2));
    expect(store.getTrack(testTrack(1).uri)?.candidates).toEqual([]);
    expect(reported).toEqual([
      { table: 'candidates', field: 'sources' },
      { table: 'candidates', field: 'kind' },
    ]);
  });

  it('treats a track whose own fields are damaged as unknown', () => {
    const { db, store, damage: reported } = withTrack();
    damage(db, `UPDATE tracks SET kind = 'podcast'`);
    expect(store.getTrack(testTrack(1).uri)).toBeNull();
    expect(reported).toEqual([{ table: 'tracks', field: 'kind' }]);
  });

  it('reads damaged channels or a damaged count of queries as none, and keeps the track', () => {
    const { db, store, damage: reported } = withTrack();
    damage(db, `UPDATE tracks SET official_channels = '[{"channelId": 5}]', queries_run = -1`);
    const track = store.getTrack(testTrack(1).uri);
    expect(track).toMatchObject({ officialChannels: [], queriesRun: 0 });
    expect(track?.candidates).toHaveLength(2);
    expect(reported).toEqual([
      { table: 'tracks', field: 'officialChannels' },
      { table: 'tracks', field: 'queriesRun' },
    ]);
  });

  it('drops a damaged negative entry and keeps the track', () => {
    const { db, store, damage: reported } = withTrack();
    store.recordNoMatch(testTrack(1), { reason: 'offline', detail: null, at: 1 });
    damage(db, `UPDATE tracks SET no_match_reason = 'gremlins'`);
    const track = store.getTrack(testTrack(1).uri);
    expect(track?.noMatch).toBeNull();
    expect(track?.candidates).toHaveLength(2);
    expect(reported).toEqual([{ table: 'tracks', field: 'noMatch' }]);
  });

  it('skips a damaged rejection', () => {
    const { db, store, damage: reported } = withTrack();
    store.rejectVideo(testTrack(1), videoId(1), 1);
    store.rejectVideo(testTrack(1), videoId(2), 2);
    damage(db, `UPDATE rejections SET rejected_at = -5 WHERE video_id = ?`, videoId(1));
    expect(store.getTrack(testTrack(1).uri)?.rejections).toEqual([{ videoId: videoId(2), at: 2 }]);
    expect(reported).toEqual([{ table: 'rejections', field: 'at' }]);
  });

  it('skips a damaged offset', () => {
    const { db, store, damage: reported } = withTrack();
    store.setOffset(testTrack(1), videoId(1), 1, 1);
    store.setOffset(testTrack(1), videoId(2), 2, 2);
    store.setOffset(testTrack(1), videoId(3), 3, 3);
    damage(db, `UPDATE offsets SET seconds = 1e9 WHERE video_id = ?`, videoId(1));
    damage(db, `UPDATE offsets SET set_at = -1 WHERE video_id = ?`, videoId(2));
    expect(store.getOffset(testTrack(1).uri, videoId(1))).toBeNull();
    expect(store.getOffset(testTrack(1).uri, videoId(2))).toBeNull();
    expect(store.getOffset(testTrack(1).uri, videoId(3))).toEqual({ seconds: 3, at: 3 });
    expect(reported).toEqual([
      { table: 'offsets', field: 'seconds' },
      { table: 'offsets', field: 'at' },
    ]);
    reported.length = 0;
    expect(store.getOffsets(testTrack(1).uri)).toEqual(
      new Map([[videoId(3), { seconds: 3, at: 3 }]]),
    );
    expect(reported).toEqual([
      { table: 'offsets', field: 'seconds' },
      { table: 'offsets', field: 'at' },
    ]);
  });

  it('leaves a damaged track out of the list, and keeps the others whole', () => {
    const { db, store, damage: reported } = withTrack();
    store.saveResolution(resolution({ track: testTrack(2) }));
    damage(db, `UPDATE tracks SET kind = 'podcast' WHERE uri = ?`, testTrack(1).uri);
    damage(
      db,
      `UPDATE candidates SET kind = 'short' WHERE track_uri = ? AND video_id = ?`,
      testTrack(2).uri,
      videoId(2),
    );
    const listed = store.listTracks();
    expect(listed.map(({ track }) => track.uri)).toEqual([testTrack(2).uri]);
    expect(listed[0]?.candidates.map((candidate) => candidate.videoId)).toEqual([videoId(1)]);
    expect(reported).toEqual([
      { table: 'tracks', field: 'kind' },
      { table: 'candidates', field: 'kind' },
    ]);
  });

  it('skips damaged video facts', () => {
    const { db, store, damage: reported } = memoryStore();
    store.upsertVideoFacts([testFacts(videoId(1), 1), testFacts(videoId(2), 1)]);
    damage(db, `UPDATE video_facts SET embeddable = 7 WHERE video_id = ?`, videoId(1));
    damage(db, `UPDATE video_facts SET made_for_kids = -1 WHERE video_id = ?`, videoId(2));
    expect(store.getVideoFacts([videoId(1), videoId(2)]).size).toBe(0);
    expect(reported).toEqual([
      { table: 'video_facts', field: 'embeddable' },
      { table: 'video_facts', field: 'madeForKids' },
    ]);
  });

  it('treats an artist with damaged channels as never looked up', () => {
    const { db, store, damage: reported } = memoryStore();
    store.putArtist(testArtist('a'));
    damage(db, `UPDATE artists SET channels = '{'`);
    expect(store.getArtist('a')).toBeNull();
    expect(reported).toEqual([{ table: 'artists', field: 'channels' }]);
  });

  it('treats a damaged setting as absent', () => {
    const { db, store, damage: reported } = memoryStore();
    store.setSetting('a', { ok: true });
    damage(db, `UPDATE settings SET value = 'not json'`);
    expect(store.getSetting('a')).toBeUndefined();
    expect(reported).toEqual([{ table: 'settings', field: 'value' }]);
  });

  it('reads a negative quota count as zero', () => {
    const { db, store, damage: reported } = memoryStore();
    store.addQuota('2026-12-13', { searches: 3, units: 300 });
    damage(db, `UPDATE quota SET searches = -7`);
    expect(store.getQuota('2026-12-13')).toEqual({ searches: 0, units: 300 });
    expect(reported).toEqual([{ table: 'quota', field: 'counts' }]);
  });

  it('skips a queued track whose fields are damaged', () => {
    const { db, store, damage: reported } = memoryStore();
    store.enqueue(testTrack(1), 1);
    store.enqueue(testTrack(2), 2);
    damage(db, `UPDATE tracks SET duration_seconds = -1 WHERE uri = ?`, testTrack(1).uri);
    expect(store.listPending(10).map((entry) => entry.track.uri)).toEqual([testTrack(2).uri]);
    expect(store.countPending()).toBe(2);
    expect(reported).toEqual([{ table: 'pending', field: 'durationSeconds' }]);
  });

  it('skips a damaged player failure', () => {
    const { db, store, damage: reported } = memoryStore();
    store.markUnplayable(videoId(1), 150, 1);
    damage(db, `UPDATE player_failures SET failed_at = -1`);
    expect(store.getUnplayable([videoId(1)]).size).toBe(0);
    expect(reported).toEqual([{ table: 'player_failures', field: 'at' }]);
  });

  it('works without anyone listening for damage', () => {
    const { db } = memoryStore();
    const store = createSqliteStore(db);
    store.setSetting('a', 1);
    damage(db, `UPDATE settings SET value = '{'`);
    expect(store.getSetting('a')).toBeUndefined();
  });
});

describe('transactions', () => {
  it('commits everything together, nested or not, and returns the value', () => {
    const { store } = memoryStore();
    const result = store.transaction(() => {
      store.setSetting('a', 1);
      store.transaction(() => {
        store.setSetting('b', 2);
      });
      return 'done';
    });
    expect(result).toBe('done');
    expect([store.getSetting('a'), store.getSetting('b')]).toEqual([1, 2]);
  });

  it('rolls everything back when the work throws', () => {
    const { store } = memoryStore();
    expect(() =>
      store.transaction(() => {
        store.setSetting('a', 1);
        store.saveResolution(resolution());
        store.enqueue(testTrack(2), 1);
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(store.getSetting('a')).toBeUndefined();
    expect(store.getTrack(testTrack(1).uri)).toBeNull();
    expect(store.countPending()).toBe(0);
  });
});

describe('the database itself', () => {
  it('describes a memory database at the current schema', () => {
    const { store } = memoryStore();
    expect(store.describe()).toEqual({
      userVersion: SCHEMA_VERSION,
      journalMode: 'memory',
      sqliteVersion: expect.stringMatching(/^3\.\d+\.\d+$/) as unknown,
    });
  });

  it('enforces foreign keys', () => {
    const { db } = memoryStore();
    expect(() =>
      db.prepare(`INSERT INTO pending (track_uri, queued_at) VALUES ('spotify:track:x', 1)`).run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it('closes once, and refuses work afterwards', () => {
    const { store } = memoryStore();
    store.close();
    store.close();
    expect(() => store.getSetting('a')).toThrow();
  });
});

describe('lyrics', () => {
  const uri = testTrack(1).uri;

  it('keeps them by track, "none" included, until they are old', () => {
    const { db, store, damage } = memoryStore();
    expect(store.getLyrics(uri)).toBeNull();
    store.putLyrics(uri, { status: 'synced', lines: [{ at: 1.5, text: 'bir' }] }, 1_000);
    expect(store.getLyrics(uri)).toEqual({
      lyrics: { status: 'synced', lines: [{ at: 1.5, text: 'bir' }] },
      fetchedAt: 1_000,
    });
    store.putLyrics(uri, { status: 'none' }, 2_000);
    expect(store.getLyrics(uri)).toEqual({ lyrics: { status: 'none' }, fetchedAt: 2_000 });
    expect(store.deleteLyricsFetchedBefore(2_000)).toBe(0);
    expect(store.deleteLyricsFetchedBefore(2_001)).toBe(1);
    expect(store.getLyrics(uri)).toBeNull();

    // A damaged row reads as "never looked up".
    store.putLyrics(uri, { status: 'none' }, 3_000);
    db.prepare(`UPDATE lyrics SET lyrics = '{"status":"synced"}'`).run();
    expect(store.getLyrics(uri)).toBeNull();
    expect(damage).toEqual([{ table: 'lyrics', field: 'lyrics' }]);
  });

  it('refuses what is not lyrics', () => {
    const { store } = memoryStore();
    expect(() => {
      store.putLyrics(uri, { status: 'plain', lines: [] }, 1);
    }).toThrow(TypeError);
  });
});

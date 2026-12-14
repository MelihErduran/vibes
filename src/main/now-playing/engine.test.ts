import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INITIAL_SNAPSHOT,
  parseNowPlayingSnapshot,
  type NowPlayingSnapshot,
  type TrackInfo,
  type UnavailableReason,
} from '@shared/now-playing';
import { SOURCE_FAILED_GRACE_MS, createNowPlayingEngine, type NowPlayingEngine } from './engine';
import type { ClockEvent } from './song-clock';
import type { NowPlayingSample, NowPlayingSource, PlayerState } from './source';

/** Any fixed wall-clock time will do. */
const T0 = Date.UTC(2026, 11, 13, 20);

function song(id: string): TrackInfo {
  return {
    uri: `spotify:track:${id}`,
    kind: 'track',
    name: `Song ${id}`,
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    durationSeconds: 200,
    artworkUrl: `https://i.scdn.co/image/${id}`,
  };
}

const A = song('A');
const B = song('B');

function reading(
  at: number,
  position: number,
  state: PlayerState = 'playing',
  track: TrackInfo = A,
): NowPlayingSample {
  return { kind: 'track', track, state, position, at };
}

function gone(at: number, reason: Exclude<UnavailableReason, 'starting'>): NowPlayingSample {
  return { kind: 'unavailable', reason, at };
}

/** A source the test drives: it records what the engine asks of it and emits what it is told. */
function fakeSource() {
  const calls = { start: 0, stop: 0, pollNow: 0 };
  let listener: ((sample: NowPlayingSample) => void) | null = null;
  /** Kept after `stop()`, to play a source that keeps talking when it should not. */
  let lastListener: ((sample: NowPlayingSample) => void) | null = null;
  const source: NowPlayingSource = {
    start(onSample) {
      calls.start += 1;
      listener = onSample;
      lastListener = onSample;
    },
    stop() {
      calls.stop += 1;
      listener = null;
    },
    pollNow() {
      calls.pollNow += 1;
    },
  };
  return {
    source,
    calls,
    emit: (sample: NowPlayingSample): void => {
      if (listener === null) throw new Error('the source is not started');
      listener(sample);
    },
    emitAfterStop: (sample: NowPlayingSample): void => {
      lastListener?.(sample);
    },
  };
}

/** An engine on a fake source, with everything it reported. Every snapshot is checked on the way. */
function setup(hooks: { onClockEvent?: (event: ClockEvent) => void } = {}) {
  const fake = fakeSource();
  const snapshots: NowPlayingSnapshot[] = [];
  const events: ClockEvent[] = [];
  const samples: NowPlayingSample[] = [];
  const engine: NowPlayingEngine = createNowPlayingEngine({
    source: fake.source,
    onSnapshot: (snapshot) => {
      // What the preload does with every pushed snapshot: one that fails is dropped.
      expect(parseNowPlayingSnapshot(snapshot)).toEqual(snapshot);
      snapshots.push(snapshot);
    },
    onClockEvent: (event) => {
      events.push(event);
      hooks.onClockEvent?.(event);
    },
    onSample: (sample) => samples.push(sample),
  });
  return { ...fake, engine, snapshots, events, samples };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the now-playing engine', () => {
  it('starts at the initial snapshot and starts the source', () => {
    const { engine, calls, snapshots } = setup();
    expect(engine.current()).toBe(INITIAL_SNAPSHOT);
    engine.start();
    expect(calls.start).toBe(1);
    expect(snapshots).toEqual([]);
  });

  it('pushes the first reading, with its last event', () => {
    const { engine, emit, snapshots, events, samples } = setup();
    engine.start();
    emit(reading(T0, 10));

    expect(events.map((event) => event.type)).toEqual(['found', 'track']);
    expect(samples).toEqual([reading(T0, 10)]);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toEqual({
      playback: { status: 'track', track: A, anchor: { position: 10, at: T0, playing: true } },
      lastEvent: { type: 'track', at: T0 },
    });
    expect(engine.current()).toBe(snapshots[0]);
  });

  it('pushes nothing for readings that change nothing', () => {
    const { engine, emit, snapshots, samples } = setup();
    engine.start();
    emit(reading(T0, 10));
    const first = engine.current();

    emit(reading(T0, 10)); // a duplicate
    for (let i = 1; i <= 8; i += 1) emit(reading(T0 + i * 250, 10 + i * 0.25)); // on the line

    expect(snapshots).toHaveLength(1);
    expect(engine.current()).toBe(first);
    expect(samples).toHaveLength(10);
  });

  it('pushes once for each play, pause, seek and track change, with that event as the last', () => {
    const { engine, emit, snapshots } = setup();
    engine.start();
    const pushedAfter = (sample: NowPlayingSample): NowPlayingSnapshot[] => {
      const before = snapshots.length;
      emit(sample);
      return snapshots.slice(before);
    };

    emit(reading(T0, 10));
    expect(pushedAfter(reading(T0 + 250, 10.25))).toEqual([]);

    const paused = pushedAfter(reading(T0 + 500, 10.5, 'paused'));
    expect(paused).toHaveLength(1);
    expect(paused[0]?.lastEvent).toEqual({ type: 'pause', at: T0 + 500 });

    expect(pushedAfter(reading(T0 + 1000, 10.5, 'paused'))).toEqual([]);

    const played = pushedAfter(reading(T0 + 1500, 10.5));
    expect(played).toHaveLength(1);
    expect(played[0]?.lastEvent).toEqual({ type: 'play', at: T0 + 1500 });

    const seeked = pushedAfter(reading(T0 + 1750, 60));
    expect(seeked).toHaveLength(1);
    expect(seeked[0]?.lastEvent).toEqual({ type: 'seek', at: T0 + 1750 });
    expect(seeked[0]?.playback).toMatchObject({ anchor: { position: 60, at: T0 + 1750 } });

    const next = pushedAfter(reading(T0 + 2000, 0, 'playing', B));
    expect(next).toHaveLength(1);
    expect(next[0]?.lastEvent).toEqual({ type: 'track', at: T0 + 2000 });
    expect(next[0]?.playback).toMatchObject({ status: 'track', track: B });
  });

  it('keeps the last event while later changes bring none', () => {
    const { engine, emit, snapshots, events } = setup();
    engine.start();
    emit({ kind: 'idle', reason: 'no-track', state: 'stopped', at: T0 });
    expect(events.map((event) => event.type)).toEqual(['found']);

    // No track to an ad is not a track change: the playback changes, with no event.
    emit({ kind: 'idle', reason: 'ad', state: 'playing', at: T0 + 1000 });
    expect(events).toHaveLength(1);
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]).toEqual({
      playback: { status: 'idle', reason: 'ad' },
      lastEvent: { type: 'found', at: T0 },
    });
  });

  it('forwards pollNow to the source while it runs, and only then', () => {
    const { engine, calls } = setup();
    engine.pollNow();
    expect(calls.pollNow).toBe(0);
    engine.start();
    engine.pollNow();
    engine.pollNow();
    expect(calls.pollNow).toBe(2);
    engine.stop();
    engine.pollNow();
    expect(calls.pollNow).toBe(2);
  });
});

describe('the grace period for a failing source', () => {
  it('holds a failure back, and forgets it when the source reads again', () => {
    const { engine, emit, snapshots, events, samples } = setup();
    engine.start();
    emit(reading(T0, 10));
    const before = engine.current();

    emit(gone(T0 + 300, 'source-failed'));
    vi.advanceTimersByTime(1_400);
    emit(reading(T0 + 1_700, 11.7)); // the restarted helper: nothing was lost
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS * 2);

    expect(snapshots).toHaveLength(1);
    expect(engine.current()).toBe(before);
    expect(events.map((event) => event.type)).toEqual(['found', 'track']);
    expect(samples.some((sample) => sample.kind === 'unavailable')).toBe(false);
  });

  it('hands the failure to the clock as it was, once the grace has run out', () => {
    const { engine, emit, snapshots, events, samples } = setup();
    engine.start();
    emit(reading(T0, 10));
    emit(gone(T0 + 300, 'source-failed'));

    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS - 1);
    expect(snapshots).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(samples.at(-1)).toEqual(gone(T0 + 300, 'source-failed'));
    expect(events.at(-1)).toEqual({ type: 'lost', at: T0 + 300, reason: 'source-failed' });
    expect(snapshots).toHaveLength(2);
    expect(engine.current()).toEqual({
      playback: { status: 'unavailable', reason: 'source-failed' },
      lastEvent: { type: 'lost', at: T0 + 300 },
    });
  });

  it('does not restart the wait for a second failure during it', () => {
    const { engine, emit, snapshots } = setup();
    engine.start();
    emit(reading(T0, 10));
    emit(gone(T0 + 300, 'source-failed'));
    vi.advanceTimersByTime(2_000);
    emit(gone(T0 + 2_300, 'source-failed'));
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS - 2_000);

    expect(snapshots).toHaveLength(2);
    expect(engine.current().lastEvent).toEqual({ type: 'lost', at: T0 + 300 });
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS * 2);
    expect(snapshots).toHaveLength(2);
  });

  it.each(['not-running', 'not-authorized'] as const)('never holds back %s', (reason) => {
    const { engine, emit, snapshots, events } = setup();
    engine.start();
    emit(reading(T0, 10));
    emit(gone(T0 + 300, reason));

    expect(snapshots).toHaveLength(2);
    expect(events.at(-1)).toEqual({ type: 'lost', at: T0 + 300, reason });
    expect(engine.current().playback).toEqual({ status: 'unavailable', reason });
  });

  it('lets a failure straight through while Spotify is already unreadable', () => {
    const { engine, emit, snapshots } = setup();
    engine.start();
    emit(gone(T0, 'not-running'));
    emit(gone(T0 + 1_000, 'source-failed'));

    expect(snapshots.map((snapshot) => snapshot.playback)).toEqual([
      { status: 'unavailable', reason: 'not-running' },
      { status: 'unavailable', reason: 'source-failed' },
    ]);
  });

  it('lets another reason replace a held failure at once', () => {
    const { engine, emit, snapshots } = setup();
    engine.start();
    emit(reading(T0, 10));
    emit(gone(T0 + 300, 'source-failed'));
    emit(gone(T0 + 1_500, 'not-running')); // the restarted helper found Spotify gone

    expect(engine.current().playback).toEqual({ status: 'unavailable', reason: 'not-running' });
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS * 2);
    expect(snapshots).toHaveLength(2);
  });

  it('holds a failure back at start-up too, so "starting" does not flash "reconnecting"', () => {
    const recovered = setup();
    recovered.engine.start();
    recovered.emit(gone(T0, 'source-failed'));
    vi.advanceTimersByTime(1_400);
    recovered.emit(reading(T0 + 1_400, 10));
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS);
    expect(recovered.snapshots.map((snapshot) => snapshot.playback.status)).toEqual(['track']);

    const failing = setup();
    failing.engine.start();
    failing.emit(gone(T0, 'source-failed'));
    expect(failing.snapshots).toEqual([]);
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS);
    // Nothing had been found, so nothing is lost: the reason changes, with no event.
    expect(failing.snapshots).toEqual([
      { playback: { status: 'unavailable', reason: 'source-failed' }, lastEvent: null },
    ]);
  });
});

describe('stopping and restarting the engine', () => {
  it('stops the source and calls nothing afterwards', () => {
    const { engine, emit, emitAfterStop, calls, snapshots, events, samples } = setup();
    engine.start();
    emit(reading(T0, 10));
    emit(gone(T0 + 300, 'source-failed'));
    engine.stop();
    expect(calls.stop).toBe(1);

    emitAfterStop(reading(T0 + 1_000, 0, 'playing', B));
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS * 2);
    expect(snapshots).toHaveLength(1);
    expect(events).toHaveLength(2);
    expect(samples).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    // What the UI last heard.
    expect(engine.current()).toBe(snapshots[0]);
  });

  it('starts again from the initial snapshot, and says so when it had sent something else', () => {
    const { engine, emit, snapshots, events } = setup();
    engine.start();
    emit(reading(T0, 10));
    engine.stop();

    engine.start();
    expect(snapshots).toHaveLength(2);
    expect(snapshots[1]).toBe(INITIAL_SNAPSHOT);
    expect(engine.current()).toBe(INITIAL_SNAPSHOT);

    // The clock starts over too: the same track is found again.
    emit(reading(T0 + 5_000, 15));
    expect(events.slice(2).map((event) => event.type)).toEqual(['found', 'track']);
    expect(snapshots).toHaveLength(3);
  });

  it('sends nothing on a restart when nothing had been sent', () => {
    const { engine, snapshots, calls } = setup();
    engine.start();
    engine.stop();
    engine.start();
    expect(calls.start).toBe(2);
    expect(snapshots).toEqual([]);
  });

  it('refuses to start twice, and stopping twice is harmless', () => {
    const { engine, calls } = setup();
    engine.start();
    expect(() => {
      engine.start();
    }).toThrow('already started');
    engine.stop();
    engine.stop();
    expect(calls.stop).toBe(1);
  });

  it('calls nothing more once a callback stops it halfway through a reading', () => {
    let engine: NowPlayingEngine | null = null;
    const harness = setup({
      onClockEvent: () => {
        engine?.stop();
      },
    });
    engine = harness.engine;
    harness.engine.start();
    harness.emit(reading(T0, 10));

    expect(harness.events.map((event) => event.type)).toEqual(['found']);
    expect(harness.snapshots).toEqual([]);
  });
});

describe('the snapshots the engine sends', () => {
  it('all pass the parser the preload checks them with', () => {
    const { engine, emit, snapshots } = setup();
    engine.start();
    emit(gone(T0, 'not-authorized'));
    emit(gone(T0 + 1_000, 'not-running'));
    emit({ kind: 'idle', reason: 'episode', state: 'playing', at: T0 + 2_000 });
    emit({ kind: 'idle', reason: 'ad', state: 'playing', at: T0 + 3_000 });
    const local: TrackInfo = {
      ...A,
      uri: 'spotify:local:Artist:Album:Song+L:200',
      kind: 'local',
      artworkUrl: null,
    };
    emit(reading(T0 + 4_000, 0, 'paused', local));
    emit(reading(T0 + 4_500, 0, 'playing', local));
    emit(reading(T0 + 4_750, 30, 'playing', local));
    emit(reading(T0 + 5_000, 30.25, 'paused', local));
    emit(reading(T0 + 6_000, 0, 'playing', B));
    emit(gone(T0 + 6_250, 'source-failed'));
    vi.advanceTimersByTime(SOURCE_FAILED_GRACE_MS);

    const types = new Set(snapshots.map((snapshot) => snapshot.lastEvent?.type));
    expect(types).toEqual(new Set([undefined, 'found', 'track', 'play', 'seek', 'pause', 'lost']));
    for (const snapshot of snapshots) {
      // Through IPC the snapshot is copied, not shared; a JSON round trip is the stricter test.
      const copied: unknown = JSON.parse(JSON.stringify(snapshot));
      expect(parseNowPlayingSnapshot(copied)).toEqual(snapshot);
    }
  });
});

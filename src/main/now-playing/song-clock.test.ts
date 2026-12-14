import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  positionAt,
  type ClockAnchor,
  type ClockEventType,
  type IdleReason,
  type TrackInfo,
  type UnavailableReason,
} from '@shared/now-playing';
import type { NowPlayingSample, PlayerState } from './source';
import {
  ANCHOR_TOLERANCE_MS,
  ESTIMATE_WINDOW,
  PAUSED_SEEK_THRESHOLD_S,
  SEEK_THRESHOLD_S,
  STRAGGLER_MS,
  UNBROKEN_GAP_MS,
  initialClockState,
  playbackOf,
  step,
  type ClockEvent,
  type ClockState,
} from './song-clock';

// ---- Readings built by hand ----------------------------------------------------------------

/** Any fixed wall-clock time will do; this is 20:00 UTC on the day the clock was written. */
const T0 = Date.UTC(2026, 11, 13, 20);

function song(id: string, durationSeconds = 200): TrackInfo {
  return {
    uri: `spotify:track:${id}`,
    kind: 'track',
    name: `Song ${id}`,
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    durationSeconds,
    artworkUrl: `https://i.scdn.co/image/${id}`,
  };
}

const A = song('A');
const B = song('B');
const C = song('C', 180);

function reading(
  at: number,
  position: number,
  state: PlayerState = 'playing',
  track: TrackInfo = A,
): NowPlayingSample {
  return { kind: 'track', track, state, position, at };
}

function idle(at: number, reason: IdleReason = 'no-track'): NowPlayingSample {
  return { kind: 'idle', reason, state: 'playing', at };
}

function gone(
  at: number,
  reason: Exclude<UnavailableReason, 'starting'> = 'not-running',
): NowPlayingSample {
  return { kind: 'unavailable', reason, at };
}

/** `count` playing readings `everyMs` apart, exactly on the line through (`at`, `position`). */
function onLine(at: number, position: number, count: number, track = A, everyMs = 250) {
  return Array.from({ length: count }, (_, i) =>
    reading(at + i * everyMs, position + (i * everyMs) / 1000, 'playing', track),
  );
}

/** Feeds readings to the clock, collecting what it reports. */
function run(samples: readonly NowPlayingSample[], from: ClockState = initialClockState) {
  let state = from;
  const events: ClockEvent[] = [];
  let changes = 0;
  for (const sample of samples) {
    const result = step(state, sample);
    state = result.state;
    events.push(...result.events);
    if (result.changed) changes += 1;
  }
  return { state, events, changes };
}

function anchorOf(state: ClockState): ClockAnchor {
  const playback = playbackOf(state);
  if (playback.status !== 'track') throw new Error(`expected a track, got ${playback.status}`);
  return playback.anchor;
}

/**
 * Where the clock has the song at `at`. Worked out from epoch milliseconds, so it is exact to
 * well under a microsecond, not to the last bit: compare with `toBeCloseTo(x, 5)`.
 */
function clockAt(state: ClockState, at: number): number {
  return positionAt(anchorOf(state), at);
}

/** One line per event, rounded to whole seconds, so a sequence reads at a glance. */
function summary(event: ClockEvent): string {
  switch (event.type) {
    case 'found':
      return 'found';
    case 'lost':
      return `lost: ${event.reason}`;
    case 'track':
      return `track ${event.track?.name ?? 'none'} (was ${event.previousUri ?? 'none'})`;
    case 'play':
    case 'pause':
      return `${event.type} at ${Math.round(event.position)}`;
    case 'seek':
      return `seek ${Math.round(event.from)} -> ${Math.round(event.to)}`;
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

// ---- A fake Spotify that plays a script ----------------------------------------------------

/** Mulberry32: a small seeded generator, so every trace is the same on every run. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How Spotify's readings of the position err. */
interface ErrorProfile {
  /** Standard deviation of each reading's error, in milliseconds. */
  noiseMs: number;
  /** A track's first readings sit on a parallel line this far off... */
  startBiasMs: number;
  /** ...for this many readings. */
  startBiasReadings: number;
  /** The chance that a reading is a lone outlier, and how far out it is. */
  outlierChance: number;
  outlierMs: number;
  /** Song seconds per wall-clock second. */
  rate: number;
}

/**
 * The M0 measurements (docs/DECISIONS.md, D-011), at the bad end of each: median error 1.9 ms,
 * a start 73 ms off for 16 readings (4 s), lone readings 40 ms out, and the fastest slope.
 */
const M0_PROFILE: ErrorProfile = {
  noiseMs: 2.8,
  startBiasMs: -73,
  startBiasReadings: 16,
  outlierChance: 0.01,
  outlierMs: 40,
  rate: 1.00006,
};

interface TraceReading {
  sample: NowPlayingSample;
  /** Where the song really was, for track readings. */
  truth: number | null;
}

/**
 * Spotify, as a source would read it: polled at about 4 Hz (200 to 283 ms apart, as in M0)
 * while a track plays and once a second otherwise. Actions happen between readings.
 */
function fakeSpotify(profile: ErrorProfile = M0_PROFILE, seed = 1) {
  const random = seeded(seed);
  const readings: TraceReading[] = [];
  let now = T0;
  let player: 'not-running' | 'not-authorized' | 'idle' | 'track' = 'not-running';
  let idleReason: IdleReason = 'no-track';
  let track = A;
  let truth = 0;
  let playing = false;
  let readingsOfTrack = 0;
  let lastReported = 0;
  let frozen: number | null = null;

  /** Sum of three uniforms: roughly normal, never beyond three standard deviations. */
  const noiseMs = (): number => (random() + random() + random() - 1.5) * 2 * profile.noiseMs;

  function reported(): number {
    if (frozen !== null) return frozen;
    let errorMs = noiseMs();
    if (readingsOfTrack < profile.startBiasReadings) errorMs += profile.startBiasMs;
    if (random() < profile.outlierChance)
      errorMs += random() < 0.5 ? -profile.outlierMs : profile.outlierMs;
    return Math.max(0, truth + errorMs / 1000);
  }

  function take(): void {
    if (player === 'track') {
      lastReported = reported();
      readingsOfTrack += 1;
      const state = playing ? 'playing' : 'paused';
      readings.push({ sample: reading(now, lastReported, state, track), truth });
    } else if (player === 'idle') {
      readings.push({ sample: idle(now, idleReason), truth: null });
    } else {
      readings.push({ sample: gone(now, player), truth: null });
    }
  }

  function pass(ms: number): void {
    now += ms;
    if (player === 'track' && playing) truth += (ms / 1000) * profile.rate;
  }

  function begin(next: TrackInfo, from: number, play: boolean): void {
    player = 'track';
    track = next;
    truth = from;
    playing = play;
    readingsOfTrack = 0;
  }

  return {
    readings,
    samples: (): NowPlayingSample[] => readings.map((r) => r.sample),
    /** Lets time pass, reading the player as a source would. */
    wait(seconds: number): void {
      const end = now + seconds * 1000;
      for (;;) {
        const interval = player === 'track' && playing ? 200 + 83 * random() : 1000;
        if (now + interval > end) break;
        pass(interval);
        take();
      }
      pass(end - now);
    },
    /** The Mac sleeps: time passes, but nothing plays and nothing is read. */
    sleep(seconds: number): void {
      now += seconds * 1000;
    },
    quit(): void {
      player = 'not-running';
    },
    /** Spotify runs, but macOS refuses the "control Spotify" permission. */
    deny(): void {
      player = 'not-authorized';
    },
    launch(): void {
      player = 'idle';
      idleReason = 'no-track';
    },
    idle(reason: IdleReason): void {
      player = 'idle';
      idleReason = reason;
    },
    /** A new track, playing from `from`. */
    start(next: TrackInfo, from = 0): void {
      begin(next, from, true);
    },
    /** A new track, paused at `from`. */
    cue(next: TrackInfo, from = 0): void {
      begin(next, from, false);
    },
    resume(): void {
      playing = true;
    },
    pause(): void {
      playing = false;
    },
    seek(to: number): void {
      truth = to;
    },
    /** The reported position stops moving while the song carries on. */
    freeze(): void {
      frozen = lastReported;
    },
    thaw(): void {
      frozen = null;
    },
  };
}

// ---- The tests -----------------------------------------------------------------------------

describe('events', () => {
  it('use exactly the event types the UI knows', () => {
    expectTypeOf<ClockEvent['type']>().toEqualTypeOf<ClockEventType>();
  });
});

describe('the first readings', () => {
  it('start from the playback the UI starts with', () => {
    expect(playbackOf(initialClockState)).toEqual({ status: 'unavailable', reason: 'starting' });
  });

  it('report a playing track as found, then as a track change from nothing', () => {
    const { state, events } = run([reading(T0, 12.5)]);
    expect(events).toEqual([
      { type: 'found', at: T0 },
      { type: 'track', at: T0, track: A, previousUri: null },
    ]);
    expect(playbackOf(state)).toEqual({
      status: 'track',
      track: A,
      anchor: { position: 12.5, at: T0, playing: true },
    });
  });

  it('report a track that starts paused without a pause event: the anchor says so', () => {
    const { state, events } = run([reading(T0, 30, 'paused')]);
    expect(events.map(summary)).toEqual(['found', 'track Song A (was none)']);
    expect(anchorOf(state)).toEqual({ position: 30, at: T0, playing: false });
  });

  it('report an idle Spotify as found, with no track', () => {
    const { state, events } = run([idle(T0)]);
    expect(events).toEqual([{ type: 'found', at: T0 }]);
    expect(playbackOf(state)).toEqual({ status: 'idle', reason: 'no-track' });
  });

  it('have lost nothing when Spotify is not running at start-up, but change the playback', () => {
    const result = step(initialClockState, gone(T0));
    expect(result.events).toEqual([]);
    expect(result.changed).toBe(true);
    expect(playbackOf(result.state)).toEqual({ status: 'unavailable', reason: 'not-running' });
  });
});

describe('lost and found', () => {
  it('reports lost once, with its reason; a new reason only changes the playback', () => {
    const { state } = run(onLine(T0, 10, 4));
    const lost = step(state, gone(T0 + 1000, 'not-running'));
    expect(lost.events).toEqual([{ type: 'lost', at: T0 + 1000, reason: 'not-running' }]);

    const denied = step(lost.state, gone(T0 + 2000, 'not-authorized'));
    expect(denied.events).toEqual([]);
    expect(denied.changed).toBe(true);
    expect(playbackOf(denied.state)).toEqual({ status: 'unavailable', reason: 'not-authorized' });

    const same = step(denied.state, gone(T0 + 3000, 'not-authorized'));
    expect(same.changed).toBe(false);
    expect(playbackOf(same.state)).toBe(playbackOf(denied.state));
  });

  it('reports a failing source like any other loss', () => {
    const { events } = run([reading(T0, 10), gone(T0 + 250, 'source-failed')]);
    expect(events.map(summary)).toEqual([
      'found',
      'track Song A (was none)',
      'lost: source-failed',
    ]);
  });

  it('reports found, and the track again, when Spotify comes back', () => {
    const { events } = run([...onLine(T0, 10, 4), gone(T0 + 1000), reading(T0 + 9000, 18)]);
    expect(events.slice(2)).toEqual([
      { type: 'lost', at: T0 + 1000, reason: 'not-running' },
      { type: 'found', at: T0 + 9000 },
      { type: 'track', at: T0 + 9000, track: A, previousUri: null },
    ]);
  });
});

describe('track changes', () => {
  it('are reported for a new uri, and never also as a play, pause or seek', () => {
    const { state } = run(onLine(T0, 120, 8));
    const result = step(state, reading(T0 + 2000, 0, 'paused', B));
    expect(result.events).toEqual([{ type: 'track', at: T0 + 2000, track: B, previousUri: A.uri }]);
    expect(anchorOf(result.state)).toEqual({ position: 0, at: T0 + 2000, playing: false });
  });

  it('arriving early under crossfade, mid-song, are plain track changes', () => {
    // With crossfade on, the next track starts before the old one ends (D-011).
    const { events } = run([...onLine(T0, 100, 8, A), ...onLine(T0 + 2000, 0.05, 40, B)]);
    expect(events.map(summary)).toEqual([
      'found',
      'track Song A (was none)',
      'track Song B (was spotify:track:A)',
    ]);
  });

  it('include going idle (an ad) and coming back, but not a new reason for being idle', () => {
    const { state } = run(onLine(T0, 60, 4, A));
    const ad = step(state, idle(T0 + 1000, 'ad'));
    expect(ad.events).toEqual([{ type: 'track', at: T0 + 1000, track: null, previousUri: A.uri }]);

    const nothing = step(ad.state, idle(T0 + 2000, 'no-track'));
    expect(nothing.events).toEqual([]);
    expect(nothing.changed).toBe(true);

    const next = step(nothing.state, reading(T0 + 3000, 0, 'playing', B));
    expect(next.events).toEqual([{ type: 'track', at: T0 + 3000, track: B, previousUri: null }]);
  });

  it('are reported for the same track again after an interruption', () => {
    const { events } = run([
      ...onLine(T0, 60, 4),
      idle(T0 + 1000, 'episode'),
      reading(T0 + 9000, 61),
    ]);
    expect(events.map(summary).slice(2)).toEqual([
      'track none (was spotify:track:A)',
      'track Song A (was none)',
    ]);
  });

  it('are not reported for new metadata about the same track, which still changes the playback', () => {
    const { state } = run(onLine(T0, 60, 4));
    const withArt = { ...A, artworkUrl: 'https://i.scdn.co/image/new' };
    const result = step(state, reading(T0 + 1000, 61, 'playing', withArt));
    expect(result.events).toEqual([]);
    expect(result.changed).toBe(true);
    expect(playbackOf(result.state)).toMatchObject({ track: withArt });

    const sameAgain = step(result.state, reading(T0 + 1250, 61.25, 'playing', { ...withArt }));
    expect(sameAgain.changed).toBe(false);
  });

  it('ignore whether an idle player is playing', () => {
    const { state } = run([{ kind: 'idle', reason: 'ad', state: 'playing', at: T0 }]);
    const paused = step(state, { kind: 'idle', reason: 'ad', state: 'paused', at: T0 + 1000 });
    expect(paused.events).toEqual([]);
    expect(paused.changed).toBe(false);
  });
});

describe('play and pause', () => {
  it('are reported with the position, and the anchor stops and starts', () => {
    const { state } = run(onLine(T0, 30, 8));
    const pause = step(state, reading(T0 + 2000, 31.8, 'paused'));
    expect(pause.events).toEqual([{ type: 'pause', at: T0 + 2000, position: 31.8 }]);
    expect(anchorOf(pause.state)).toEqual({ position: 31.8, at: T0 + 2000, playing: false });

    const play = step(pause.state, reading(T0 + 9000, 31.9));
    expect(play.events).toEqual([{ type: 'play', at: T0 + 9000, position: 31.9 }]);
    expect(anchorOf(play.state)).toEqual({ position: 31.9, at: T0 + 9000, playing: true });
  });

  it('treat stopped as paused', () => {
    const { events } = run([...onLine(T0, 30, 4), reading(T0 + 1000, 30.9, 'stopped')]);
    expect(events.map(summary).slice(2)).toEqual(['pause at 31']);
  });

  it('keep the same anchor while paused', () => {
    const paused = Array.from({ length: 10 }, (_, i) => reading(T0 + i * 1000, 45, 'paused'));
    const { state, changes } = run(paused);
    expect(changes).toBe(1);
    expect(anchorOf(state)).toEqual({ position: 45, at: T0, playing: false });
  });

  it('do not take a pause that lands between two readings for a seek', () => {
    const { events } = run([...onLine(T0, 30, 4), reading(T0 + 1000, 30.8, 'paused')]);
    expect(events.map(summary).slice(2)).toEqual(['pause at 31']);
  });

  it('come with a seek when the song was also moved between the readings', () => {
    const { events } = run([...onLine(T0, 30, 4), reading(T0 + 1000, 95, 'paused')]);
    expect(events.map(summary).slice(2)).toEqual(['pause at 95', 'seek 31 -> 95']);
  });

  it('do not take a resume after a long, slowly polled pause for a seek', () => {
    const paused = Array.from({ length: 300 }, (_, i) => reading(T0 + i * 2000, 45, 'paused'));
    const { events } = run([...paused, ...onLine(T0 + 600_500, 45.8, 8)]);
    expect(events.map(summary).slice(2)).toEqual(['play at 46']);
  });
});

describe('seeks', () => {
  it('are reported for a jump of more than a second, from where the clock had the song', () => {
    const { state } = run(onLine(T0, 40, 8));
    const result = step(state, reading(T0 + 2000, 90));
    expect(result.events).toEqual([{ type: 'seek', at: T0 + 2000, from: 42, to: 90 }]);
    expect(anchorOf(result.state)).toEqual({ position: 90, at: T0 + 2000, playing: true });
  });

  it('are reported backwards too', () => {
    const { events } = run([...onLine(T0, 40, 8), reading(T0 + 2000, 40.5)]);
    expect(events.map(summary).slice(2)).toEqual(['seek 42 -> 41']);
  });

  it('are not reported for a jump under a second, which the clock follows', () => {
    const jump = 0.5;
    const before = onLine(T0, 40, 8);
    const after = onLine(T0 + 2000, 42 + jump, ESTIMATE_WINDOW);
    const { state, events } = run([...before, ...after]);
    expect(events.map(summary).slice(2)).toEqual([]);
    expect(clockAt(state, T0 + 10_000)).toBeCloseTo(50 + jump, 5);
  });

  it('are reported while paused from a quarter of a second up', () => {
    const { state } = run([reading(T0, 60, 'paused')]);
    const to = 60 + PAUSED_SEEK_THRESHOLD_S + 0.05;
    const scrub = step(state, reading(T0 + 1000, to, 'paused'));
    expect(scrub.events).toEqual([{ type: 'seek', at: T0 + 1000, from: 60, to }]);

    const nudge = step(state, reading(T0 + 1000, 60.1, 'paused'));
    expect(nudge.events).toEqual([]);
    expect(anchorOf(nudge.state).position).toBe(60.1);
  });

  it('include the same track starting over (repeat one), back to the start', () => {
    const { events } = run([...onLine(T0, 199, 4, A), ...onLine(T0 + 1000, 0.05, 4, A)]);
    expect(events.map(summary).slice(2)).toEqual(['seek 200 -> 0']);
  });

  it('use the threshold from the brief', () => {
    const { state } = run(onLine(T0, 40, 8));
    const predicted = 42;
    expect(step(state, reading(T0 + 2000, predicted + SEEK_THRESHOLD_S - 0.01)).events).toEqual([]);
    expect(
      step(state, reading(T0 + 2000, predicted + SEEK_THRESHOLD_S + 0.01)).events,
    ).toHaveLength(1);
  });
});

describe('following the position', () => {
  /**
   * Plays ten songs of a little over three minutes and measures, from the moment the start's
   * parallel line is over and the median has moved past it, how far the anchor the UI has is
   * from the truth, and how often the UI is sent a new one.
   */
  function followSongs(profile: ErrorProfile) {
    const errorsMs: number[] = [];
    let sends = 0;
    for (let seed = 1; seed <= 10; seed++) {
      const spotify = fakeSpotify(profile, seed);
      spotify.start(A);
      spotify.wait(195);

      let state = initialClockState;
      const events: ClockEvent[] = [];
      spotify.readings.forEach(({ sample, truth }, i) => {
        const result = step(state, sample);
        state = result.state;
        events.push(...result.events);
        if (i < profile.startBiasReadings + ESTIMATE_WINDOW / 2) return;
        if (result.changed) sends += 1;
        errorsMs.push(Math.abs(clockAt(state, sample.at) - (truth ?? Number.NaN)) * 1000);
      });
      expect(events.map(summary)).toEqual(['found', 'track Song A (was none)']);
    }
    return { errorsMs, sendsPerSong: sends / 10 };
  }

  it('converges on the line Spotify settles on, given the M0 error profile', () => {
    const { errorsMs, sendsPerSong } = followSongs(M0_PROFILE);
    expect(errorsMs.length).toBeGreaterThan(7000);
    expect(median(errorsMs)).toBeLessThan(1.5);
    expect(Math.max(...errorsMs)).toBeLessThan(6);
    // Even at this much noise, a new anchor on about one reading in thirty, not on every one.
    expect(sendsPerSong).toBeLessThan(40);
  });

  it('sends the UI a new anchor only a few times a song at the noise of the raw M0 traces', () => {
    // D-011's median error of up to 1.9 ms includes each track's start. Once settled, the raw
    // readings were within 0.5 ms of the line at the median and 1.5 ms at the 95th percentile.
    const { errorsMs, sendsPerSong } = followSongs({ ...M0_PROFILE, noiseMs: 0.7 });
    expect(Math.max(...errorsMs)).toBeLessThan(ANCHOR_TOLERANCE_MS + 1);
    expect(sendsPerSong).toBeLessThan(6);
  });

  it('follows the start of a track while it is off, since nothing can tell yet', () => {
    // For its first 4 s, a track sits on a line 73 ms off; later readings show which was right.
    const spotify = fakeSpotify({ ...M0_PROFILE, noiseMs: 0, outlierChance: 0, rate: 1 });
    spotify.start(A);
    spotify.wait(10);
    const { state } = run(spotify.samples().slice(0, 10));
    const early = spotify.readings[9];
    if (early === undefined) throw new Error('trace too short');
    expect((clockAt(state, early.sample.at) - (early.truth ?? 0)) * 1000).toBeCloseTo(-73, 2);

    const settled = run(spotify.samples()).state;
    const last = spotify.readings.at(-1);
    if (last === undefined) throw new Error('trace too short');
    expect(clockAt(settled, last.sample.at)).toBeCloseTo(last.truth ?? 0, 5);
  });

  it('does not let a lone wild reading move the anchor', () => {
    const steady = onLine(T0, 40, 12);
    const { state } = run(steady);
    const wild = reading(T0 + 3000, 43 + 0.08);
    const result = step(state, wild);
    expect(result.changed).toBe(false);
    expect(result.events).toEqual([]);
    const { changes } = run(onLine(T0 + 3250, 43.25, 8), result.state);
    expect(changes).toBe(0);
  });

  it('follows a lasting step within a second, and sends the new anchor once', () => {
    // As at the start of most tracks in M0: the readings move 40 ms onto a parallel line.
    let { state } = run(onLine(T0, 40, 12));
    const onNewLine: boolean[] = [];
    let changes = 0;
    for (const sample of onLine(T0 + 3000, 43.04, 20)) {
      const result = step(state, sample);
      state = result.state;
      if (result.changed) changes += 1;
      const newLine = 43.04 + (sample.at - T0 - 3000) / 1000;
      onNewLine.push(Math.abs(clockAt(state, sample.at) - newLine) < 1e-6);
    }
    // The fourth reading on the new line outvotes the three old ones left in the window.
    expect(onNewLine.indexOf(true)).toBe(Math.floor(ESTIMATE_WINDOW / 2));
    expect(onNewLine.slice(Math.floor(ESTIMATE_WINDOW / 2)).every(Boolean)).toBe(true);
    expect(changes).toBe(1);
  });

  it('needs no fixed interval between readings', () => {
    const random = seeded(7);
    let at = T0;
    const samples: NowPlayingSample[] = [];
    for (let i = 0; i < 100; i++) {
      at += 20 + random() * 1900;
      samples.push(reading(at, 10 + (at - T0) / 1000));
    }
    const { state, events, changes } = run(samples);
    expect(events.map((e) => e.type)).toEqual(['found', 'track']);
    expect(changes).toBe(1);
    expect(clockAt(state, at + 5000)).toBeCloseTo(10 + (at + 5000 - T0) / 1000, 5);
  });

  it('sends a new anchor only when it has moved by more than the tolerance', () => {
    const { state } = run(onLine(T0, 40, 12));
    const within = (ANCHOR_TOLERANCE_MS - 1) / 1000;
    const beyond = (ANCHOR_TOLERANCE_MS + 1) / 1000;
    expect(run(onLine(T0 + 3000, 43 + within, 12), state).changes).toBe(0);
    expect(run(onLine(T0 + 3000, 43 + beyond, 12), state).changes).toBe(1);
  });
});

describe('a stale position', () => {
  /** Playing on the line from 40 s for 2 s, then the position stops moving for `count` readings. */
  function stall(count: number) {
    const moving = onLine(T0, 40, 8);
    const frozen = Array.from({ length: count }, (_, i) => reading(T0 + 2000 + i * 250, 41.75));
    return run([...moving, ...frozen]);
  }

  it('keeps the clock running instead of freezing it or reporting a pause', () => {
    const { state, events, changes } = stall(40);
    expect(events.map((e) => e.type)).toEqual(['found', 'track']);
    expect(changes).toBe(1);
    expect(anchorOf(state).playing).toBe(true);
    expect(clockAt(state, T0 + 12_000)).toBeCloseTo(52, 5);
  });

  it('ends without an event when the position comes back where the clock has it', () => {
    const { state } = stall(40);
    const { events, changes } = run(onLine(T0 + 12_000, 52, 8), state);
    expect(events).toEqual([]);
    expect(changes).toBe(0);
  });

  it('ends with a seek back when the song moves on from the frozen spot after all', () => {
    // Frozen at 41.75 for 3 s while the clock ran on; then the song moves on from 41.75, so the
    // frozen readings were the truth (a stall, or a seek back to that very spot). The clock can
    // only tell now, and reports the jump back from where it had the song.
    const { state } = stall(12);
    const { events } = run(onLine(T0 + 5000, 42, 4), state);
    expect(events).toEqual([{ type: 'seek', at: T0 + 5000, from: 45, to: 42 }]);
  });

  it('ends a short stall by moving the anchor at once, without a seek', () => {
    const { state } = stall(2);
    // Frozen for half a second, then moving again from the frozen spot.
    const result = step(state, reading(T0 + 2500, 42));
    expect(result.events).toEqual([]);
    expect(result.changed).toBe(true);
    expect(clockAt(result.state, T0 + 3000)).toBeCloseTo(42.5, 5);
  });

  it('does not apply while paused, where a position that does not move is normal', () => {
    const paused = Array.from({ length: 5 }, (_, i) =>
      reading(T0 + 2000 + i * 1000, 41.75, 'paused'),
    );
    const { state, events } = run([...onLine(T0, 40, 8), ...paused]);
    expect(events.map((e) => e.type)).toEqual(['found', 'track', 'pause']);
    expect(anchorOf(state)).toMatchObject({ position: 41.75, playing: false });
  });
});

describe('long gaps', () => {
  const HOUR = 3_600_000;

  it('after the Mac slept while playing, carry on from the new reading without a seek', () => {
    const { state } = run(onLine(T0, 60, 8));
    const { state: woke, events, changes } = run(onLine(T0 + HOUR, 61.9, 8), state);
    expect(events).toEqual([]);
    expect(changes).toBe(1);
    expect(clockAt(woke, T0 + HOUR + 4000)).toBeCloseTo(65.9, 5);
  });

  it('after the Mac slept while paused, have nothing to report', () => {
    const { state } = run([reading(T0, 60, 'paused')]);
    const result = step(state, reading(T0 + 8 * HOUR, 60, 'paused'));
    expect(result.events).toEqual([]);
    expect(result.changed).toBe(false);
  });

  it('report a pause, and no seek, when Spotify paused while the Mac slept', () => {
    const { state } = run(onLine(T0, 60, 8));
    expect(step(state, reading(T0 + HOUR, 61.8, 'paused')).events.map(summary)).toEqual([
      'pause at 62',
    ]);
  });

  it('still report a scrub while paused, however long the gap', () => {
    const { state } = run([reading(T0, 60, 'paused')]);
    expect(step(state, reading(T0 + HOUR, 100, 'paused')).events.map(summary)).toEqual([
      'seek 60 -> 100',
    ]);
  });

  it('still report a jump backwards as a seek, however long the gap', () => {
    const { state } = run(onLine(T0, 60, 8));
    expect(step(state, reading(T0 + HOUR, 10)).events).toHaveLength(1);
  });

  it('assume playing throughout only between readings close together', () => {
    // Over a short gap a position far behind the prediction is a seek; over a long one it is not.
    const { state } = run(onLine(T0, 60, 8));
    const last = T0 + 1750;
    expect(step(state, reading(last + UNBROKEN_GAP_MS, 61.8)).events).toHaveLength(1);
    expect(step(state, reading(last + UNBROKEN_GAP_MS + 1, 61.8)).events).toEqual([]);
  });
});

describe('time', () => {
  it('ignores duplicate readings and stragglers', () => {
    const { state } = run(onLine(T0, 40, 8));
    for (const at of [T0 + 1750, T0 + 1500, T0 + 1750 - STRAGGLER_MS]) {
      const result = step(state, reading(at, 99, 'paused', B));
      expect(result).toEqual({ state, events: [], changed: false });
    }
  });

  it('carries on when the wall clock is set back', () => {
    const { state } = run(onLine(T0, 40, 8));
    // The clock goes back an hour; the song carries on from 42.
    const { state: after, events } = run(onLine(T0 - 3_600_000, 42, 8), state);
    expect(events).toEqual([]);
    expect(clockAt(after, T0 - 3_600_000 + 4000)).toBeCloseTo(46, 5);
  });
});

describe('bad numbers', () => {
  it('are ignored when the time or the position is not a finite number', () => {
    const { state } = run(onLine(T0, 40, 8));
    for (const bad of [
      reading(Number.NaN, 42),
      reading(Number.POSITIVE_INFINITY, 42),
      reading(T0 + 2000, Number.NaN),
      reading(T0 + 2000, Number.NEGATIVE_INFINITY),
      gone(Number.NaN),
      idle(Number.NaN),
    ]) {
      expect(step(state, bad)).toEqual({ state, events: [], changed: false });
    }
  });

  it('take a negative position as the start of the song', () => {
    const { state } = run([reading(T0, -0.5), reading(T0 + 250, -0.2)]);
    expect(anchorOf(state).position).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(clockAt(state, T0 + 1000))).toBe(true);
  });

  it('leave a position beyond the duration alone: of the two, the duration is less reliable', () => {
    // Crossfade shortens the reported duration (D-011); `positionAt` clamps for display.
    const { state } = run(onLine(T0, 205, 4, A));
    expect(clockAt(state, T0 + 750)).toBeCloseTo(205.75, 5);
    expect(positionAt(anchorOf(state), T0 + 750, A.durationSeconds)).toBe(200);
  });

  it('never produce NaN or an exception, whatever the clock is fed', () => {
    const random = seeded(42);
    const pick = <T>(options: readonly T[]): T => {
      const option = options[Math.floor(random() * options.length)];
      if (option === undefined) throw new Error('nothing to pick from');
      return option;
    };
    const odd = [Number.NaN, Number.POSITIVE_INFINITY, -1, 0, 1e9, -1e-9];
    const tracks = [A, B, song('D', Number.NaN), song('E', 0), song('F', -1)];
    let state = initialClockState;
    let at = T0;
    for (let i = 0; i < 5000; i++) {
      at += pick([250, 250, 250, 0, -100, -5000, 1000, 3_600_000]);
      const time = random() < 0.02 ? pick(odd) : at;
      const position = random() < 0.1 ? pick(odd) : random() * 300;
      const sample = pick<NowPlayingSample>([
        reading(time, position, pick(['playing', 'paused', 'stopped'] as const), pick(tracks)),
        reading(time, position, 'playing', A),
        idle(time, pick(['ad', 'episode', 'no-track'] as const)),
        gone(time, pick(['not-running', 'not-authorized', 'source-failed'] as const)),
      ]);
      const result = step(state, sample);
      state = result.state;
      const playback = playbackOf(state);
      if (playback.status === 'track') {
        expect(Number.isFinite(playback.anchor.position)).toBe(true);
        expect(Number.isFinite(playback.anchor.at)).toBe(true);
        expect(playback.anchor.position).toBeGreaterThanOrEqual(0);
      }
      for (const event of result.events) {
        for (const value of Object.values(event)) {
          if (typeof value === 'number') expect(Number.isFinite(value)).toBe(true);
        }
      }
    }
  });
});

describe('purity', () => {
  it('never changes the state or the reading it is given', () => {
    const deepFreeze = <T>(value: T): T => {
      if (typeof value === 'object' && value !== null) {
        for (const inner of Object.values(value)) deepFreeze(inner);
        Object.freeze(value);
      }
      return value;
    };
    let state = deepFreeze(run(onLine(T0, 40, 8)).state);
    for (const sample of [
      ...onLine(T0 + 2000, 42, 8),
      reading(T0 + 5000, 90, 'paused'),
      idle(T0 + 6000),
    ]) {
      state = deepFreeze(step(state, deepFreeze(sample)).state);
    }
    expect(playbackOf(state)).toEqual({ status: 'idle', reason: 'no-track' });
  });
});

describe('a whole listening session', () => {
  it('reports exactly what happened, once each', () => {
    const spotify = fakeSpotify();
    spotify.wait(3); // Spotify is not running at start-up
    spotify.deny();
    spotify.wait(3); // launched, but macOS refused the permission
    spotify.launch();
    spotify.wait(2); // allowed: running, nothing playing
    spotify.start(A);
    spotify.wait(30);
    spotify.pause();
    spotify.wait(5);
    spotify.resume();
    spotify.wait(10);
    spotify.seek(90);
    spotify.wait(10);
    spotify.start(B); // crossfade: B starts while A is at 100 of 200
    spotify.wait(20);
    spotify.idle('ad');
    spotify.wait(15);
    spotify.cue(C);
    spotify.wait(3);
    spotify.resume();
    spotify.wait(178);
    spotify.seek(0); // repeat one: C starts over
    spotify.wait(10);
    spotify.freeze(); // the position goes stale while the song plays on
    spotify.wait(3);
    spotify.thaw();
    spotify.wait(5);
    spotify.sleep(3600); // the Mac sleeps for an hour, and wakes still playing
    spotify.wait(5);
    spotify.quit();
    spotify.wait(5);
    spotify.launch();
    spotify.cue(C, 25); // relaunched, with the last track loaded
    spotify.wait(2);

    const { events } = run(spotify.samples());
    expect(events.map(summary)).toEqual([
      'found',
      'track Song A (was none)',
      'pause at 30',
      'play at 30',
      'seek 40 -> 90',
      'track Song B (was spotify:track:A)',
      'track none (was spotify:track:B)',
      'track Song C (was none)',
      'play at 0',
      'seek 178 -> 0',
      'lost: not-running',
      'found',
      'track Song C (was none)',
    ]);
  });
});

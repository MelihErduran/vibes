/**
 * What `npm run live -- --plays` works out (scripts/live-plays.mjs), on made-up traces. Never
 * Spotify and never the app. Loaded and typed here like the lock's half (live-lock.test.ts).
 */
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { T0, type TraceLine } from './live-lock.testing';

interface Spread {
  n: number;
  medianMs: number;
  minMs: number;
  maxMs: number;
}

interface Play {
  id: string;
  kind: string;
  why: string | null;
  startErrorMs: number | null;
  inStepMs: number | null;
  corrections: number[];
  endMs: number | null;
  gapMs: number | null;
  stallMs: number | null;
}

interface Sum {
  startError: Spread | null;
  inStep: Spread | null;
  stall: Spread | null;
  startedOutOfStep: number;
  corrected: number;
}

interface PlaysResult {
  plays: Play[];
  measured: number;
  all: Sum;
  byKind: Record<string, Sum>;
}

interface LivePlays {
  analysePlays: (run: { steps: unknown[]; trace: TraceLine[] }) => PlaysResult;
  playsLines: (result: PlaysResult) => string[];
}

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const { analysePlays, playsLines } = (await import(
  pathToFileURL(join(ROOT, 'scripts', 'live-plays.mjs')).href
)) as LivePlays;

interface PlayOptions {
  /** How long Spotify's position stands still after the play. */
  stallMs: number;
  /** When the lock corrects the video, after the play; it lands 10 ms off. */
  correctedAt?: number;
  /** What came before it. */
  kind?: string;
  /** The window is covered during the play. */
  covered?: boolean;
}

/**
 * One play of 5 s from `start`: the video starts at once at the song's frame, 300 ms after the
 * command, as after any play (D-040), and the song `stallMs` late.
 */
function play(
  index: number,
  { stallMs, correctedAt, kind = 'long pause', covered }: PlayOptions,
): { step: unknown; trace: TraceLine[] } {
  const start = T0 + index * 8_000;
  const end = start + 5_000;
  const song = 100;
  const trace: TraceLine[] = [];
  const add = (kind: string, t: number, fields: Record<string, unknown>): void => {
    trace.push({ trace: kind, t, ...fields });
  };
  const sync = (at: number, command: unknown): void => {
    add('sync', at, { at, phase: 'settling', driftMs: null, offsetMs: 0, latencyMs: 0, command });
  };
  const status = (at: number, seq: number, state: string, videoTime: number): void => {
    add('player', at, { kind: 'status', seq, state, videoTime, sampledAt: at });
  };
  if (index === 0) add('window', start - 1_000, { shown: true });
  if (covered === true) {
    add('window', start + 1_000, { shown: false });
    add('window', start + 2_000, { shown: true });
  }
  add('sample', start - 200, {
    at: start - 200,
    kind: 'track',
    state: 'paused',
    position: song,
    track: 1,
  });
  for (let t = start + 100; t < end; t += 250) {
    const position = song + Math.max(0, t - start - stallMs) / 1000;
    add('sample', t, { at: t, kind: 'track', state: 'playing', position, track: 1 });
  }
  const first = index * 2 + 1;
  sync(start + 20, { seq: first, type: 'play', reason: 'song-resumed', seconds: null });
  status(start + 60, first, 'buffering', song);
  const until = correctedAt === undefined ? end : start + correctedAt;
  for (let t = start + 320; t < until; t += 1_000) {
    status(t, first, 'playing', song + (t - start) / 1000);
  }
  if (correctedAt !== undefined) {
    sync(until, { seq: first + 1, type: 'seek', reason: 'drift', seconds: song });
    status(until + 30, first + 1, 'buffering', song);
    for (let t = until + 300; t < end; t += 1_000) {
      status(t, first + 1, 'playing', song + (t - start - stallMs + 10) / 1000);
    }
  }
  const command = (verb: string, t: number): unknown => ({ verb, ok: true, t0: t - 5, t1: t });
  return {
    step: {
      id: `P${String(index + 1)}`,
      commands: [command('play', start), command('pause', end + 5)],
      marks: { kind },
    },
    trace: trace.sort((a, b) => a.t - b.t),
  };
}

function measure(...plays: PlayOptions[]): PlaysResult {
  const made = plays.map((options, index) => play(index, options));
  return analysePlays({ steps: made.map((m) => m.step), trace: made.flatMap((m) => m.trace) });
}

describe('a play', () => {
  it('that starts close enough is in step from its first report', () => {
    const { plays } = measure({ stallMs: 90 });
    expect(plays[0]).toMatchObject({ startErrorMs: 90, inStepMs: 320, corrections: [], endMs: 90 });
  });

  it('that starts too far ahead is in step once the correction shows', () => {
    const { plays } = measure({ stallMs: 200, correctedAt: 2_850 });
    expect(plays[0]).toMatchObject({
      startErrorMs: 200,
      corrections: [2_850],
      inStepMs: 3_150,
      endMs: 10,
    });
  });

  it('that is never corrected is never in step', () => {
    expect(measure({ stallMs: 200 }).plays[0]).toMatchObject({ startErrorMs: 200, inStepMs: null });
  });

  it('is not measured when the window was covered during it', () => {
    const result = measure({ stallMs: 90 }, { stallMs: 90, covered: true });
    expect(result.plays.map((p) => p.why)).toEqual([null, 'the window could not be seen']);
    expect(result.measured).toBe(1);
  });
});

it("tells how Spotify's own position started", () => {
  // The first reading, 100 ms after the play, is at the paused position: it stands still till 200.
  expect(measure({ stallMs: 200 }).plays[0]).toMatchObject({ gapMs: 0, stallMs: 100 });
  expect(measure({ stallMs: 0 }).plays[0]).toMatchObject({ gapMs: 100, stallMs: 0 });
});

it('sums the plays up, by what came before them', () => {
  const result = measure(
    { stallMs: 80, kind: 'short pause' },
    { stallMs: 200, correctedAt: 2_800 },
    { stallMs: 300, correctedAt: 1_500 },
  );
  expect(result.measured).toBe(3);
  expect(result.all).toMatchObject({
    startError: { n: 3, medianMs: 200, minMs: 80, maxMs: 300 },
    inStep: { n: 3, medianMs: 1_800, minMs: 320, maxMs: 3_100 },
    startedOutOfStep: 2,
    corrected: 2,
  });
  expect(result.byKind['short pause']?.startError?.n).toBe(1);
  expect(result.byKind['long pause']?.startError?.n).toBe(2);
  expect(playsLines(result).join('\n')).toContain('Plays measured: 3 of 3');
});

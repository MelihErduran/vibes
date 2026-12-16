/**
 * The sync lock's half of the live check (scripts/live-lock.mjs), tested on made-up runs
 * (live-lock.testing.ts), and `scripts/live-check.mjs --analyse` run on them end to end, as after
 * a real `npm run live -- --lock`. Never Spotify and never the app: every run here is made up,
 * and its tracks are numbers.
 *
 * The script is plain JavaScript for Node, so it is loaded as such, and what the tests use of it
 * is typed here.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  madeUpRun,
  runJson,
  T0,
  traceLog,
  type MadeUpRun,
  type RunStep,
  type TraceLine,
  type WorldOptions,
} from './live-lock.testing';

interface DriftStats {
  n: number;
  medianMs: number;
  p95Ms: number;
  worstMs: number;
}

interface LockStep {
  id: string;
  kind: string;
  verdict: 'pass' | 'fail' | 'n/a' | 'info';
  expected: string[];
  seen: string;
  failures: string[];
  na: string | null;
  notes: string[];
  details: Record<string, unknown>;
}

interface Episode {
  at: number;
  ms: number;
  step: string | null;
}

interface LockResult {
  outcome: 'pass' | 'fail' | 'inconclusive';
  failures: string[];
  na: string[];
  steps: LockStep[];
  steady: {
    drift: DriftStats | null;
    lockDrift: DriftStats | null;
    lockMinusTrue: DriftStats | null;
  };
  corrections: { all: number; steady: { at: number; step: string | null }[] };
  forbidden: {
    playingWhilePaused: Episode[];
    playingWithoutSong: Episode[];
    playingOffScreen: Episode[];
    ended: { at: number; step: string | null }[];
  };
  screen: { unseenPlayMs: number };
  player: { reports: number; notJudged: Record<string, number> };
}

type SongAt =
  | { state: 'playing' | 'paused'; position: number; track: number }
  | { state: 'none' }
  | { state: 'unknown'; why: string };

interface Command {
  seq: number;
  type: string;
  reason: string;
  at: number;
}

interface LiveLock {
  LOCK_LIMITS: { steadyP95Ms: number; minSteadyReports: number };
  readSpotify: (trace: readonly TraceLine[]) => { at: (t: number) => SongAt };
  readLock: (trace: readonly TraceLine[]) => { bySeq: Map<number, Command> };
  readPlayer: (
    trace: readonly TraceLine[],
    bySeq: Map<number, Command>,
  ) => { reports: { at: number; believed: boolean; why: string | null }[] };
  analyseLock: (run: { steps: readonly RunStep[]; trace: readonly TraceLine[] }) => LockResult;
  lockStepLines: (step: LockStep) => string[];
  lockSummaryLines: (lock: LockResult) => string[];
}

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'live-check.mjs');
const lock = (await import(pathToFileURL(join(ROOT, 'scripts', 'live-lock.mjs')).href)) as LiveLock;

const judge = (options: WorldOptions = {}): LockResult =>
  lock.analyseLock(madeUpRun(undefined, options));

function stepOf(result: LockResult, id: string): LockStep {
  const step = result.steps.find((s) => s.id === id);
  if (step === undefined) throw new Error(`no step ${id}`);
  return step;
}

/** The judged steps' verdicts, by id. */
function verdicts(result: LockResult): Record<string, string> {
  return Object.fromEntries(result.steps.map((s) => [s.id, s.verdict]));
}

const sample = (at: number, position: number, state = 'playing', track = 1): TraceLine => ({
  trace: 'sample',
  t: T0 + at + 2,
  kind: 'track',
  state,
  position,
  at: T0 + at,
  track,
});

describe("Spotify's readings", () => {
  it('put the song on the straight line between two readings that agree', () => {
    const spotify = lock.readSpotify([sample(0, 100), sample(250, 100.25)]);
    const song = spotify.at(T0 + 100);
    expect(song.state).toBe('playing');
    if (song.state === 'playing') expect(song.position).toBeCloseTo(100.1, 6);
  });

  it('are not believed for 750 ms after a play, while the position stands still (D-027)', () => {
    const play: TraceLine = { trace: 'clock', t: T0 + 3, event: 'play', at: T0, position: 100 };
    const spotify = lock.readSpotify([
      sample(0, 100),
      play,
      sample(250, 100),
      sample(500, 100.15),
      sample(750, 100.4),
      sample(1000, 100.65),
    ]);
    // The video that was moved at once would look 300 ms ahead here: Spotify starting late.
    expect(spotify.at(T0 + 300)).toEqual({ state: 'unknown', why: 'Spotify settling' });
    const later = spotify.at(T0 + 800);
    expect(later.state).toBe('playing');
    if (later.state === 'playing') expect(later.position).toBeCloseTo(100.45, 6);
  });

  it('that disagree with the clock say nothing: a position stuck at the end with crossfade', () => {
    const stuck = [0, 250, 500, 750, 1000].map((at) => sample(at, 236));
    expect(lock.readSpotify(stuck).at(T0 + 600)).toEqual({
      state: 'unknown',
      why: 'readings disagree',
    });
  });

  it('that agree across a gap give the line across it: the app frozen for 25 s', () => {
    const song = lock.readSpotify([sample(0, 50), sample(25_000, 75)]).at(T0 + 12_500);
    expect(song.state).toBe('playing');
    if (song.state === 'playing') expect(song.position).toBeCloseTo(62.5, 6);
  });

  it('of a paused song are exact, and a seek while paused between two is not judged', () => {
    const spotify = lock.readSpotify([
      sample(0, 40, 'paused'),
      sample(500, 40, 'paused'),
      sample(1000, 50, 'paused'),
    ]);
    expect(spotify.at(T0 + 200)).toEqual({ state: 'paused', position: 40, track: 1 });
    expect(spotify.at(T0 + 700)).toEqual({ state: 'unknown', why: 'moved while paused' });
  });

  it('of no song say so', () => {
    const gone: TraceLine = {
      trace: 'sample',
      t: T0 + 2,
      kind: 'unavailable',
      reason: 'not-running',
      at: T0,
    };
    expect(lock.readSpotify([gone]).at(T0 + 100)).toEqual({ state: 'none' });
  });
});

describe("the player's reports", () => {
  const command = (at: number, seq: number, type: string): TraceLine => ({
    trace: 'sync',
    t: T0 + at + 2,
    at: T0 + at,
    phase: 'settling',
    driftMs: null,
    offsetMs: 0,
    latencyMs: 0,
    command: { seq, type, reason: 'song-seeked', seconds: type === 'seek' ? 10 : null },
  });
  const report = (at: number, seq: number, state: string): TraceLine => ({
    trace: 'player',
    t: T0 + at + 3,
    kind: 'status',
    seq,
    state,
    videoTime: 10,
    duration: 1300,
    sampledAt: T0 + at,
  });
  const believed = (trace: TraceLine[]): boolean[] =>
    lock.readPlayer(trace, lock.readLock(trace).bySeq).reports.map((r) => r.believed);

  it('count after a seek only once the player has buffered and is playing again (D-040)', () => {
    expect(
      believed([
        command(1000, 3, 'seek'),
        report(1020, 3, 'playing'),
        report(1100, 3, 'buffering'),
        report(1300, 3, 'playing'),
      ]),
    ).toEqual([false, false, true]);
  });

  it('count after a play and a seek at once, the buffering reported under the play', () => {
    expect(
      believed([
        command(2000, 5, 'play'),
        command(2010, 6, 'seek'),
        report(2005, 5, 'buffering'),
        report(2300, 6, 'playing'),
      ]),
    ).toEqual([false, true]);
  });

  it('count a second after a play when no other state was reported in between', () => {
    expect(
      believed([command(5000, 4, 'play'), report(5300, 4, 'playing'), report(6100, 4, 'playing')]),
    ).toEqual([false, true]);
  });

  it('after a command the trace does not have are not believed', () => {
    const [only] = lock.readPlayer([report(100, 7, 'playing')], new Map()).reports;
    expect(only).toMatchObject({ believed: false, why: 'after a command the trace does not have' });
  });
});

describe('the sync lock on a made-up run', () => {
  it('passes a lock that keeps the video with the song', () => {
    const result = judge();
    expect(result.outcome).toBe('pass');
    expect(result.failures).toEqual([]);
    expect(verdicts(result)).toEqual({
      A: 'info',
      B: 'pass',
      C: 'pass',
      D: 'pass',
      E: 'pass',
      G: 'pass',
      H1: 'pass',
      I: 'pass',
      J2: 'pass',
      K: 'pass',
      M: 'pass',
      N: 'pass',
    });
    expect(result.steady.drift?.p95Ms).toBe(0);
    expect(result.steady.drift?.n).toBeGreaterThanOrEqual(lock.LOCK_LIMITS.minSteadyReports);
    expect(result.corrections.all).toBe(0);
    expect(result.forbidden).toEqual({
      playingWhilePaused: [],
      playingWithoutSong: [],
      playingOffScreen: [],
      ended: [],
    });
  });

  it('judges a track change as a seek within the one video, and a load there fails', () => {
    const run = madeUpRun();
    const seen = stepOf(lock.analyseLock(run), 'K').seen;
    expect(seen).toContain('seek');
    expect(seen).not.toContain('load');

    const k = run.steps.find((s) => s.id === 'K');
    const seek = run.trace.find(
      (l) =>
        l.trace === 'sync' &&
        k !== undefined &&
        l.t >= k.start &&
        (l.command as { reason?: string } | null)?.reason === 'song-seeked',
    );
    if (seek === undefined) throw new Error('no seek after the next track');
    seek.command = { ...(seek.command as object), type: 'load' };
    const reloaded = stepOf(lock.analyseLock(run), 'K');
    expect(reloaded.verdict).toBe('fail');
    expect(reloaded.failures).toContain('the lock sent load (song-seeked)');
  });

  it('judges the app frozen across the gap in Spotify’s readings: the page plays on', () => {
    const n = stepOf(judge(), 'N');
    expect(n.verdict).toBe('pass');
    expect((n.details.whileFrozen as DriftStats).n).toBeGreaterThan(5);
  });

  it('fails a constant drift of 300 ms in steady play and at every return to step', () => {
    const result = judge({ driftMs: 300 });
    expect(result.outcome).toBe('fail');
    expect(result.steady.drift).toMatchObject({ medianMs: 300, p95Ms: 300 });
    expect(result.failures).toContain('steady drift p95 300 ms (at most 150)');
    for (const id of ['B', 'C', 'D', 'E', 'G', 'H1', 'K', 'M', 'N']) {
      expect(stepOf(result, id).verdict).toBe('fail');
    }
    expect(stepOf(result, 'C').failures[0]).toMatch(/^not in step within 4\.00 s/);
    // The track changed 3.6 s after the play in I, before the deadline: not judged either way.
    const i = stepOf(result, 'I');
    expect(i.verdict).toBe('info');
    expect(i.expected).toEqual([]);
    expect(i.seen).toMatch(
      /not seen in step before the next command, 3\.\d\d s later \(drift: \+300 ms/,
    );
  });

  it('fails a resume 6 s late, and only the play it was late for', () => {
    const result = judge({ lateResume: { step: 'C', ms: 6_000 } });
    expect(result.outcome).toBe('fail');
    const c = stepOf(result, 'C');
    expect(c.verdict).toBe('fail');
    expect(c.failures[0]).toMatch(/^in step only after 6\.\d\d s$/);
    const others = result.steps.filter((s) => s.id !== 'C' && s.verdict === 'fail');
    expect(others).toEqual([]);
  });

  it('fails a missing pause, as a late pause and as a forbidden state', () => {
    const result = judge({ missingPause: 'G' });
    expect(result.outcome).toBe('fail');
    expect(stepOf(result, 'G').failures).toContain('the video never paused');
    const [episode] = result.forbidden.playingWhilePaused;
    expect(episode?.step).toBe('G');
    expect(episode?.ms).toBeGreaterThan(1_000);
  });

  it('does not judge play the window hid: neither a pass nor a failure', () => {
    const result = judge({ covered: { from: 20_000, to: 30_000 } });
    expect(result.outcome).toBe('inconclusive');
    expect(result.failures).toEqual([]);
    const d = stepOf(result, 'D');
    expect(d.verdict).toBe('n/a');
    expect(d.na).toMatch(/^the window could not be seen for 10\.0\d s of it/);
    // Play it could not be seen was a pause off screen, as it should be: nothing forbidden.
    expect(result.forbidden.playingOffScreen).toEqual([]);
    expect(result.screen.unseenPlayMs).toBeGreaterThan(9_900);
    // The play before the window was covered was in step, and stays a pass.
    expect(stepOf(result, 'C').verdict).toBe('pass');
  });

  it('still fails what it saw go wrong while the window could be seen', () => {
    const result = judge({ covered: { from: 20_000, to: 30_000 }, driftMs: 300 });
    expect(result.outcome).toBe('fail');
    expect(stepOf(result, 'D').failures).toEqual(['steady drift p95 300 ms']);
  });

  it('says a run with no player lines at all could not be judged, and why', () => {
    const result = judge({ noVideo: true });
    expect(result.outcome).toBe('inconclusive');
    expect(result.failures).toEqual([]);
    expect(result.player.reports).toBe(0);
    expect(result.na[0]).toMatch(/^no player lines in the trace/);
    for (const step of result.steps.filter((s) => s.kind !== 'start')) {
      expect(step.verdict).toBe('n/a');
    }
  });

  it('fails `ended` reported at all', () => {
    const result = judge({ endedAt: 25_000 });
    expect(result.outcome).toBe('fail');
    expect(result.failures).toContain('ended reported once, first in [D]');
  });

  it("reports the lock's own drift beside the true one; the difference is the song clock's", () => {
    const result = judge({ driftMs: -60, lockErrorMs: 40 });
    expect(result.outcome).toBe('pass');
    expect(result.steady.drift?.medianMs).toBe(-60);
    expect(result.steady.lockDrift?.medianMs).toBe(-20);
    expect(result.steady.lockMinusTrue?.medianMs).toBe(40);
  });

  it('allows one correction for drift in steady play, and fails two', () => {
    const withCorrections = (count: number): LockResult => {
      const run = madeUpRun();
      const corrections: TraceLine[] = [20_000, 30_000].slice(0, count).map((at, i) => ({
        trace: 'sync',
        t: T0 + at + 2,
        at: T0 + at,
        phase: 'settling',
        driftMs: null,
        offsetMs: 0,
        latencyMs: 0,
        command: { seq: 900 + i, type: 'seek', reason: 'drift', seconds: 10 },
      }));
      return lock.analyseLock({ steps: run.steps, trace: sortByT([...run.trace, ...corrections]) });
    };
    const one = withCorrections(1);
    expect(one.corrections.steady).toEqual([{ at: T0 + 20_000, step: 'D' }]);
    expect(one.outcome).toBe('pass');
    const two = withCorrections(2);
    expect(two.outcome).toBe('fail');
    expect(two.failures).toContain('2 corrections for drift in steady play (at most 1)');
  });

  it('does not count Spotify starting late as drift, however long it stands still', () => {
    // 600 ms is more than D-027 saw (350 ms); the reports in it are not judged.
    const result = judge({ stallMs: 600 });
    expect(result.outcome).toBe('pass');
    expect(result.player.notJudged['Spotify settling']).toBeGreaterThan(0);
  });
});

describe('the text', () => {
  it('says per step what was expected and what the video and the lock did', () => {
    const c = stepOf(judge(), 'C');
    const [verdict, seen] = lock.lockStepLines(c);
    expect(verdict).toBe('lock pass: in step (|drift| ≤ 150 ms) within 4.00 s of the play');
    expect(seen).toMatch(/^lock seen: video paused → buffering → playing; lock: \+80 ms play/);
  });

  it('marks a failure and a step it could not judge', () => {
    const g = stepOf(judge({ missingPause: 'G' }), 'G');
    expect(lock.lockStepLines(g)).toContain('! lock: the video never paused');
    const d = stepOf(judge({ covered: { from: 20_000, to: 30_000 } }), 'D');
    expect(lock.lockStepLines(d)[0]).toMatch(/^lock n\/a: /);
    expect(lock.lockStepLines(d).some((l) => l.startsWith('? lock: the window'))).toBe(true);
  });

  it('says over the whole run that a track change is a seek within the one video', () => {
    const lines = lock.lockSummaryLines(judge());
    expect(lines[0]).toBe('Sync lock: pass');
    expect(lines[1]).toContain('a track change is a seek within the loaded video, not a load');
    expect(
      lines.some((l) => l.startsWith('  Steady drift over all steady play: median 0 ms')),
    ).toBe(true);
  });
});

function sortByT(lines: TraceLine[]): TraceLine[] {
  return lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.t - b.l.t || a.i - b.i)
    .map((x) => x.l);
}

describe('live-check.mjs --analyse', () => {
  const TIMEOUT_MS = 30_000;
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'vibes-live-lock-test-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Writes a made-up run as a finished live check leaves it, and analyses it again. */
  function analyse(
    run: MadeUpRun,
    { lockRun, args = [] }: { lockRun: boolean; args?: string[] },
  ): Promise<{ code: number | null; stdout: string; result: Record<string, unknown> }> {
    writeFileSync(join(dir, 'run.json'), JSON.stringify(runJson(run, dir, lockRun)));
    writeFileSync(join(dir, 'trace.log'), traceLog(run));
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [SCRIPT, '--analyse', ...args, '--out', dir], {
        cwd: ROOT,
        stdio: 'pipe',
      });
      let stdout = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => (stdout += chunk));
      child.on('error', reject);
      child.on('close', (code) => {
        const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) as Record<
          string,
          unknown
        >;
        resolve({ code, stdout, result });
      });
    });
  }

  const lockOf = (result: Record<string, unknown>): unknown =>
    (result.analysis as Record<string, unknown>).lock;

  it(
    'judges no lock without --lock, and says nothing about one',
    async () => {
      const { code, stdout, result } = await analyse(madeUpRun(), { lockRun: false });
      expect(code).toBe(0);
      expect(stdout).toContain('vibes live check: every expectation held');
      expect(stdout).not.toContain('Sync lock');
      expect(stdout).not.toMatch(/^ +lock /m);
      expect(lockOf(result)).toBeUndefined();
    },
    TIMEOUT_MS,
  );

  it(
    'judges a --lock run as one, step by step and over the whole run',
    async () => {
      const { code, stdout, result } = await analyse(madeUpRun(), { lockRun: true });
      expect(code).toBe(0);
      expect(stdout).toContain(
        '      lock pass: in step (|drift| ≤ 150 ms) within 4.00 s of the play',
      );
      expect(stdout).toContain('\nSync lock: pass\n');
      expect(lockOf(result)).toMatchObject({ outcome: 'pass' });
    },
    TIMEOUT_MS,
  );

  it(
    'judges the lock of any run with --lock, and exits 2 when it failed',
    async () => {
      const run = madeUpRun(undefined, { missingPause: 'G' });
      const { code, stdout, result } = await analyse(run, { lockRun: false, args: ['--lock'] });
      expect(code).toBe(2);
      expect(stdout).toContain('Sync lock: FAIL');
      expect(result.outcome).toBe('fail');
    },
    TIMEOUT_MS,
  );

  it(
    'exits 3 when play could not be judged because the window could not be seen',
    async () => {
      const run = madeUpRun(undefined, { covered: { from: 20_000, to: 30_000 } });
      const { code, result } = await analyse(run, { lockRun: true });
      expect(code).toBe(3);
      expect(result.outcome).toBe('inconclusive');
    },
    TIMEOUT_MS,
  );
});

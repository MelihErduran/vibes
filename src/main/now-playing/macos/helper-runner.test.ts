import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NowPlayingSample } from '../source';
import { RUNNER_LIMITS, WAKE, createHelperRunner, type HelperChild } from './helper-runner';

const TRACK_ID = 'spotify:track:0000000000000000000001';
const OTHER_TRACK_ID = 'spotify:track:0000000000000000000002';
const METADATA = {
  name: 'Test Song',
  artist: 'Test Artist',
  album: 'Test Album',
  albumArtist: 'Test Album Artist',
  duration: 215_000,
  artworkUrl: null,
};

/** A helper process the test drives: it prints what the test says and dies when told. */
function fakeChild() {
  const listeners = {
    stdout: [] as ((text: string) => void)[],
    stderr: [] as ((text: string) => void)[],
    exit: [] as ((description: string) => void)[],
  };
  const state = { written: [] as string[], killed: false };
  const child: HelperChild = {
    onStdout: (listener) => listeners.stdout.push(listener),
    onStderr: (listener) => listeners.stderr.push(listener),
    onExit: (listener) => listeners.exit.push(listener),
    write: (text) => state.written.push(text),
    kill: () => {
      state.killed = true;
    },
  };
  const printRaw = (text: string): void => {
    for (const listener of listeners.stdout) listener(text);
  };
  return {
    child,
    state,
    printRaw,
    /** Prints each message as one JSON line, all in one chunk. */
    print: (...messages: object[]): void => {
      printRaw(messages.map((message) => `${JSON.stringify(message)}\n`).join(''));
    },
    printError: (text: string): void => {
      for (const listener of listeners.stderr) listener(text);
    },
    exit: (description = 'exit code 1'): void => {
      for (const listener of listeners.exit) listener(description);
    },
  };
}

type FakeChild = ReturnType<typeof fakeChild>;

/** A runner whose every helper is a fake, with the samples and log lines it produced. */
function setup() {
  const children: FakeChild[] = [];
  const spawnTimes: number[] = [];
  const samples: NowPlayingSample[] = [];
  const log: string[] = [];
  let failSpawn: Error | null = null;
  const source = createHelperRunner({
    spawn: () => {
      spawnTimes.push(Date.now());
      if (failSpawn !== null) throw failSpawn;
      const fake = fakeChild();
      children.push(fake);
      return fake.child;
    },
    log: (message) => log.push(message),
  });
  const latest = (): FakeChild => {
    const fake = children.at(-1);
    if (fake === undefined) throw new Error('no helper was started');
    return fake;
  };
  return {
    source,
    children,
    spawnTimes,
    samples,
    log,
    latest,
    start: () => {
      source.start((sample) => samples.push(sample));
    },
    failSpawnWith: (error: Error | null) => {
      failSpawn = error;
    },
  };
}

const at = (): number => Date.now();
const hello = (): object => ({ type: 'hello', at: at() });
const connecting = (): object => ({ type: 'connecting', at: at() });
const notRunning = (): object => ({ type: 'not-running', at: at() });
const error = (number: number | null, message = 'Error'): object => ({
  type: 'error',
  number,
  message,
  at: at(),
});
const playing = (position: number, track?: object): object => ({
  type: 'sample',
  state: 'playing',
  id: TRACK_ID,
  position,
  t0: at() - 4,
  t1: at() + 4,
  at: at() + 4,
  ...(track === undefined ? {} : { track }),
});

/** A position the decoder drops: far past the end of the 215 s test song. */
const PAST_END = 9999;
const ad = (): object => ({
  type: 'sample',
  state: 'playing',
  id: 'spotify:ad:00000000000000000000000000000abc',
  position: 3,
  t0: at(),
  t1: at(),
  at: at(),
});

const noTrack = (): object => ({ type: 'sample', state: 'stopped', id: null, at: at() });

const sourceFailed = { kind: 'unavailable', reason: 'source-failed' };
/** How long a silent helper is given before it is restarted, second chance included. */
const SILENT_FOR = RUNNER_LIMITS.silenceMs + RUNNER_LIMITS.secondChanceMs;

describe('createHelperRunner', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-12-13T12:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('reading', () => {
    it('turns the helper’s lines into samples', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(hello(), connecting(), playing(12.5, METADATA), playing(12.75));
      expect(samples).toEqual([
        {
          kind: 'track',
          track: {
            uri: TRACK_ID,
            kind: 'track',
            name: 'Test Song',
            artist: 'Test Artist',
            album: 'Test Album',
            albumArtist: 'Test Album Artist',
            durationSeconds: 215,
            artworkUrl: null,
          },
          state: 'playing',
          position: 12.5,
          at: at(),
        },
        expect.objectContaining({ kind: 'track', position: 12.75 }),
      ]);
    });

    it('reads lines that arrive split across chunks', () => {
      const { start, latest, samples } = setup();
      start();
      const text = `${JSON.stringify(playing(1, METADATA))}\n${JSON.stringify(notRunning())}\n`;
      for (const piece of [text.slice(0, 10), text.slice(10, 200), text.slice(200)]) {
        latest().printRaw(piece);
      }
      expect(samples.map((sample) => sample.kind)).toEqual(['track', 'unavailable']);
    });

    it('reports Spotify not running', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(hello(), notRunning());
      expect(samples).toEqual([{ kind: 'unavailable', reason: 'not-running', at: at() }]);
    });

    it('treats the errors of a Spotify that is quitting as not running', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(error(-600), error(-609), error(-2700));
      expect(samples).toEqual(
        Array(3).fill({ kind: 'unavailable', reason: 'not-running', at: at() }),
      );
    });

    it('leaves out readings it cannot trust, and says why once', () => {
      const { start, latest, samples, log } = setup();
      start();
      latest().print(playing(1), playing(1.25));
      expect(samples).toEqual([]);
      expect(log).toEqual(['now-playing: dropped a reading: no-metadata']);
    });

    it('says nothing about no track until it has lasted, then reports it at every reading', () => {
      const { start, latest, samples, log } = setup();
      start();
      latest().print(noTrack());
      vi.advanceTimersByTime(5);
      latest().print(noTrack());
      expect(samples).toEqual([]);
      expect(log).toEqual([]);
      vi.advanceTimersByTime(995);
      latest().print(noTrack());
      vi.advanceTimersByTime(1000);
      latest().print(noTrack());
      expect(samples).toEqual([
        { kind: 'idle', reason: 'no-track', state: 'stopped', at: at() - 1000 },
        { kind: 'idle', reason: 'no-track', state: 'stopped', at: at() },
      ]);
    });

    it('goes from a song straight to not running when Spotify quits', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(90);
      latest().print(noTrack());
      vi.advanceTimersByTime(1000);
      latest().print(notRunning());
      expect(
        samples.map((sample) => `${sample.kind}:${'reason' in sample ? sample.reason : ''}`),
      ).toEqual(['track:', 'unavailable:not-running']);
    });

    it('goes from not running straight to a song when Spotify starts', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(notRunning());
      vi.advanceTimersByTime(2000);
      latest().print(connecting(), noTrack());
      // Spotify's "Stopped" notification makes the app ask again at once (pollNow).
      vi.advanceTimersByTime(5);
      latest().print(noTrack());
      vi.advanceTimersByTime(231);
      latest().print(playing(0.2, METADATA));
      expect(samples.map((sample) => sample.kind)).toEqual(['unavailable', 'track']);
    });

    it('does not let an unconfirmed reading start a run of trouble, or log it as one', () => {
      const { start, latest, samples, log } = setup();
      start();
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(250);
      latest().print(noTrack());
      vi.advanceTimersByTime(1000);
      // Untrustworthy readings from here: the run starts with the first of them, not before.
      for (let elapsed = 0; elapsed < RUNNER_LIMITS.errorGraceMs; elapsed += 250) {
        latest().print(playing(PAST_END));
        vi.advanceTimersByTime(250);
      }
      expect(samples.map((sample) => sample.kind)).toEqual(['track']);
      expect(log).toEqual(['now-playing: dropped a reading: position-past-end']);
    });

    it('does not let an unconfirmed reading end a run of trouble either', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(250);
      latest().print(playing(PAST_END));
      vi.advanceTimersByTime(RUNNER_LIMITS.errorGraceMs / 2);
      latest().print(noTrack());
      vi.advanceTimersByTime(RUNNER_LIMITS.errorGraceMs / 2);
      latest().print(playing(PAST_END));
      expect(samples.at(-1)).toEqual({ ...sourceFailed, at: at() + 4 });
    });

    it('passes ads on as idle', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(ad());
      expect(samples).toEqual([{ kind: 'idle', reason: 'ad', state: 'playing', at: at() }]);
    });

    it('reports a song whose duration it cannot believe as unsupported, and logs why once per track', () => {
      const { start, latest, samples, log } = setup();
      start();
      latest().print(playing(1, { ...METADATA, duration: 215 }), playing(1.25), playing(1.5));
      expect(samples).toEqual(
        Array(3).fill({ kind: 'idle', reason: 'unsupported', state: 'playing', at: at() + 4 }),
      );
      latest().print(
        { ...playing(1, { ...METADATA, duration: null }), id: OTHER_TRACK_ID },
        { ...playing(1.25), id: OTHER_TRACK_ID },
      );
      expect(samples).toHaveLength(5);
      expect(log).toEqual([
        `now-playing: reported ${TRACK_ID} as unsupported (bad-duration): Spotify gave its duration as 215`,
        `now-playing: reported ${OTHER_TRACK_ID} as unsupported (bad-duration): Spotify gave no duration`,
      ]);
    });
  });

  describe('dropped readings', () => {
    it('change nothing when there is just one', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(250);
      latest().print(playing(PAST_END));
      vi.advanceTimersByTime(250);
      latest().print(playing(1.5));
      expect(samples.map((sample) => sample.kind)).toEqual(['track', 'track']);
    });

    it('change nothing while a run of them is shorter than the grace period', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      for (let elapsed = 0; elapsed < RUNNER_LIMITS.errorGraceMs; elapsed += 250) {
        latest().print(playing(PAST_END));
        vi.advanceTimersByTime(250);
      }
      expect(samples.map((sample) => sample.kind)).toEqual(['track']);
    });

    it('report source-failed once they have lasted the grace period, and at every one after', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(250);
      latest().print(playing(PAST_END));
      vi.advanceTimersByTime(RUNNER_LIMITS.errorGraceMs - 1);
      latest().print(playing(PAST_END));
      expect(samples).toHaveLength(1);

      vi.advanceTimersByTime(1);
      latest().print(playing(PAST_END));
      expect(samples.at(-1)).toEqual({ ...sourceFailed, at: at() + 4 });
      vi.advanceTimersByTime(250);
      latest().print(playing(PAST_END));
      expect(samples.map((sample) => sample.kind)).toEqual(['track', 'unavailable', 'unavailable']);

      // A reading it can trust brings the song back.
      latest().print(playing(4.5));
      expect(samples.at(-1)).toMatchObject({ kind: 'track', position: 4.5 });
    });

    it('count from the first of the run, metadata that never arrives included', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1));
      vi.advanceTimersByTime(RUNNER_LIMITS.errorGraceMs);
      latest().print(playing(4));
      expect(samples).toEqual([{ ...sourceFailed, at: at() + 4 }]);
    });

    it('start over after any sample in between, a song or anything else', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      const graceMinusOneReading = RUNNER_LIMITS.errorGraceMs - 250;
      for (const between of [() => playing(2), ad, () => playing(3)]) {
        for (let elapsed = 0; elapsed < graceMinusOneReading; elapsed += 250) {
          latest().print(playing(PAST_END));
          vi.advanceTimersByTime(250);
        }
        latest().print(between());
      }
      latest().print(playing(PAST_END));
      expect(samples.map((sample) => sample.kind)).toEqual(['track', 'track', 'idle', 'track']);
    });

    it('share their run with unexplained errors', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(250);
      latest().print(error(-1712));
      vi.advanceTimersByTime(RUNNER_LIMITS.errorGraceMs / 2);
      latest().print(playing(PAST_END));
      vi.advanceTimersByTime(RUNNER_LIMITS.errorGraceMs / 2);
      expect(samples).toHaveLength(1);
      latest().print(playing(PAST_END));
      expect(samples.at(-1)).toEqual({ ...sourceFailed, at: at() + 4 });
    });

    it('never restart the helper, which is alive and talking', () => {
      const { start, latest, samples, children } = setup();
      start();
      latest().print(playing(1, METADATA));
      for (let elapsed = 0; elapsed < 2 * RUNNER_LIMITS.silenceMs; elapsed += 250) {
        latest().print(playing(PAST_END));
        vi.advanceTimersByTime(250);
      }
      expect(children).toHaveLength(1);
      expect(latest().state.killed).toBe(false);
      const afterTheSong = samples.slice(1);
      expect(afterTheSong.length).toBeGreaterThan(0);
      for (const sample of afterTheSong) expect(sample).toMatchObject(sourceFailed);
    });
  });

  describe('permission', () => {
    it('reports a refused permission as not-authorized and keeps the helper', () => {
      const { start, latest, samples, children } = setup();
      start();
      for (let i = 0; i < 12; i++) {
        latest().print(connecting(), error(-1743, 'Not authorized to send Apple events.'));
        vi.advanceTimersByTime(5000);
      }
      expect(samples).toHaveLength(12);
      expect(new Set(samples.map((sample) => JSON.stringify({ ...sample, at: 0 })))).toEqual(
        new Set([JSON.stringify({ kind: 'unavailable', reason: 'not-authorized', at: 0 })]),
      );
      expect(children).toHaveLength(1);
      expect(latest().state.killed).toBe(false);
    });

    it('waits minutes for the user to answer the prompt after "connecting"', () => {
      const { start, latest, samples, children } = setup();
      start();
      latest().print(hello(), connecting());
      vi.advanceTimersByTime(RUNNER_LIMITS.connectingMs - 1000);
      expect(samples).toEqual([]);
      expect(latest().state.killed).toBe(false);

      latest().print(playing(1, METADATA));
      expect(samples).toEqual([expect.objectContaining({ kind: 'track' })]);
      expect(children).toHaveLength(1);
    });

    it('gives up on a prompt nobody answers, eventually', () => {
      const { start, latest, samples, children, log } = setup();
      start();
      latest().print(hello(), connecting());
      vi.advanceTimersByTime(RUNNER_LIMITS.connectingMs);
      expect(children[0]?.state.killed).toBe(false);
      vi.advanceTimersByTime(RUNNER_LIMITS.secondChanceMs);
      expect(children[0]?.state.killed).toBe(true);
      expect(samples).toEqual([{ ...sourceFailed, at: at() }]);
      expect(log.at(-1)).toBe('now-playing: the helper printed nothing for 182 s');
      vi.advanceTimersByTime(RUNNER_LIMITS.firstRestartMs);
      expect(children).toHaveLength(2);
    });

    it('is patient only after "connecting": a silence anywhere else is a stuck helper', () => {
      const { start, latest, children } = setup();
      start();
      latest().print(hello(), connecting(), playing(1, METADATA));
      vi.advanceTimersByTime(SILENT_FOR);
      expect(children[0]?.state.killed).toBe(true);
    });
  });

  describe('errors', () => {
    it('tolerates unexplained errors for a moment, then reports source-failed', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(error(-1712, 'AppleEvent timed out.'));
      vi.advanceTimersByTime(1000);
      latest().print(error(-1712));
      vi.advanceTimersByTime(1000);
      latest().print(error(-1712));
      expect(samples).toEqual([]);

      vi.advanceTimersByTime(1000);
      latest().print(error(-1712));
      expect(samples).toEqual([{ ...sourceFailed, at: at() }]);

      latest().print(playing(1, METADATA), error(-1712));
      expect(samples.map((sample) => sample.kind)).toEqual(['unavailable', 'track']);
    });

    it('counts a run of unexplained errors from its first, not from the start', () => {
      const { start, latest, samples } = setup();
      start();
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(10_000);
      latest().print(playing(2));
      latest().print(error(null, 'TypeError: undefined is not an object'));
      expect(samples.map((sample) => sample.kind)).toEqual(['track', 'track']);
    });

    it('logs errors, stderr and unreadable lines, leaving out repeats', () => {
      const { start, latest, log } = setup();
      start();
      latest().print(error(-1743, 'Not authorized.'), error(-1743, 'Not authorized.'));
      latest().printError('execution error: something (-2700)\n');
      latest().printRaw('garbage\ngarbage\n');
      expect(log).toEqual([
        'now-playing: Spotify answered error -1743: Not authorized.',
        'now-playing: helper: execution error: something (-2700)',
        'now-playing: unreadable line from the helper: garbage',
      ]);
    });
  });

  describe('restarts', () => {
    it('restarts a helper that exits, reporting source-failed', () => {
      const { start, latest, samples, children, log } = setup();
      start();
      latest().print(playing(1, METADATA));
      latest().exit('exit code 1');
      expect(samples.at(-1)).toEqual({ ...sourceFailed, at: at() });
      expect(log.at(-1)).toBe('now-playing: the helper exited (exit code 1)');

      vi.advanceTimersByTime(RUNNER_LIMITS.firstRestartMs - 1);
      expect(children).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(children).toHaveLength(2);

      // The new helper sends its metadata again, and a fresh decoder takes it.
      latest().print(playing(5, METADATA));
      expect(samples.at(-1)).toMatchObject({ kind: 'track', position: 5 });
    });

    it('restarts a helper still silent after its second chance, and says how long it waited', () => {
      const { start, latest, samples, children, log } = setup();
      start();
      latest().print(hello(), playing(1, METADATA));
      vi.advanceTimersByTime(SILENT_FOR - 1);
      expect(children[0]?.state.killed).toBe(false);
      expect(samples).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(children[0]?.state.killed).toBe(true);
      expect(samples.at(-1)).toEqual({ ...sourceFailed, at: at() });
      expect(log.at(-1)).toBe('now-playing: the helper printed nothing for 22 s');
      vi.advanceTimersByTime(RUNNER_LIMITS.firstRestartMs);
      expect(children).toHaveLength(2);
    });

    it('restarts a helper that never prints anything', () => {
      const { start, children } = setup();
      start();
      vi.advanceTimersByTime(SILENT_FOR + RUNNER_LIMITS.firstRestartMs);
      expect(children).toHaveLength(2);
    });

    it('gives a silent helper a second chance: output read in that time keeps it', () => {
      // As after the app was frozen: the overdue watchdog fires before the helper's waiting
      // output has been read, and the output is read a moment later.
      const { start, latest, samples, children, log } = setup();
      start();
      latest().print(hello(), playing(1, METADATA));
      vi.advanceTimersByTime(RUNNER_LIMITS.silenceMs);
      expect(latest().state.killed).toBe(false);
      expect(samples).toHaveLength(1);

      latest().print(playing(26));
      vi.advanceTimersByTime(RUNNER_LIMITS.secondChanceMs);
      expect(latest().state.killed).toBe(false);
      expect(children).toHaveLength(1);
      expect(samples.map((sample) => sample.kind)).toEqual(['track', 'track']);
      expect(log).toEqual([]);

      // The line re-armed the ordinary watchdog, second chance and all.
      vi.advanceTimersByTime(SILENT_FOR - RUNNER_LIMITS.secondChanceMs - 1);
      expect(latest().state.killed).toBe(false);
    });

    it('gives the same second chance after "connecting"', () => {
      const { start, latest, children } = setup();
      start();
      latest().print(hello(), connecting());
      vi.advanceTimersByTime(RUNNER_LIMITS.connectingMs + RUNNER_LIMITS.secondChanceMs / 2);
      latest().print(playing(1, METADATA));
      vi.advanceTimersByTime(RUNNER_LIMITS.secondChanceMs);
      expect(children[0]?.state.killed).toBe(false);
    });

    it('does not count unreadable lines as signs of life', () => {
      const { start, latest, children } = setup();
      start();
      for (let i = 0; i < SILENT_FOR / 1000; i++) {
        latest().printRaw('garbage\n');
        vi.advanceTimersByTime(1000);
      }
      expect(children[0]?.state.killed).toBe(true);
    });

    it('backs off 1, 2, 4, 8, 16 and then 30 s between helpers that keep dying', () => {
      const { start, latest, spawnTimes } = setup();
      start();
      const delays: number[] = [];
      for (let i = 0; i < 7; i++) {
        const exitedAt = Date.now();
        const helpers = spawnTimes.length;
        latest().exit();
        for (let waited = 0; spawnTimes.length === helpers && waited < 60_000; waited += 500) {
          vi.advanceTimersByTime(500);
        }
        delays.push((spawnTimes.at(-1) ?? Number.NaN) - exitedAt);
      }
      expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
    });

    it('starts the backoff over after a helper that ran well for a while', () => {
      const { start, latest, spawnTimes } = setup();
      start();
      latest().exit();
      vi.advanceTimersByTime(1000);
      latest().exit();
      vi.advanceTimersByTime(2000);
      expect(spawnTimes).toHaveLength(3);

      for (let i = 0; i < RUNNER_LIMITS.healthyMs / 250; i++) {
        latest().print(playing(i / 4, i === 0 ? METADATA : undefined));
        vi.advanceTimersByTime(250);
      }
      latest().exit();
      vi.advanceTimersByTime(RUNNER_LIMITS.firstRestartMs);
      expect(spawnTimes).toHaveLength(4);
    });

    it('keeps trying, with the same backoff, when the helper cannot be started at all', () => {
      const { start, samples, spawnTimes, log, failSpawnWith } = setup();
      failSpawnWith(new Error('spawn EAGAIN'));
      start();
      expect(samples).toEqual([{ ...sourceFailed, at: at() }]);
      expect(log).toEqual(['now-playing: could not start the helper: spawn EAGAIN']);
      vi.advanceTimersByTime(1000 + 2000 + 4000);
      expect(spawnTimes).toHaveLength(4);

      failSpawnWith(null);
      vi.advanceTimersByTime(8000);
      expect(spawnTimes).toHaveLength(5);
    });

    it('ignores a helper it has given up on', () => {
      const { start, children, samples } = setup();
      start();
      vi.advanceTimersByTime(SILENT_FOR);
      const abandoned = children[0];
      abandoned?.print(playing(1, METADATA));
      abandoned?.exit();
      expect(samples).toEqual([{ ...sourceFailed, at: at() }]);
    });
  });

  describe('pollNow', () => {
    it('wakes the helper with a newline', () => {
      const { source, start, latest } = setup();
      start();
      source.pollNow();
      source.pollNow();
      expect(latest().state.written).toEqual([WAKE, WAKE]);
    });

    it('does nothing while no helper is running', () => {
      const { source, start, latest, children } = setup();
      source.pollNow();
      start();
      latest().exit();
      source.pollNow();
      expect(children[0]?.state.written).toEqual([]);
    });
  });

  describe('stop', () => {
    it('kills the helper, clears every timer, and calls nothing afterwards', () => {
      const { source, start, latest, samples, children } = setup();
      start();
      latest().print(playing(1, METADATA));
      source.stop();
      expect(latest().state.killed).toBe(true);
      expect(vi.getTimerCount()).toBe(0);

      latest().print(playing(2), notRunning());
      latest().exit();
      vi.advanceTimersByTime(RUNNER_LIMITS.connectingMs * 2);
      expect(samples).toHaveLength(1);
      expect(children).toHaveLength(1);
    });

    it('clears the second chance too', () => {
      const { source, start, latest, children } = setup();
      start();
      latest().print(hello());
      vi.advanceTimersByTime(RUNNER_LIMITS.silenceMs);
      expect(vi.getTimerCount()).toBe(1);
      source.stop();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(RUNNER_LIMITS.secondChanceMs + RUNNER_LIMITS.maxRestartMs);
      expect(children).toHaveLength(1);
    });

    it('cancels a pending restart', () => {
      const { source, start, latest, children } = setup();
      start();
      latest().exit();
      expect(vi.getTimerCount()).toBe(1);
      source.stop();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(RUNNER_LIMITS.maxRestartMs);
      expect(children).toHaveLength(1);
    });

    it('may be called by the listener, even in the middle of a chunk of lines', () => {
      const { source, latest } = setup();
      const seen: NowPlayingSample[] = [];
      source.start((sample) => {
        seen.push(sample);
        source.stop();
      });
      latest().print(notRunning(), notRunning(), notRunning());
      expect(seen).toHaveLength(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('may be called by the listener when it hears source-failed', () => {
      const { source, latest, children } = setup();
      source.start(() => {
        source.stop();
      });
      latest().exit();
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(RUNNER_LIMITS.maxRestartMs);
      expect(children).toHaveLength(1);
    });

    it('allows starting again, but not starting twice', () => {
      const { source, start, children } = setup();
      start();
      expect(() => {
        start();
      }).toThrow(/already started/);
      source.stop();
      start();
      expect(children).toHaveLength(2);
    });
  });
});

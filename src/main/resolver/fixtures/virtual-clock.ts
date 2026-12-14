/**
 * Virtual time for the fixture replay (replay.ts) and the recorder's tests: a clock, timers and a
 * `sleep` that only move when they are driven, so that a resolution which takes half a minute of
 * MusicBrainz pacing and the service's waits replays in milliseconds, the same way every time.
 *
 * `runUntil` drives it: it runs the earliest timer, moving the clock to that timer's time, lets
 * every promise that can settle settle, and goes on until the work is done. Nothing here waits
 * for real time, and nothing reads the real clock.
 *
 * The resolver's test support has a manual clock too (test-support.ts, `ManualClock`), moved by a
 * test in steps it chooses. This one exists because the report runs outside vitest, and that
 * file imports vitest, and because driving a replay to its end needs "run the next timer", which
 * that clock does not offer. Timers due at the same moment run in the order they were set, as
 * Node's do.
 */
import type { ResolverTimers } from '../controller';
import type { Sleep } from '../sources/http';

interface Timer {
  at: number;
  run: () => void;
}

/** Rounds of the event loop after each timer: each one runs every promise reaction queued. */
const SETTLE_ROUNDS = 5;

/** Lets every promise that can settle settle, without real waiting. */
export async function settle(): Promise<void> {
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

export class VirtualClock {
  /** Epoch milliseconds. */
  now: number;
  readonly timers: ResolverTimers;
  readonly sleep: Sleep;
  readonly #pending = new Map<number, Timer>();
  #nextId = 1;

  constructor(start: number) {
    this.now = start;
    this.timers = {
      set: (run, delayMs) => {
        const id = this.#nextId;
        this.#nextId += 1;
        this.#pending.set(id, { at: this.now + Math.max(0, delayMs), run });
        return id;
      },
      clear: (handle) => {
        if (typeof handle === 'number') this.#pending.delete(handle);
      },
    };
    this.sleep = (ms, signal) =>
      new Promise<void>((resolve) => {
        if (signal?.aborted === true) {
          resolve();
          return;
        }
        const onAbort = (): void => {
          this.timers.clear(handle);
          resolve();
        };
        const handle = this.timers.set(() => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        }, ms);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
  }

  /** Timers set and not yet run or cleared. */
  get pendingCount(): number {
    return this.#pending.size;
  }

  /** `now` as a function, for the code that wants one. */
  readonly read = (): number => this.now;

  /**
   * Runs the earliest timer, after moving the clock to its time, and lets promises settle. False
   * when no timer is pending.
   */
  async step(): Promise<boolean> {
    let next: [number, Timer] | null = null;
    for (const entry of this.#pending) {
      if (next === null || entry[1].at < next[1].at) next = entry;
    }
    if (next === null) return false;
    this.#pending.delete(next[0]);
    this.now = Math.max(this.now, next[1].at);
    next[1].run();
    await settle();
    return true;
  }
}

export type Driven<T> =
  | { status: 'done'; value: T }
  /** Virtual time ran past the limit first. */
  | { status: 'timeout' }
  /** Nothing was left to run and the work was still not done: it waits for something else. */
  | { status: 'stuck' };

/**
 * Drives `clock` until `work` settles, or until `limitMs` of virtual time have passed. `work`
 * must not reject.
 */
export async function runUntil<T>(
  clock: VirtualClock,
  work: Promise<T>,
  limitMs: number,
): Promise<Driven<T>> {
  let outcome: { value: T } | null = null;
  void work.then((value) => {
    outcome = { value };
  });
  const deadline = clock.now + limitMs;
  await settle();
  for (;;) {
    const done = outcome as { value: T } | null;
    if (done !== null) return { status: 'done', value: done.value };
    if (clock.now > deadline) return { status: 'timeout' };
    if (!(await clock.step())) {
      // A last chance for work that finishes without a timer.
      await settle();
      const late = outcome as { value: T } | null;
      return late === null ? { status: 'stuck' } : { status: 'done', value: late.value };
    }
  }
}

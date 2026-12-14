/**
 * Time for the resolver service, on the `ResolverTimers` it was given, so that tests move time
 * by hand and the service never reads a clock or sets a timer of its own.
 *
 * Two things the service needs again and again: a set of timers it can clear in one go (when
 * the track changes, or on `stop()`), and a way for a piece of work that was called off to stop
 * at its next step without anyone having to check a flag by hand.
 */
import type { ResolverTimers } from './controller';

/**
 * Thrown inside work that was called off (a track change, a user's "retry", `stop()`). The
 * service catches it where the work began; it never reaches the service's caller.
 */
export class Aborted extends Error {
  constructor() {
    super('called off');
    this.name = 'Aborted';
  }
}

/** Throws `Aborted` if `signal` says the work is over. Called after every wait. */
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw new Aborted();
}

export interface TimerSet {
  /** Runs `run` after `delayMs` (0 or more). Returns a function that cancels it. */
  after(delayMs: number, run: () => void): () => void;
  /** Cancels every timer this set started that has not run yet. */
  clearAll(): void;
}

export function createTimerSet(timers: ResolverTimers): TimerSet {
  const pending = new Map<symbol, unknown>();
  return {
    after(delayMs, run) {
      const id = Symbol('timer');
      const handle = timers.set(
        () => {
          // A timer cleared after it was queued to run must not run.
          if (pending.delete(id)) run();
        },
        Math.max(0, delayMs),
      );
      pending.set(id, handle);
      return () => {
        if (pending.has(id)) {
          timers.clear(pending.get(id));
          pending.delete(id);
        }
      };
    },
    clearAll() {
      for (const handle of pending.values()) timers.clear(handle);
      pending.clear();
    },
  };
}

/**
 * Waits `ms`, or until `signal` aborts, whichever comes first, or until `wake` says the wait
 * is no longer needed (it is called once now and again each time `subscribe` calls back).
 * Never rejects: the caller checks the signal afterwards.
 */
export function waitFor(
  timers: TimerSet,
  ms: number,
  signal: AbortSignal,
  until?: { ready: () => boolean; subscribe: (wake: () => void) => () => void },
): Promise<void> {
  if (signal.aborted || (until?.ready() ?? false)) return Promise.resolve();
  return new Promise((resolve) => {
    let unsubscribe: () => void = () => undefined;
    let cancelTimer: () => void = () => undefined;
    const done = (): void => {
      cancelTimer();
      unsubscribe();
      signal.removeEventListener('abort', done);
      resolve();
    };
    cancelTimer = timers.after(ms, done);
    signal.addEventListener('abort', done, { once: true });
    if (until !== undefined) {
      unsubscribe = until.subscribe(() => {
        if (until.ready()) done();
      });
    }
  });
}

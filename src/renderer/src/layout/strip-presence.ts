/**
 * When the strip and the mouse pointer show in full screen: for a while after the mouse has
 * moved, a key was pressed or the song has changed.
 *
 * A page is not told of a mouse that moves over a frame of another origin, such as the player's.
 * So before the strip goes there is a moment, `listening`, in which the player's frame lets the
 * mouse through (`pointer-events`, styles.css): a mouse still moving over the video is noticed
 * then, and the strip stays. It goes on letting it through while the strip is away, and stops
 * at the first move, so nobody can find the player not answering to a click.
 *
 * Pure: the timers come in as an argument, and the DOM is the hook's (useStripPresence.ts).
 */

export type StripPhase = 'shown' | 'listening' | 'hidden';

/** How long the strip stays, in milliseconds. */
export const STRIP_MS = { moved: 2_500, song: 6_000, listening: 600 } as const;

export interface StripTimers {
  /** Milliseconds, from any start. */
  now: () => number;
  set: (run: () => void, delayMs: number) => unknown;
  clear: (handle: unknown) => void;
}

export interface StripPresence {
  phase: () => StripPhase;
  subscribe: (listener: () => void) => () => void;
  /** Show the strip, for at least `ms` from now. */
  wake: (ms: number) => void;
  /** Out of full screen: shown, and no timer runs. */
  rest: () => void;
}

/** `inUse`: the mouse rests on the strip, which is no reason to take it away. */
export function createStripPresence(timers: StripTimers, inUse: () => boolean): StripPresence {
  const listeners = new Set<() => void>();
  let phase: StripPhase = 'shown';
  let timer: unknown = null;
  /** The strip stays at least until then: a move of the mouse must not cut a song's time short. */
  let until = 0;

  function enter(next: StripPhase): void {
    if (next === phase) return;
    phase = next;
    for (const listener of listeners) listener();
  }

  function after(ms: number | null, run: () => void): void {
    if (timer !== null) timers.clear(timer);
    timer = ms === null ? null : timers.set(run, ms);
  }

  function wake(ms: number): void {
    const now = timers.now();
    until = Math.max(until, now + ms);
    enter('shown');
    after(until - now, expire);
  }

  function expire(): void {
    if (inUse()) {
      wake(STRIP_MS.moved);
      return;
    }
    enter('listening');
    after(STRIP_MS.listening, () => {
      timer = null;
      enter('hidden');
    });
  }

  return {
    phase: () => phase,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    wake,
    rest() {
      until = 0;
      after(null, () => undefined);
      enter('shown');
    },
  };
}

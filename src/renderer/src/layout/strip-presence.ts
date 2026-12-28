/**
 * When the strip and the mouse pointer show in full screen: for a while after the mouse has
 * moved, a key was pressed or the song has changed.
 *
 * YouTube answers a mouse over its player with its title, its logo and a pause button. So in full
 * screen the player's frame does not take the mouse at all (`playerTakesMouse`): only the strip
 * comes, and a click on the video does nothing there (D-074).
 *
 * With YouTube's own controls on it has to take it, and a page is not told of a mouse that moves
 * over a frame of another origin. So before the strip goes there is a moment, `listening`, in
 * which the frame lets the mouse through: a mouse still moving over the video is noticed then,
 * and the strip stays. The frame goes on letting it through while the strip is away, and stops at
 * the first move, so those controls answer to every click. Without them that moment changes
 * nothing, and is only part of the time the strip stays.
 *
 * Pure: the timers come in as an argument, and the DOM is the hook's (useStripPresence.ts).
 */
import type { ViewMode } from '@shared/view';

export type StripPhase = 'shown' | 'listening' | 'hidden';

/** How long the strip stays, in milliseconds. */
export const STRIP_MS = { moved: 2_500, song: 6_000, listening: 600 } as const;

export interface PlayerMouseInput {
  mode: ViewMode;
  /** YouTube's own controls are on (a setting, D-063). */
  youtubeControls: boolean;
  phase: StripPhase;
}

/** Whether the player's frame takes the mouse, rather than the page around it. */
export function playerTakesMouse({ mode, youtubeControls, phase }: PlayerMouseInput): boolean {
  return mode !== 'full' || (youtubeControls && phase === 'shown');
}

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

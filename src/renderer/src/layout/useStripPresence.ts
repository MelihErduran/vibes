/** When the strip shows in full screen (strip-presence.ts), as React state and DOM events. */
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { createStripPresence, STRIP_MS, type StripPhase } from './strip-presence';

const BROWSER_TIMERS = {
  now: (): number => performance.now(),
  set: (run: () => void, delayMs: number): unknown => window.setTimeout(run, delayMs),
  clear: (handle: unknown): void => {
    window.clearTimeout(handle as number);
  },
};

export interface StripPresenceOptions {
  /** Full screen: anywhere else the strip always shows. */
  active: boolean;
  strip: RefObject<HTMLElement | null>;
  /** A change of it brings the strip back: the song, where nothing else names it. */
  song: string | null;
}

export function useStripPresence({ active, strip, song }: StripPresenceOptions): StripPhase {
  const [presence] = useState(() =>
    createStripPresence(BROWSER_TIMERS, () => strip.current?.matches(':hover') ?? false),
  );

  useEffect(() => {
    if (!active) return;
    let last: { x: number; y: number } | null = null;
    const onMove = ({ screenX: x, screenY: y }: PointerEvent): void => {
      // Chromium also sends a move when the page changes under a mouse that is still.
      if (last?.x === x && last.y === y) return;
      last = { x, y };
      presence.wake(STRIP_MS.moved);
    };
    const onKey = (): void => {
      presence.wake(STRIP_MS.moved);
    };
    addEventListener('pointermove', onMove);
    addEventListener('pointerdown', onKey);
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('pointermove', onMove);
      removeEventListener('pointerdown', onKey);
      removeEventListener('keydown', onKey);
      presence.rest();
    };
  }, [active, presence]);

  useEffect(() => {
    if (active) presence.wake(STRIP_MS.song);
  }, [active, presence, song]);

  return useSyncExternalStore(presence.subscribe, presence.phase);
}

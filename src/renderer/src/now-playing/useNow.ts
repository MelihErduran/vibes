/**
 * The wall clock as React state, for things that move on screen between snapshots: the song
 * clock and the debug panel's song time, video time and drift.
 */
import { useEffect, useState } from 'react';

/**
 * Epoch milliseconds, read every `intervalMs` while `running` and not at all otherwise, so a
 * paused song or an empty window runs no loop.
 *
 * The clock cannot be read during render, so this starts at 0 ("not read yet"), takes its
 * first reading on the next animation frame, and keeps the last reading while stopped. Callers
 * must therefore cope with a `now` older than their data: `displayPosition` and `readSync` do.
 */
export function useNow(running: boolean, intervalMs: number): number {
  const [now, setNow] = useState(0);

  useEffect(() => {
    if (!running) return;
    const tick = (): void => {
      setNow(Date.now());
    };
    const firstFrame = requestAnimationFrame(tick);
    const timer = setInterval(tick, intervalMs);
    return () => {
      cancelAnimationFrame(firstFrame);
      clearInterval(timer);
    };
  }, [running, intervalMs]);

  return now;
}

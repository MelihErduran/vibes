/**
 * What Spotify is playing, as the main process last said: a `NowPlayingSnapshot` with a clock
 * anchor (src/shared/now-playing.ts). The main process pushes a new snapshot whenever anything
 * in it changes, never a stream of positions; the UI extrapolates the position itself.
 */
import { useEffect, useState } from 'react';
import { INITIAL_SNAPSHOT, type NowPlayingSnapshot } from '@shared/now-playing';

/**
 * Starts as `INITIAL_SNAPSHOT` ("starting") until the main process answers.
 *
 * Listens first, then asks, like `useWindowShown`: a change in between is not lost. Once a
 * push has arrived the answer to the question is ignored, because it can only be the same
 * state or an older one (every change is pushed, and the reply and a push may arrive in either
 * order). StrictMode's extra mount and unmount is harmless: the first listener is removed and
 * its answer dropped.
 */
export function useNowPlaying(): NowPlayingSnapshot {
  const [snapshot, setSnapshot] = useState<NowPlayingSnapshot>(INITIAL_SNAPSHOT);

  useEffect(() => {
    let active = true;
    let pushed = false;
    const stop = window.vibes.onNowPlaying((next) => {
      pushed = true;
      if (active) setSnapshot(next);
    });
    window.vibes.getNowPlaying().then(
      (first) => {
        if (active && !pushed) setSnapshot(first);
      },
      (error: unknown) => {
        // The preload rejects an invalid answer; the next push will bring the state anyway.
        console.warn('Could not read the now-playing state', error);
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, []);

  return snapshot;
}

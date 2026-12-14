/**
 * Which video goes with the song, as the main process last said: a `MatchSnapshot`
 * (src/shared/match.ts). The resolver lives in the main process; the UI only shows its state
 * and passes on what the user says about it.
 */
import { useEffect, useState } from 'react';
import { INITIAL_MATCH_SNAPSHOT, type MatchSnapshot } from '@shared/match';

/**
 * Starts as `INITIAL_MATCH_SNAPSHOT` (no song, no video) until the main process answers.
 *
 * Listens first, then asks, like `useNowPlaying`: a change in between is not lost, and once a
 * push has arrived the answer to the question is ignored, because it can only be the same
 * state or an older one.
 */
export function useMatch(): MatchSnapshot {
  const [snapshot, setSnapshot] = useState<MatchSnapshot>(INITIAL_MATCH_SNAPSHOT);

  useEffect(() => {
    let active = true;
    let pushed = false;
    const stop = window.vibes.onMatch((next) => {
      pushed = true;
      if (active) setSnapshot(next);
    });
    window.vibes.getMatch().then(
      (first) => {
        if (active && !pushed) setSnapshot(first);
      },
      (error: unknown) => {
        // The preload rejects an invalid answer; the next push will bring the state anyway.
        console.warn('Could not read the match state', error);
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, []);

  return snapshot;
}

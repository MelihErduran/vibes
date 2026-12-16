/**
 * A state the main process owns and pushes, as React state. Listens first, then asks, so that a
 * change in between is not lost; once a push has arrived the answer to the question is ignored,
 * because it can only be the same state or an older one.
 *
 * `get` and `onChange` must not change between renders: define them outside the component.
 */
import { useEffect, useState } from 'react';

export function useBridgeState<T>(
  initial: T,
  get: () => Promise<T>,
  onChange: (listener: (next: T) => void) => () => void,
): T {
  const [state, setState] = useState(initial);

  useEffect(() => {
    let active = true;
    let pushed = false;
    const stop = onChange((next) => {
      pushed = true;
      if (active) setState(() => next);
    });
    get().then(
      (first) => {
        if (active && !pushed) setState(() => first);
      },
      (error: unknown) => {
        // The preload rejects an invalid answer; the next push will bring the state anyway.
        console.warn('Could not read a state from the main process', error);
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, [get, onChange]);

  return state;
}

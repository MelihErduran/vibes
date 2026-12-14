import { useEffect, useState } from 'react';
import { usePageVisible } from './usePageVisible';

export interface PlayerVisibility {
  /** The page is not hidden, as far as the browser engine knows. */
  pageVisible: boolean;
  /** The window is shown and not minimized, according to the main process. */
  windowShown: boolean;
  /** Both of the above: the only state in which the player may play. */
  onScreen: boolean;
}

/** Starts out false, so nothing plays before the main process has answered. */
function useWindowShown(): boolean {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let active = true;
    const update = (value: boolean): void => {
      if (active) setShown(value);
    };
    // Listen first, then ask: a change that happens in between is not lost.
    const stop = window.vibes.onWindowShown(update);
    void window.vibes.isWindowShown().then(update);
    return () => {
      active = false;
      stop();
    };
  }, []);

  return shown;
}

/**
 * Is the player on screen? YouTube allows playback only while it is, so everything that
 * starts or resumes playback goes through this.
 *
 * It takes two signals, and both must agree, because neither is enough alone (measured in M0,
 * docs/DECISIONS.md D-015). The page's own visibility notices the window being covered or left
 * behind on another Space, but can go on saying "visible" after the window is hidden. The main
 * process always knows about hidden and minimized, but not about covered.
 */
export function usePlayerVisibility(): PlayerVisibility {
  const pageVisible = usePageVisible();
  const windowShown = useWindowShown();
  return { pageVisible, windowShown, onScreen: pageVisible && windowShown };
}

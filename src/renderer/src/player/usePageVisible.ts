import { useSyncExternalStore } from 'react';

function subscribe(onChange: () => void): () => void {
  document.addEventListener('visibilitychange', onChange);
  return () => {
    document.removeEventListener('visibilitychange', onChange);
  };
}

/**
 * Does the browser engine consider the page visible? It turns false when the window is
 * minimized, covered by other windows, or left behind on another Space.
 *
 * Not to be used alone: Electron updates it only when the window's on-screen state changes,
 * so it can stay true for a hidden window. `usePlayerVisibility` combines it with what the
 * main process knows.
 */
export function usePageVisible(): boolean {
  return useSyncExternalStore(subscribe, () => document.visibilityState === 'visible');
}

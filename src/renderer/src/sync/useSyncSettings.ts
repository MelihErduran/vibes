/**
 * The app's sync settings, as the main process last said (src/shared/sync.ts): the output
 * latency. The main process owns them and keeps them in the store; the UI shows them, steers
 * the player by them, and changes them only through `setOutputLatency`.
 */
import { useEffect, useState } from 'react';
import { DEFAULT_SYNC_SETTINGS, type SyncSettings } from '@shared/sync';

export interface SyncSettingsState {
  settings: SyncSettings;
  /**
   * The main process has answered (or could not be asked, and the defaults stand). Until then
   * the sync lock loads nothing: a video started with the wrong latency would only be moved.
   */
  known: boolean;
}

const UNKNOWN: SyncSettingsState = { settings: DEFAULT_SYNC_SETTINGS, known: false };

/**
 * Listens first, then asks, like `useMatch`: a change in between is not lost, and once a push
 * has arrived the answer to the question is ignored, because it can only be the same settings
 * or older ones. If the question fails, the defaults are used.
 */
export function useSyncSettings(): SyncSettingsState {
  const [state, setState] = useState<SyncSettingsState>(UNKNOWN);

  useEffect(() => {
    let active = true;
    let pushed = false;
    const stop = window.vibes.onSyncSettings((settings) => {
      pushed = true;
      if (active) setState({ settings, known: true });
    });
    window.vibes.getSyncSettings().then(
      (settings) => {
        if (active && !pushed) setState({ settings, known: true });
      },
      (error: unknown) => {
        // The preload rejects an invalid answer. Waiting for a push could mean waiting for
        // ever (one comes only when the latency changes), so the defaults stand meanwhile.
        console.warn('Could not read the sync settings; using the defaults', error);
        if (active && !pushed) setState({ settings: DEFAULT_SYNC_SETTINGS, known: true });
      },
    );
    return () => {
      active = false;
      stop();
    };
  }, []);

  return state;
}

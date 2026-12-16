/**
 * The sync lock in the window: a thin shell around the driver (sync-driver.ts), which feeds the
 * engine and carries out its commands. This hook only connects it: the player host's statuses
 * and commands, the inputs as React has them, the main process for its reports, and the
 * driver's view back into React.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Match } from '@shared/match';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type { PlayerHost } from '../player/usePlayerHost';
import { createSyncDriver, isTargetFailed, syncTargetOf, type SyncView } from './sync-driver';
import type { SyncSettingsState } from './useSyncSettings';

export interface SyncLockOptions {
  host: Pick<PlayerHost, 'ready' | 'error' | 'send' | 'onStatus'>;
  /** `usePlayerVisibility().onScreen`: the only state in which the player may play. */
  onScreen: boolean;
  match: Match;
  nowPlaying: NowPlayingSnapshot;
  settings: SyncSettingsState;
}

const BROWSER_TIMERS = {
  set: (run: () => void, delayMs: number): unknown => window.setTimeout(run, delayMs),
  clear: (handle: unknown): void => {
    window.clearTimeout(handle as number);
  },
};

/**
 * Steers the player by the song, and says what the lock is doing. The only thing in the window
 * that commands the player.
 */
export function useSyncLock({
  host,
  onScreen,
  match,
  nowPlaying,
  settings,
}: SyncLockOptions): SyncView {
  // Made once; nothing happens until the effects below start it.
  const [driver] = useState(() => createSyncDriver({ now: Date.now, timers: BROWSER_TIMERS }));
  const { ready, error, send, onStatus } = host;

  // Started and stopped with the component: StrictMode's extra unmount and mount in
  // development stops and starts it once more, which sends nothing twice (sync-driver.ts).
  useEffect(() => {
    const stopListening = onStatus(driver.status);
    driver.start({
      send,
      report: (report) => {
        window.vibes.reportPlayer({ kind: 'sync', report });
      },
    });
    return () => {
      stopListening();
      driver.stop();
    };
  }, [driver, onStatus, send]);

  const { known } = settings;
  const latency = settings.settings.outputLatencySeconds;
  useEffect(() => {
    const target = syncTargetOf(match);
    driver.update({
      ready: ready && known,
      onScreen,
      target,
      nowPlaying,
      outputLatencySeconds: latency,
      failed: isTargetFailed(error, target),
    });
  }, [driver, ready, known, onScreen, match, nowPlaying, latency, error]);

  return useSyncExternalStore(driver.subscribe, driver.view);
}

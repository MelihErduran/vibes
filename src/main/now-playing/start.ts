/**
 * Starts reading what Spotify plays and keeps every window told: the now-playing source, the
 * engine on top of it, and the two things that ask it to look again early.
 *
 * - Every new snapshot is sent to every open window on `IPC.nowPlaying`. The UI listens first
 *   and asks second, and ignores the answer once anything has been pushed, so every change
 *   has to be pushed (src/renderer/src/now-playing/useNowPlaying.ts).
 * - Spotify's PlaybackStateChanged notification asks the source for a reading now. It is a
 *   trigger only; the clock never sees its contents (macos/spotify-notification.ts).
 * - So does the Mac waking up, so that the first reading after sleep does not wait out a slow
 *   poll interval.
 *
 * Only macOS has a source so far (docs/DECISIONS.md, D-011). Elsewhere nothing starts and the
 * UI keeps INITIAL_SNAPSHOT, "starting", until a Windows or Linux adapter exists.
 */
import { BrowserWindow, powerMonitor, systemPreferences } from 'electron';
import { IPC } from '@shared/ipc';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type { Tracer } from '../trace';
import { createNowPlayingEngine } from './engine';
import { createMacOsNowPlayingSource } from './macos/macos-source';
import { subscribeSpotifyPlaybackChanged } from './macos/spotify-notification';

export interface NowPlaying {
  /** The snapshot the UI should have right now. */
  current(): NowPlayingSnapshot;
  /** Stops the source and every subscription. Nothing is sent afterwards. */
  stop(): void;
}

function sendToAllWindows(snapshot: NowPlayingSnapshot): void {
  for (const window of BrowserWindow.getAllWindows()) {
    const { webContents } = window;
    if (!webContents.isDestroyed()) webContents.send(IPC.nowPlaying, snapshot);
  }
}

/** Starts it all, or returns null where there is no source for this platform yet. */
export function startNowPlaying(tracer: Tracer): NowPlaying | null {
  const source = createMacOsNowPlayingSource({
    log: (message) => {
      console.warn(message);
      tracer.source(message);
    },
  });
  if (source === null) return null;

  const engine = createNowPlayingEngine({
    source,
    onSnapshot: (snapshot) => {
      tracer.push(snapshot);
      sendToAllWindows(snapshot);
    },
    onClockEvent: (event) => {
      tracer.clock(event);
    },
    onSample: (sample) => {
      tracer.sample(sample);
    },
  });
  engine.start();

  // Distributed notifications exist on macOS only. The source above already implies macOS;
  // this says so where it matters, should another platform's source ever be started here.
  const unsubscribe =
    process.platform === 'darwin'
      ? subscribeSpotifyPlaybackChanged(systemPreferences, (notice) => {
          tracer.notification(notice);
          engine.pollNow();
        })
      : () => undefined;
  const onResume = (): void => {
    engine.pollNow();
  };
  powerMonitor.on('resume', onResume);

  let stopped = false;
  return {
    current: () => engine.current(),
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      powerMonitor.removeListener('resume', onResume);
      engine.stop();
    },
  };
}

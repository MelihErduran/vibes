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
 * - Whoever finds the video for a song (the resolver) is told when the song changes: `onTrack`.
 *
 * Only macOS has a source so far (docs/DECISIONS.md, D-011). Elsewhere nothing starts and the
 * UI keeps INITIAL_SNAPSHOT, "starting", until a Windows or Linux adapter exists.
 */
import { BrowserWindow, powerMonitor, systemPreferences } from 'electron';
import { IPC } from '@shared/ipc';
import type { NowPlayingSnapshot, TrackInfo } from '@shared/now-playing';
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

export interface NowPlayingListeners {
  /**
   * The song to show a video for changed: a new track, or null when there is none (an ad, an
   * episode, nothing playing) and when Spotify can no longer be read, because a song nobody can
   * follow gets no video. Called before the snapshot the change led to is sent, so whoever
   * listens can have its own news for the UI out first.
   *
   * A track heard again on finding Spotify again is reported again (it is a `track` event for
   * the clock); the listener decides whether that is a change.
   */
  onTrack?: (track: TrackInfo | null) => void;
}

/** Starts it all, or returns null where there is no source for this platform yet. */
export function startNowPlaying(
  tracer: Tracer,
  listeners: NowPlayingListeners = {},
): NowPlaying | null {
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
      if (event.type === 'track') listeners.onTrack?.(event.track);
      else if (event.type === 'lost') listeners.onTrack?.(null);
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

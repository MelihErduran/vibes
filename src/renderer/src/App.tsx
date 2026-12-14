/**
 * The window: the player stage on top, the now-playing strip under it, the debug panel at the
 * bottom. Each is its own grid row, so nothing is ever drawn over the player (CLAUDE.md,
 * YouTube rules).
 *
 * M1 shows what Spotify is playing, but there is no resolver until M2, so the video is chosen
 * by hand in the debug panel and is not synced to the song (that is M3).
 */
import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '@shared/ipc';
import { DebugPanel } from './DebugPanel';
import { NowPlaying } from './now-playing/NowPlaying';
import { useNowPlaying } from './now-playing/useNowPlaying';
import { PlayerStage } from './player/PlayerStage';
import { usePlayerHost, type PlayerError } from './player/usePlayerHost';
import { usePlayerVisibility } from './player/usePlayerVisibility';

/**
 * The video loaded at start, until M2's resolver picks one: the sample video from YouTube's
 * own IFrame API documentation. It must load without any interaction, because the smoke check
 * (src/main/smoke.ts) waits for it to play, in packaged builds too.
 */
const DEV_START_VIDEO = 'M7lc1UVf-VE';

/** Seconds into the video where the song's 0:00 lands. A constant until M3 makes it per song. */
const OFFSET_SECONDS = 0;

/** How often the main process hears about the player while nothing else changes. */
const REPORT_INTERVAL_MS = 1000;

export function App() {
  const host = usePlayerHost();
  const { status, error } = host;
  const visibility = usePlayerVisibility();
  const nowPlaying = useNowPlaying();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [videoId, setVideoId] = useState(DEV_START_VIDEO);
  // A player error belongs to the video that caused it. The host's error event does not say
  // which video that was, so choosing another video by hand dismisses the current error; a
  // new error is a new object and shows again.
  const [dismissedError, setDismissedError] = useState<PlayerError | null>(null);
  const shownError = error === dismissedError ? null : error;
  const lastReport = useRef({ at: 0, state: '' });

  useEffect(() => {
    let cancelled = false;
    void window.vibes.getAppInfo().then((value) => {
      if (!cancelled) setInfo(value);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!status) return;
    const now = performance.now();
    const last = lastReport.current;
    if (status.state === last.state && now - last.at < REPORT_INTERVAL_MS) return;
    lastReport.current = { at: now, state: status.state };
    window.vibes.reportPlayer({ kind: 'status', status });
  }, [status]);

  useEffect(() => {
    if (error)
      window.vibes.reportPlayer({ kind: 'error', code: error.code, message: error.message });
  }, [error]);

  return (
    <div className="app">
      <PlayerStage host={host} videoId={videoId} onScreen={visibility.onScreen} />
      <NowPlaying playback={nowPlaying.playback} devBuild={info?.packaged === false} />
      <DebugPanel
        info={info}
        hostReady={host.ready}
        status={status}
        error={shownError}
        visibility={visibility}
        nowPlaying={nowPlaying}
        offsetSeconds={OFFSET_SECONDS}
        videoId={videoId}
        onVideoId={(id) => {
          setDismissedError(error);
          setVideoId(id);
        }}
      />
    </div>
  );
}

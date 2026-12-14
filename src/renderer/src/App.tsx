/**
 * The window: the player stage on top, then the now-playing strip, the match controls and the
 * debug panel. Each is its own grid row, so nothing is ever drawn over the player (CLAUDE.md,
 * YouTube rules).
 *
 * The video is the one the resolver in the main process matched to the song (useMatch); with
 * none, the stage says why instead. The video is not synced to the song yet: that is M3.
 */
import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '@shared/ipc';
import { DebugPanel } from './DebugPanel';
import { MatchControls } from './match/MatchControls';
import { describeMatch } from './match/match-text';
import { useMatch } from './match/useMatch';
import { NowPlaying } from './now-playing/NowPlaying';
import { useNowPlaying } from './now-playing/useNowPlaying';
import { PlayerStage } from './player/PlayerStage';
import { createUnplayableReporter, videoToShow } from './player/stage-plan';
import { usePlayerHost } from './player/usePlayerHost';
import { usePlayerVisibility } from './player/usePlayerVisibility';

/** Seconds into the video where the song's 0:00 lands. A constant until M3 makes it per song. */
const OFFSET_SECONDS = 0;

/** How often the main process hears about the player while nothing else changes. */
const REPORT_INTERVAL_MS = 1000;

export function App() {
  const host = usePlayerHost();
  const { status, error } = host;
  const visibility = usePlayerVisibility();
  const nowPlaying = useNowPlaying();
  const match = useMatch();
  const videoId = videoToShow(match.match);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const lastReport = useRef({ at: 0, state: '' });
  // Tells the resolver once about a matched video that cannot play here, so it can move on.
  const [reportUnplayable] = useState(() =>
    createUnplayableReporter((id, code) => {
      window.vibes.reportUnplayable(id, code);
    }),
  );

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

  useEffect(() => {
    reportUnplayable(error, match.match);
  }, [reportUnplayable, error, match.match]);

  return (
    <div className="app">
      <PlayerStage
        host={host}
        videoId={videoId}
        onScreen={visibility.onScreen}
        message={describeMatch(match)}
      />
      <NowPlaying playback={nowPlaying.playback} devBuild={info?.packaged === false} />
      <MatchControls snapshot={match} />
      <DebugPanel
        info={info}
        hostReady={host.ready}
        status={status}
        error={error}
        visibility={visibility}
        nowPlaying={nowPlaying}
        offsetSeconds={OFFSET_SECONDS}
        match={match}
        videoId={videoId}
      />
    </div>
  );
}

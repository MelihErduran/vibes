/**
 * The window: the player stage on top, then the now-playing strip, the match controls, the sync
 * controls and the debug panel, all over a blurred copy of the album art. Each is its own grid
 * row, so nothing is ever drawn over the player (CLAUDE.md, YouTube rules).
 *
 * The video is the one the resolver in the main process matched to the song (useMatch), and the
 * sync lock (useSyncLock) keeps it with the song: it alone tells the player what to do. With no
 * video, or once the song has gone past the end of its video, the stage shows the album art.
 */
import { useEffect, useState } from 'react';
import type { AppInfo } from '@shared/ipc';
import { Backdrop } from './art/Backdrop';
import { DebugPanel } from './DebugPanel';
import { MatchControls } from './match/MatchControls';
import { describeMatch } from './match/match-text';
import { useMatch } from './match/useMatch';
import { NowPlaying } from './now-playing/NowPlaying';
import { useNowPlaying } from './now-playing/useNowPlaying';
import { PlayerStage } from './player/PlayerStage';
import { createUnplayableReporter, stageContent, videoToShow } from './player/stage-plan';
import { createStatusForwarder } from './player/status-reports';
import { usePlayerHost } from './player/usePlayerHost';
import { usePlayerVisibility } from './player/usePlayerVisibility';
import { SyncControls } from './sync/SyncControls';
import { VIDEO_OVER } from './sync/sync-text';
import { useSyncLock } from './sync/useSyncLock';
import { useSyncSettings } from './sync/useSyncSettings';

export function App() {
  const host = usePlayerHost();
  const { status, error, onStatus } = host;
  const visibility = usePlayerVisibility();
  const nowPlaying = useNowPlaying();
  const match = useMatch();
  const syncSettings = useSyncSettings();
  const sync = useSyncLock({
    host,
    onScreen: visibility.onScreen,
    match: match.match,
    nowPlaying,
    settings: syncSettings,
  });
  const videoId = videoToShow(match.match);
  const stage = stageContent(videoId, sync);
  const [info, setInfo] = useState<AppInfo | null>(null);
  // Tells the resolver once about a matched video that cannot play here, so it can move on.
  const [reportUnplayable] = useState(() =>
    createUnplayableReporter((id, code) => {
      window.vibes.reportUnplayable(id, code);
    }),
  );
  // Tells the main process about the player: every change of state, and otherwise once a second.
  const [forwardStatus] = useState(() =>
    createStatusForwarder(
      (next) => {
        window.vibes.reportPlayer({ kind: 'status', status: next });
      },
      () => performance.now(),
    ),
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

  useEffect(() => onStatus(forwardStatus), [onStatus, forwardStatus]);

  useEffect(() => {
    if (error)
      window.vibes.reportPlayer({ kind: 'error', code: error.code, message: error.message });
  }, [error]);

  useEffect(() => {
    reportUnplayable(error, match.match);
  }, [reportUnplayable, error, match.match]);

  const { playback } = nowPlaying;
  const artworkUrl = playback.status === 'track' ? playback.track.artworkUrl : undefined;

  return (
    <div className="app">
      <Backdrop url={artworkUrl ?? null} />
      <PlayerStage
        frameRef={host.frameRef}
        showPlayer={stage === 'player'}
        artworkUrl={artworkUrl}
        message={stage === 'video-over' ? VIDEO_OVER : describeMatch(match)}
      />
      <NowPlaying playback={playback} devBuild={info?.packaged === false} />
      <MatchControls snapshot={match} />
      <SyncControls
        match={match.match}
        phase={sync.phase}
        status={status}
        nowPlaying={nowPlaying}
        settings={syncSettings}
      />
      <DebugPanel
        info={info}
        hostReady={host.ready}
        status={status}
        error={error}
        visibility={visibility}
        nowPlaying={nowPlaying}
        match={match}
        videoId={videoId}
        lock={sync}
        outputLatencySeconds={syncSettings.settings.outputLatencySeconds}
      />
    </div>
  );
}

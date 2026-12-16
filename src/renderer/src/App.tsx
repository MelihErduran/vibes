/**
 * The window, over a blurred copy of the album art. From the top: the title bar's row, the player
 * stage with room for the cover and the lyrics at its sides (layout.ts), the now-playing strip,
 * the match controls, the sync controls and the debug panel. Each has its own place in a grid,
 * so nothing is ever drawn over the player (CLAUDE.md, YouTube rules). Full screen and the mini
 * player are the same page with fewer rows: the player must stay where it is in the tree, or its
 * frame would load again. In full screen the strip lies beside or under the video and comes and
 * goes (strip-place.ts, strip-presence.ts).
 *
 * The video is the one the resolver in the main process matched to the song (useMatch), and the
 * sync lock (useSyncLock) keeps it with the song: it alone tells the player what to do. With no
 * video, or once the song has gone past the end of its video, the stage shows the album art.
 */
import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '@shared/ipc';
import { Backdrop } from './art/Backdrop';
import { DebugPanel } from './DebugPanel';
import { layoutFor } from './layout/layout';
import { stripPlace } from './layout/strip-place';
import { TrackPanel } from './layout/TrackPanel';
import { useSize } from './layout/useSize';
import { useStripPresence } from './layout/useStripPresence';
import { useView } from './layout/useView';
import { ViewButtons } from './layout/ViewButtons';
import { LyricsPanel } from './lyrics/LyricsPanel';
import { useLyrics } from './lyrics/useLyrics';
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
  const song = playback.status === 'track' ? playback : null;
  const artworkUrl = song?.track.artworkUrl;
  const { outputLatencySeconds } = syncSettings.settings;

  const view = useView();
  const lyrics = useLyrics(song?.track.uri ?? null);
  const middle = useRef<HTMLDivElement>(null);
  const size = useSize(middle);
  const layout = layoutFor({
    ...size,
    mode: view.mode,
    video: stage === 'player',
    lyrics: lyrics.status !== 'none',
    lyricsBeside: view.lyricsBeside,
  });
  // In full screen the strip comes and goes, and the pointer with it. Without a song it says why
  // there is none, so it stays.
  const full = view.mode === 'full';
  const strip = useRef<HTMLDivElement>(null);
  const place = stripPlace({ ...size, layout, video: stage === 'player' });
  const presence = useStripPresence({
    active: full,
    strip,
    song: place.panelWidth === null ? (song?.track.uri ?? null) : null,
  });
  const stripShown = !full || view.stripStays || song === null || presence !== 'hidden';

  // Away from the normal window there is nothing to click, so only what needs the user is said.
  const message = stage === 'video-over' ? VIDEO_OVER : describeMatch(match);
  const shownMessage = view.mode === 'normal' || message?.needsAction === true ? message : null;

  return (
    <div className="app" data-mode={view.mode} data-pointer={full ? presence : undefined}>
      <Backdrop url={artworkUrl ?? null} />
      {view.mode === 'normal' && <div className="title-bar" />}
      <div
        ref={middle}
        className="middle"
        style={{
          gridTemplateColumns: `${String(layout.left)}px minmax(0, 1fr) ${String(layout.right)}px`,
        }}
      >
        {layout.left > 0 ? <TrackPanel track={song?.track ?? null} /> : <div />}
        <PlayerStage
          frameRef={host.frameRef}
          showPlayer={stage === 'player'}
          makeRoom={full && stripShown && place.needsRoom}
          artworkUrl={artworkUrl}
          message={shownMessage}
        />
        {layout.right > 0 && song !== null && (
          <LyricsPanel
            key={song.track.uri}
            lyrics={lyrics}
            anchor={song.anchor}
            latencySeconds={outputLatencySeconds}
          />
        )}
      </div>
      <div
        ref={strip}
        className="strip"
        data-shown={stripShown}
        data-apart={!place.needsRoom}
        data-in-panel={full && place.panelWidth !== null}
        style={full && place.panelWidth !== null ? { width: place.panelWidth } : undefined}
      >
        <NowPlaying playback={playback} devBuild={info?.packaged === false}>
          <ViewButtons view={view} lyricsButton={layout.lyricsButton} />
        </NowPlaying>
      </div>
      {view.mode === 'normal' && (
        <>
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
            outputLatencySeconds={outputLatencySeconds}
            lyrics={lyrics}
          />
        </>
      )}
    </div>
  );
}

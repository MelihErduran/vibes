/**
 * The window, over a blurred copy of the album art, or the theme's colours. From the top: the title bar's row, the player
 * stage with room for the cover and the lyrics at its sides (layout.ts), the now-playing strip with
 * a drawer for the controls of the video and its sync, and the debug panel if the settings ask for
 * it. Each has its own place in a grid, so nothing is drawn over the player (CLAUDE.md, YouTube
 * rules). Full screen and the mini player are the same page with fewer rows: the player must stay
 * where it is in the tree, or its frame would load again. In full screen the strip comes and goes
 * (strip-presence.ts), beside or under the video, or over its foot where there is no other place
 * (strip-place.ts, D-074).
 *
 * The video is the one the resolver in the main process matched to the song (useMatch), and the
 * sync lock (useSyncLock) keeps it with the song: it alone tells the player what to do. With no
 * video, once the song has gone past the end of its video, or because the user chose so
 * (useShowing), the stage shows the album art, and the player has been stopped.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { AppInfo } from '@shared/ipc';
import type { Match } from '@shared/match';
import type { Theme } from '@shared/theme';
import { Backdrop } from './art/Backdrop';
import { useWindowColours } from './art/useWindowColours';
import { DebugPanel } from './DebugPanel';
import { DemoButtons } from './demo/DemoButtons';
import { DEMO_TEXT } from './demo/demo-text';
import { layoutFor, lyricsChoiceAfterPress, roomFor, type LayoutInput } from './layout/layout';
import { fillsStage } from './layout/player-box';
import { stripPlace } from './layout/strip-place';
import { TitleBar } from './layout/TitleBar';
import { TrackPanel } from './layout/TrackPanel';
import { useSize } from './layout/useSize';
import { playerTakesMouse } from './layout/strip-presence';
import { useStripPresence } from './layout/useStripPresence';
import { useView } from './layout/useView';
import { ViewButtons } from './layout/ViewButtons';
import { LyricsPanel } from './lyrics/LyricsPanel';
import { LyricsTimes } from './lyrics/LyricsTimes';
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
import { useShowing } from './showing/useShowing';
import { syncActions } from './sync/sync-actions';
import { SyncControls } from './sync/SyncControls';
import { VIDEO_OVER } from './sync/sync-text';
import { useSyncLock } from './sync/useSyncLock';
import { useSyncSettings } from './sync/useSyncSettings';

/** What the match comes to while the cover shows: nothing for the player, nor for the rows. */
const NO_MATCH: Match = { status: 'none' };

interface AppProps {
  /** Fixed for the component's life: usePlayerHost.ts. */
  youtubeControls: boolean;
  /** The normal window ends with the debug panel. */
  debugPanel: boolean;
  theme: Theme;
  /**
   * The demo plays (D-070): begun during the setup, which goes on when it ends, or after it.
   * Null when it does not.
   */
  demo: 'setup' | 'app' | null;
}

export function App({ youtubeControls, debugPanel, theme, demo }: AppProps) {
  const host = usePlayerHost(youtubeControls);
  const { status, error, onStatus } = host;
  const visibility = usePlayerVisibility();
  const nowPlaying = useNowPlaying();
  const match = useMatch();
  const { playback } = nowPlaying;
  const song = playback.status === 'track' ? playback : null;
  const songUri = song?.track.uri ?? null;
  const showing = useShowing(songUri, match.match.status === 'none' ? null : match.match.trackUri);
  const shownMatch = showing.coverForMatch ? NO_MATCH : match.match;
  const syncSettings = useSyncSettings();
  const sync = useSyncLock({
    host,
    onScreen: visibility.onScreen,
    match: shownMatch,
    nowPlaying,
    settings: syncSettings,
  });
  const videoId = videoToShow(shownMatch);
  const stage = stageContent(videoId, sync);
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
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

  const artworkUrl = song?.track.artworkUrl;
  const colours = useWindowColours(artworkUrl ?? null, theme);
  const { outputLatencySeconds } = syncSettings.settings;

  const view = useView();
  const lyrics = useLyrics(songUri);
  const app = useRef<HTMLDivElement>(null);
  const size = useSize(app);
  // A song without a choice of its own does as every song does.
  const everySongsLyrics = view.lyricsBeside ? true : null;
  const layoutInput: LayoutInput = {
    ...roomFor(size, view.mode, debugPanel),
    mode: view.mode,
    video: stage === 'player',
    lyrics: lyrics.status !== 'none',
    lyricsWanted: showing.song.lyrics ?? everySongsLyrics,
  };
  const layout = layoutFor(layoutInput);
  const cover = showing.song.cover ?? showing.coverAlways;
  // In full screen the strip comes and goes, and the pointer with it. Without a song it says why
  // there is none, so it stays.
  const full = view.mode === 'full';
  const strip = useRef<HTMLDivElement>(null);
  const inFull = {
    ...size,
    mode: view.mode,
    layout,
    video: stage === 'player',
    youtubeControls,
  };
  const fills = fillsStage({ ...inFull, fullVideo: view.fullVideo });
  const place = stripPlace({ ...inFull, fills, stays: view.stripStays });
  const presence = useStripPresence({
    active: full,
    strip,
    song: place.panelWidth === null ? songUri : null,
  });
  const stripShown = !full || view.stripStays || song === null || presence !== 'hidden';

  // Away from the normal window there is nothing to click, so only what needs the user is said.
  const message =
    stage === 'video-over' ? VIDEO_OVER : describeMatch({ ...match, match: shownMatch });
  const shownMessage = view.mode === 'normal' || message?.needsAction === true ? message : null;

  // The drawer over the strip, with what can be done about the video and its sync. Its rows are
  // always there in the normal window, and shown while it is open.
  const lyricsTimes =
    songUri !== null && layout.lyricsShown && lyrics.status === 'synced' ? (
      // Its key must differ from that of the pin field, which it stands beside.
      <LyricsTimes
        key={`lyrics ${songUri}`}
        seconds={showing.song.lyricsShiftSeconds}
        onSet={(seconds) => {
          window.vibes.setLyricsShift(songUri, seconds);
        }}
      />
    ) : null;
  const drawerFilled = shownMatch.status !== 'none' || lyricsTimes !== null;
  const drawerShown = drawerOpen && drawerFilled;

  const viewButtons = (
    <ViewButtons
      view={view}
      drawer={
        view.mode !== 'normal'
          ? null
          : {
              on: drawerShown,
              press: () => {
                setDrawerOpen(!drawerOpen);
              },
              enabled: drawerFilled,
              unconfirmed: syncActions(shownMatch, sync.phase).unconfirmed,
            }
      }
      cover={
        songUri === null
          ? null
          : {
              on: cover,
              press: () => {
                window.vibes.setCover(songUri, !cover);
              },
            }
      }
      lyrics={
        songUri === null || !layout.lyricsButton
          ? null
          : {
              on: layout.lyricsShown,
              press: () => {
                const choice = lyricsChoiceAfterPress(layoutInput, everySongsLyrics);
                window.vibes.setLyricsShown(songUri, choice);
              },
            }
      }
    />
  );

  // The lyrics' panel is as high as the stage and the strip, and the strip ends beside it.
  const style = {
    '--accent': colours.accent,
    '--base': colours.base,
    gridTemplateColumns: `minmax(0, 1fr) ${String(layout.lyricsShown ? layout.right : 0)}px`,
  } as CSSProperties;

  return (
    <div
      ref={app}
      className="app"
      data-mode={view.mode}
      data-debug={debugPanel}
      data-pointer={full ? presence : undefined}
      style={style}
    >
      <Backdrop cover={colours.cover} glow={colours.glow} />
      {view.mode === 'normal' && <TitleBar />}
      <div
        className="middle"
        style={{
          gridTemplateColumns: `${String(layout.left)}px minmax(0, 1fr) ${String(layout.right)}px`,
        }}
      >
        {layout.left > 0 ? <TrackPanel track={song?.track ?? null} /> : <div />}
        <PlayerStage
          frameRef={host.frameRef}
          showPlayer={stage === 'player'}
          fills={fills}
          makeRoom={stripShown && place.needsRoom}
          takesMouse={playerTakesMouse({ mode: view.mode, youtubeControls, phase: presence })}
          namesSource={view.mode === 'normal'}
          artworkUrl={artworkUrl}
          message={shownMessage}
        />
      </div>
      {layout.lyricsShown && song !== null && (
        <LyricsPanel
          key={song.track.uri}
          lyrics={lyrics}
          anchor={song.anchor}
          delaySeconds={outputLatencySeconds + showing.song.lyricsShiftSeconds}
        />
      )}
      <div
        ref={strip}
        className="strip"
        data-shown={stripShown}
        data-fades={!place.needsRoom}
        data-in-panel={place.panelWidth !== null}
        data-over-player={place.overPlayer}
        style={full ? { width: place.panelWidth ?? undefined, bottom: place.bottom } : undefined}
      >
        {view.mode === 'normal' && (
          <div className="drawer" data-long={lyricsTimes !== null} hidden={!drawerShown}>
            <SyncControls
              match={shownMatch}
              phase={sync.phase}
              status={status}
              nowPlaying={nowPlaying}
              settings={syncSettings}
            />
            <MatchControls snapshot={{ ...match, match: shownMatch }}>{lyricsTimes}</MatchControls>
          </div>
        )}
        <NowPlaying
          playback={playback}
          devBuild={info?.packaged === false}
          tag={demo === null ? null : DEMO_TEXT.tag}
        >
          {demo !== null && view.mode === 'normal' && <DemoButtons inSetup={demo === 'setup'} />}
          {viewButtons}
        </NowPlaying>
      </div>
      {debugPanel && view.mode === 'normal' && (
        <DebugPanel
          info={info}
          hostReady={host.ready}
          status={status}
          quality={host.quality}
          error={error}
          visibility={visibility}
          nowPlaying={nowPlaying}
          match={match}
          videoId={videoId}
          lock={sync}
          outputLatencySeconds={outputLatencySeconds}
          lyrics={lyrics}
        />
      )}
    </div>
  );
}

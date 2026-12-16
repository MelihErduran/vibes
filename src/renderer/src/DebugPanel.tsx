/**
 * Developer readout, in two rows under the sync controls and never on top of the player.
 *
 *   Sync    what Spotify reports, song time, video time, drift, the offset in force (and the
 *           output latency), what the sync lock is doing and last told the player, the last
 *           clock event, then the match: why this video was picked (kind, score, confidence,
 *           rank, pinned, cached, sources), the scorer's reasons, today's YouTube quota, and
 *           the queue
 *   Player  the player, whether it may play, the matched video, the build
 *
 * Drift is video time minus (song position + offset - output latency), in signed milliseconds:
 * the lock's own while it has one, and otherwise read from the last status (src/renderer/src/
 * sync/drift.ts, sync-readout.ts).
 *
 * Both rows scroll sideways when they do not fit; a field whose text runs long shows all of it
 * on hover.
 */
import type { AppInfo } from '@shared/ipc';
import type { Lyrics } from '@shared/lyrics';
import type { MatchSnapshot } from '@shared/match';
import type { NowPlayingSnapshot, Playback } from '@shared/now-playing';
import type { HostStatus } from '@shared/player-protocol';
import { readMatch } from './match/match-readout';
import { formatPreciseClock, formatTimeOfDay } from './now-playing/time-format';
import { useNow } from './now-playing/useNow';
import type { PlayerError } from './player/usePlayerHost';
import type { PlayerVisibility } from './player/usePlayerVisibility';
import { readSync } from './sync/drift';
import type { SyncView } from './sync/sync-driver';
import { readDrift, readLock, readOffset } from './sync/sync-readout';

/** How often the moving numbers are redrawn while the song or the video plays. */
const DEBUG_TICK_MS = 100;

export interface DebugPanelProps {
  info: AppInfo | null;
  hostReady: boolean;
  status: HostStatus | null;
  quality: string | null;
  error: PlayerError | null;
  visibility: PlayerVisibility;
  nowPlaying: NowPlayingSnapshot;
  match: MatchSnapshot;
  /** The video on the stage, or null for none. */
  videoId: string | null;
  /** What the sync lock is doing (useSyncLock). */
  lock: SyncView;
  /** The output latency in force. */
  outputLatencySeconds: number;
  lyrics: Lyrics;
}

function describeVisibility({ pageVisible, windowShown }: PlayerVisibility): string {
  if (!windowShown) return 'no (window hidden, minimized or not on screen)';
  if (!pageVisible) return 'no (window covered or on another Space)';
  return 'yes';
}

function describeSource(playback: Playback): string {
  switch (playback.status) {
    case 'track':
      return `${playback.track.kind} ${playback.anchor.playing ? 'playing' : 'paused'}`;
    case 'idle':
    case 'unavailable':
      return `${playback.status} (${playback.reason})`;
  }
}

export function DebugPanel({
  info,
  hostReady,
  status,
  quality,
  error,
  visibility,
  nowPlaying,
  match,
  videoId,
  lock,
  outputLatencySeconds,
  lyrics,
}: DebugPanelProps) {
  const { playback, lastEvent } = nowPlaying;
  const song =
    playback.status === 'track'
      ? { anchor: playback.anchor, durationSeconds: playback.track.durationSeconds }
      : null;
  // A player that reported an error, or has no video to show, is not showing a video, whatever
  // its last status said.
  const video = error === null && videoId !== null ? status : null;
  const now = useNow(
    song !== null && (song.anchor.playing || video?.state === 'playing'),
    DEBUG_TICK_MS,
  );
  // The offset in force travels with the matched video (src/shared/match.ts).
  const offset = match.match.status === 'matched' ? match.match.offset : null;
  const { songTime, videoTime, driftMs } = readSync({
    song,
    video,
    offsetSeconds: offset?.seconds ?? 0,
    outputLatencySeconds,
    nowMs: now,
  });
  // A loose clip belongs nowhere in particular, so it has no drift.
  const rawDriftMs = offset?.origin === 'loose' ? null : driftMs;
  const readout = readMatch(match);

  const player = error
    ? `error ${error.code}: ${error.message}`
    : status
      ? `${status.state} · length ${formatPreciseClock(status.duration)}`
      : hostReady
        ? 'host ready, no video loaded'
        : 'starting';

  return (
    <footer className="debug">
      <div className="debug-row">
        <span className="debug-title">Sync</span>
        <dl>
          <Field name="spotify" value={describeSource(playback)} />
          <Field name="song" value={songTime === null ? 'n/a' : formatPreciseClock(songTime)} />
          <Field name="video" value={videoTime === null ? 'n/a' : formatPreciseClock(videoTime)} />
          <Field name="drift" value={readDrift(lock, rawDriftMs)} />
          <Field name="offset" value={readOffset(offset, outputLatencySeconds)} />
          <Field name="lock" value={readLock(lock)} />
          <Field
            name="event"
            value={lastEvent ? `${lastEvent.type} at ${formatTimeOfDay(lastEvent.at)}` : 'none yet'}
          />
          <Field name="match" value={readout.match} />
          <Field name="reasons" value={readout.reasons} />
          <Field name="quota" value={readout.quota} />
          <Field name="queued" value={readout.queued} />
          <Field
            name="lyrics"
            value={
              lyrics.status === 'none'
                ? 'none'
                : `${lyrics.status}, ${String(lyrics.lines.length)} lines`
            }
          />
        </dl>
      </div>
      <div className="debug-row">
        <span className="debug-title">Player</span>
        <dl>
          <Field name="player" value={player} bad={error !== null} />
          <Field name="on screen" value={describeVisibility(visibility)} />
          <Field
            name="audio"
            value={status ? (status.muted ? 'muted' : 'NOT MUTED') : '—'}
            bad={status?.muted === false}
          />
          <Field name="quality" value={quality ?? '—'} />
          <Field name="matched" value={readout.video} />
          <Field
            name="build"
            value={info ? `${info.packaged ? 'packaged' : 'dev'} ${info.version}` : '—'}
          />
          <Field name="referer" value={info?.youtubeReferer ?? '—'} />
          <Field
            name="runtime"
            value={
              info ? `Electron ${info.versions.electron} · Chromium ${info.versions.chrome}` : '—'
            }
          />
        </dl>
      </div>
    </footer>
  );
}

interface FieldProps {
  name: string;
  value: string;
  /** Shown in the error colour. */
  bad?: boolean;
}

function Field({ name, value, bad = false }: FieldProps) {
  return (
    <div>
      <dt>{name}</dt>
      <dd data-bad={bad} title={value}>
        {value}
      </dd>
    </div>
  );
}

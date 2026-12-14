/**
 * Developer readout, in two rows under the now-playing strip and never on top of the player.
 *
 *   Sync    what Spotify reports, song time, video time, drift, offset, the last clock event,
 *           and why this video was picked
 *   Player  the video id (a development aid until M2), the player, whether it may play, the
 *           build
 *
 * Drift is video time minus (song position + offset), in signed milliseconds (src/renderer/
 * src/sync/drift.ts). In M1 the offset is a constant 0 and the video is not synced to the song
 * (that is M3), so the drift says how far apart two unrelated clocks are.
 */
import { useState } from 'react';
import type { AppInfo } from '@shared/ipc';
import type { NowPlayingSnapshot, Playback } from '@shared/now-playing';
import type { HostStatus } from '@shared/player-protocol';
import { formatPreciseClock, formatSignedMs, formatTimeOfDay } from './now-playing/time-format';
import { useNow } from './now-playing/useNow';
import type { PlayerError } from './player/usePlayerHost';
import type { PlayerVisibility } from './player/usePlayerVisibility';
import { videoIdFromInput } from './player/video-link';
import { readSync } from './sync/drift';

/** How often the moving numbers are redrawn while the song or the video plays. */
const DEBUG_TICK_MS = 100;

export interface DebugPanelProps {
  info: AppInfo | null;
  hostReady: boolean;
  status: HostStatus | null;
  error: PlayerError | null;
  visibility: PlayerVisibility;
  nowPlaying: NowPlayingSnapshot;
  /** Seconds into the video where the song's 0:00 lands. */
  offsetSeconds: number;
  videoId: string;
  onVideoId: (videoId: string) => void;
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
  error,
  visibility,
  nowPlaying,
  offsetSeconds,
  videoId,
  onVideoId,
}: DebugPanelProps) {
  const { playback, lastEvent } = nowPlaying;
  const song =
    playback.status === 'track'
      ? { anchor: playback.anchor, durationSeconds: playback.track.durationSeconds }
      : null;
  // A player that reported an error is not showing a video, whatever its last status said.
  const video = error ? null : status;
  const now = useNow(
    song !== null && (song.anchor.playing || video?.state === 'playing'),
    DEBUG_TICK_MS,
  );
  const { songTime, videoTime, driftMs } = readSync({ song, video, offsetSeconds, nowMs: now });

  const player = error
    ? `error ${error.code}: ${error.message}`
    : status
      ? `${status.state} · length ${formatPreciseClock(status.duration)}`
      : hostReady
        ? 'host ready, no video yet'
        : 'starting';

  return (
    <footer className="debug">
      <div className="debug-row">
        <span className="debug-title">Sync</span>
        <dl>
          <Field name="spotify" value={describeSource(playback)} />
          <Field name="song" value={songTime === null ? 'n/a' : formatPreciseClock(songTime)} />
          <Field name="video" value={videoTime === null ? 'n/a' : formatPreciseClock(videoTime)} />
          <Field name="drift" value={driftMs === null ? 'n/a' : formatSignedMs(driftMs)} />
          <Field name="offset" value={`${formatSignedMs(offsetSeconds * 1000)} (fixed until M3)`} />
          <Field
            name="event"
            value={lastEvent ? `${lastEvent.type} at ${formatTimeOfDay(lastEvent.at)}` : 'none yet'}
          />
          <Field name="match" value="no resolver until M2: video chosen by hand" />
        </dl>
      </div>
      <div className="debug-row">
        <span className="debug-title">Player</span>
        <VideoIdForm videoId={videoId} onVideoId={onVideoId} />
        <dl>
          <Field name="player" value={player} bad={error !== null} />
          <Field name="on screen" value={describeVisibility(visibility)} />
          <Field
            name="audio"
            value={status ? (status.muted ? 'muted' : 'NOT MUTED') : '—'}
            bad={status?.muted === false}
          />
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
      <dd data-bad={bad}>{value}</dd>
    </div>
  );
}

interface VideoIdFormProps {
  videoId: string;
  onVideoId: (videoId: string) => void;
}

/**
 * Development aid until the resolver arrives in M2: load any YouTube video by id or link, to
 * get real video times and drift. Loading goes through the player stage like any other video,
 * so it still plays only while the player is on screen. Kept in packaged builds until M2.
 */
function VideoIdForm({ videoId, onVideoId }: VideoIdFormProps) {
  const [draft, setDraft] = useState(videoId);
  const [invalid, setInvalid] = useState(false);

  return (
    <form
      className="debug-video"
      title="Development aid until M2: paste a YouTube video id or link and press Return. The video is not synced to the song."
      onSubmit={(event) => {
        event.preventDefault();
        const id = videoIdFromInput(draft);
        setInvalid(id === null);
        if (id === null) return;
        setDraft(id);
        onVideoId(id);
      }}
    >
      <label>
        <span className="debug-key">video (dev aid)</span>
        <input
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            setInvalid(false);
          }}
          aria-invalid={invalid}
          placeholder="id or YouTube link"
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
        />
      </label>
    </form>
  );
}

import type { AppInfo } from '@shared/ipc';
import type { HostStatus } from '@shared/player-protocol';
import type { PlayerError } from './player/usePlayerHost';
import type { PlayerVisibility } from './player/usePlayerVisibility';

export interface DebugPanelProps {
  info: AppInfo | null;
  hostReady: boolean;
  status: HostStatus | null;
  error: PlayerError | null;
  visibility: PlayerVisibility;
}

function describeVisibility({ pageVisible, windowShown }: PlayerVisibility): string {
  if (!windowShown) return 'no (window hidden or minimized)';
  if (!pageVisible) return 'no (window covered or on another Space)';
  return 'yes';
}

function formatTime(seconds: number): string {
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = String(whole % 60).padStart(2, '0');
  const tenths = Math.floor((seconds - whole) * 10);
  return `${minutes}:${rest}.${tenths}`;
}

/** Developer readout. It sits below the stage, never on top of the player. */
export function DebugPanel({ info, hostReady, status, error, visibility }: DebugPanelProps) {
  const player = error
    ? `error ${error.code}: ${error.message}`
    : status
      ? `${status.state} · ${formatTime(status.videoTime)} / ${formatTime(status.duration)}`
      : hostReady
        ? 'host ready, no video yet'
        : 'starting';

  return (
    <footer className="debug" data-error={error !== null}>
      <span className="debug-title">M0 scaffold</span>
      <dl>
        <div>
          <dt>player</dt>
          <dd>{player}</dd>
        </div>
        <div>
          <dt>on screen</dt>
          <dd>{describeVisibility(visibility)}</dd>
        </div>
        <div>
          <dt>audio</dt>
          <dd>{status ? (status.muted ? 'muted' : 'NOT MUTED') : '—'}</dd>
        </div>
        <div>
          <dt>build</dt>
          <dd>{info ? `${info.packaged ? 'packaged' : 'dev'} ${info.version}` : '—'}</dd>
        </div>
        <div>
          <dt>referer</dt>
          <dd>{info?.youtubeReferer ?? '—'}</dd>
        </div>
        <div>
          <dt>runtime</dt>
          <dd>
            {info ? `Electron ${info.versions.electron} · Chromium ${info.versions.chrome}` : '—'}
          </dd>
        </div>
      </dl>
    </footer>
  );
}

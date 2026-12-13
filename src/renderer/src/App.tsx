import { useEffect, useRef, useState } from 'react';
import type { AppInfo } from '@shared/ipc';
import { DebugPanel } from './DebugPanel';
import { PlayerStage } from './player/PlayerStage';
import { usePlayerHost } from './player/usePlayerHost';
import { usePlayerVisibility } from './player/usePlayerVisibility';

/**
 * M0 only: a fixed video, to prove the embed works end to end. It is the sample video from
 * YouTube's own IFrame API documentation. M2 replaces this with the resolver's pick.
 */
const SCAFFOLD_TEST_VIDEO = 'M7lc1UVf-VE';

/** How often the main process hears about the player while nothing else changes. */
const REPORT_INTERVAL_MS = 1000;

export function App() {
  const host = usePlayerHost();
  const { status, error } = host;
  const visibility = usePlayerVisibility();
  const [info, setInfo] = useState<AppInfo | null>(null);
  const lastReport = useRef({ at: 0, state: '' });

  useEffect(() => {
    let cancelled = false;
    void window.klip.getAppInfo().then((value) => {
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
    window.klip.reportPlayer({ kind: 'status', status });
  }, [status]);

  useEffect(() => {
    if (error)
      window.klip.reportPlayer({ kind: 'error', code: error.code, message: error.message });
  }, [error]);

  return (
    <div className="app">
      <PlayerStage host={host} videoId={SCAFFOLD_TEST_VIDEO} onScreen={visibility.onScreen} />
      <DebugPanel
        info={info}
        hostReady={host.ready}
        status={status}
        error={error}
        visibility={visibility}
      />
    </div>
  );
}

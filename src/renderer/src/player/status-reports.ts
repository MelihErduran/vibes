/**
 * Which of the player's statuses the main process hears about (`PlayerReport` of kind
 * `status`), for the smoke check and the trace: every change of state, and otherwise one a
 * second. The host reports four times a second; the main process needs no more than this.
 *
 * Called with every status as it arrives (`PlayerHost.onStatus`), not from React state, so that
 * no change of state is lost by two statuses landing in one render. Pure apart from the clock it
 * is given (status-reports.test.ts).
 */
import type { HostStatus, PlayerState } from '@shared/player-protocol';

/** The longest a player whose state does not change goes unreported. */
export const STATUS_REPORT_INTERVAL_MS = 1_000;

/** Wraps `forward` so that it is called for the statuses described above. */
export function createStatusForwarder(
  forward: (status: HostStatus) => void,
  now: () => number,
): (status: HostStatus) => void {
  let last: { state: PlayerState; at: number } | null = null;
  return (status) => {
    const at = now();
    if (last?.state === status.state && at - last.at < STATUS_REPORT_INTERVAL_MS) return;
    last = { state: status.state, at };
    forward(status);
  };
}

/**
 * The debug panel's account of the sync lock: the offset in force and whose it is, the drift,
 * and what the lock is doing and last told the player. A developer readout, dense on purpose,
 * in the codes the trace uses. Pure (sync-readout.test.ts).
 */
import type { VideoOffset } from '@shared/sync';
import { formatPreciseClock, formatSignedMs, formatTimeOfDay } from '../now-playing/time-format';
import type { SyncView } from './sync-driver';

/**
 * The offset in force in milliseconds, with its origin, and the output latency when there is
 * one: `+4500 ms (guess) · latency 200 ms`. `none (loose)` for a clip that is not time-locked,
 * `n/a` with no video.
 */
export function readOffset(offset: VideoOffset | null, outputLatencySeconds: number): string {
  const latencyMs = Math.round(outputLatencySeconds * 1000);
  const latency = latencyMs === 0 ? '' : ` · latency ${String(latencyMs)} ms`;
  if (offset === null) return latency === '' ? 'n/a' : `n/a${latency}`;
  if (offset.origin === 'loose') return `none (loose)${latency}`;
  return `${formatSignedMs(offset.seconds * 1000)} (${offset.origin})${latency}`;
}

/**
 * The drift to show: the lock's own while it has one (locked, or paused at a frame), and the
 * raw reading of the last status otherwise, so that the field does not go blank and back each
 * time the lock stops judging (while it loads or settles).
 */
export function readDrift(lock: Pick<SyncView, 'driftMs'>, rawMs: number | null): string {
  const driftMs = lock.driftMs ?? rawMs;
  return driftMs === null ? 'n/a' : formatSignedMs(driftMs);
}

/**
 * The phase and the last command, with its reason and when it was sent:
 * `locked · seek 1:04.7 (drift) at 20:14:03.512`. The time of day rather than an age, which
 * would need a clock running even while nothing plays.
 */
export function readLock({ phase, lastCommand }: Pick<SyncView, 'phase' | 'lastCommand'>): string {
  if (lastCommand === null) return `${phase} · nothing sent yet`;
  const { type, seconds, reason, at } = lastCommand;
  const where = seconds === null ? '' : ` ${formatPreciseClock(seconds)}`;
  return `${phase} · ${type}${where} (${reason}) at ${formatTimeOfDay(at)}`;
}

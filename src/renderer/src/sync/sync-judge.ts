/**
 * The judgements behind the drift loop (sync-engine.ts): how far off the video is, whether
 * that is worth correcting yet and how, how long to wait between corrections, and how far ahead
 * to aim a seek.
 *
 * Pure functions of their arguments. The numbers are in sync-tuning.ts.
 */
import type { OtherSpeed } from '@shared/player-protocol';
import {
  COLD_LOAD_LAG_MS,
  DRIFT_PATIENCE_MS,
  DRIFT_TOLERANCE_MS,
  DRIFT_WINDOW,
  INITIAL_LOAD_LAG_MS,
  INITIAL_SEEK_LAG_MS,
  LAG_WINDOW,
  LARGE_DRIFT_MS,
  MAX_CORRECTION_GAP_MS,
  MAX_LOAD_LAG_MS,
  MAX_SEEK_LAG_MS,
  MIN_CORRECTION_GAP_MS,
  MIN_DRIFT_SAMPLES,
  MIN_LOAD_LAG_MS,
  MIN_SEEK_LAG_MS,
  MAX_SPEED_SHIFT_MS,
  QUIET_SPELL_MS,
  SPEED_LAG_MS,
  SPEED_MISS_MS,
  SPEED_STEP,
} from './sync-tuning';

/** One report of a playing video: where it was (seconds) at `at` (epoch ms). */
export interface Sample {
  readonly at: number;
  readonly videoTime: number;
}

/** Where the video should be at a moment (epoch ms), in seconds. */
export type VideoClock = (atMs: number) => number;

export interface DriftReading {
  /** Video minus where it should be, in ms: positive means ahead. The median of recent reports. */
  readonly driftMs: number;
  /** How long the reports have put it beyond the tolerance on that side; 0 within it. */
  readonly beyondForMs: number;
}

/**
 * The drift by the reports since the last command took effect, or null if they are too few
 * to say: MIN_DRIFT_SAMPLES, or two that agree on more than LARGE_DRIFT_MS. Each report is
 * judged at its own moment, against where the video should have been then, so it does not
 * matter how old it is or that the song's anchor changed since.
 */
export function readDrift(
  samples: readonly Sample[],
  clock: VideoClock,
  nowMs: number,
): DriftReading | null {
  const drifts = samples.map((sample) => ({
    at: sample.at,
    ms: (sample.videoTime - clock(sample.at)) * 1000,
  }));
  if (drifts.length < MIN_DRIFT_SAMPLES && !agreeOnLargeDrift(drifts.map((d) => d.ms))) {
    return null;
  }
  const driftMs = median(drifts.slice(-DRIFT_WINDOW).map((d) => d.ms));
  if (Math.abs(driftMs) <= DRIFT_TOLERANCE_MS) return { driftMs, beyondForMs: 0 };

  // The reports beyond the tolerance on the median's side, back from the newest.
  let since = nowMs;
  for (let i = drifts.length - 1; i >= 0; i--) {
    const drift = drifts[i];
    if (drift === undefined || !isBeyond(drift.ms, driftMs)) break;
    since = drift.at;
  }
  return { driftMs, beyondForMs: nowMs - since };
}

function agreeOnLargeDrift(drifts: readonly number[]): boolean {
  const [first, second] = drifts;
  return (
    drifts.length === 2 &&
    first !== undefined &&
    second !== undefined &&
    Math.abs(first) > LARGE_DRIFT_MS &&
    Math.abs(second) > LARGE_DRIFT_MS &&
    Math.sign(first) === Math.sign(second)
  );
}

function isBeyond(driftMs: number, side: number): boolean {
  return Math.abs(driftMs) > DRIFT_TOLERANCE_MS && Math.sign(driftMs) === Math.sign(side);
}

/**
 * How long a drift must last before it is corrected: DRIFT_PATIENCE_MS just over the
 * tolerance, less in proportion as it grows, nothing from LARGE_DRIFT_MS.
 */
export function patienceFor(driftMs: number): number {
  const excess = (Math.abs(driftMs) - DRIFT_TOLERANCE_MS) / (LARGE_DRIFT_MS - DRIFT_TOLERANCE_MS);
  return DRIFT_PATIENCE_MS * Math.min(1, Math.max(0, 1 - excess));
}

// ---- Another speed instead of a seek -------------------------------------------------------

export interface SpeedChange {
  readonly rate: OtherSpeed;
  readonly durationMs: number;
}

/** Less than this at another speed is not told apart from this. */
const MIN_SPEED_MS = 20;

/**
 * Which speed puts right a video that is `offMs` ahead (negative: behind), and for how long; null
 * when it is too far off for that. The change itself costs SPEED_LAG_MS, which helps a video that
 * is ahead and not one that is behind.
 */
export function speedChangeFor(offMs: number): SpeedChange | null {
  if (Math.abs(offMs) > MAX_SPEED_SHIFT_MS) return null;
  const ahead = offMs > 0;
  const byMs = ahead ? offMs - SPEED_LAG_MS : SPEED_LAG_MS - offMs;
  return {
    rate: ahead ? 0.75 : 1.25,
    durationMs: Math.max(MIN_SPEED_MS, Math.round(byMs / SPEED_STEP)),
  };
}

/** Whether a video that was `offMs` off and is now `leftMs` off took no notice of the change. */
export function ignoredSpeed(offMs: number, leftMs: number): boolean {
  return Math.abs(leftMs) > Math.max(SPEED_MISS_MS, Math.abs(offMs) / 2);
}

// ---- Not stuttering ------------------------------------------------------------------------

/** How often the drift loop may correct, and what it has learnt about corrections lately. */
export interface Backoff {
  /** The least time between two corrections. */
  readonly gapMs: number;
  /** When the last correction was sent. */
  readonly lastAt: number;
  /** The drift a correction that did not help left behind; null if the last one helped. */
  readonly stuckDriftMs: number | null;
  /** Since when the drift has been within the tolerance; null when it is not. */
  readonly calmSince: number | null;
}

export const initialBackoff: Backoff = {
  gapMs: MIN_CORRECTION_GAP_MS,
  lastAt: Number.NEGATIVE_INFINITY,
  stuckDriftMs: null,
  calmSince: null,
};

/**
 * Whether the drift read is worth a correction now. `starting` says that the video has not been in
 * step since the song started, jumped or changed: what is off then is how it started, which
 * does not go away, so there is nothing to wait for.
 */
export function correctionDue(
  reading: DriftReading,
  backoff: Backoff,
  nowMs: number,
  starting = false,
): boolean {
  if (Math.abs(reading.driftMs) <= DRIFT_TOLERANCE_MS) return false;
  if (!starting && reading.beyondForMs < patienceFor(reading.driftMs)) return false;
  return nowMs - backoff.lastAt >= backoff.gapMs;
}

/**
 * Takes in the outcome of a correction. One that left more than half of the drift it set out
 * to correct, and more than the tolerance, did not help: the player is ignoring seeks (a
 * stalling connection, an ad in front of the video), so the gap before the next one doubles.
 */
export function afterCorrection(backoff: Backoff, correctedMs: number, leftMs: number): Backoff {
  const helped = Math.abs(leftMs) <= Math.max(DRIFT_TOLERANCE_MS, Math.abs(correctedMs) / 2);
  if (helped) return { ...backoff, stuckDriftMs: null };
  return {
    ...backoff,
    gapMs: Math.min(backoff.gapMs * 2, MAX_CORRECTION_GAP_MS),
    stuckDriftMs: leftMs,
  };
}

/**
 * Takes in a reading of the drift. The gap is back to normal after QUIET_SPELL_MS within the
 * tolerance. A drift that has moved by more than LARGE_DRIFT_MS from what an unhelpful
 * correction left means the player is in a new situation (the ad in front of the video is
 * over): one correction may go at once, and the gap stays as it was, in case it was a stall
 * on the same bad connection.
 */
export function afterReading(
  backoff: Backoff,
  reading: DriftReading | null,
  nowMs: number,
): Backoff {
  if (reading === null) return backoff;
  let next = backoff;
  const { stuckDriftMs } = backoff;
  if (stuckDriftMs !== null && Math.abs(reading.driftMs - stuckDriftMs) > LARGE_DRIFT_MS) {
    next = { ...next, lastAt: Number.NEGATIVE_INFINITY, stuckDriftMs: null };
  }
  if (Math.abs(reading.driftMs) > DRIFT_TOLERANCE_MS) {
    return next.calmSince === null ? next : { ...next, calmSince: null };
  }
  const calmSince = next.calmSince ?? nowMs;
  if (nowMs - calmSince >= QUIET_SPELL_MS && next.gapMs !== MIN_CORRECTION_GAP_MS) {
    return { ...next, gapMs: MIN_CORRECTION_GAP_MS, stuckDriftMs: null, calmSince };
  }
  return calmSince === next.calmSince ? next : { ...next, calmSince };
}

// ---- Aiming ahead --------------------------------------------------------------------------

/**
 * How far behind the video ended up after recent seeks and loads, in ms. Kept across videos:
 * it belongs to the player and the connection, not to a video.
 */
export interface Lags {
  readonly seekMs: readonly number[];
  readonly loadMs: readonly number[];
}

export const initialLags: Lags = { seekMs: [], loadMs: [] };

/** How far ahead a seek aims: the median of the last few outcomes, or the measured default. */
export function seekLagMs(lags: Lags): number {
  return learnt(lags.seekMs, INITIAL_SEEK_LAG_MS, MIN_SEEK_LAG_MS, MAX_SEEK_LAG_MS);
}

/** How far ahead a load aims. The first load of a run (`cold`) is slower, and not learnt. */
export function loadLagMs(lags: Lags, cold: boolean): number {
  if (cold) return COLD_LOAD_LAG_MS;
  return learnt(lags.loadMs, INITIAL_LOAD_LAG_MS, MIN_LOAD_LAG_MS, MAX_LOAD_LAG_MS);
}

/** Adds what one seek or load left: the lag it aimed for minus how far ahead it landed. */
export function learnLag(lags: Lags, kind: 'seek' | 'load', lagMs: number): Lags {
  if (kind === 'seek') {
    const value = clamp(lagMs, MIN_SEEK_LAG_MS, MAX_SEEK_LAG_MS);
    return { ...lags, seekMs: [...lags.seekMs, value].slice(-LAG_WINDOW) };
  }
  const value = clamp(lagMs, MIN_LOAD_LAG_MS, MAX_LOAD_LAG_MS);
  return { ...lags, loadMs: [...lags.loadMs, value].slice(-LAG_WINDOW) };
}

function learnt(values: readonly number[], initial: number, min: number, max: number): number {
  return values.length === 0 ? initial : clamp(median(values), min, max);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** The median of `values`; 0 for none. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  const lower = sorted.length % 2 === 0 ? (sorted[middle - 1] ?? upper) : upper;
  return (lower + upper) / 2;
}

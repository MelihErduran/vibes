import { describe, expect, it } from 'vitest';
import { MAX_SPEED_MS } from '@shared/player-protocol';
import {
  afterCorrection,
  afterReading,
  correctionDue,
  ignoredSpeed,
  initialBackoff,
  initialLags,
  learnLag,
  loadLagMs,
  median,
  patienceFor,
  readDrift,
  seekLagMs,
  speedChangeFor,
  type Sample,
} from './sync-judge';
import {
  COLD_LOAD_LAG_MS,
  DRIFT_PATIENCE_MS,
  INITIAL_LOAD_LAG_MS,
  INITIAL_SEEK_LAG_MS,
  LAG_WINDOW,
  MAX_CORRECTION_GAP_MS,
  MAX_SEEK_LAG_MS,
  MAX_SPEED_SHIFT_MS,
  MIN_CORRECTION_GAP_MS,
  MIN_SEEK_LAG_MS,
  QUIET_SPELL_MS,
  SPEED_LAG_MS,
} from './sync-tuning';

describe('another speed instead of a seek', () => {
  it('takes the video where it should be, whichever way, with what the change costs', () => {
    for (let offMs = -MAX_SPEED_SHIFT_MS; offMs <= MAX_SPEED_SHIFT_MS; offMs += 7) {
      const change = speedChangeFor(offMs);
      if (change === null) throw new Error(`nothing for ${offMs}`);
      expect(change.durationMs).toBeGreaterThan(0);
      expect(change.durationMs).toBeLessThanOrEqual(MAX_SPEED_MS);
      const left = offMs + (change.rate - 1) * change.durationMs - SPEED_LAG_MS;
      // Exact, but for a video so little ahead that the change alone takes it too far.
      expect(Math.abs(left)).toBeLessThan(offMs > 0 && offMs < 30 ? 30 : 0.001);
    }
  });

  it('is no way to go far', () => {
    expect(speedChangeFor(MAX_SPEED_SHIFT_MS + 1)).toBeNull();
    expect(speedChangeFor(-MAX_SPEED_SHIFT_MS - 1)).toBeNull();
  });

  it('was ignored if most of the way is still to go', () => {
    expect(ignoredSpeed(100, 98)).toBe(true);
    expect(ignoredSpeed(-300, -290)).toBe(true);
    expect(ignoredSpeed(300, 20)).toBe(false);
    expect(ignoredSpeed(40, 45)).toBe(false); // too little to tell
  });
});

/** The video should be at `ms / 1000` seconds at `ms`. */
const clock = (ms: number) => ms / 1000;

/** Reports every 250 ms from `fromMs`, `driftMs` off. */
function reports(fromMs: number, count: number, driftMs: number): Sample[] {
  return Array.from({ length: count }, (_, i) => {
    const at = fromMs + i * 250;
    return { at, videoTime: clock(at) + driftMs / 1000 };
  });
}

describe('readDrift', () => {
  it('needs three reports, or two that agree on more than a second', () => {
    expect(readDrift(reports(0, 2, 300), clock, 500)).toBeNull();
    expect(readDrift(reports(0, 3, 300), clock, 750)?.driftMs).toBeCloseTo(300);
    expect(readDrift(reports(0, 2, -1500), clock, 500)?.driftMs).toBeCloseTo(-1500);
    const disagree = [...reports(0, 1, -1500), ...reports(250, 1, 1500)];
    expect(readDrift(disagree, clock, 500)).toBeNull();
  });

  it('takes the median of the latest five', () => {
    const samples = [...reports(0, 5, 500), ...reports(1250, 4, 20), ...reports(2250, 1, 900)];
    expect(readDrift(samples, clock, 2500)?.driftMs).toBeCloseTo(20);
  });

  it('says how long the drift has been beyond the tolerance on its side', () => {
    const samples = [...reports(0, 4, 20), ...reports(1000, 6, 150)];
    expect(readDrift(samples, clock, 2500)).toMatchObject({ beyondForMs: 1500 });
    expect(readDrift(reports(0, 5, 50), clock, 1250)).toMatchObject({ beyondForMs: 0 });
  });
});

describe('patience', () => {
  it('is longest just over the tolerance and nothing from a second', () => {
    expect(patienceFor(100)).toBe(DRIFT_PATIENCE_MS);
    expect(patienceFor(-550)).toBeCloseTo(DRIFT_PATIENCE_MS / 2);
    expect(patienceFor(1000)).toBe(0);
    expect(patienceFor(5000)).toBe(0);
  });
});

describe('backoff', () => {
  const reading = { driftMs: 400, beyondForMs: 2000 };

  it('allows a correction once the drift has lasted and the gap has passed', () => {
    expect(correctionDue(reading, initialBackoff, 0)).toBe(true);
    expect(correctionDue({ driftMs: 400, beyondForMs: 100 }, initialBackoff, 0)).toBe(false);
    expect(correctionDue({ driftMs: 120, beyondForMs: 0 }, initialBackoff, 0, true)).toBe(true);
    expect(correctionDue({ driftMs: 90, beyondForMs: 0 }, initialBackoff, 0, true)).toBe(false);
    expect(correctionDue({ driftMs: 90, beyondForMs: 9000 }, initialBackoff, 0)).toBe(false);
    const justCorrected = { ...initialBackoff, lastAt: 1000 };
    expect(correctionDue(reading, justCorrected, 1000 + MIN_CORRECTION_GAP_MS - 1)).toBe(false);
    expect(correctionDue(reading, justCorrected, 1000 + MIN_CORRECTION_GAP_MS)).toBe(true);
  });

  it('doubles the gap after a correction that did not help, up to a limit', () => {
    let backoff = initialBackoff;
    for (let i = 0; i < 10; i++) backoff = afterCorrection(backoff, 2000, -1900);
    expect(backoff.gapMs).toBe(MAX_CORRECTION_GAP_MS);
    expect(afterCorrection(initialBackoff, 2000, 900).gapMs).toBe(MIN_CORRECTION_GAP_MS);
    expect(afterCorrection(initialBackoff, 150, 90).gapMs).toBe(MIN_CORRECTION_GAP_MS);
  });

  it('goes back to normal after a quiet spell', () => {
    let backoff = afterCorrection(afterCorrection(initialBackoff, 2000, -1900), 2000, -1900);
    backoff = afterReading(backoff, { driftMs: 30, beyondForMs: 0 }, 0);
    backoff = afterReading(backoff, { driftMs: 30, beyondForMs: 0 }, QUIET_SPELL_MS - 1);
    expect(backoff.gapMs).toBeGreaterThan(MIN_CORRECTION_GAP_MS);
    backoff = afterReading(backoff, { driftMs: 30, beyondForMs: 0 }, QUIET_SPELL_MS);
    expect(backoff.gapMs).toBe(MIN_CORRECTION_GAP_MS);
  });

  it('lets one correction through at once when the player is in a new situation', () => {
    const stuck = { ...afterCorrection(initialBackoff, 2000, -1900), lastAt: 5000 };
    expect(correctionDue(reading, stuck, 5100)).toBe(false);
    const moved = afterReading(stuck, { driftMs: -15_000, beyondForMs: 500 }, 5100);
    expect(correctionDue({ driftMs: -15_000, beyondForMs: 500 }, moved, 5100)).toBe(true);
    expect(moved.gapMs).toBe(stuck.gapMs);
  });
});

describe('lags', () => {
  it('start from the measured values, and the first load is cold', () => {
    expect(seekLagMs(initialLags)).toBe(INITIAL_SEEK_LAG_MS);
    expect(loadLagMs(initialLags, false)).toBe(INITIAL_LOAD_LAG_MS);
    expect(loadLagMs(initialLags, true)).toBe(COLD_LOAD_LAG_MS);
  });

  it('follow the median of the last few outcomes, within limits', () => {
    let lags = initialLags;
    for (const lag of [90, 95, 2000, 100, 85]) lags = learnLag(lags, 'seek', lag);
    expect(seekLagMs(lags)).toBe(95);
    for (let i = 0; i < LAG_WINDOW; i++) lags = learnLag(lags, 'seek', 5000);
    expect(seekLagMs(lags)).toBe(MAX_SEEK_LAG_MS);
    for (let i = 0; i < LAG_WINDOW; i++) lags = learnLag(lags, 'seek', -50);
    expect(seekLagMs(lags)).toBe(MIN_SEEK_LAG_MS);
    expect(loadLagMs(lags, false)).toBe(INITIAL_LOAD_LAG_MS);
  });

  it('use a plain median', () => {
    expect(median([])).toBe(0);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});

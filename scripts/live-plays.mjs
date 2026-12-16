// What `npm run live -- --plays` measures, and how (scripts/live-check.mjs does the playing): the
// first seconds after Spotify starts to play, many times over, because one play says little. Spotify
// says "playing" 75 to 350 ms before its position moves (D-027), by another amount each time, so
// the video starts ahead by another amount each time (D-046, D-052).
//
// It measures and judges nothing: the limits are the live check's own (LOCK_LIMITS in
// scripts/live-lock.mjs), and only its "in step" is used here. Pure functions of a finished run,
// tested on made-up runs (src/main/live-plays.test.ts).
//
// For each play:
// - The song's line: where Spotify's position runs once it does, the median of its readings from
//   MEASURE.spotifySettleMs after the play until the pause. Carried back to the start of the
//   play, it says where the song truly was before Spotify's own readings could be believed.
// - The start error: the video's time at its first believed report (the trace has one the moment
//   the player is back from buffering), less where the song's line says it should be. Positive
//   means ahead.
// - In step: the first report after the play command that is within LOCK_LIMITS.inStepMs of that
//   line, with every later one of the play too. The trace has a report at every change of state,
//   so the end of a correction is timed to a few milliseconds.
// - The corrections for drift the lock sent.
// - Spotify's own start: how far past the paused position its first reading was (`gap`), and how far
//   that reading was ahead of the song's line (`stall`: how long the position then stood still).
// - The kind of pause before it, from the step's marks, because Spotify starts differently after
//   each (D-053). Plays with no kind are left out.

import { LOCK_LIMITS, MEASURE, readLock, readPlayer, readScreen } from './live-lock.mjs';

const numeric = (a, b) => a - b;

function quantile(values, q) {
  const sorted = [...values].sort(numeric);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function median(values) {
  const sorted = [...values].sort(numeric);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/** Count, median, smallest, largest and 95th percentile, in whole ms; null for no values. */
export function spread(values) {
  if (values.length === 0) return null;
  const whole = (ms) => Math.round(ms) || 0;
  return {
    n: values.length,
    medianMs: whole(median(values)),
    minMs: whole(Math.min(...values)),
    maxMs: whole(Math.max(...values)),
    p95Ms: whole(quantile(values, 0.95)),
  };
}

/** The plays of a run: each from its play command to the pause after it. */
function playsOf(steps) {
  return steps.flatMap((step) => {
    const ok = (verb) =>
      (step.commands ?? []).find((c) => c.verb === verb && c.ok === true && c.t1 !== undefined);
    const play = ok('play');
    const pause = ok('pause');
    const kind = step.marks?.kind;
    return play === undefined || pause === undefined || kind === undefined
      ? []
      : [{ id: step.id, kind, from: play.t1, to: pause.t0 }];
  });
}

/**
 * Seconds to add to a wall-clock time (in seconds) for the song's position; null when Spotify's
 * readings are too few, or do not lie on one line (it was paused or sought by something else).
 */
function songLine(trace, from, to) {
  const offsets = trace
    .filter(
      (l) =>
        l.trace === 'sample' &&
        l.kind === 'track' &&
        l.state === 'playing' &&
        l.at >= from + MEASURE.spotifySettleMs &&
        l.at < to,
    )
    .map((l) => l.position - l.at / 1000);
  if (offsets.length < 3) return null;
  const line = median(offsets);
  const off = offsets.filter((o) => Math.abs(o - line) * 1000 > MEASURE.readingAgreementMs);
  return off.length * 4 > offsets.length ? null : line;
}

/** How Spotify's first reading after the play lies against the paused position and the line. */
function spotifyStart(trace, from, to, line) {
  const songs = trace.filter((l) => l.trace === 'sample' && l.kind === 'track');
  const paused = songs.filter((l) => l.state === 'paused' && l.at < from).at(-1);
  const first = songs.find((l) => l.state === 'playing' && l.at > from && l.at < to);
  if (paused === undefined || first === undefined) return { gapMs: null, stallMs: null };
  return {
    gapMs: Math.round((first.position - paused.position) * 1000) || 0,
    stallMs: Math.round((first.position - (line + first.at / 1000)) * 1000) || 0,
  };
}

function measurePlay({ id, kind, from, to }, { trace, lock, reports, screen }) {
  const base = {
    id,
    kind,
    why: null,
    startErrorMs: null,
    inStepMs: null,
    corrections: [],
    endMs: null,
  };
  if (screen.offWithin(from, to) > 0) return { ...base, why: 'the window could not be seen' };
  const line = songLine(trace, from, to);
  if (line === null) return { ...base, why: "Spotify's readings do not lie on one line" };
  const offset = lock.offsetAt(to);
  if (offset === null) return { ...base, why: 'no video to steer' };
  const shift = (offset.offsetMs - offset.latencyMs) / 1000;
  const drifts = reports
    .filter((r) => r.at > from && r.at < to && r.state === 'playing' && r.believed)
    .map((r) => ({ at: r.at, ms: (r.videoTime - (line + r.at / 1000 + shift)) * 1000 }));
  if (drifts.length === 0) return { ...base, why: 'the video never played' };
  let inStep = null;
  for (const drift of [...drifts].reverse()) {
    if (Math.abs(drift.ms) > LOCK_LIMITS.inStepMs) break;
    inStep = drift;
  }
  return {
    ...base,
    ...spotifyStart(trace, from, to, line),
    startErrorMs: Math.round(drifts[0].ms) || 0,
    startedMs: Math.round(drifts[0].at - from),
    inStepMs: inStep === null ? null : Math.round(inStep.at - from),
    corrections: lock.commands
      .filter((c) => c.reason === 'drift' && c.at > from && c.at < to)
      .map((c) => Math.round(c.at - from)),
    endMs: Math.round(drifts.at(-1).ms) || 0,
  };
}

/** Every play of the run measured, and the spread of them. `steps` and `trace` as run.json has. */
export function analysePlays({ steps, trace }) {
  const lock = readLock(trace);
  const { reports } = readPlayer(trace, lock.bySeq);
  const context = { trace, lock, reports, screen: readScreen(trace) };
  const plays = playsOf(steps).map((play) => measurePlay(play, context));
  const kinds = [...new Set(plays.map((p) => p.kind))];
  return {
    plays,
    measured: plays.filter((p) => p.why === null).length,
    all: sumUp(plays),
    byKind: Object.fromEntries(kinds.map((k) => [k, sumUp(plays.filter((p) => p.kind === k))])),
  };
}

function sumUp(plays) {
  const measured = plays.filter((p) => p.why === null);
  const values = (key) => measured.map((p) => p[key]).filter((v) => v !== null);
  return {
    startError: spread(values('startErrorMs')),
    inStep: spread(values('inStepMs')),
    stall: spread(values('stallMs')),
    neverInStep: measured.filter((p) => p.inStepMs === null).length,
    startedOutOfStep: measured.filter((p) => Math.abs(p.startErrorMs) > LOCK_LIMITS.inStepMs)
      .length,
    corrected: measured.filter((p) => p.corrections.length > 0).length,
    correctedMoreThanOnce: measured.filter((p) => p.corrections.length > 1).length,
    firstCorrection: spread(
      measured.filter((p) => p.corrections.length > 0).map((p) => p.corrections[0]),
    ),
    end: spread(values('endMs')),
  };
}

/** The summary the script prints. */
export function playsLines(result) {
  const told = (s) =>
    s === null
      ? 'none'
      : `median ${s.medianMs} ms, ${s.minMs} to ${s.maxMs}, p95 ${s.p95Ms} (n=${s.n})`;
  const lines = result.plays.map((p) =>
    p.why !== null
      ? `  ${p.id} (${p.kind}): not measured: ${p.why}`
      : `  ${p.id} (${p.kind}): Spotify's first reading ${p.gapMs} ms past the pause, then still ` +
        `for ${p.stallMs} ms; the video started ${p.startErrorMs} ms off after ${p.startedMs} ms; ` +
        `in step after ${p.inStepMs === null ? 'never' : `${p.inStepMs} ms`}; corrections: ` +
        `${p.corrections.length === 0 ? 'none' : p.corrections.map((c) => `+${c} ms`).join(', ')}` +
        `; ended ${p.endMs} ms off`,
  );
  const section = (title, sum) => [
    `${title}:`,
    `  Start error (positive: the video is ahead): ${told(sum.startError)}; more than ` +
      `${LOCK_LIMITS.inStepMs} ms: ${sum.startedOutOfStep}`,
    `  In step after: ${told(sum.inStep)}; never: ${sum.neverInStep}`,
    `  Corrected: ${sum.corrected}, more than once: ${sum.correctedMoreThanOnce}; the first ` +
      `after: ${told(sum.firstCorrection)}`,
    `  Spotify still for: ${told(sum.stall)}`,
    `  Off at the end of the play: ${told(sum.end)}`,
  ];
  return [
    ...lines,
    `Plays measured: ${result.measured} of ${result.plays.length}`,
    ...Object.entries(result.byKind).flatMap(([kind, sum]) => section(`After a ${kind}`, sum)),
    ...section('All', result.all),
  ];
}

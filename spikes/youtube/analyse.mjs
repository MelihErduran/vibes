#!/usr/bin/env node
// Turns a sync.json written by `run.mjs sync` into the numbers that matter for the sync engine.
//
//   node spikes/youtube/analyse.mjs spikes/youtube/results/<run>/sync.json

import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: analyse.mjs <sync.json>');
  process.exit(64);
}
const result = JSON.parse(readFileSync(file, 'utf8'));
const events = result.events;
const of = (type) => events.filter((e) => e.type === type);
const round = (x, d = 1) =>
  x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d;

function stats(values) {
  const s = values.filter((v) => typeof v === 'number' && !Number.isNaN(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  return {
    n: s.length,
    min: round(s[0]),
    p50: round(q(0.5)),
    p95: round(q(0.95)),
    max: round(s[s.length - 1]),
  };
}

function fit(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
  }
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx };
}

/** changes: [msSinceRef, videoSeconds, state, msSincePreviousPoll] */
function clock(changes) {
  const playing = changes.filter((c) => c[2] === 1);
  const xs = playing.map((c) => c[0] / 1000);
  const ys = playing.map((c) => c[1]);
  const { slope, intercept } = fit(xs, ys);
  const residualMs = xs.map((x, i) => (ys[i] - (intercept + slope * x)) * 1000);
  const intervals = [];
  const steps = [];
  for (let i = 1; i < playing.length; i++) {
    intervals.push(playing[i][0] - playing[i - 1][0]);
    steps.push((playing[i][1] - playing[i - 1][1]) * 1000);
  }
  return {
    updates: playing.length,
    overSeconds: round(xs[xs.length - 1] - xs[0]),
    updateIntervalMs: stats(intervals),
    stepMs: stats(steps),
    pollGapMs: stats(playing.map((c) => c[3])),
    rate: round(slope, 6),
    residualMs: stats(residualMs.map(Math.abs)),
  };
}

function seekDetail(e) {
  const want = e.target + e.leadMs / 1000;
  // First report that is in the neighbourhood of where we asked to go.
  const arrived = e.changes.find(
    (c) => Math.abs(c[1] - want) < 1.5 || (c[1] > want && c[1] < want + 6),
  );
  const states = [];
  for (const c of e.changes) if (states[states.length - 1] !== c[2]) states.push(c[2]);
  const firstPlayingAfterStall = (() => {
    const left = e.changes.findIndex((c) => c[2] !== 1);
    if (left < 0) return null;
    return e.changes.slice(left).find((c) => c[2] === 1) ?? null;
  })();
  return {
    label: e.label,
    deltaS: round(e.delta, 2),
    leadMs: e.leadMs,
    lagMs: e.lagMs,
    reportedAfterMs: arrived ? arrived[0] : null,
    landedOffMs: arrived ? round((arrived[1] - want - 0) * 1000) : null,
    stallMs: firstPlayingAfterStall ? firstPlayingAfterStall[0] : 0,
    states: states.join('>'),
    end: e.stateAtEnd,
  };
}

const report = {
  file,
  variant: result.variant,
  packaged: result.packaged,
  videoId: result.videoId,
  altVideoId: result.altVideoId,
  versions: result.versions,
  outcome: result.outcome,
  audibleChecks: of('audible-check').map((e) => ({
    playerMuted: e.playerMuted,
    audible: e.audible,
  })),
  info: of('done')[0]?.info,
  errors: of('error').map((e) => e.code),
  cadence: of('cadence')[0] ? clock(of('cadence')[0].changes) : null,
  drift: of('drift')[0] ? clock(of('drift')[0].changes) : null,
  seeks: of('seek').map(seekDetail),
  typicalLag: of('typical-lag')[0],
  loads: of('load').map((e) => ({
    label: e.label,
    videoId: e.videoId,
    startSeconds: e.startSeconds,
    msToPlaying: e.msToPlaying,
    landedAt: e.landedAt,
    lagMs: e.lagMs,
    muted: e.muted,
  })),
  cue: of('cue').map((e) => ({
    startSeconds: e.startSeconds,
    msToCued: e.msToCued,
    msFromPlayToPlaying: e.msFromPlayToPlaying,
    landedAt: e.landedAt,
    lagMs: e.lagMs,
    muted: e.muted,
  })),
  pausePlay: of('pause-play').map((e) => {
    const rest = { ...e };
    for (const key of ['changes', 'type', 't']) delete rest[key];
    return rest;
  }),
};

const plain = report.seeks.filter((s) => s.label === 'plain' && s.end === 'playing');
const predictive = report.seeks.filter((s) => s.label === 'predictive' && s.end === 'playing');
report.summary = {
  plainSeekLagMs: stats(plain.map((s) => s.lagMs)),
  predictiveSeekResidualMs: stats(predictive.map((s) => s.lagMs)),
  predictiveSeekAbsResidualMs: stats(predictive.map((s) => Math.abs(s.lagMs))),
  seekStallMs: stats(report.seeks.map((s) => s.stallMs)),
};

console.log(JSON.stringify(report, null, 1));

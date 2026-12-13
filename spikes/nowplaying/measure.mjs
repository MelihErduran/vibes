#!/usr/bin/env node
// M0 spike (a): how reliable and how expensive is reading Spotify's state over Apple events?
//
//   node spikes/nowplaying/measure.mjs [--seconds 60] [--spawn-polls 24] [--interval 250]
//
// Read-only: it never changes playback. Play something in Spotify while it runs.
// Raw samples go to spikes/nowplaying/results/ (gitignored: they contain what was playing).

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};
const SECONDS = opt('seconds', 60);
const SPAWN_POLLS = opt('spawn-polls', 24);
const INTERVAL_MS = opt('interval', 250);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(cmd, cmdArgs) {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = spawn(cmd, cmdArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) =>
      resolve({ code, stdout, stderr, wallMs: performance.now() - started }),
    );
  });
}

function stats(values) {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const round = (x) => Math.round(x * 1000) / 1000;
  return {
    n: s.length,
    min: round(s[0]),
    p50: round(q(0.5)),
    p95: round(q(0.95)),
    max: round(s[s.length - 1]),
    mean: round(mean),
  };
}

/** Least-squares fit of y = a + b*x. */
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

// ---- Phase 1: one osascript process per poll --------------------------------------------------

async function spawnPhase() {
  const script = join(here, 'poll.jxa.js');
  const wall = [];
  const cpu = [];
  const samples = [];
  for (let i = 0; i < SPAWN_POLLS; i++) {
    const tick = performance.now();
    // /usr/bin/time -p reports the child's CPU time on stderr.
    const r = await run('/usr/bin/time', ['-p', 'osascript', '-l', 'JavaScript', script]);
    wall.push(r.wallMs);
    const user = /user\s+([\d.]+)/.exec(r.stderr);
    const sys = /sys\s+([\d.]+)/.exec(r.stderr);
    if (user && sys) cpu.push((Number(user[1]) + Number(sys[1])) * 1000);
    try {
      samples.push(JSON.parse(r.stdout));
    } catch {
      samples.push({ parseError: r.stdout.slice(0, 200), stderr: r.stderr.slice(0, 200) });
    }
    const left = INTERVAL_MS - (performance.now() - tick);
    if (left > 0) await sleep(left);
  }
  return { wallMs: stats(wall), cpuMsPerPoll: stats(cpu), samples };
}

// ---- Phase 2: one long-lived osascript process ------------------------------------------------

function ps(pid) {
  return run('ps', ['-o', 'rss=,time=', '-p', String(pid)]).then((r) => {
    const m = /(\d+)\s+(\d+):(\d+)\.(\d+)/.exec(r.stdout);
    if (!m) return null;
    return {
      rssKb: Number(m[1]),
      cpuSeconds: Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 100,
    };
  });
}

function streamPhase() {
  return new Promise((resolve) => {
    const script = join(here, 'stream.jxa.js');
    const child = spawn(
      'osascript',
      ['-l', 'JavaScript', script, String(INTERVAL_MS), String(SECONDS)],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const samples = [];
    let buffer = '';
    let stderr = '';
    let psStart = null;
    let psEnd = null;
    const receiveLag = [];
    setTimeout(async () => (psStart = await ps(child.pid)), 1500);
    const lastPs = setTimeout(async () => (psEnd = await ps(child.pid)), SECONDS * 1000 - 700);
    // Memory over time, to see whether a long-lived osascript process leaks.
    const rssSeries = [];
    const rssTimer = setInterval(async () => {
      const p = await ps(child.pid);
      if (p)
        rssSeries.push({ atSeconds: Math.round((Date.now() - startedAt) / 1000), rssKb: p.rssKb });
    }, 60_000);
    const startedAt = Date.now();
    child.stdout.on('data', (chunk) => {
      const now = Date.now();
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (!line.trim()) continue;
        const obj = JSON.parse(line);
        if (obj.type === 'poll') {
          if (typeof obj.t1 === 'number') receiveLag.push(now - obj.t1);
          samples.push(obj);
        }
      }
    });
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => {
      clearTimeout(lastPs);
      clearInterval(rssTimer);
      resolve({
        code,
        stderr,
        samples,
        psStart,
        psEnd,
        rssSeries,
        receiveLagMs: stats(receiveLag),
      });
    });
  });
}

function analyseStream(samples) {
  const ok = samples.filter((s) => s.running && !s.error);
  const errors = samples.filter((s) => s.error);
  const notRunning = samples.filter((s) => s.running === false).length;
  const tracks = new Map();
  for (const s of ok) if (s.track) tracks.set(s.track.id, s.track);

  // Contiguous runs of "playing the same track".
  const runs = [];
  let current = null;
  for (const s of ok) {
    const playing = s.state === 'playing' && s.id;
    if (playing && current && current.id === s.id) current.samples.push(s);
    else {
      if (current) runs.push(current);
      current = playing ? { id: s.id, samples: [s] } : null;
    }
  }
  if (current) runs.push(current);

  const aeMs = ok.filter((s) => typeof s.t1 === 'number').map((s) => s.t1 - s.t0);
  const loopMs = ok.filter((s) => typeof s.loopMs === 'number' && !s.track).map((s) => s.loopMs);
  const intervals = [];
  for (let i = 1; i < ok.length; i++) intervals.push(ok[i].t0 - ok[i - 1].t0);

  const runReports = runs
    .filter((r) => r.samples.length >= 8)
    .map((r) => {
      const xs = r.samples.map((s) => (s.t0 + s.t1) / 2000);
      const ys = r.samples.map((s) => s.position);
      const { slope, intercept } = fit(xs, ys);
      const residualsMs = xs.map((x, i) => (ys[i] - (intercept + slope * x)) * 1000);
      // What a clock that trusted only the first sample and ran at exactly 1.0x would have predicted.
      const interpErrMs = xs.map((x, i) => (ys[i] - (ys[0] + (x - xs[0]))) * 1000);
      let stale = 0;
      let backwards = 0;
      let jumps = 0;
      for (let i = 1; i < ys.length; i++) {
        const dPos = ys[i] - ys[i - 1];
        const dT = xs[i] - xs[i - 1];
        if (dPos === 0) stale++;
        if (dPos < 0) backwards++;
        if (Math.abs(dPos - dT) > 1) jumps++;
      }
      const track = tracks.get(r.id);
      return {
        id: r.id,
        name: track ? `${track.artist} - ${track.name}` : undefined,
        samples: r.samples.length,
        spanSeconds: Math.round((xs[xs.length - 1] - xs[0]) * 10) / 10,
        firstPosition: ys[0],
        lastPosition: ys[ys.length - 1],
        durationRaw: track?.durationRaw,
        slope: Math.round(slope * 1e6) / 1e6,
        residualMs: stats(residualsMs.map(Math.abs)),
        interpolationErrorMs: {
          atEnd: Math.round(interpErrMs[interpErrMs.length - 1] * 10) / 10,
          abs: stats(interpErrMs.map(Math.abs)),
        },
        staleSamples: stale,
        backwardsSamples: backwards,
        jumpsOver1s: jumps,
      };
    });

  // What happens at track boundaries.
  const boundaries = [];
  for (let i = 1; i < ok.length; i++) {
    if (ok[i].id !== ok[i - 1].id) {
      const prevTrack = tracks.get(ok[i - 1].id);
      boundaries.push({
        atMs: ok[i].t0,
        from: ok[i - 1].id,
        to: ok[i].id,
        lastPositionOfOld: ok[i - 1].position,
        oldDurationSeconds: prevTrack ? prevTrack.durationRaw / 1000 : null,
        oldRemainingSeconds: prevTrack
          ? Math.round((prevTrack.durationRaw / 1000 - ok[i - 1].position) * 1000) / 1000
          : null,
        firstPositionsOfNew: ok
          .slice(i, i + 4)
          .map((s) => ({ position: s.position, state: s.state, dtMs: s.t0 - ok[i].t0 })),
        metadataReadMs: ok[i].loopMs,
      });
    }
  }

  const states = {};
  for (const s of ok) states[s.state] = (states[s.state] || 0) + 1;

  return {
    polls: samples.length,
    errors: errors.length,
    errorSamples: errors.slice(0, 3),
    notRunning,
    states,
    appleEventMs: stats(aeMs),
    loopMs: stats(loopMs),
    pollIntervalMs: stats(intervals),
    runs: runReports,
    boundaries,
    tracks: [...tracks.values()].map((t) => ({
      id: t.id,
      durationRaw: t.durationRaw,
      hasArtworkUrl: typeof t.artworkUrl === 'string' && t.artworkUrl.length > 0,
      artworkHost:
        typeof t.artworkUrl === 'string' && t.artworkUrl ? new URL(t.artworkUrl).host : null,
      kind: t.id.split(':')[1],
    })),
  };
}

// ---- main -------------------------------------------------------------------------------------

console.error(`Phase 1: ${SPAWN_POLLS} polls, one osascript process each...`);
const spawnResult = await spawnPhase();
console.error(`Phase 2: long-lived poller for ${SECONDS} s at ${INTERVAL_MS} ms...`);
const stream = await streamPhase();
const analysis = analyseStream(stream.samples);

const helper =
  stream.psStart && stream.psEnd
    ? {
        rssKbStart: stream.psStart.rssKb,
        rssKbEnd: stream.psEnd.rssKb,
        rssKbEachMinute: stream.rssSeries.map((p) => p.rssKb),
        cpuSecondsUsed:
          Math.round((stream.psEnd.cpuSeconds - stream.psStart.cpuSeconds) * 100) / 100,
        cpuPercentOfOneCore:
          Math.round(
            ((stream.psEnd.cpuSeconds - stream.psStart.cpuSeconds) / (SECONDS - 2.2)) * 1000,
          ) / 10,
      }
    : null;

const summary = {
  when: new Date().toISOString(),
  spawnPerPoll: { wallMs: spawnResult.wallMs, cpuMsPerPoll: spawnResult.cpuMsPerPoll },
  longLived: {
    exitCode: stream.code,
    stderr: stream.stderr.trim() || undefined,
    receiveLagMs: stream.receiveLagMs,
    helper,
    ...analysis,
  },
};

const outDir = join(here, 'results');
mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(
  join(outDir, `${stamp}.json`),
  JSON.stringify(
    { summary, spawnSamples: spawnResult.samples, streamSamples: stream.samples },
    null,
    1,
  ),
);
console.log(JSON.stringify(summary, null, 2));
console.error(`raw samples: ${join(outDir, `${stamp}.json`)}`);

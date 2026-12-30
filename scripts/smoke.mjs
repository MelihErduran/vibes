#!/usr/bin/env node
// Starts the app in smoke mode (see src/main/smoke.ts) and reports whether the real YouTube
// player played, muted, under our Content-Security-Policy, and paused while the window was
// off screen (hidden, minimized, or covered by another window) and resumed when it was back.
// It also reports whether the app's SQLite store opened its file and read back a row written
// to it, which proves the native module loads in that build (`store` in the summary), and
// whether the sync lock kept the video with the made-up song the run plays: through pauses,
// seeks, a nudge pressed in the window, and the video's end. A table of the lock's numbers for
// each step follows the summary.
//
//   node scripts/smoke.mjs dev        # electron-vite dev server (UI on http://localhost)
//   node scripts/smoke.mjs preview    # built bundles, unpackaged (UI on vibes://app); run `npm run build` first
//   node scripts/smoke.mjs packaged   # release/mac-arm64/vibes.app; run `npm run package` first
//
// With --full it also goes full screen, for about 20 seconds.
//
// Needs a network connection and a desktop you can see: a small window appears in the
// top-right corner for about 75 seconds, and is hidden, minimized, and covered by a black
// window for a few seconds each along the way. If
// the window cannot actually be seen (you are in a full-screen app or on another Space, or
// the screen is locked), or the player had to wait for YouTube in a step after the first play,
// the run is inconclusive and is tried again, up to three times.
//
// Exit code 0: every check passed. 2: a check failed. 3: still inconclusive (the window was
// not on screen, or the network was too slow to judge the lock by).

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_ATTEMPTS = 3;
const EXIT_CODE = { pass: 0, fail: 2, inconclusive: 3 };

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2] ?? 'preview';
const full = process.argv.includes('--full');
const outDir = mkdtempSync(join(tmpdir(), 'vibes-smoke-'));
const require = createRequire(import.meta.url);

const packagedBinary = join(
  root,
  'release',
  'mac-arm64',
  'vibes.app',
  'Contents',
  'MacOS',
  'vibes',
);
const commands = {
  dev: () => [join(root, 'node_modules', '.bin', 'electron-vite'), ['dev']],
  preview: () => [require('electron'), [root]],
  packaged: () => [packagedBinary, []],
};
if (!Object.hasOwn(commands, mode)) {
  console.error(`usage: smoke.mjs ${Object.keys(commands).join('|')} [--full]`);
  process.exit(64);
}
if (mode === 'packaged' && !existsSync(packagedBinary)) {
  console.error(`No packaged app at ${packagedBinary}. Run: npm run package`);
  process.exit(1);
}
if (mode === 'preview' && !existsSync(join(root, 'out', 'main', 'index.js'))) {
  console.error('No build output. Run: npm run build');
  process.exit(1);
}

/** Runs the app once. Resolves with its result, or null if it wrote none. */
function runOnce(outFile) {
  const [bin, args] = commands[mode]();
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd: root,
      env: { ...process.env, VIBES_SMOKE_OUT: outFile, VIBES_SMOKE_FULL: full ? '1' : '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('close', (code) => {
      try {
        resolve(JSON.parse(readFileSync(outFile, 'utf8')));
      } catch {
        const lastLines = output.split('\n').slice(-15).join('\n');
        console.error(
          `[${mode}] the app wrote no result (exit ${code}). Last output:\n${lastLines}`,
        );
        resolve(null);
      }
    });
  });
}

function summarize(result, outFile) {
  const status = result.lastReport?.status;
  return {
    mode,
    outcome: result.outcome,
    failures: result.failures,
    environment: result.environment,
    packaged: result.app?.packaged,
    pageUrl: result.pageUrl,
    referer: result.app?.youtubeReferer,
    msToFirstPlaying: result.msToFirstPlaying,
    muted: { everUnmuted: result.everUnmuted, windowAudible: result.audible },
    cspBlockedProbeWith: result.csp,
    store: result.store,
    offScreen: result.offScreen,
    noVideo: result.noVideo,
    views: result.views,
    fullScreen: result.fullScreen,
    youtubeEndedReported: result.everEnded,
    last: status
      ? { state: status.state, videoTime: Number(status.videoTime.toFixed(2)) }
      : result.lastReport,
    screenshot: outFile.replace(/\.json$/, '.png'),
  };
}

/** A number of ms for the table, or a dash. */
const ms = (value) => (value === null || value === undefined ? '-' : String(value));

/** Drifts as "median / worst (count)", or a dash. */
const drift = (spread) => (spread ? `${spread.median} / ${spread.worst} (${spread.count})` : '-');

/**
 * The lock's numbers, a line for each step (src/main/smoke-sync.ts): its verdict, ms from what
 * started the step to the first report in step and to the lock's `locked`, the true drift once
 * it was there and the lock's own (median / worst, ms), and the commands it sent.
 */
function lockTable(lock) {
  if (!lock) return [];
  const rows = [['step', 'verdict', 'in step', 'locked', 'drift', "lock's drift", 'commands']];
  for (const [name, step] of Object.entries(lock.steps ?? {})) {
    const commands = step.commands.map(([, type, reason]) => `${type} (${reason})`).join(', ');
    rows.push([
      name,
      step.verdict,
      ms(step.msToInStep),
      ms(step.msToLocked),
      drift(step.drift),
      drift(step.lockDrift),
      commands === '' ? '-' : commands,
    ]);
  }
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  const lines = rows.map((row) =>
    row.map((cell, column) => cell.padEnd(widths[column])).join('  '),
  );
  const paused = lock.songPaused;
  if (paused) {
    lines.push(
      `song paused: video paused after ${ms(paused.msToPaused)} ms, its frame ` +
        `${ms(paused.frameDriftMs)} ms from the song's, played meanwhile: ${paused.playedMeanwhile}`,
    );
  }
  const over = lock.videoOver;
  if (over) {
    lines.push(
      `video over: \`over\` after ${ms(over.msToOver)} ms (the end was ${over.leadSeconds} s ` +
        `ahead), ${ms(over.msBeforeEnd)} ms before the end the player gave, stopped ` +
        `${ms(over.msToStopped)} ms later, played meanwhile: ` +
        `${over.playedMeanwhile}, stage read ${over.stageReads.reads} times, player and ` +
        `message together ${over.stageReads.together} times`,
    );
  }
  return [`lock (ms; latency ${ms(lock.latencyMs)} ms):`, ...lines];
}

let outcome = 'inconclusive';
for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
  const outFile = join(outDir, `${mode}-${attempt}.json`);
  const result = await runOnce(outFile);
  if (result === null) process.exit(1);

  outcome = result.outcome;
  console.log(JSON.stringify(summarize(result, outFile), null, 1));
  for (const line of lockTable(result.lock)) console.log(line);
  if (outcome === 'pass') break;

  // Anything but a pass: show what happened when.
  for (const [ms, what] of result.timeline ?? []) {
    console.error(`${String(ms).padStart(7)} ms  ${what}`);
  }
  if (outcome === 'fail') break;
  console.error(
    attempt < MAX_ATTEMPTS
      ? `Inconclusive (${result.environment.join(', ')}). Trying again (${attempt + 1}/${MAX_ATTEMPTS}).`
      : `Still inconclusive (${result.environment.join(', ')}). If the window was not on screen, ` +
          'run it again from a normal desktop (not a full-screen app or another Space) with the ' +
          'screen unlocked. If the network was slow, run it again when it is not.',
  );
}
process.exit(EXIT_CODE[outcome] ?? 1);

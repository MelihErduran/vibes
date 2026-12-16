#!/usr/bin/env node
// Runs the embed spike and prints a summary.
//
//   node spikes/youtube/run.mjs matrix [--packaged] [--video=ID]      every variant, basic test (~15 s each)
//   node spikes/youtube/run.mjs sync   [--packaged] [--variant=NAME]  seek/load/drift measurements (~4 min)
//   node spikes/youtube/run.mjs embeds --videos=ID,ID,...             which videos allow embedding
//   node spikes/youtube/run.mjs lock   [--packaged] [--reps=N] [--only=SECTION,...]
//                                      what the M3 sync engine relies on (~7 min at 10 reps)
//
// lock sections, in order: seeks, multi-seeks, paused-seeks, long-pauses, resumes, loads, reloads,
// cues, load-pauses, ends. "--reps=1" runs each case once (about a minute): use it to check the
// harness before a full run. It plays --video (default dQw4w9WgXcQ, 213 s: seeks and the end of
// the video) and --alt (default M7lc1UVf-VE, 22 min: the other side of every video switch), in
// the nested layout the app uses. The main process also films the player for some trials, and
// saves a few screenshots of the window around the end of the video. Then:
//   node spikes/youtube/analyse-lock.mjs spikes/youtube/results/<run>/lock.json
//
// "--packaged" runs the .app built by:
//   npx electron-builder --config spikes/youtube/electron-builder.yml --dir
//
// A small always-on-top window appears in the top-right corner while a test runs. It is muted.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const [mode = 'matrix', ...rest] = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = rest.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
};
const packaged = flag('packaged', false) === true;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = join(here, 'results', `${stamp}-${mode}${packaged ? '-packaged' : '-dev'}`);
mkdirSync(outDir, { recursive: true });

const packagedBinary = join(
  root,
  'release',
  'spike',
  'mac-arm64',
  'Klip Embed Spike.app',
  'Contents',
  'MacOS',
  'Klip Embed Spike',
);
if (packaged && !existsSync(packagedBinary)) {
  console.error(
    `No packaged spike at ${packagedBinary}\nBuild it first: npx electron-builder --config spikes/youtube/electron-builder.yml --dir`,
  );
  process.exit(1);
}
const electronBinary = createRequire(import.meta.url)('electron');

function runOnce(env, name) {
  const outFile = join(outDir, `${name}.json`);
  const [cmd, args] = packaged ? [packagedBinary, []] : [electronBinary, [join(here, 'main.cjs')]];
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env, SPIKE_OUT: outFile },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (d) => (stderr += d));
    child.on('close', (code) => {
      let result = null;
      try {
        result = JSON.parse(readFileSync(outFile, 'utf8'));
      } catch {
        // no result file: the process died early
      }
      resolve({ code, result, stderr: stderr.trim().split('\n').slice(-3).join(' | ') });
    });
  });
}

function summarise(result) {
  if (!result) return { outcome: 'no result' };
  const events = result.events;
  const done = events.find((e) => e.type === 'done');
  const progress = events.find((e) => e.type === 'progress');
  const embed = result.requests.find((r) => r.resourceType === 'subFrame');
  const audible = events.filter((e) => e.type === 'audible-check').map((e) => e.audible);
  return {
    outcome: result.outcome,
    reason: done?.reason,
    errors: done?.errors?.join(',') || '',
    readyMs: done?.readyAt ?? null,
    playingMs: done?.firstPlayingAt ?? null,
    advanced: progress ? `${progress.advancedSeconds}/${progress.overSeconds}s` : '',
    playerMuted: done?.info?.muted,
    audible: audible.length ? audible.join(',') : String(result.audible),
    refererNatural: embed?.refererNatural ?? '(none)',
    refererSent: embed?.refererSent ?? '(none)',
    origin: events.find((e) => e.type === 'page')?.origin,
    parentReach: events.find((e) => e.type === 'page')?.parentReach,
  };
}

if (mode === 'matrix') {
  const video = flag('video', 'M7lc1UVf-VE');
  const variants = [
    'file',
    'file+referer',
    'custom',
    'custom+referer',
    'http',
    'http+referer',
    'nested+referer',
  ];
  const rows = [];
  for (const variant of variants) {
    process.stderr.write(`${variant} ... `);
    const { code, result, stderr } = await runOnce(
      { SPIKE_VARIANT: variant, SPIKE_TEST: 'basic', SPIKE_VIDEO: video },
      variant.replace('+', '_'),
    );
    const row = { variant, packaged, exit: code, ...summarise(result) };
    rows.push(row);
    process.stderr.write(
      `${row.reason ?? row.outcome}${row.errors ? ` (error ${row.errors})` : ''}${stderr && !result ? ` [${stderr}]` : ''}\n`,
    );
  }
  console.log(JSON.stringify(rows, null, 1));
} else if (mode === 'sync') {
  const variant = flag('variant', 'custom+referer');
  const video = flag('video', 'M7lc1UVf-VE');
  const alt = flag('alt', 'dQw4w9WgXcQ');
  const { code, result, stderr } = await runOnce(
    { SPIKE_VARIANT: variant, SPIKE_TEST: 'sync', SPIKE_VIDEO: video, SPIKE_ALT: alt },
    'sync',
  );
  console.log(
    JSON.stringify(
      { exit: code, stderr, ...summarise(result), file: join(outDir, 'sync.json') },
      null,
      1,
    ),
  );
} else if (mode === 'embeds') {
  const variant = flag('variant', 'custom+referer');
  const videos = String(flag('videos', '')).split(',').filter(Boolean);
  const rows = [];
  for (const video of videos) {
    process.stderr.write(`${video} ... `);
    const { code, result } = await runOnce(
      { SPIKE_VARIANT: variant, SPIKE_TEST: 'basic', SPIKE_VIDEO: video },
      `embed_${video}`,
    );
    const s = summarise(result);
    rows.push({
      video,
      exit: code,
      reason: s.reason ?? s.outcome,
      errors: s.errors,
      playingMs: s.playingMs,
      advanced: s.advanced,
    });
    process.stderr.write(`${s.reason ?? s.outcome}${s.errors ? ` (error ${s.errors})` : ''}\n`);
  }
  console.log(JSON.stringify(rows, null, 1));
} else if (mode === 'lock') {
  const env = {
    SPIKE_VARIANT: flag('variant', 'nested+referer'),
    SPIKE_TEST: 'lock',
    SPIKE_VIDEO: flag('video', 'dQw4w9WgXcQ'),
    SPIKE_ALT: flag('alt', 'M7lc1UVf-VE'),
    SPIKE_REPS: String(flag('reps', '10')),
    SPIKE_ONLY: String(flag('only', '')),
  };
  const started = Date.now();
  const { code, result, stderr } = await runOnce(env, 'lock');
  const trials = result ? result.events.filter((e) => e.type === 'trial').length : 0;
  console.log(
    JSON.stringify(
      {
        exit: code,
        stderr,
        ...summarise(result),
        trials,
        probes: result?.probes.length ?? 0,
        seconds: Math.round((Date.now() - started) / 1000),
        file: join(outDir, 'lock.json'),
      },
      null,
      1,
    ),
  );
} else {
  console.error('usage: run.mjs matrix|sync|embeds|lock [--packaged] ...');
  process.exit(64);
}
console.error(`results: ${outDir}`);

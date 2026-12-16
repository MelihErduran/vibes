#!/usr/bin/env node
// Runs the app (`npm run dev`, VIBES_TRACE=2) against the real Spotify desktop app, operates
// Spotify step by step, and checks the app's trace against what was done: play, pause, seeks
// while playing and paused, a natural track change, next and previous track, the helper being
// killed, the whole app frozen for 25 s (a stand-in for sleep), and Spotify quitting and being
// opened again.
//
//   npm run live                                 the whole check, about five minutes
//   npm run live -- --out <dir>                  the same, writing into <dir> (outside the repo)
//   npm run live -- --lock                       the same steps with a video, and judges the
//                                                sync lock too (scripts/live-lock.mjs)
//   npm run live -- --plays [n]                  only play and pause, n times (21): how long the
//                                                video takes to be in step after a play
//                                                (scripts/live-plays.mjs). Measures, judges nothing
//   npm run live -- --restore --out <dir>        puts Spotify back as a run that died left it
//   npm run live -- --analyse --out <dir>        analyses a finished run again (no Spotify);
//                                                a --lock run is judged as one, or add --lock
//
// With --lock the app runs with VIBES_RESOLVER=fixed instead of off: every track gets one known
// public video (src/main/resolver/fixed.ts), so that the sync lock can be measured against the
// real Spotify, and still nothing about the track is asked of anyone. What is done to Spotify is
// exactly the same. The video plays only while the app's window can be seen, so the window is kept
// above the others (VIBES_ON_TOP=1) and must stay on the Space in view, with no app in full
// screen over it; play it could not be seen is not judged (n/a). If it cannot be seen before
// anything has played, the run stops there.
//
// What it does to Spotify. It is the owner's own Spotify, so:
// - It starts only from a paused Spotify with a track. It records the volume, position and
//   state, sets the volume to 0 and reads it back, and gives up before playing anything unless
//   it reads 0 (playback may be on another device).
// - It then sends play, pause, `player position`, next track, previous track and quit, and opens
//   Spotify again with `open -g -a Spotify` (in the background). Nothing else: no playlists,
//   likes, queue, shuffle or repeat, and never `play track`.
// - At the end, and on any failure or Ctrl-C, it puts back the same track (going back with
//   previous track only), the position, the paused state and the volume, and reads them back.
//   The volume is restored last, after Spotify has been opened again (it remembers the 0) and
//   has been up for 20 s; then Spotify is watched for a few seconds to see that it stays paused.
//   If the script itself dies, `--restore` does the same from restore.json, except that it
//   cannot check the track: the track's id is never written anywhere.
//
// Privacy: what the owner listens to is private. The app runs with VIBES_RESOLVER=off (or fixed,
// with --lock), so no video is looked for and no outside service hears what is playing; with a
// fixed video, YouTube is asked for that one video, nothing else. Nothing here prints, logs
// or writes a track's name, artist, album, artwork or URI. The app's trace numbers tracks per run; the controller
// (live-check.control.jxa.js) keeps the original track's id in memory and answers only whether
// the current track is that one. The app's console lines, which are not trace lines, are
// redacted before they are written.
//
// Written to the output directory (default: a new directory under the OS temp dir):
//   trace.log       the app's stdout and stderr: trace lines as written, other lines redacted
//   commands.jsonl  every command sent to Spotify or to a process, with t0/t1 in epoch ms
//   restore.json    what --restore needs: volume, position, state, the app's process group
//   run.json        the steps as run (commands, times, marks), for --analyse
//   result.json     per step: what was expected, what was seen, pass or fail, latencies
//
// Needs a desktop you can see (the app opens its window) and the "control Spotify" permission
// for the terminal it runs from. It never answers a permission prompt: if one appears, the run
// stops.
//
// Exit code 0: every expectation held. 2: at least one failed. 3: the run could not be carried
// out (Spotify not paused on a track, volume could not be muted, a permission prompt, the app
// did not start), or a step could not be judged because Spotify changed by itself during it.

import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { analyseLock, lockStepLines, lockSummaryLines } from './live-lock.mjs';
import { analysePlays, playsLines } from './live-plays.mjs';

const EXIT_CODE = { pass: 0, fail: 2, inconclusive: 3 };
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CONTROLLER = join(root, 'scripts', 'live-check.control.jxa.js');
const OSASCRIPT = '/usr/bin/osascript';

/** How long the check waits for things, in milliseconds. */
const WAIT = {
  controller: 15_000,
  appReady: 120_000,
  firstPush: 30_000,
  firstWindow: 5_000,
  windowBack: 10_000,
  settle: 3_000,
  baseline: 6_000,
  steadyPlay: 40_000,
  afterSeek: 4_000,
  afterPause: 4_500,
  trackEnd: 30_000,
  afterTrackChange: 3_500,
  // Short enough that the next track is still under 3 s in, where previous track goes back a
  // track instead of restarting this one.
  afterNext: 2_000,
  betweenPrevious: 1_500,
  afterHelperKill: 6_000,
  // With the 25 s freeze, lets the new helper run long enough to count as healthy again
  // (helper-runner.ts restarts a helper lost within 30 s of starting after a longer backoff)
  // before the freeze loses it. Kept short: M to O all happen in the original song, from 0 s.
  steadyAfterRestart: 15_000,
  freeze: 25_000,
  afterThaw: 10_000,
  spotifyGone: 20_000,
  absentChecks: 12,
  relaunchFound: 45_000,
  spotifyAnswers: 30_000,
  // A freshly started Spotify is sent nothing until it has been up this long...
  spotifyUptime: 5_000,
  // ...and gets its volume back only once it has been up this long.
  settledAfterLaunch: 20_000,
  watchAfterRestore: 6_000,
};

/** The helper's poll intervals (HELPER_CONFIG in src/main/now-playing/macos/helper-protocol.ts). */
const POLL_MS = { playing: 250, paused: 500, idle: 1_000, notRunning: 2_000, notAuthorized: 5_000 };

/**
 * A reading taken this soon after Spotify's notification was asked for by it (`pollNow`): the
 * helper wakes at once and a reading takes 10 to 25 ms, about 60 with a new track's metadata.
 */
const READ_AFTER_WAKE_MS = 60;

/** Spotify's previous track restarts the current track after about 3 s; stay well under that. */
const PREVIOUS_GOES_BACK_S = 2.5;

/** The forward and backward seeks while playing (steps E and F), in seconds. */
const SEEK_FORWARD_S = 30;
const SEEK_BACK_S = 20;

/**
 * Room left before the end of the song after step E, in seconds. Enough that the steps after it
 * (which end a little further on) leave step J1 a real seek forward to 12 s before the end.
 */
const END_MARGIN_S = 13;

/**
 * A play of `--plays`, long enough for the slowest correction seen (D-052: in step after 4.09 s),
 * and what comes before it, in turn, because Spotify starts differently after each (D-053): a short
 * pause (still long enough for the video to be put on the song's frame), a long one, and a
 * seek while paused.
 */
const PLAYS = {
  count: 21,
  playMs: 5_000,
  before: [
    { kind: 'short pause', pausedMs: 2_500 },
    { kind: 'long pause', pausedMs: 12_000 },
    { kind: 'seek while paused', pausedMs: 2_500, seekBy: -2 },
  ],
};

/** Steady play shorter than this says too little: the song is too short for the check. */
const MIN_STEADY_S = 20;

class Abort extends Error {}

// ---- Arguments and files -----------------------------------------------------------------------

function parseArguments(argv) {
  const options = { out: null, restore: false, analyse: false, lock: false, plays: null };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out' && argv[i + 1] !== undefined) {
      options.out = resolve(argv[i + 1]);
      i += 1;
    } else if (argv[i] === '--restore') {
      options.restore = true;
    } else if (argv[i] === '--analyse') {
      options.analyse = true;
    } else if (argv[i] === '--lock') {
      options.lock = true;
    } else if (argv[i] === '--plays') {
      const count = Number(argv[i + 1]);
      if (Number.isInteger(count) && count > 0) i += 1;
      options.plays = Number.isInteger(count) && count > 0 ? count : PLAYS.count;
      options.lock = true;
    } else {
      console.error(
        'usage: live-check.mjs [--lock | --plays [n]] [--out <dir>] | --restore --out <dir> | ' +
          '--analyse [--lock] --out <dir>',
      );
      process.exit(64);
    }
  }
  return options;
}

function isInside(parent, child) {
  const path = relative(parent, child);
  return path === '' || (!path.startsWith('..') && !path.startsWith('/'));
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`);
}

// ---- Interrupts ---------------------------------------------------------------------------------

// Ctrl-C ends the steps and goes straight to restoring Spotify; a second one exits at once.
const interrupt = new AbortController();
let interrupts = 0;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => {
    interrupts += 1;
    if (interrupts > 1) process.exit(130);
    console.error(`\n${signal}: stopping the steps and restoring Spotify.`);
    interrupt.abort();
  });
}

/** Waits during the steps; an interrupt ends the wait with an error. */
const sleep = (ms) => delay(ms, undefined, { signal: interrupt.signal });

/** Waits during the clean-up, which an interrupt must not cut short. */
const pause = (ms) => delay(ms);

// ---- Processes ----------------------------------------------------------------------------------

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function signal(pid, name) {
  try {
    process.kill(pid, name);
    return true;
  } catch {
    return false;
  }
}

/** Pids matching a pgrep query; none when pgrep finds nothing. */
function pgrep(args) {
  try {
    return execFileSync('/usr/bin/pgrep', args, { encoding: 'utf8' })
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map(Number);
  } catch {
    return [];
  }
}

/** Every process as `{ pid, ppid, pgid, command }`, from ps. */
function processTable() {
  const table = execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid=,pgid=,comm='], {
    encoding: 'utf8',
  });
  const rows = [];
  for (const line of table.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (match === null) continue;
    const [pid, ppid, pgid] = match.slice(1, 4).map(Number);
    rows.push({ pid, ppid, pgid, command: basename(match[4].trim()) });
  }
  return rows;
}

/** The app's now-playing helper: the osascript children of the Electron main process. */
function helperPidsOf(electronPid) {
  if (electronPid === null) return [];
  return processTable()
    .filter((row) => row.ppid === electronPid && row.command === 'osascript')
    .map((row) => row.pid);
}

/** The processes left in a process group, as `pid command`. */
function groupMembers(group) {
  return processTable()
    .filter((row) => row.pgid === group)
    .map((row) => `${row.pid} ${row.command}`);
}

function spotifyProcessExists() {
  return pgrep(['-x', 'Spotify']).length > 0;
}

// ---- The controller -------------------------------------------------------------------------------

/**
 * Starts live-check.control.jxa.js. In its own process group, so that a Ctrl-C meant for this
 * script does not kill it before it has put Spotify back; it ends when its stdin closes.
 */
function startController() {
  const child = spawn(OSASCRIPT, ['-l', 'JavaScript', CONTROLLER], {
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  });
  child.stdin.on('error', () => undefined);
  const waiting = new Map();
  let nextId = 1;
  let exited = false;
  let buffer = '';
  let helloResolve;
  const hello = new Promise((done) => {
    helloResolve = done;
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      let answer;
      try {
        answer = JSON.parse(line);
      } catch {
        continue;
      }
      if (answer.id === 0) helloResolve(true);
      waiting.get(answer.id)?.(answer);
    }
  });
  child.stderr.on('data', () => undefined);
  child.on('exit', () => {
    exited = true;
    helloResolve(false);
    for (const settle of waiting.values()) settle({ ok: false, error: 'the controller exited' });
  });

  return {
    async ready() {
      const timeout = delay(WAIT.controller).then(() => false);
      return Promise.race([hello, timeout]);
    },
    get alive() {
      return !exited;
    },
    /** Sends one command; answers `{ ok: false, error: 'timeout' }` if none comes in time. */
    send(verb, arg, timeoutMs = WAIT.controller) {
      if (exited) return Promise.resolve({ verb, ok: false, error: 'the controller exited' });
      const id = nextId;
      nextId += 1;
      return new Promise((done) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          done({ id, verb, ok: false, error: 'timeout' });
        }, timeoutMs);
        waiting.set(id, (answer) => {
          clearTimeout(timer);
          waiting.delete(id);
          done(answer);
        });
        child.stdin.write(`${id} ${verb}${arg === undefined ? '' : ` ${arg}`}\n`);
      });
    },
    stop() {
      if (exited) return;
      child.stdin.end();
      setTimeout(() => child.kill(), 2_000).unref();
    },
    pid: child.pid,
  };
}

// ---- The app --------------------------------------------------------------------------------------

const ESCAPE = String.fromCharCode(27);
const COLOUR_CODES = new RegExp(`${ESCAPE}\\[[0-9;]*[A-Za-z]`, 'g');

/**
 * A console line of the app that is not a trace line, made safe to keep. The app's own trace
 * redacts its log; its console does not (it stays in the owner's terminal), so the same rules
 * are applied here: no Spotify URIs, nothing from the first `{` on, nothing in quotes, no web
 * addresses.
 */
function redactConsoleLine(line) {
  let text = line.replace(COLOUR_CODES, '').replace(/spotify:\S+/gi, 'spotify:<redacted>');
  const brace = text.indexOf('{');
  if (brace >= 0) text = `${text.slice(0, brace)}{…}`;
  return text
    .replace(/"[^"]*("|$)/g, '"…"')
    .replace(/“[^”]*(”|$)/g, '“…”')
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S*/gi, '<url>');
}

function onLines(stream, listener) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) listener(line);
  });
}

/**
 * Starts `npm run dev` with VIBES_TRACE=2 in its own process group, and collects the trace.
 * `resolver` is VIBES_RESOLVER: `off`, or `fixed` with --lock.
 */
function startApp(traceFile, resolver) {
  const out = createWriteStream(traceFile);
  const child = spawn('npm', ['run', 'dev'], {
    cwd: root,
    detached: true,
    // No resolver: this run plays whatever is in the owner's Spotify, and that must not go into
    // requests to YouTube or the free sources (docs/DECISIONS.md, D-029). `off` looks for no
    // video; `fixed` gives every track the one known video, and asks nobody about the track.
    // On top, because the video plays only while the window can be seen.
    env: { ...process.env, VIBES_TRACE: '2', VIBES_RESOLVER: resolver, VIBES_ON_TOP: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const trace = [];
  const waiters = new Set();
  let exited = false;

  const take = (line, fromStdout) => {
    if (fromStdout && line.startsWith('{"trace":')) {
      try {
        const entry = JSON.parse(line);
        entry.i = trace.length;
        trace.push(entry);
        out.write(`${line}\n`);
        for (const waiter of waiters) waiter(entry);
        return;
      } catch {
        // Not a whole trace line after all: kept below, redacted like any other.
      }
    }
    if (line.trim() !== '') out.write(`${redactConsoleLine(line)}\n`);
  };
  onLines(child.stdout, (line) => {
    take(line, true);
  });
  onLines(child.stderr, (line) => {
    take(line, false);
  });
  child.on('exit', () => {
    exited = true;
    for (const waiter of waiters) waiter(null);
  });

  return {
    processGroup: child.pid,
    trace,
    get exited() {
      return exited;
    },
    /**
     * The first trace line from `fromIndex` on that matches, waiting up to `timeoutMs` for it.
     * Null if none comes in time, the app exits, or the run is interrupted.
     */
    waitFor(predicate, timeoutMs, fromIndex = 0) {
      const found = trace.slice(fromIndex).find(predicate);
      if (found !== undefined) return Promise.resolve(found);
      return new Promise((done) => {
        const finish = (value) => {
          clearTimeout(timer);
          waiters.delete(waiter);
          interrupt.signal.removeEventListener('abort', onAbort);
          done(value);
        };
        const waiter = (entry) => {
          if (entry === null || exited) finish(null);
          else if (predicate(entry)) finish(entry);
        };
        const onAbort = () => {
          finish(null);
        };
        const timer = setTimeout(() => {
          finish(null);
        }, timeoutMs);
        waiters.add(waiter);
        interrupt.signal.addEventListener('abort', onAbort);
        if (exited) finish(null);
      });
    },
    close() {
      out.end();
    },
  };
}

/**
 * Stops the app: SIGTERM to the Electron main process (a clean quit, which stops the helper),
 * then makes sure its whole process group is gone. Reports the helpers seen just before, and
 * whatever is left.
 */
async function stopApp(ctx) {
  const { app } = ctx;
  if (app === null) return null;
  const group = app.processGroup;
  const helpersBefore = helperPidsOf(ctx.electronPid);
  const report = { helpersBefore, signals: [] };
  for (const pid of ctx.frozen) signal(pid, 'SIGCONT');
  ctx.frozen = [];
  if (ctx.electronPid !== null && signal(ctx.electronPid, 'SIGTERM')) {
    report.signals.push('SIGTERM to the Electron main process');
    for (let waited = 0; waited < 10_000 && isAlive(ctx.electronPid); waited += 250) {
      await pause(250);
    }
  }
  for (let waited = 0; waited < 5_000 && groupMembers(group).length > 0; waited += 250) {
    await pause(250);
  }
  if (groupMembers(group).length > 0) {
    report.signals.push(`SIGTERM to the process group (left: ${groupMembers(group).join(', ')})`);
    signal(-group, 'SIGTERM');
    await pause(3_000);
  }
  if (groupMembers(group).length > 0) {
    report.signals.push(`SIGKILL to the process group (left: ${groupMembers(group).join(', ')})`);
    signal(-group, 'SIGKILL');
    await pause(1_000);
  }
  report.electronLeft = ctx.electronPid !== null && isAlive(ctx.electronPid);
  report.helpersLeft = helpersBefore.filter(isAlive);
  report.groupLeft = groupMembers(group);
  report.quitTraced = app.trace.some((line) => line.trace === 'app' && line.event === 'quit');
  app.close();
  return report;
}

// ---- Steps ----------------------------------------------------------------------------------------

const steps = [];
let currentStep = null;
let commandsFile = null;

function beginStep(id, title) {
  const now = Date.now();
  if (currentStep !== null) currentStep.end = now;
  currentStep = { id, title, start: now, end: null, commands: [], marks: {} };
  steps.push(currentStep);
  console.log(`[${id}] ${title}`);
}

function mark(key, value) {
  currentStep.marks[key] = value;
}

/** Records a command (to Spotify or to a process) in the step and in commands.jsonl. */
function record(entry) {
  const line = { step: currentStep?.id ?? null, ...entry };
  currentStep?.commands.push(line);
  if (commandsFile !== null) appendFileSync(commandsFile, `${JSON.stringify(line)}\n`);
  return line;
}

/** Sends a command to Spotify through the controller and records it. */
async function act(ctx, verb, arg) {
  const answer = await ctx.controller.send(verb, arg);
  record({ ...answer, arg: arg ?? null });
  if (answer.error === 'timeout') {
    throw new Abort(
      `Spotify did not answer "${verb}" within ${WAIT.controller / 1000} s. A permission ` +
        'prompt may be showing; it was not answered.',
    );
  }
  return answer;
}

/** Runs a signal or a command against a process, timed like a Spotify command. */
function timedAction(verb, details, run) {
  const t0 = Date.now();
  const ok = run();
  const t1 = Date.now();
  return record({ verb, ...details, ok, t0, t1 });
}

/** Waits until Spotify has been up a few seconds and answers a read; returns the read, or null. */
async function waitForSpotify(send, wait, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = await send('find');
    if (
      found.ok &&
      found.running &&
      (found.upForMs === null || found.upForMs >= WAIT.spotifyUptime)
    ) {
      const read = await send('read');
      if (read.ok) return read;
    }
    await wait(500);
  }
  return null;
}

async function prepare(ctx) {
  beginStep('0', 'Initial state and mute');
  const found = await act(ctx, 'find');
  if (!found.running) throw new Abort('Spotify is not running. Open it, pause a song, run again.');
  const initial = await act(ctx, 'read');
  if (!initial.ok) throw new Abort(`Spotify did not answer a read (${initial.error})`);
  if (initial.state !== 'paused') {
    throw new Abort(`Spotify is ${initial.state}; the check starts from a paused song`);
  }
  const remembered = await act(ctx, 'remember');
  if (!remembered.ok || remembered.remembered !== true) {
    throw new Abort('Spotify has no current track');
  }
  ctx.saved = {
    savedAt: Date.now(),
    running: true,
    state: initial.state,
    position: initial.position,
    volume: initial.volume,
    app: null,
  };
  writeJson(ctx.restoreFile, ctx.saved);
  // From here on, whatever happens, Spotify is put back.
  ctx.touched = true;
  const muted = await act(ctx, 'volume', 0);
  const check = await act(ctx, 'read');
  if (!muted.ok || muted.volume !== 0 || check.volume !== 0) {
    throw new Abort(
      'The volume did not read 0 after muting (is Spotify playing on another device?). ' +
        'Nothing was played.',
    );
  }
}

async function startTheApp(ctx) {
  beginStep('A', 'Start the app');
  ctx.app = startApp(join(ctx.outDir, 'trace.log'), ctx.lock ? 'fixed' : 'off');
  ctx.saved.app = { processGroup: ctx.app.processGroup };
  writeJson(ctx.restoreFile, ctx.saved);
  const isLine =
    (kind, test = () => true) =>
    (line) =>
      line.trace === kind && test(line);

  const ready = await ctx.app.waitFor(
    isLine('app', (l) => l.event === 'ready'),
    WAIT.appReady,
  );
  if (ready === null) throw new Abort('The app did not start (no "app ready" line)');
  ctx.electronPid = ready.pid;
  ctx.saved.app.electronPid = ready.pid;
  writeJson(ctx.restoreFile, ctx.saved);

  const push = await ctx.app.waitFor(isLine('push'), WAIT.firstPush);
  if (push === null) {
    throw new Abort('The app read nothing from Spotify within 30 s (a permission prompt?)');
  }
  if (push.status === 'unavailable' && push.reason === 'not-authorized') {
    throw new Abort('The app is not allowed to control Spotify (not-authorized)');
  }
  const track = await ctx.app.waitFor(
    isLine('clock', (l) => l.event === 'track' && l.track !== null),
    WAIT.firstPush,
  );
  if (track === null) throw new Abort('The app never saw a song in Spotify');
  ctx.original = { number: track.track, durationSeconds: track.durationSeconds, kind: track.kind };
  await ctx.app.waitFor(isLine('window'), WAIT.firstWindow);
  await sleep(WAIT.settle);
  if (ctx.lock) await requireWindow(ctx);
}

/** With a video, a run whose window cannot be seen measures nothing: it stops instead. */
async function requireWindow(ctx) {
  const shown = () => ctx.app.trace.filter((l) => l.trace === 'window').at(-1)?.shown === true;
  const deadline = Date.now() + WAIT.windowBack;
  while (!shown() && Date.now() < deadline) await sleep(250);
  if (!shown()) {
    throw new Abort(
      "The app's window cannot be seen (another Space, an app in full screen, the screen " +
        'locked?), so nothing can be measured',
    );
  }
}

/**
 * Where play starts (step C) and how long steady play lasts (step D), so that every step up to
 * the natural track change fits in the song. From C to the end of E the song plays C's settle
 * and D, jumps SEEK_FORWARD_S, and plays E's settle; it must then still be END_MARGIN_S from the
 * end. Play starts where the song was paused if 40 s of steady play fit from there; otherwise
 * the paused song is first moved to 1 s, and steady play is shortened if it still does not fit.
 */
function planPositions(durationSeconds, pausedAt) {
  const fixed = (WAIT.settle + WAIT.afterSeek) / 1000 + SEEK_FORWARD_S + END_MARGIN_S;
  const steadyFrom = (start) =>
    Math.min(WAIT.steadyPlay / 1000, Math.floor(durationSeconds - start - fixed));
  if (steadyFrom(pausedAt) * 1000 >= WAIT.steadyPlay) {
    return { start: pausedAt, moved: false, steadySeconds: steadyFrom(pausedAt) };
  }
  return { start: 1, moved: true, steadySeconds: steadyFrom(1) };
}

async function playAndSeek(ctx) {
  const { durationSeconds } = ctx.original;
  const plan = planPositions(durationSeconds ?? 0, ctx.saved.position);
  ctx.plan = plan;
  if (plan.steadySeconds < MIN_STEADY_S) {
    throw new Abort(`The paused song is too short for the check (${durationSeconds} s)`);
  }
  if (plan.moved) {
    beginStep('B0', `Make room: move the paused song to ${plan.start} s`);
    await act(ctx, 'seek', plan.start);
    await sleep(WAIT.settle);
  }

  beginStep('B', 'Paused baseline');
  await sleep(WAIT.baseline);

  beginStep('C', 'play');
  await act(ctx, 'play');
  await sleep(WAIT.settle);

  beginStep('D', `Steady play, ${plan.steadySeconds} s`);
  await sleep(plan.steadySeconds * 1000);

  beginStep('E', `Seek forward ${SEEK_FORWARD_S} s while playing`);
  await act(ctx, 'seekBy', SEEK_FORWARD_S);
  await sleep(WAIT.afterSeek);

  beginStep('F', `Seek back ${SEEK_BACK_S} s while playing`);
  await act(ctx, 'seekBy', -SEEK_BACK_S);
  await sleep(WAIT.afterSeek);

  beginStep('G', 'pause');
  await act(ctx, 'pause');
  await sleep(WAIT.afterPause);

  beginStep('H1', 'Seek forward 10 s while paused');
  await act(ctx, 'seekBy', 10);
  await sleep(WAIT.settle);

  beginStep('H2', 'Move 0.1 s while paused');
  await act(ctx, 'seekBy', 0.1);
  await sleep(WAIT.settle);

  beginStep('I', 'play');
  await act(ctx, 'play');
  await sleep(WAIT.settle);
}

/** `--plays`: the song played and paused over and over, and nothing else. */
async function playManyTimes(ctx, count) {
  const perPlay = PLAYS.playMs / 1000 + 0.5;
  const needed = (count + 1) * perPlay + END_MARGIN_S;
  const { durationSeconds } = ctx.original;
  if ((durationSeconds ?? 0) < needed + 1) {
    throw new Abort(
      `The paused song is too short for ${count} plays (${durationSeconds} s; they take ` +
        `${needed + 1} s)`,
    );
  }
  if (ctx.saved.position + needed > durationSeconds) {
    beginStep('B0', 'Make room: move the paused song to 1 s');
    await act(ctx, 'seek', 1);
    await sleep(WAIT.settle);
  }
  beginStep('B', 'Paused baseline');
  await sleep(WAIT.baseline);
  // One play first, not counted: the pause before it was as long as it happened to be.
  beginStep('P00', 'play once');
  await act(ctx, 'play');
  await sleep(PLAYS.playMs);
  await act(ctx, 'pause');
  for (let i = 1; i <= count; i += 1) {
    const before = PLAYS.before[(i - 1) % PLAYS.before.length];
    beginStep(`P${String(i).padStart(2, '0')}`, `play ${i} of ${count}, after a ${before.kind}`);
    mark('kind', before.kind);
    await sleep(before.pausedMs);
    if (before.seekBy !== undefined) {
      await act(ctx, 'seekBy', before.seekBy);
      await sleep(before.pausedMs);
    }
    await requireWindow(ctx);
    await act(ctx, 'play');
    await sleep(PLAYS.playMs);
    await act(ctx, 'pause');
  }
  await sleep(WAIT.settle);
}

async function changeTracks(ctx) {
  const { app } = ctx;
  beginStep('J1', 'Seek to 12 s before the end');
  await act(ctx, 'seek', Math.max(0, ctx.original.durationSeconds - 12));
  await sleep(2_000);

  beginStep('J2', 'Natural track change');
  const from = app.trace.length;
  const change = await app.waitFor(
    (l) => l.trace === 'clock' && l.event === 'track',
    WAIT.trackEnd,
    from,
  );
  if (change === null) mark('noTrackChange', true);
  await sleep(WAIT.afterTrackChange);

  beginStep('K', 'next track');
  await act(ctx, 'next');
  await sleep(WAIT.afterNext);

  beginStep('L', 'Back to the original song with previous track');
  let back = await act(ctx, 'original');
  for (let attempt = 1; attempt <= 6 && back.original === false; attempt += 1) {
    await act(ctx, 'previous');
    await sleep(WAIT.betweenPrevious);
    back = await act(ctx, 'original');
  }
  mark('backOnOriginal', back.original === true);
  await sleep(1_000);
}

async function helperTrouble(ctx) {
  beginStep('M', 'Kill the helper while playing');
  const helpers = helperPidsOf(ctx.electronPid);
  mark('helpers', helpers);
  if (helpers.length === 1) {
    const kill = timedAction('kill-helper', { signal: 'SIGKILL' }, () =>
      signal(helpers[0], 'SIGKILL'),
    );
    mark('killAt', kill.t1);
  }
  await sleep(WAIT.afterHelperKill);
  mark('steadyFrom', Date.now());
  await sleep(WAIT.steadyAfterRestart);

  beginStep('N', 'Freeze the app and its helper for 25 s');
  // Spotify is asked directly (not through the app) before and after, so that a pause it made
  // by itself meanwhile (macOS pauses it when Bluetooth headphones disconnect, for example)
  // is not taken for the app's mistake.
  const before = await act(ctx, 'read');
  mark('spotifyBefore', before.state ?? null);
  const frozenHelpers = helperPidsOf(ctx.electronPid);
  mark('helpers', frozenHelpers);
  const targets = [...frozenHelpers, ctx.electronPid];
  const stop = timedAction('freeze', { signal: 'SIGSTOP', processes: targets.length }, () =>
    targets.every((pid) => signal(pid, 'SIGSTOP')),
  );
  ctx.frozen = targets;
  mark('stopAt', stop.t1);
  // A plain wait: an interrupt must not leave the app frozen halfway through this.
  await pause(WAIT.freeze);
  const thaw = timedAction('thaw', { signal: 'SIGCONT', processes: targets.length }, () =>
    targets.every((pid) => signal(pid, 'SIGCONT')),
  );
  ctx.frozen = [];
  mark('contAt', thaw.t1);
  await sleep(WAIT.afterThaw / 2);
  const after = await act(ctx, 'read');
  mark('spotifyAfter', after.state ?? null);
  await sleep(WAIT.afterThaw / 2);
}

async function quitAndRelaunch(ctx) {
  const { app } = ctx;
  beginStep('O', 'pause, then quit Spotify');
  const before = await act(ctx, 'read');
  mark('spotifyBefore', before.state ?? null);
  await act(ctx, 'pause');
  await sleep(WAIT.settle);
  const quit = await act(ctx, 'quit');
  mark('quitT1', quit.t1 ?? Date.now());
  const deadline = Date.now() + WAIT.spotifyGone;
  let gone = false;
  while (!gone && Date.now() < deadline) {
    await sleep(250);
    const found = await act(ctx, 'find');
    gone = found.ok && !found.running && !spotifyProcessExists();
  }
  mark('goneAt', gone ? Date.now() : null);
  if (!gone) throw new Abort('Spotify did not quit within 20 s');
  const absent = [];
  for (let check = 0; check < WAIT.absentChecks; check += 1) {
    await sleep(1_000);
    const found = await act(ctx, 'find');
    absent.push(found.ok && !found.running && !spotifyProcessExists());
  }
  mark('absentChecks', absent);

  beginStep('P', 'Open Spotify again in the background');
  const from = app.trace.length;
  const open = timedAction('open', { command: 'open -g -a Spotify' }, () => {
    execFileSync('/usr/bin/open', ['-g', '-a', 'Spotify']);
    return true;
  });
  const isClock = (event) => (l) => l.trace === 'clock' && l.event === event;
  const found = await app.waitFor(isClock('found'), WAIT.relaunchFound, from);
  if (found !== null) await app.waitFor(isClock('track'), 20_000, found.i);
  const answered = await waitForSpotify(
    (verb) => act(ctx, verb),
    (ms) => sleep(ms),
    WAIT.spotifyAnswers,
  );
  mark('openT1', open.t1);
  mark('answeredAfterOpenMs', answered === null ? null : Date.now() - open.t1);
  mark('volumeAfterRelaunch', answered?.volume ?? null);
  if (answered === null) throw new Abort('Spotify did not answer after it was opened again');
  await sleep(WAIT.settle);
}

// ---- Restoring Spotify ------------------------------------------------------------------------------

/**
 * Puts Spotify back as it was found: running, the same track (going back with previous track
 * only, and only when the original is known), paused at the saved position, the saved volume
 * (last, and corrected when it lands one off). Reads everything back. `send(verb, arg)` sends
 * one controller command.
 */
async function restoreSpotify(send, saved, { trackKnown }) {
  const report = { ok: false, actions: [] };
  const log = (what) => report.actions.push(what);
  let found = await send('find');
  if (!found.ok) {
    report.error = `the controller did not answer (${found.error})`;
    return report;
  }
  if (!found.running && saved.running) {
    execFileSync('/usr/bin/open', ['-g', '-a', 'Spotify']);
    log('opened Spotify again');
  }
  let now = await waitForSpotify(send, pause, WAIT.spotifyAnswers);
  if (now === null) {
    report.error = 'Spotify did not answer';
    return report;
  }

  if (trackKnown) {
    for (let attempt = 1; attempt <= 8 && now.original === false; attempt += 1) {
      const previous = await send('previous');
      log(`previous track (was ${previous.positionBefore?.toFixed(1) ?? '?'} s in)`);
      await pause(1_200);
      now = await send('read');
    }
  }
  if (now.state === 'playing' && saved.state !== 'playing') {
    await send('pause');
    log('pause');
    await pause(500);
  }
  await send('seek', saved.position);
  log(`position ${saved.position.toFixed(2)} s`);
  await pause(700);

  // A Spotify opened again only moments ago may still be settling (in one run it played for
  // under a second, by itself or by a hand, a few seconds after a restore), so it is given time
  // before it gets its sound back.
  found = await send('find');
  if (found.ok && typeof found.upForMs === 'number' && found.upForMs < WAIT.settledAfterLaunch) {
    log(
      `waited ${round((WAIT.settledAfterLaunch - found.upForMs) / 1000, 1)} s for Spotify to settle`,
    );
    await pause(WAIT.settledAfterLaunch - found.upForMs);
  }

  // The volume goes back only to a Spotify that is as quiet as it was found.
  let state = await send('read');
  if (state.state === 'playing' && saved.state !== 'playing') {
    await send('pause');
    log('pause (it was playing again)');
    await pause(500);
    state = await send('read');
  }
  if (state.state === 'playing' && saved.state !== 'playing') {
    report.error = 'Spotify kept playing after pause: the volume was left at 0';
    return report;
  }

  // AppleScript's volume can land one below what was asked: ask again, off by what it missed.
  let request = saved.volume;
  let volume = await send('volume', request);
  for (let tries = 0; volume.ok && volume.volume !== saved.volume && tries < 3; tries += 1) {
    request += saved.volume - volume.volume;
    volume = await send('volume', request);
  }
  log(`volume ${saved.volume}${request === saved.volume ? '' : ` (asked for ${request})`}`);

  // Then it is watched for a few seconds: it should stay as it is.
  const watched = [];
  for (let second = 0; second < WAIT.watchAfterRestore / 1000; second += 1) {
    await pause(1_000);
    watched.push((await send('read')).state ?? null);
  }
  found = await send('find');
  const final = await send('read');
  report.final = {
    running: found.running === true,
    state: final.state ?? null,
    positionOffSeconds: final.ok ? Number((final.position - saved.position).toFixed(3)) : null,
    volume: final.volume ?? null,
    sameTrack: final.original ?? null,
    statesWatched: watched,
  };
  report.ok =
    watched.every((s) => s === saved.state) &&
    final.ok &&
    found.running === saved.running &&
    final.state === saved.state &&
    Math.abs(final.position - saved.position) <= 2 &&
    final.volume === saved.volume &&
    (!trackKnown || final.original === true);
  return report;
}

// ---- Analysis ---------------------------------------------------------------------------------------

const round = (value, digits = 0) =>
  value === null || value === undefined ? null : Number(value.toFixed(digits));

function pollIntervalOf(sample) {
  if (sample.kind === 'track') return sample.state === 'playing' ? POLL_MS.playing : POLL_MS.paused;
  if (sample.kind === 'idle') return POLL_MS.idle;
  if (sample.reason === 'not-running') return POLL_MS.notRunning;
  if (sample.reason === 'not-authorized') return POLL_MS.notAuthorized;
  return POLL_MS.idle;
}

function lastBefore(trace, index, predicate) {
  for (let i = index - 1; i >= 0; i -= 1) if (predicate(trace[i])) return trace[i];
  return null;
}

function stats(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const abs = values.map(Math.abs).sort((a, b) => a - b);
  const at = (list, p) => list[Math.min(list.length - 1, Math.floor(p * list.length))];
  const middle = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
  return {
    n: values.length,
    median: round(median, 1),
    p95Abs: round(at(abs, 0.95), 1),
    maxAbs: round(abs[abs.length - 1], 1),
    min: round(sorted[0], 1),
    max: round(sorted[sorted.length - 1], 1),
  };
}

function describeEvent(line, from) {
  const offset = from === undefined ? null : line.t - from;
  const when = offset === null ? '' : ` at ${offset >= 0 ? '+' : ''}${offset} ms`;
  switch (line.event) {
    case 'track':
      return `track #${line.track ?? 'none'} (previous #${line.previous ?? 'none'})${when}`;
    case 'seek':
      return `seek ${line.from.toFixed(2)}→${line.to.toFixed(2)} s${when}`;
    case 'play':
    case 'pause':
      return `${line.event} at ${line.position.toFixed(2)} s${when}`;
    case 'lost':
      return `lost (${line.reason})${when}`;
    default:
      return `${line.event}${when}`;
  }
}

/**
 * How a change caused by `command` was noticed: when Spotify's notification arrived, when the
 * clock reported `event`, and whether the reading that showed it was one the notification asked
 * for (`pollNow`) or the regular poll. The regular poll would have come one poll interval after
 * the reading before it; how much earlier the reading came is what `pollNow` saved. A reading
 * counts as asked for by the notification when it was taken within READ_AFTER_WAKE_MS of it and
 * before the regular poll was due.
 */
function detection(trace, sent, event) {
  if (sent?.t1 === undefined || event === undefined || event === null) return null;
  const sample = lastBefore(trace, event.i, (l) => l.trace === 'sample');
  const previous =
    sample === null ? null : lastBefore(trace, sample.i, (l) => l.trace === 'sample');
  const notice = trace.find(
    (l) => l.trace === 'notification' && l.t >= sent.t0 - 20 && l.t <= sent.t1 + 3_000,
  );
  const scheduled = previous === null ? null : previous.at + pollIntervalOf(previous);
  const woken =
    notice !== undefined &&
    sample !== null &&
    scheduled !== null &&
    sample.at >= notice.t &&
    sample.at - notice.t <= READ_AFTER_WAKE_MS &&
    sample.at < scheduled;
  return {
    notification:
      notice === undefined
        ? null
        : { state: notice.state, position: notice.position, ms: notice.t - sent.t1 },
    detectedMs: event.t - sent.t1,
    readingMs: round(event.at - sent.t1),
    notificationLeadMs: notice === undefined ? null : event.t - notice.t,
    regularPollMs: scheduled === null ? null : round(scheduled - sent.t1),
    trigger: woken ? 'notification' : 'poll',
    pollNowSavedMs: woken ? round(scheduled - sample.at) : 0,
  };
}

/**
 * Prediction error of the anchor the UI had, for each playing reading in [from, to). `stale`
 * marks a reading whose position is exactly the previous one's: playing, yet not moving.
 */
function anchorErrors(trace, from, to) {
  const errors = [];
  let push = null;
  let previous = null;
  for (const line of trace) {
    if (line.trace === 'push') push = line;
    if (line.trace !== 'sample') continue;
    const before = previous;
    previous = line;
    if (line.t < from || line.t >= to || line.kind !== 'track' || line.state !== 'playing')
      continue;
    if (push?.status !== 'track' || !push.anchor.playing || push.track !== line.track) continue;
    const predicted = push.anchor.position + (line.at - push.anchor.at) / 1000;
    const stale = before?.track === line.track && before.position === line.position;
    errors.push({ i: line.i, at: line.at, ms: (predicted - line.position) * 1000, stale });
  }
  return errors;
}

/**
 * The run of playing readings of `track` just before trace index `index` whose position did not
 * move: where it stuck, for how long, and how many readings.
 */
function stuckBefore(trace, index, track) {
  const run = [];
  for (let i = index - 1; i >= 0; i -= 1) {
    const line = trace[i];
    if (line.trace !== 'sample') continue;
    if (line.kind !== 'track' || line.track !== track || line.state !== 'playing') break;
    if (run.length > 0 && line.position !== run[0].position) {
      run.unshift(line);
      break;
    }
    run.unshift(line);
  }
  // `run[0]` is the last reading that moved, the rest did not.
  if (run.length < 3) return null;
  const stuck = run.slice(1);
  return {
    atSeconds: stuck[0].position,
    readings: stuck.length,
    forMs: round(stuck[stuck.length - 1].at - run[0].at),
  };
}

/**
 * The same over the whole run, leaving out the transitions: the 2 s after any clock event
 * (reported per step) and after any gap of more than a second between readings.
 */
function steadyAnchorErrors(trace) {
  const unsettled = [];
  let previous = null;
  for (const line of trace) {
    if (line.trace === 'clock') unsettled.push(line.at);
    if (line.trace !== 'sample') continue;
    if (previous !== null && line.at - previous.at > 1_000) unsettled.push(line.at);
    previous = line;
  }
  return anchorErrors(trace, 0, Number.POSITIVE_INFINITY).filter(
    (e) => !e.stale && !unsettled.some((from) => e.at >= from && e.at < from + 2_000),
  );
}

/**
 * Anchor errors in the second after a clock event (play, seek or track while playing), rounded,
 * in order. Null when nothing played in that second.
 */
function errorsAfter(trace, event) {
  if (event === undefined || event === null) return null;
  // From the first reading after the one that showed the event, which was still judged
  // against the anchor from before it.
  const errors = anchorErrors(trace, event.t, event.t + 1_100)
    .filter((e) => e.i > event.i && e.at - event.at <= 1_000)
    .map((e) => round(e.ms, 1));
  return errors.length === 0 ? null : errors;
}

function makeView(ctx) {
  const trace = ctx.app?.trace ?? [];
  const within = (step) => trace.filter((l) => l.t >= step.start && l.t < step.end);
  const of = (lines, kind) => lines.filter((l) => l.trace === kind);
  return {
    trace,
    ctx,
    within,
    clocks: (step) => of(within(step), 'clock'),
    samples: (step) => of(within(step), 'sample'),
    pushes: (step) => of(within(step), 'push'),
    sources: (step) => of(within(step), 'source'),
    notifications: (step) => of(within(step), 'notification'),
  };
}

const command = (step, verb) => step.commands.find((c) => c.verb === verb);

function outcome(expected, seen, failures, extra = {}) {
  return { expected, seen, failures, ...extra };
}

/** A step with one command that should cause exactly one clock event of `type`, and nothing else. */
function checkSingle(step, view, verb, type) {
  const sent = command(step, verb);
  const events = view.clocks(step);
  const matching = events.filter((e) => e.event === type);
  const failures = [];
  if (sent?.ok !== true) failures.push(`"${verb}" failed: ${sent?.error ?? 'not sent'}`);
  if (matching.length !== 1) failures.push(`expected one ${type} event, saw ${matching.length}`);
  const others = events.filter((e) => e.event !== type);
  if (others.length > 0)
    failures.push(`other events: ${others.map((e) => describeEvent(e)).join('; ')}`);
  const latencies = detection(view.trace, sent, matching[0]);
  if (latencies !== null) latencies.anchorErrorFirstSecondMs = errorsAfter(view.trace, matching[0]);
  return outcome(
    [`exactly one ${type} event`, 'no other clock event'],
    events.map((e) => describeEvent(e, sent?.t1)).join('; ') || 'no clock event',
    failures,
    { latencies, expectedLines: matching.slice(0, 1) },
  );
}

function checkSeek(step, view, playing) {
  const sent = step.commands.find((c) => c.verb === 'seek' || c.verb === 'seekBy');
  const result = checkSingle(step, view, sent?.verb ?? 'seek', 'seek');
  const event = result.expectedLines[0];
  if (sent?.ok === true && event !== undefined) {
    const advance = playing ? (event.at - sent.t1) / 1000 : 0;
    const fromWanted = sent.from + (playing ? (event.at - sent.t0) / 1000 : 0);
    const toWanted = sent.to + advance;
    if (Math.abs(event.from - fromWanted) > 0.5) {
      result.failures.push(
        `from ${event.from.toFixed(2)} s, expected about ${fromWanted.toFixed(2)}`,
      );
    }
    if (Math.abs(event.to - toWanted) > 0.5) {
      result.failures.push(`to ${event.to.toFixed(2)} s, expected about ${toWanted.toFixed(2)}`);
    }
    result.latencies = {
      ...result.latencies,
      commanded: `${sent.from.toFixed(2)}→${sent.to.toFixed(2)} s`,
    };
  }
  result.expected = [
    'exactly one seek, with from/to within 0.5 s of what was done',
    'no play, pause or track',
  ];
  return result;
}

const CHECKS = {
  0: (step) => {
    const muted = command(step, 'volume');
    return outcome(
      ['Spotify running and paused on a song', 'volume reads 0 after muting'],
      `paused, volume ${muted?.volume ?? '?'} after muting`,
      muted?.volume === 0 ? [] : ['the volume did not read 0'],
    );
  },

  A: (step, view) => {
    const lines = view.within(step);
    const ready = lines.find((l) => l.trace === 'app' && l.event === 'ready');
    const shown = lines.find((l) => l.trace === 'window' && l.shown === true);
    const found = lines.find((l) => l.trace === 'clock' && l.event === 'found');
    const track = lines.find((l) => l.trace === 'clock' && l.event === 'track');
    const push = lines.find((l) => l.trace === 'push' && l.status === 'track');
    const failures = [];
    const since = (line) => (line === undefined || ready === undefined ? null : line.t - ready.t);
    if (ready === undefined) failures.push('no app ready line');
    if (shown === undefined) failures.push('the window never reported shown:true');
    else if (since(shown) > 2_000) failures.push(`window shown only after ${since(shown)} ms`);
    if (found === undefined) failures.push('no clock found event');
    if (track === undefined) failures.push('no clock track event');
    if (push === undefined) failures.push('no push with status track');
    if (track !== undefined && push?.anchor.playing !== false) {
      failures.push('the first anchor does not say paused');
    }
    const others = view
      .clocks(step)
      .filter((e) => e !== found && e !== track)
      .map((e) => describeEvent(e));
    if (others.length > 0) failures.push(`other events: ${others.join('; ')}`);
    const windows = lines.filter((l) => l.trace === 'window');
    return outcome(
      [
        'app ready',
        'window shown:true within 2 s of ready',
        'clock found and clock track',
        'a push with status track',
      ],
      `ready; window ${windows.map((w) => `shown:${w.shown} +${since(w)} ms`).join(', ') || 'none'}; ` +
        `found +${since(found)} ms; track #${track?.track} (${track?.kind}, ${track?.durationSeconds} s) ` +
        `+${since(track)} ms; push +${since(push)} ms`,
      failures,
      {
        latencies: {
          readyToShownMs: since(shown),
          readyToFoundMs: since(found),
          readyToTrackMs: since(track),
          readyToPushMs: since(push),
        },
        expectedLines: [found, track].filter((l) => l !== undefined),
      },
    );
  },

  B0: (step, view) => checkSeek(step, view, false),

  B: (step, view) => {
    const samples = view.samples(step);
    const intervals = samples.slice(1).map((s, i) => s.at - samples[i].at);
    const interval = stats(intervals);
    const events = view.clocks(step);
    const pushes = view.pushes(step);
    const failures = [];
    if (samples.length < 8) failures.push(`only ${samples.length} samples`);
    if (interval !== null && Math.abs(interval.median - POLL_MS.paused) > 60) {
      failures.push(`median interval ${interval.median} ms`);
    }
    if (samples.some((s) => s.kind !== 'track' || s.state !== 'paused')) {
      failures.push('a sample was not a paused track');
    }
    if (events.length > 0)
      failures.push(`events: ${events.map((e) => describeEvent(e)).join('; ')}`);
    if (pushes.length > 0) failures.push(`${pushes.length} pushes`);
    return outcome(
      ['samples about every 500 ms', 'no clock events', 'no pushes'],
      `${samples.length} samples, interval median ${interval?.median} ms (min ${interval?.min}, ` +
        `max ${interval?.max}); ${events.length} events; ${pushes.length} pushes`,
      failures,
      { latencies: { sampleIntervalMs: interval } },
    );
  },

  C: (step, view) => checkSingle(step, view, 'play', 'play'),

  D: (step, view) => {
    const events = view.clocks(step);
    const pushes = view.pushes(step);
    const minutes = (step.end - step.start) / 60_000;
    const play = steps.find((s) => s.id === 'C');
    const playEvent =
      play === undefined ? undefined : view.clocks(play).find((e) => e.event === 'play');
    const from = playEvent?.t ?? step.start;
    const errors = anchorErrors(view.trace, from, step.end);
    const firstSecond = errors.filter(
      (e) => playEvent !== undefined && e.at - playEvent.at <= 1_000,
    );
    const rest = errors.filter((e) => !firstSecond.includes(e));
    const samples = view.samples(step);
    const intervals = samples.slice(1).map((s, i) => s.at - samples[i].at);
    const failures = [];
    if (events.length > 0)
      failures.push(`events: ${events.map((e) => describeEvent(e)).join('; ')}`);
    const accuracy = {
      firstSecondAfterPlay: stats(firstSecond.map((e) => e.ms)),
      afterThat: stats(rest.map((e) => e.ms)),
    };
    return outcome(
      ['no clock events', 'pushes counted', 'anchor accuracy measured'],
      `${events.length} events; ${pushes.length} pushes in ${(minutes * 60).toFixed(0)} s ` +
        `(${(pushes.length / minutes).toFixed(1)}/min); anchor error after the first second: ` +
        `median ${accuracy.afterThat?.median} ms, p95 |${accuracy.afterThat?.p95Abs}| ms, ` +
        `max |${accuracy.afterThat?.maxAbs}| ms (n=${accuracy.afterThat?.n}); first second: ` +
        `${firstSecond.map((e) => round(e.ms, 1)).join(', ')} ms`,
      failures,
      {
        latencies: {
          pushes: pushes.length,
          pushesPerMinute: round(pushes.length / minutes, 1),
          sampleIntervalMs: stats(intervals),
          anchorErrorMs: accuracy,
        },
      },
    );
  },

  E: (step, view) => checkSeek(step, view, true),
  F: (step, view) => checkSeek(step, view, true),
  G: (step, view) => checkSingle(step, view, 'pause', 'pause'),
  H1: (step, view) => checkSeek(step, view, false),

  H2: (step, view) => {
    const sent = command(step, 'seekBy');
    const events = view.clocks(step);
    const pushes = view.pushes(step);
    const before = lastBefore(view.trace, pushes[0]?.i ?? 0, (l) => l.trace === 'push');
    const moved = pushes.find(
      (p) =>
        p.status === 'track' &&
        !p.anchor.playing &&
        before?.status === 'track' &&
        Math.abs(p.anchor.position - before.anchor.position) >= 0.03 &&
        Math.abs(p.anchor.position - before.anchor.position) <= 0.3,
    );
    const failures = [];
    if (events.length > 0)
      failures.push(`events: ${events.map((e) => describeEvent(e)).join('; ')}`);
    if (moved === undefined) failures.push('no push with a paused anchor moved by about 0.1 s');
    const shift =
      moved === undefined ? null : round((moved.anchor.position - before.anchor.position) * 1000);
    return outcome(
      ['no seek event (0.1 s is under the 0.25 s threshold)', 'a push whose paused anchor moved'],
      `${events.length} events; ${pushes.length} pushes; anchor moved ${shift ?? '—'} ms ` +
        `(commanded ${sent === undefined ? '?' : `${sent.from.toFixed(3)}→${sent.to.toFixed(3)} s`})`,
      failures,
      {
        latencies: { pushMs: moved === undefined ? null : moved.t - sent.t1, anchorShiftMs: shift },
      },
    );
  },

  I: (step, view) => checkSingle(step, view, 'play', 'play'),

  J1: (step, view) => checkSeek(step, view, true),

  J2: (step, view) => {
    const original = view.ctx.original.number;
    const events = view.clocks(step);
    const changes = events.filter((e) => e.event === 'track');
    const change = changes[0];
    const failures = [];
    if (changes.length !== 1) failures.push(`expected one track event, saw ${changes.length}`);
    const result = { latencies: {}, expectedLines: changes.slice(0, 1) };
    if (change !== undefined) {
      if (change.track === original || change.previous !== original) {
        failures.push(
          `track #${change.track} after #${change.previous}, expected a new one after #${original}`,
        );
      }
      const near = view.trace.filter(
        (l) =>
          l.trace === 'clock' &&
          ['seek', 'play', 'pause'].includes(l.event) &&
          Math.abs(l.t - change.t) <= 3_000,
      );
      if (near.length > 0)
        failures.push(`within 3 s: ${near.map((e) => describeEvent(e)).join('; ')}`);
      const notices = view.trace.filter(
        (l) => l.trace === 'notification' && Math.abs(l.t - change.t) <= 3_000,
      );
      const dropped = view.trace.filter(
        (l) =>
          l.trace === 'source' && /dropped/.test(l.message) && Math.abs(l.t - change.t) <= 5_000,
      );
      const lastOld = lastBefore(
        view.trace,
        change.i,
        (l) => l.trace === 'sample' && l.track === original,
      );
      const firstNew = view.trace.find(
        (l) => l.i > change.i - 3 && l.trace === 'sample' && l.track === change.track,
      );
      const sample = lastBefore(view.trace, change.i, (l) => l.trace === 'sample');
      const clockAt = lastBefore(view.trace, change.i, (l) => l.trace === 'push')?.anchor ?? null;
      const previous =
        sample === null ? null : lastBefore(view.trace, sample.i, (l) => l.trace === 'sample');
      result.latencies = {
        notificationLeadMs: notices.map((n) => change.t - n.t),
        notificationStates: notices.map((n) => n.state),
        droppedReadings: dropped.map((l) => l.message),
        lastOldPosition: lastOld?.position ?? null,
        durationSeconds: view.ctx.original.durationSeconds,
        firstNewPosition: firstNew?.position ?? null,
        readingGapMs: previous === null ? null : round(sample.at - previous.at),
        // With crossfade on, the old song's position may stop at its reported duration while
        // it still says playing; the clock then runs on from its estimate (song-clock.ts).
        positionStuckAtEnd: stuckBefore(view.trace, sample?.i ?? change.i, original),
        clockPositionAtChange:
          clockAt === null ? null : round(clockAt.position + (change.at - clockAt.at) / 1000, 3),
        anchorErrorFirstSecondMs: errorsAfter(view.trace, change),
      };
    }
    const others = events.filter((e) => e.event !== 'track');
    if (others.length > 0)
      failures.push(`other events: ${others.map((e) => describeEvent(e)).join('; ')}`);
    if (step.marks.noTrackChange) failures.push('the track did not change within 30 s');
    return outcome(
      [
        'exactly one track event, a new track after the original',
        'no seek, play or pause within 3 s of it',
      ],
      events.map((e) => describeEvent(e, step.start)).join('; ') || 'no clock event',
      failures,
      result,
    );
  },

  K: (step, view) => {
    const result = checkSingle(step, view, 'next', 'track');
    const change = result.expectedLines[0];
    const before = steps.find((s) => s.id === 'J2');
    const previousTrack =
      before === undefined ? undefined : view.clocks(before).find((e) => e.event === 'track');
    if (change !== undefined && previousTrack !== undefined) {
      if (change.previous !== previousTrack.track || change.track === previousTrack.track) {
        result.failures.push(`track #${change.track} after #${change.previous}`);
      }
    }
    return result;
  },

  L: (step, view) => {
    const original = view.ctx.original.number;
    const events = view.clocks(step);
    const previousCommands = step.commands.filter((c) => c.verb === 'previous');
    const failures = [];
    const expectedLines = [];
    const latencies = [];
    for (const [index, sent] of previousCommands.entries()) {
      const next = previousCommands[index + 1];
      const caused = events.filter((e) => e.t >= sent.t0 && (next === undefined || e.t < next.t0));
      const restarted = sent.positionBefore > PREVIOUS_GOES_BACK_S;
      for (const event of caused) {
        const fine =
          event.event === 'track' || (restarted && event.event === 'seek' && event.to < 1.5);
        if (fine) expectedLines.push(event);
        else failures.push(`unexpected ${describeEvent(event)}`);
      }
      if (caused.length !== 1)
        failures.push(`previous #${index + 1} caused ${caused.length} events`);
      latencies.push({
        positionBefore: round(sent.positionBefore, 2),
        ...detection(view.trace, sent, caused[0]),
        anchorErrorFirstSecondMs: errorsAfter(view.trace, caused[0]),
      });
    }
    const lastTrack = events.filter((e) => e.event === 'track').at(-1);
    if (lastTrack?.track !== original)
      failures.push(`ended on #${lastTrack?.track}, not #${original}`);
    if (step.marks.backOnOriginal !== true)
      failures.push('the controller says this is not the original track');
    return outcome(
      ['track events only', `ending on the original song (#${original})`],
      `${previousCommands.length} × previous: ${events.map((e) => describeEvent(e, step.start)).join('; ')}; ` +
        `controller says original: ${step.marks.backOnOriginal}`,
      failures,
      { latencies: { perPrevious: latencies }, expectedLines },
    );
  },

  M: (step, view) => {
    const { killAt, helpers } = step.marks;
    const failures = [];
    if (helpers.length !== 1) failures.push(`found ${helpers.length} helpers to kill, expected 1`);
    const lines = view.within(step);
    const exited = lines.find((l) => l.trace === 'source' && /helper exited/.test(l.message));
    const events = view.clocks(step);
    const unavailable = view.pushes(step).filter((p) => p.status === 'unavailable');
    const firstAfter = lines.find(
      (l) => l.trace === 'sample' && killAt !== undefined && l.t > killAt && l.kind === 'track',
    );
    const resumed = lines.filter(
      (l) =>
        l.trace === 'sample' &&
        firstAfter !== undefined &&
        l.t >= firstAfter.t &&
        l.t < firstAfter.t + 3_000,
    );
    if (exited === undefined) failures.push('no source line saying the helper exited');
    if (events.length > 0)
      failures.push(`events: ${events.map((e) => describeEvent(e)).join('; ')}`);
    if (unavailable.length > 0)
      failures.push(`pushes with status unavailable: ${unavailable.length}`);
    if (firstAfter === undefined) failures.push('no sample after the kill');
    else if (resumed.length < 8)
      failures.push(`only ${resumed.length} samples in the 3 s after resuming`);
    return outcome(
      [
        'a source line: the helper exited',
        'no lost event, no unavailable push (3 s grace)',
        'samples resume',
        'no events while it plays on afterwards',
      ],
      `source: ${
        view
          .sources(step)
          .map((l) => l.message)
          .join(' | ') || 'none'
      }; first sample after ` +
        `${firstAfter === undefined ? '—' : firstAfter.t - killAt} ms; ${events.length} events`,
      failures,
      {
        latencies: { killToFirstSampleMs: firstAfter === undefined ? null : firstAfter.t - killAt },
      },
    );
  },

  N: (step, view) => {
    const { stopAt, contAt, spotifyBefore, spotifyAfter } = step.marks;
    const lines = view.within(step);
    const events = view.clocks(step);
    // Spotify asked directly says it paused, and this check sent no pause: it paused by itself,
    // and the app's pause event for it is right.
    const pausedByItself = spotifyBefore === 'playing' && spotifyAfter === 'paused';
    const itsPause = pausedByItself ? events.find((e) => e.event === 'pause') : undefined;
    const bad = events.filter(
      (e) => e !== itsPause && ['seek', 'pause', 'play', 'lost', 'track'].includes(e.event),
    );
    const pushes = view.pushes(step);
    const unavailable = pushes.filter((p) => p.status === 'unavailable');
    // Up to the first wake signal (t0): the thaw sends one to each process, and the app is
    // already writing what the page had waiting for it before the last has gone out (contAt).
    const thaw = (step.commands ?? []).find((c) => c.verb === 'thaw');
    const during = lines.filter((l) => l.t > stopAt + 50 && l.t < (thaw?.t0 ?? contAt));
    const firstGood = lines.find(
      (l) =>
        l.trace === 'sample' &&
        l.t >= contAt &&
        l.kind === 'track' &&
        (l.state === 'playing' || pausedByItself),
    );
    const after = lines.filter((l) => l.trace === 'sample' && l.t >= contAt);
    const failures = [];
    if (bad.length > 0) failures.push(`events: ${bad.map((e) => describeEvent(e)).join('; ')}`);
    if (unavailable.length > 0) {
      failures.push(
        `pushes with status unavailable: ${unavailable.map((p) => p.reason).join(', ')}`,
      );
    }
    if (firstGood === undefined) failures.push('no playing sample after the thaw');
    if (during.length > 0) failures.push(`${during.length} lines written while frozen`);
    const firstAfterThaw = after[0];
    return outcome(
      ['no seek, pause, play, track or lost', 'no unavailable push', 'samples resume'],
      `source: ${
        view
          .sources(step)
          .map((l) => `${l.message} (+${l.t - contAt} ms after thaw)`)
          .join(' | ') || 'none'
      }; ` +
        `events: ${events.map((e) => describeEvent(e, contAt)).join('; ') || 'none'}; ` +
        `${pushes.length} pushes; first sample after the thaw: ${firstAfterThaw === undefined ? '—' : `${firstAfterThaw.kind} +${firstAfterThaw.t - contAt} ms`}`,
      failures,
      {
        latencies: {
          thawToFirstGoodSampleMs: firstGood === undefined ? null : firstGood.t - contAt,
          firstSampleAfterThawPosition: firstGood?.position ?? null,
          spotifyBeforeFreeze: spotifyBefore ?? null,
          spotifyAfterThaw: spotifyAfter ?? null,
        },
        expectedLines: itsPause === undefined ? [] : [itsPause],
        inconclusive: pausedByItself
          ? 'Spotify paused by itself during the step (it read playing before the freeze and ' +
            'paused after the thaw, and this check sent no pause). The app reported that pause, ' +
            'which is right, but whether the clock simply re-anchors after a freeze could not be ' +
            'judged.'
          : null,
      },
    );
  },

  O: (step, view) => {
    const failures = [];
    const pauseCommand = command(step, 'pause');
    const quit = command(step, 'quit');
    const events = view.clocks(step);
    const pauses = events.filter((e) => e.event === 'pause');
    const lost = events.find((e) => e.event === 'lost');
    const others = events.filter((e) => e.event !== 'pause' && e !== lost);
    const lines = view.within(step);
    const pushUnavailable = lines.find(
      (l) => l.trace === 'push' && l.status === 'unavailable' && l.reason === 'not-running',
    );
    const notRunning = lines.filter(
      (l) => l.trace === 'sample' && l.kind === 'unavailable' && l.reason === 'not-running',
    );
    const intervals = notRunning.slice(1).map((s, i) => s.at - notRunning[i].at);
    const sourceFailed = lines.filter((l) => l.reason === 'source-failed');
    const absent = step.marks.absentChecks ?? [];
    // A Spotify already paused does not pause again.
    const pausesWanted = step.marks.spotifyBefore === 'paused' ? 0 : 1;
    if (pauses.length !== pausesWanted) {
      failures.push(`expected ${pausesWanted} pause events, saw ${pauses.length}`);
    }
    if (lost?.reason !== 'not-running') failures.push(`lost: ${lost?.reason ?? 'none'}`);
    if (pushUnavailable === undefined) failures.push('no push with status unavailable/not-running');
    if (others.length > 0)
      failures.push(`other events: ${others.map((e) => describeEvent(e)).join('; ')}`);
    if (absent.length !== WAIT.absentChecks || absent.some((a) => !a)) {
      failures.push(`Spotify seen running during the checks: ${absent.join(',')}`);
    }
    const interval = stats(intervals);
    if (interval === null || Math.abs(interval.median - POLL_MS.notRunning) > 150) {
      failures.push(`not-running samples every ${interval?.median ?? '—'} ms`);
    }
    if (sourceFailed.length > 0) failures.push('source-failed appeared');
    return outcome(
      [
        'one pause (none if Spotify was already paused)',
        'after quit: lost (not-running) and an unavailable push',
        'Spotify stays gone for 12 s (never launched)',
        'not-running samples about every 2 s',
        'no source-failed',
      ],
      `${events.map((e) => describeEvent(e, quit?.t1)).join('; ')}; Spotify gone ` +
        `${step.marks.goneAt === null ? 'never' : `${step.marks.goneAt - step.marks.quitT1} ms`} after quit; ` +
        `absent in ${absent.filter(Boolean).length}/${absent.length} checks; ${notRunning.length} not-running ` +
        `samples, median interval ${interval?.median} ms; source: ` +
        `${
          view
            .sources(step)
            .map((l) => l.message)
            .join(' | ') || 'none'
        }`,
      failures,
      {
        latencies: {
          pause: detection(view.trace, pauseCommand, pauses[0]),
          quitToLostMs: lost === undefined || quit === undefined ? null : lost.t - quit.t1,
          quitToUnavailablePushMs:
            pushUnavailable === undefined || quit === undefined
              ? null
              : pushUnavailable.t - quit.t1,
          quitNotification: detection(view.trace, quit, lost)?.notification ?? null,
          notRunningIntervalMs: interval,
        },
        expectedLines: [pauses[0], lost].filter((l) => l !== undefined),
      },
    );
  },

  P: (step, view) => {
    const original = view.ctx.original.number;
    const open = command(step, 'open');
    const events = view.clocks(step);
    const found = events.find((e) => e.event === 'found');
    const track = events.find((e) => e.event === 'track' && (found === undefined || e.i > found.i));
    const pushes = view.pushes(step);
    const trackPush = pushes.find((p) => p.status === 'track');
    const odd = pushes.filter(
      (p) => p.status === 'idle' || (p.status === 'unavailable' && p.reason !== 'not-running'),
    );
    const others = events.filter((e) => e !== found && e !== track);
    const failures = [];
    if (found === undefined) failures.push('no found event');
    if (track === undefined) failures.push('no track event after found');
    if (trackPush === undefined) failures.push('no push with status track');
    if (odd.length > 0) {
      failures.push(
        `the UI passed through ${odd.map((p) => `${p.status}/${p.reason}`).join(', ')}`,
      );
    }
    if (others.length > 0)
      failures.push(`other events: ${others.map((e) => describeEvent(e)).join('; ')}`);
    const since = (line) => (line === undefined || open === undefined ? null : line.t - open.t1);
    return outcome(
      [
        'found, then track',
        'a push with status track',
        'nothing odd (idle, source-failed) on the way',
      ],
      `${events.map((e) => describeEvent(e, open?.t1)).join('; ')}; track is the original: ` +
        `${track?.track === original}; pushes: ${pushes.map((p) => `${p.status}${p.reason ? `/${p.reason}` : ''} +${since(p)} ms`).join(', ')}; ` +
        `source: ${
          view
            .sources(step)
            .map((l) => `${l.message} (+${since(l)} ms)`)
            .join(' | ') || 'none'
        }; ` +
        `volume after relaunch ${step.marks.volumeAfterRelaunch}`,
      failures,
      {
        latencies: {
          openToFoundMs: since(found),
          openToTrackMs: since(track),
          openToTrackPushMs: since(trackPush),
          openToControllerAnswerMs: step.marks.answeredAfterOpenMs,
          sameTrackAsOriginal: track?.track === original,
        },
        expectedLines: [found, track].filter((l) => l !== undefined),
      },
    );
  },

  Q: (step, view) => {
    const restore = view.ctx.restore;
    const events = view.clocks(step);
    const failures =
      restore?.ok === true
        ? []
        : [`not restored: ${JSON.stringify(restore?.final ?? restore?.error)}`];
    return outcome(
      ['same song, position within 2 s, paused, same volume, Spotify running'],
      `${restore?.actions.join('; ')}; read back: ${JSON.stringify(restore?.final ?? null)}; events: ` +
        `${events.map((e) => describeEvent(e, step.start)).join('; ') || 'none'}`,
      failures,
      { expectedLines: events },
    );
  },
};

function analyse(ctx) {
  const view = makeView(ctx);
  const results = [];
  const expected = new Set();
  for (const step of steps) {
    const check = CHECKS[step.id];
    const found = check === undefined ? outcome([], '', []) : check(step, view);
    for (const line of found.expectedLines ?? []) expected.add(line);
    results.push({
      id: step.id,
      title: step.title,
      pass: found.failures.length === 0,
      inconclusive: found.inconclusive ?? null,
      expected: found.expected,
      seen: found.seen,
      failures: found.failures,
      latencies: found.latencies ?? null,
      clockEvents: view.clocks(step).map((e) => describeEvent(e, step.start)),
      marks: step.marks,
    });
  }
  const stepOf = (line) => steps.find((s) => line.t >= s.start && line.t < s.end)?.id ?? null;
  const trace = view.trace;
  const playing = trace.filter(
    (l) => l.trace === 'sample' && l.kind === 'track' && l.state === 'playing',
  );
  return {
    steps: results,
    unexpectedClockEvents: trace
      .filter((l) => l.trace === 'clock' && !expected.has(l))
      .map((l) => ({ step: stepOf(l), event: describeEvent(l), line: l })),
    sourceLines: trace
      .filter((l) => l.trace === 'source')
      .map((l) => ({ step: stepOf(l), t: l.t, message: l.message })),
    notifications: trace
      .filter((l) => l.trace === 'notification')
      .map((l) => ({
        step: stepOf(l),
        t: l.t,
        state: l.state,
        position: l.position,
        track: l.track,
      })),
    window: trace
      .filter((l) => l.trace === 'window')
      .map((l) => ({ step: stepOf(l), t: l.t, shown: l.shown })),
    steadyAnchorErrorWholeRunMs: stats(steadyAnchorErrors(trace).map((e) => e.ms)),
    playingSamples: playing.length,
  };
}

// ---- Report ---------------------------------------------------------------------------------------

function printSummary(result) {
  const verdict = {
    pass: 'every expectation held',
    fail: 'at least one expectation failed',
    inconclusive:
      result.abortReason === null
        ? 'a step could not be judged (see n/a below)'
        : `could not be carried out: ${result.abortReason}`,
  }[result.outcome];
  console.log(`\nvibes live check: ${verdict}`);
  console.log(`Output: ${result.outDir}\n`);
  for (const step of result.analysis.steps) {
    const verdict = !step.pass ? 'FAIL' : step.inconclusive === null ? 'pass' : 'n/a ';
    console.log(`${step.id.padEnd(3)} ${verdict}  ${step.title}`);
    console.log(`      expected: ${step.expected.join('; ')}`);
    console.log(`      seen: ${step.seen}`);
    if (step.latencies !== null) console.log(`      latencies: ${JSON.stringify(step.latencies)}`);
    for (const failure of step.failures) console.log(`      ! ${failure}`);
    if (step.inconclusive !== null) console.log(`      ? ${step.inconclusive}`);
    const lockStep = result.analysis.lock?.steps.find((s) => s.id === step.id);
    for (const line of lockStep === undefined ? [] : lockStepLines(lockStep)) {
      console.log(`      ${line}`);
    }
  }
  const { analysis } = result;
  console.log(
    `\nUnexpected clock events: ${analysis.unexpectedClockEvents.length === 0 ? 'none' : ''}`,
  );
  for (const event of analysis.unexpectedClockEvents)
    console.log(`  [${event.step}] ${event.event}`);
  console.log(`Source lines: ${analysis.sourceLines.length === 0 ? 'none' : ''}`);
  for (const line of analysis.sourceLines) console.log(`  [${line.step}] ${line.message}`);
  console.log(
    `Notifications: ${analysis.notifications.map((n) => `[${n.step}] ${n.state}`).join(', ') || 'none'}`,
  );
  console.log(
    `Anchor error in steady play over the whole run: ${JSON.stringify(analysis.steadyAnchorErrorWholeRunMs)}`,
  );
  console.log(`Spotify restored: ${JSON.stringify(result.restore)}`);
  console.log(`App stopped: ${JSON.stringify(result.leftovers)}`);
  if (analysis.lock !== undefined) {
    console.log('');
    for (const line of lockSummaryLines(analysis.lock)) console.log(line);
  }
}

// ---- Main -----------------------------------------------------------------------------------------

async function restoreOnly(options) {
  if (options.out === null) {
    console.error('usage: live-check.mjs --restore --out <dir of the run to restore after>');
    process.exit(64);
  }
  const file = join(options.out, 'restore.json');
  if (!existsSync(file)) {
    console.error(`No ${file}: nothing to restore.`);
    process.exit(1);
  }
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const group = saved.app?.processGroup;
  // Process group ids are reused: only a group that still looks like the app is stopped.
  const looksLikeTheApp = processTable().some(
    (row) =>
      row.pgid === group &&
      ((row.pid === saved.app?.electronPid && row.command === 'Electron') ||
        (row.pid === group && ['npm', 'node'].includes(row.command))),
  );
  if (typeof group === 'number' && looksLikeTheApp) {
    // A run that died during the freeze leaves the app stopped, and SIGTERM waits for SIGCONT.
    signal(-group, 'SIGCONT');
    signal(-group, 'SIGTERM');
    await pause(3_000);
    signal(-group, 'SIGKILL');
    console.log('Stopped the app left running by that run.');
  }
  const controller = startController();
  if (!(await controller.ready())) {
    console.error('The controller did not start.');
    process.exit(1);
  }
  const report = await restoreSpotify((verb, arg) => controller.send(verb, arg), saved, {
    trackKnown: false,
  });
  controller.stop();
  console.log(JSON.stringify(report, null, 1));
  console.log('The track could not be checked: its id is never written down. Check it by ear.');
  process.exit(report.ok ? 0 : 2);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.restore) return restoreOnly(options);
  if (options.analyse) return analyseOnly(options);

  const outDir = options.out ?? mkdtempSync(join(tmpdir(), 'vibes-live-'));
  if (isInside(root, outDir)) {
    console.error('The output directory must be outside the repository.');
    process.exit(64);
  }
  mkdirSync(outDir, { recursive: true });
  commandsFile = join(outDir, 'commands.jsonl');
  writeFileSync(commandsFile, '');
  console.log(`Output: ${outDir}`);
  console.log(
    `If this run dies, restore Spotify with: npm run live -- --restore --out "${outDir}"`,
  );
  if (options.lock) {
    console.log(
      '--lock: every track gets one known public video (VIBES_RESOLVER=fixed), and nothing ' +
        'about the tracks is asked of anyone.\n' +
        '  With one video for all tracks, a track change is a seek within it, not a load.\n' +
        "  The app's window stays on top. Keep it in view for the whole run: not minimized, on " +
        'this Space, no app in full screen.\n' +
        '  The video plays only while the window can be seen; play it could not be seen is not ' +
        'judged (n/a).',
    );
  }

  const ctx = {
    lock: options.lock,
    outDir,
    restoreFile: join(outDir, 'restore.json'),
    controller: startController(),
    app: null,
    electronPid: null,
    frozen: [],
    saved: null,
    touched: false,
    original: { number: null, durationSeconds: null, kind: null },
    plan: null,
    restore: null,
    leftovers: null,
    abortReason: null,
  };
  try {
    if (!(await ctx.controller.ready())) throw new Abort('The controller did not start');
    await prepare(ctx);
    await startTheApp(ctx);
    if (options.plays !== null) {
      await playManyTimes(ctx, options.plays);
    } else {
      await playAndSeek(ctx);
      await changeTracks(ctx);
      await helperTrouble(ctx);
      await quitAndRelaunch(ctx);
    }
    beginStep('Q', 'Restore Spotify');
    ctx.restore = await restoreSpotify((verb, arg) => act(ctx, verb, arg), ctx.saved, {
      trackKnown: true,
    });
    await pause(2_000);
  } catch (error) {
    if (interrupt.signal.aborted) ctx.abortReason = 'interrupted';
    else if (error instanceof Abort) ctx.abortReason = error.message;
    else ctx.abortReason = `the script failed: ${error.stack ?? error}`;
    console.error(`Stopping: ${ctx.abortReason}`);
  } finally {
    for (const pid of ctx.frozen) signal(pid, 'SIGCONT');
    ctx.frozen = [];
    if (ctx.touched && ctx.restore === null) {
      beginStep('Q', 'Restore Spotify (after the run stopped early)');
      ctx.restore = await restoreSpotify(
        (verb, arg) =>
          ctx.controller.send(verb, arg).then((a) => record({ ...a, arg: arg ?? null })),
        ctx.saved,
        { trackKnown: true },
      );
    }
    if (currentStep !== null) currentStep.end = Date.now();
    ctx.leftovers = await stopApp(ctx);
    ctx.controller.stop();
    if (ctx.saved !== null)
      writeJson(ctx.restoreFile, { ...ctx.saved, restored: ctx.restore?.ok ?? false });
  }

  const run = {
    outDir,
    original: ctx.original,
    plan: ctx.plan,
    restore: ctx.restore,
    leftovers: ctx.leftovers,
    abortReason: ctx.abortReason,
    // Only a --lock run says so, so that run.json stays as it was for the others.
    ...(ctx.lock ? { lock: true } : {}),
    ...(options.plays === null ? {} : { plays: options.plays }),
    steps,
  };
  writeJson(join(outDir, 'run.json'), run);
  process.exit(report(run, ctx.app?.trace ?? []));
}

/**
 * Analyses a run, writes result.json, prints the summary, and returns the exit code. The sync
 * lock is judged too for a --lock run (`run.lock`), or when `judgeLock` asks for it.
 */
function report(run, trace, judgeLock = false) {
  if (run.plays !== undefined) return reportPlays(run, trace);
  const analysis = analyse({ app: { trace }, original: run.original, restore: run.restore });
  const lock = run.lock === true || judgeLock ? analyseLock({ steps, trace }) : null;
  if (lock !== null) analysis.lock = lock;
  const failed =
    analysis.steps.some((s) => !s.pass) || run.restore?.ok === false || lock?.outcome === 'fail';
  // A step that could not be judged (Spotify changed by itself, or the window could not be seen
  // while the lock was judged) leaves the run unfinished.
  const unjudged =
    analysis.steps.some((s) => s.inconclusive !== null) || lock?.outcome === 'inconclusive';
  const result = {
    when: new Date().toISOString(),
    outDir: run.outDir,
    outcome:
      run.abortReason !== null || (unjudged && !failed) ? 'inconclusive' : failed ? 'fail' : 'pass',
    abortReason: run.abortReason,
    original: run.original,
    plan: run.plan,
    restore: run.restore,
    leftovers: run.leftovers,
    analysis,
  };
  writeJson(join(run.outDir, 'result.json'), result);
  printSummary(result);
  return EXIT_CODE[result.outcome];
}

/** The same for a `--plays` run, which measures and judges nothing. */
function reportPlays(run, trace) {
  const plays = analysePlays({ steps, trace });
  const outcome =
    run.abortReason !== null || plays.measured === 0
      ? 'inconclusive'
      : run.restore?.ok === true
        ? 'pass'
        : 'fail';
  writeJson(join(run.outDir, 'result.json'), {
    when: new Date().toISOString(),
    outcome,
    abortReason: run.abortReason,
    restore: run.restore,
    leftovers: run.leftovers,
    plays,
  });
  console.log(`\n${playsLines(plays).join('\n')}`);
  if (run.abortReason !== null) console.log(`Stopped early: ${run.abortReason}`);
  console.log(`Spotify put back as it was: ${run.restore?.ok === true ? 'yes' : 'NO'}`);
  return EXIT_CODE[outcome];
}

/**
 * `--analyse --out <dir>`: analyses a finished run again from its files. Spotify is not touched.
 * A --lock run is judged as one; `--lock` judges the lock of any run.
 */
function analyseOnly(options) {
  if (options.out === null) {
    console.error('usage: live-check.mjs --analyse [--lock] --out <dir of a finished run>');
    process.exit(64);
  }
  const run = JSON.parse(readFileSync(join(options.out, 'run.json'), 'utf8'));
  const trace = [];
  for (const line of readFileSync(join(options.out, 'trace.log'), 'utf8').split('\n')) {
    if (!line.startsWith('{"trace":')) continue;
    try {
      trace.push({ ...JSON.parse(line), i: trace.length });
    } catch {
      // A line cut short when the app stopped: not part of the trace.
    }
  }
  steps.push(...run.steps);
  process.exit(report({ ...run, outDir: options.out }, trace, options.lock));
}

await main();

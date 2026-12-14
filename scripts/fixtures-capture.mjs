#!/usr/bin/env node
// Records songs for the resolver's test fixtures while the owner plays them in Spotify, into
// src/main/resolver/fixtures/tracks.json (the format is described in fixtures.ts there).
//
//   npm run fixtures:capture                    play the songs, then press Return
//   npm run fixtures:capture -- --dry-run       the same, but write nothing
//   npm run fixtures:capture -- --out <file>    merge into <file> instead
//   npm run fixtures:capture -- --helper <file> run <file> with Node in place of the Spotify
//                                               helper; for tests, with the stand-in
//                                               scripts/fixtures-capture.fake-helper.mjs
//
// What it does. It runs the app's own now-playing helper
// (src/main/now-playing/macos/spotify-helper.jxa.js, paced by the app's HELPER_CONFIG) and reads
// its lines. The helper only reads: it never sends Spotify a command and never launches it, and
// this script sends Spotify nothing at all. Each song seen playing is printed and remembered
// (src/main/resolver/fixtures/capture.ts says which count). On Return, Ctrl-D or Ctrl-C it
// stops the helper, merges the songs into the file and prints how many were new: entries
// already there are kept as they are, matched by `uri`; new ones get empty `kinds`,
// `expect: null` and `note: null`. The file is checked before anything is played, so a broken
// file is found before any time is spent, and read again at the end, so edits made to it in the
// meantime are kept. It is written formatted as Prettier would leave it.
//
// How it shares code with the tests: the logic is TypeScript in src/main/resolver/fixtures/
// (capture.ts, fixtures.ts, which use the app's helper-protocol.ts), covered by vitest, and this
// script imports those files as they are, with Node's own type stripping. The resolve hook below
// lets their extensionless relative imports find `.ts` files, and marks them as ES modules.
//
// Needs the "control Spotify" permission for the terminal app it runs in; macOS asks the first
// time. Exit code 0 when done; 1 when something went wrong (the file could not be read or
// written, the helper stopped by itself); 2 for a command line it does not understand.

import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

registerHooks({
  resolve(specifier, context, nextResolve) {
    let resolved;
    try {
      resolved = nextResolve(specifier, context);
    } catch (error) {
      const fromTypeScript = context.parentURL?.endsWith('.ts') ?? false;
      if (!fromTypeScript || !specifier.startsWith('.') || specifier.endsWith('.ts')) throw error;
      resolved = nextResolve(`${specifier}.ts`, context);
    }
    return resolved.url.endsWith('.ts') ? { ...resolved, format: 'module-typescript' } : resolved;
  },
});

const { HELPER_CONFIG, lineSplitter } =
  await import('../src/main/now-playing/macos/helper-protocol.ts');
const { automationAppName, createCapture } =
  await import('../src/main/resolver/fixtures/capture.ts');
const { FIXTURE_KINDS, checkFixtureFile, describeProblem, mergeFixtureFile } =
  await import('../src/main/resolver/fixtures/fixtures.ts');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = join(root, 'src', 'main', 'resolver', 'fixtures', 'tracks.json');
const HELPER_SCRIPT = join(root, 'src', 'main', 'now-playing', 'macos', 'spotify-helper.jxa.js');
/** By absolute path, so nothing on PATH can stand in for it (as in macos-source.ts). */
const OSASCRIPT = '/usr/bin/osascript';
/** How long the helper gets to exit after its stdin closes, before it is sent SIGTERM. */
const HELPER_EXIT_MS = 1_500;

const USAGE = `Usage: node scripts/fixtures-capture.mjs [--dry-run] [--out <file>] [--helper <file>]

  --dry-run        capture and print, but write nothing
  --out <file>     the fixture file to merge into (default: ${relative(process.cwd(), DEFAULT_OUT)})
  --helper <file>  run <file> with Node in place of the Spotify helper (for tests)`;

// ---- Command line -------------------------------------------------------------------------------

let options;
try {
  options = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      out: { type: 'string' },
      helper: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  }).values;
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
  process.exit(2);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

/** A path from the command line. `npm run` starts scripts in the repo; INIT_CWD is where it ran. */
const fromCommandLine = (path) => resolve(process.env.INIT_CWD ?? process.cwd(), path);

const dryRun = options['dry-run'];
const out = options.out === undefined ? DEFAULT_OUT : fromCommandLine(options.out);
/** The file as messages name it: relative to the current directory when it is inside it. */
const outName = (() => {
  const inside = relative(process.cwd(), out);
  return inside === '' || inside.startsWith('..') || isAbsolute(inside) ? out : inside;
})();
const fake = options.helper === undefined ? null : fromCommandLine(options.helper);

if (fake === null && process.platform !== 'darwin') {
  console.error('This reads the Spotify desktop app on macOS, so it runs on macOS only.');
  process.exit(1);
}

// ---- The fixture file ---------------------------------------------------------------------------

/** The file's text, or null when there is no file yet. Other errors are thrown. */
function readFixtureText() {
  try {
    return readFileSync(out, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

function reportInvalid(problems) {
  console.error(`${outName} is not a valid fixture file:`);
  for (const problem of problems) console.error(`  ${describeProblem(problem)}`);
}

/** Writes the whole file or nothing: a new file next to it, then renamed over it. */
function writeAtomically(text) {
  mkdirSync(dirname(out), { recursive: true });
  const temporary = join(dirname(out), `.${basename(out)}.${process.pid}.tmp`);
  try {
    writeFileSync(temporary, text);
    renameSync(temporary, out);
  } finally {
    rmSync(temporary, { force: true });
  }
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** Merges what was captured into the file and says what happened. Returns an exit code. */
function save(tracks) {
  if (tracks.length === 0) {
    console.log(`No songs were recorded, so ${outName} was left as it was.`);
    return 0;
  }
  let merge;
  try {
    merge = mergeFixtureFile(readFixtureText(), tracks);
  } catch (error) {
    console.error(error instanceof Error ? `${outName}: ${error.message}` : String(error));
    console.error('Nothing was written. Fix the file and run this again.');
    return 1;
  }
  const { added, existing, total } = merge;
  console.log(
    `Recorded ${plural(tracks.length, 'song')}: ${added.length} new, ${existing.length} already in ${outName}.`,
  );
  if (dryRun) {
    console.log(
      `Dry run: nothing written. ${outName} would have ${plural(total, 'entry', 'entries')}.`,
    );
  } else if (added.length === 0) {
    console.log(`Nothing new, so ${outName} was left as it was.`);
  } else {
    try {
      writeAtomically(merge.text);
    } catch (error) {
      console.error(
        `Could not write ${outName}: ${error instanceof Error ? error.message : error}`,
      );
      return 1;
    }
    console.log(
      `Wrote ${outName}: ${plural(added.length, 'entry', 'entries')} added, ${total} in all.`,
    );
  }
  if (added.length > 0) {
    console.log(`New: ${added.map((entry) => entry.id).join(', ')}`);
    console.log(
      'Next: give each new entry its "kinds", and its "expect" once the right video is known (see src/main/resolver/fixtures/fixtures.ts).',
    );
    console.log(`Kinds: ${FIXTURE_KINDS.join(', ')}.`);
  }
  return 0;
}

let known;
let fileExists;
try {
  const text = readFixtureText();
  fileExists = text !== null;
  const checked = text === null ? { ok: true, entries: [] } : checkFixtureFile(text);
  if (!checked.ok) {
    reportInvalid(checked.problems);
    console.error('Fix it and run this again: nothing has been recorded yet.');
    process.exit(1);
  }
  known = new Map(checked.entries.map((entry) => [entry.track.uri, entry.id]));
} catch (error) {
  console.error(`Could not read ${outName}: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}

// ---- Telling the owner what to do ---------------------------------------------------------------

const app = automationAppName(process.env);
const there = fileExists ? `${plural(known.size, 'entry', 'entries')} in it now` : 'a new file';
console.log(
  [
    `Recording songs for the resolver's fixtures into ${outName} (${there}).${dryRun ? ' Dry run: nothing will be written.' : ''}`,
    ...(fake === null
      ? []
      : [`Reading a stand-in helper, not Spotify: ${relative(process.cwd(), fake)}`]),
    '',
    'In Spotify, play the songs you want, one after another. Let each one play until its line',
    'appears here (a second or so), then go on to the next. A song counts when it plays, not',
    'when it is only paused; ads and podcasts are skipped; a song played twice is recorded once.',
    'Press Return when you are done (Ctrl-C works too).',
    '',
    `If macOS asks whether ${app} may control Spotify, allow it: this only reads what is playing.`,
    '',
  ].join('\n'),
);

// ---- The helper ---------------------------------------------------------------------------------

const capture = createCapture({ known, app });
const config = JSON.stringify(HELPER_CONFIG);
const [command, args] =
  fake === null
    ? [OSASCRIPT, ['-l', 'JavaScript', HELPER_SCRIPT, config]]
    : [process.execPath, [fake, config]];

// In its own process group, so that a Ctrl-C meant for this script does not kill it first: it is
// stopped by closing its stdin, which it watches (it also exits if this process goes away).
const helper = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
helper.stdin.on('error', () => undefined);
helper.stdout.setEncoding('utf8');
helper.stderr.setEncoding('utf8');

let finishing = false;
let stderrTail = '';
const split = lineSplitter();
helper.stdout.on('data', (chunk) => {
  // What the helper says after the owner has finished is not his to see or record.
  if (finishing) return;
  for (const line of split(chunk)) {
    for (const message of capture.take(line)) console.log(message);
  }
});
helper.stderr.on('data', (chunk) => {
  stderrTail = (stderrTail + chunk).slice(-2_000);
});

let exitDescription = null;
const helperGone = new Promise((done) => {
  const gone = (description) => {
    if (exitDescription !== null) return;
    exitDescription = description;
    done();
  };
  helper.once('error', (error) => {
    gone(`could not run ${command}: ${error.message}`);
  });
  helper.once('close', (code, signal) => {
    gone(code === null ? `signal ${signal ?? 'unknown'}` : `exit code ${code}`);
  });
});

async function stopHelper() {
  helper.stdin.end();
  const timer = setTimeout(() => {
    if (exitDescription === null) helper.kill('SIGTERM');
  }, HELPER_EXIT_MS);
  // Not referenced: once the helper has gone, this wait must not keep the script alive.
  await Promise.race([helperGone, delay(HELPER_EXIT_MS * 2, undefined, { ref: false })]);
  clearTimeout(timer);
  helper.unref();
  helper.stdout.destroy();
  helper.stderr.destroy();
}

// ---- Finishing ----------------------------------------------------------------------------------

async function finish(how) {
  if (finishing) return;
  finishing = true;
  process.stdin.destroy();
  if (how === 'helper-gone') {
    console.error(`\nThe Spotify helper stopped by itself (${exitDescription}).`);
    const tail = stderrTail.trim();
    if (tail !== '') console.error(tail.replace(/^/gm, '  '));
  } else {
    console.log('');
  }
  await stopHelper();
  let code = save(capture.tracks());
  if (how === 'helper-gone') {
    console.error('Run this again to go on: what is in the file is kept.');
    code = 1;
  }
  process.exitCode = code;
  // Everything is closed by now; this only guards against a handle left open by accident.
  setTimeout(() => process.exit(), 5_000).unref();
}

void helperGone.then(() => finish('helper-gone'));

process.stdin.setEncoding('utf8');
process.stdin.on('data', (text) => {
  if (text.includes('\n') || text.includes('\r')) void finish('done');
});
process.stdin.on('end', () => void finish('done'));
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => void finish('done'));
}

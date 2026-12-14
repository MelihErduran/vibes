#!/usr/bin/env node
// Shows, for each fixture track (src/main/resolver/fixtures/tracks.json), what the resolver picks
// and why, by replaying the track's recording offline (src/main/resolver/fixtures/replay.ts):
// no request is made, no quota is spent, and the result is the same on every run. For tuning the
// scorer, and for the owner to confirm the right answers (`expect` in tracks.json).
//
//   npm run fixtures:report                     every fixture
//   npm run fixtures:report -- --only <id,...>  just these
//   npm run fixtures:report -- --all            every candidate scored, not only the kept ones
//   --fixtures <file>, --recordings <dir>       other files than the usual ones
//
// Recordings are made by `npm run fixtures:record`. Ones 30 days old or more are deleted here
// too (YouTube API data, D-031), and a fixture without a usable recording is listed with the
// command that makes one. The text is described in src/main/resolver/fixtures/report.ts.
//
// Exit code 0 when the report was printed, 1 when the fixtures could not be read, 2 for a
// command line it does not understand.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { registerTypeScript } from './typescript-hooks.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const USAGE = `Usage: npm run fixtures:report -- [options]

  --only <id,...>      report just these fixtures
  --all                list every candidate scored, not only the kept ones
  --fixtures <file>    the fixture file (default: src/main/resolver/fixtures/tracks.json)
  --recordings <dir>   where recordings are (default: src/main/resolver/fixtures/recordings)`;

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

let options;
try {
  options = parseArgs({
    options: {
      only: { type: 'string' },
      all: { type: 'boolean', default: false },
      fixtures: { type: 'string' },
      recordings: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
    allowPositionals: false,
  }).values;
} catch (error) {
  fail(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`, 2);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

/** A path from the command line. `npm run` starts scripts in the repo; INIT_CWD is where it ran. */
const fromCommandLine = (path) => resolve(process.env.INIT_CWD ?? process.cwd(), path);

registerTypeScript();
const { parseFixtureFile } = await import('../src/main/resolver/fixtures/fixtures.ts');
const { plural } = await import('../src/main/resolver/fixtures/record.ts');
const { RECORDINGS_DIR, expiredRecordings, loadRecording } =
  await import('../src/main/resolver/fixtures/recordings.ts');
const { replayRecording } = await import('../src/main/resolver/fixtures/replay.ts');
const { formatReport } = await import('../src/main/resolver/fixtures/report.ts');

const fixturesFile =
  options.fixtures === undefined
    ? join(root, 'src', 'main', 'resolver', 'fixtures', 'tracks.json')
    : fromCommandLine(options.fixtures);
const dir = options.recordings === undefined ? RECORDINGS_DIR : fromCommandLine(options.recordings);

let fixtures;
try {
  fixtures = parseFixtureFile(readFileSync(fixturesFile, 'utf8'));
} catch (error) {
  fail(`Could not read the fixtures: ${error instanceof Error ? error.message : String(error)}`);
}
if (options.only !== undefined) {
  const wanted = options.only
    .split(',')
    .map((id) => id.trim())
    .filter((id) => id !== '');
  const unknown = wanted.filter((id) => !fixtures.some((fixture) => fixture.id === id));
  if (unknown.length > 0) {
    fail(
      `No fixture has the id ${unknown.map((id) => JSON.stringify(id)).join(', ')}. The ids are:\n  ${fixtures.map((f) => f.id).join('\n  ')}`,
    );
  }
  fixtures = fixtures.filter((fixture) => wanted.includes(fixture.id));
}

const now = Date.now();
const expired = expiredRecordings(dir, now, true);
console.log(`Fixture report: replayed offline from ${dir}; no request is made.`);
if (expired.length > 0) {
  console.log(
    `Deleted ${plural(expired.length, 'recording')} 30 days old or more (YouTube API data, D-031): ${expired.join(', ')}`,
  );
}
console.log('');

const entries = [];
for (const fixture of fixtures) {
  const loaded = loadRecording(dir, fixture, now);
  if (loaded.status === 'usable') {
    const outcome = await replayRecording(loaded.recording);
    entries.push({ fixture, recording: loaded.recording, ageMs: loaded.ageMs, outcome });
  } else {
    entries.push({
      fixture,
      recording: null,
      why: loaded.status === 'missing' ? 'there is none yet' : loaded.why,
    });
  }
}
process.stdout.write(
  formatReport(entries, { all: options.all, recordCommand: 'npm run fixtures:record --' }),
);

#!/usr/bin/env node
// Records what the real services answer while the resolver looks for each fixture track's video
// (src/main/resolver/fixtures/tracks.json), so that the same resolution can be replayed offline,
// as often as needed, by the tests (replay.test.ts) and by `npm run fixtures:report`.
//
//   npm run fixtures:record                        record every fixture without a recent recording
//   npm run fixtures:record -- --only <id,...>     record just these, whatever the age of theirs
//   npm run fixtures:record -- --force             record every fixture again
//   npm run fixtures:record -- --max-age <days>    keep recordings younger than this (default 7)
//   npm run fixtures:record -- --budget <n>        spend at most n searches (default: enough for
//                                                  every fixture, three each at most)
//   npm run fixtures:record -- --region <XX>       the country the resolver is told (default none)
//   npm run fixtures:record -- --dry-run           say what would be recorded and what it could
//                                                  cost; ask nothing, read no key, change nothing
//   --fixtures <file>, --recordings <dir>, --key-file <file>   other files than the usual ones
//                                                  (not `--env-file`: Node 26 takes that flag for
//                                                  itself wherever it is on the command line)
//
// What it does, for each fixture to record, one after another (src/main/resolver/fixtures/
// record.ts has the details): it resolves the track for real, through the app's own resolver
// service and sources, against YouTube's Data API, TheAudioDB, MusicBrainz and Wikidata, in real
// time, until the verdict is in and the free sources have finished; then it asks for what the
// resolution did not need (the second search query, details of the videos found) so that a tuned
// scorer can be replayed too; then it saves the recording as recordings/<id>.json. Expect ten
// seconds to a minute a track: MusicBrainz is slow and paced (D-032). While it runs it prints the
// fixture id and counts, nothing the services said. At the end it replays each new recording
// offline to check that it answers every request.
//
// What it spends. Two searches a track, three for one with no video, from the day's 100 (D-030), and a few units of
// the 10,000. It refuses to start if the worst case is over --budget, and stops before a request
// would go over it. Its use is not known to the app's own quota count: it uses a throwaway store.
// Run it when the app has not spent the day's searches, and expect the app to see fewer left
// than it thinks until Pacific midnight. Any failure from YouTube (a spent quota, a refused key,
// an outage) ends the run; what was saved is kept, and the next run skips it.
//
// Where things go. Recordings are YouTube API data: they stay out of git (.gitignore) and are
// deleted once 30 days old (D-031), by this script and by the report whenever either runs. The
// API key is read from .env.local (VIBES_YOUTUBE_API_KEY, D-029) by this script itself, and goes
// into a request header and nowhere else: never printed, never in a URL, never in a recording
// (a recording in which it appears is refused).
//
// Exit code 0 when everything planned was recorded (or there was nothing to do), 1 when
// something stopped it, 2 for a command line it does not understand.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { registerTypeScript } from './typescript-hooks.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const DAY_MS = 24 * 60 * 60 * 1_000;

const USAGE = `Usage: npm run fixtures:record -- [options]

  --only <id,...>      record just these fixtures, whatever the age of their recordings
  --force              record every fixture again
  --max-age <days>     keep recordings younger than this (default 7)
  --budget <n>         spend at most n YouTube searches (default: three for each fixture)
  --region <XX>        the country code the resolver is told (default: none)
  --dry-run            say what would be recorded and what it could cost; ask nothing
  --fixtures <file>    the fixture file (default: src/main/resolver/fixtures/tracks.json)
  --recordings <dir>   where recordings go (default: src/main/resolver/fixtures/recordings)
  --key-file <file>    where the API key is read from (default: .env.local)`;

// ---- Command line -------------------------------------------------------------------------------

function fail(message, code = 1) {
  console.error(message);
  process.exit(code);
}

let options;
try {
  options = parseArgs({
    options: {
      only: { type: 'string' },
      force: { type: 'boolean', default: false },
      'max-age': { type: 'string' },
      budget: { type: 'string' },
      region: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      fixtures: { type: 'string' },
      recordings: { type: 'string' },
      'key-file': { type: 'string' },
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

/** A whole number from the command line, or a usage error. */
function count(name, text) {
  if (!/^\d+$/u.test(text))
    fail(`--${name} must be a whole number (got ${JSON.stringify(text)})\n\n${USAGE}`, 2);
  return Number(text);
}

const only =
  options.only === undefined
    ? null
    : options.only
        .split(',')
        .map((id) => id.trim())
        .filter((id) => id !== '');
const maxAgeDays = options['max-age'] === undefined ? null : count('max-age', options['max-age']);
const budgetOption = options.budget === undefined ? null : count('budget', options.budget);
let region = null;
if (options.region !== undefined) {
  if (!/^[A-Za-z]{2}$/u.test(options.region)) {
    fail(
      `--region must be a two-letter country code such as TR (got ${JSON.stringify(options.region)})\n\n${USAGE}`,
      2,
    );
  }
  region = options.region.toUpperCase();
}
const dryRun = options['dry-run'];

registerTypeScript();
const { parseFixtureFile } = await import('../src/main/resolver/fixtures/fixtures.ts');
const {
  DEFAULT_MAX_AGE_MS,
  UNITS_PER_TRACK_CAP,
  planRecording,
  days,
  plural,
  recordFixtures,
  searchesFor,
} = await import('../src/main/resolver/fixtures/record.ts');
const { RECORDINGS_DIR, expiredRecordings, loadRecording, writeRecording } =
  await import('../src/main/resolver/fixtures/recordings.ts');
const { replayRecording } = await import('../src/main/resolver/fixtures/replay.ts');
const { timerSleep } = await import('../src/main/resolver/sources/index.ts');
const { appUserAgent } = await import('../src/shared/app-identity.ts');

const fixturesFile =
  options.fixtures === undefined
    ? join(root, 'src', 'main', 'resolver', 'fixtures', 'tracks.json')
    : fromCommandLine(options.fixtures);
const dir = options.recordings === undefined ? RECORDINGS_DIR : fromCommandLine(options.recordings);
const envFile =
  options['key-file'] === undefined
    ? join(root, '.env.local')
    : fromCommandLine(options['key-file']);

// ---- The plan -----------------------------------------------------------------------------------

let fixtures;
try {
  fixtures = parseFixtureFile(readFileSync(fixturesFile, 'utf8'));
} catch (error) {
  fail(`Could not read the fixtures: ${error instanceof Error ? error.message : String(error)}`);
}

const now = Date.now();
const expired = expiredRecordings(dir, now, !dryRun);
if (expired.length > 0) {
  console.log(
    `${dryRun ? 'Would delete' : 'Deleted'} ${plural(expired.length, 'recording')} 30 days old or more (YouTube API data, D-031): ${expired.join(', ')}`,
  );
}

const loaded = new Map(fixtures.map((fixture) => [fixture.id, loadRecording(dir, fixture, now)]));
const plan = planRecording(fixtures, loaded, {
  only,
  force: options.force,
  maxAgeMs: maxAgeDays === null ? DEFAULT_MAX_AGE_MS : maxAgeDays * DAY_MS,
});
if (plan.unknown.length > 0) {
  fail(
    `No fixture has the id ${plan.unknown.map((id) => JSON.stringify(id)).join(', ')}. The ids are:\n  ${fixtures.map((f) => f.id).join('\n  ')}`,
  );
}
const budget = budgetOption ?? searchesFor(fixtures.map((fixture) => fixture.track));

console.log(`${plural(fixtures.length, 'fixture')}; recordings in ${dir}`);
for (const { fixture, ageMs } of plan.keep) {
  console.log(`  keep    ${fixture.id} (recorded ${days(ageMs)} ago)`);
}
for (const { fixture, why } of plan.record) console.log(`  record  ${fixture.id}: ${why}`);
if (plan.record.length === 0) {
  console.log('Nothing to record.');
  process.exit(0);
}
console.log(
  `At most ${plural(plan.searches, 'search', 'searches')} of today's 100 (budget ${budget}), and a few units each; region ${region ?? 'none'}.`,
);
if (plan.searches > budget) {
  fail(
    `This could take ${plural(plan.searches, 'search', 'searches')}, more than the budget of ${budget}. Record fewer (--only) or raise --budget.`,
  );
}
if (dryRun) {
  console.log('Dry run: nothing was asked and nothing was written.');
  process.exit(0);
}

// ---- The key ------------------------------------------------------------------------------------

if (existsSync(envFile)) {
  try {
    process.loadEnvFile(envFile);
  } catch {
    // Nothing of the file is repeated: it holds the key.
    fail(`Could not read ${envFile}.`);
  }
}
const key = process.env.VIBES_YOUTUBE_API_KEY?.trim() ?? '';
if (key === '') {
  fail(
    `No YouTube API key: put VIBES_YOUTUBE_API_KEY=<your key> in ${envFile} (docs/DECISIONS.md, D-029). Nothing was asked.`,
  );
}

// ---- The run ------------------------------------------------------------------------------------

const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const timers = {
  set: (run, delayMs) => setTimeout(run, delayMs),
  clear: (handle) => clearTimeout(handle),
};
const startedAt = Date.now();
console.log('');
const summary = await recordFixtures({
  fixtures: plan.record.map((entry) => entry.fixture),
  key,
  region,
  userAgent: appUserAgent(version),
  caps: { searches: budget, units: UNITS_PER_TRACK_CAP * plan.record.length },
  fetch: globalThis.fetch,
  now: Date.now,
  timers,
  sleep: timerSleep,
  save: (recording) => writeRecording(dir, recording, key),
  progress: (line) => console.log(line),
});

const minutes = Math.floor((Date.now() - startedAt) / 60_000);
const seconds = Math.round(((Date.now() - startedAt) % 60_000) / 1_000);
const { spent } = summary;
console.log(
  `\nSpent ${plural(spent.searches, 'search', 'searches')}, ${plural(spent.units, 'unit')} and ${plural(spent.freeRequests, 'free request')} in ${minutes} min ${seconds} s. Saved ${plural(summary.saved.length, 'recording')} of ${plan.record.length}.`,
);
if (summary.stopped !== null) console.error(summary.stopped);

// Each new recording, replayed offline at once: it must answer everything the replay asks.
const incomplete = [];
for (const recording of summary.saved) {
  const outcome = await replayRecording(recording);
  if (outcome.misses.length > 0)
    incomplete.push(`${recording.fixtureId} (${plural(outcome.misses.length, 'request')})`);
}
if (summary.saved.length > 0) {
  console.log(
    incomplete.length === 0
      ? 'Replayed each new recording offline: every request was answered.'
      : `These recordings do not answer every request of their replay: ${incomplete.join(', ')}. That is a bug in the recorder; npm run fixtures:report says which requests.`,
  );
  console.log('Next: npm run fixtures:report');
}

const complete = summary.saved.length === plan.record.length && incomplete.length === 0;
process.exit(complete ? 0 : 1);

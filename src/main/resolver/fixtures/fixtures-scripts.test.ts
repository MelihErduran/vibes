/**
 * Runs scripts/fixtures-report.mjs and scripts/fixtures-record.mjs as the owner would, on made-up
 * fixtures and temporary folders: the command lines, the messages, the 30-day rule, and every way
 * the recorder stops before it asks anything. It also proves that Node loads the resolver's
 * TypeScript through scripts/typescript-hooks.mjs, which both scripts depend on.
 *
 * Never the network: the report only replays, and every recorder run here ends before its first
 * request (a dry run, a budget it refuses, no key), so `.env.local` is never read either: each run
 * is pointed at a key file that does not exist, with the key variable removed from its
 * environment.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { song } from '../test-support';
import type { FixtureEntry } from './fixtures';
import { recordFixtures } from './record';
import { createRecordingBook } from './recording';
import { recordingFile, writeRecording } from './recordings';
import { audioDbTrack, audioDbUrl, fakeWorld, ok, videoItem } from './testing';
import { runUntil, VirtualClock } from './virtual-clock';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const REPORT = join(ROOT, 'scripts', 'fixtures-report.mjs');
const RECORD = join(ROOT, 'scripts', 'fixtures-record.mjs');
const TIMEOUT_MS = 30_000;
const DAY = 24 * 60 * 60 * 1_000;
const KEY = 'AIzaTESTscriptsKEYnotREAL00000000000000';

const SOKAK = song(1, 'Sokak Lambası', 'Gölge', 214);
const GECE = song(2, 'Gece Yarısı', 'Gölge', 190);
const SOKAK_FIXTURE: FixtureEntry = {
  id: 'golge-sokak-lambasi',
  kinds: ['turkish-letters'],
  track: SOKAK,
  expect: { verdict: 'video', videoIds: ['officialMV1'] },
  note: null,
};
const FIXTURES: FixtureEntry[] = [
  SOKAK_FIXTURE,
  { id: 'golge-gece-yarisi', kinds: [], track: GECE, expect: null, note: null },
];

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(script: string, args: readonly string[]): Promise<Run> {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VIBES_YOUTUBE_API_KEY;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { cwd: ROOT, env, stdio: 'pipe' });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => (stdout += chunk));
    child.stderr.on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

let dir = '';
let fixturesFile = '';
let recordings = '';
let noKeyFile = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibes-fixture-scripts-'));
  fixturesFile = join(dir, 'tracks.json');
  recordings = join(dir, 'recordings');
  noKeyFile = join(dir, 'no-such.env');
  writeFileSync(fixturesFile, JSON.stringify(FIXTURES));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Records the first fixture from a made-up world, offline, into the temporary folder. */
async function recordSokak(): Promise<void> {
  const clock = new VirtualClock(Date.now() - 60_000);
  const world = fakeWorld({
    videos: [
      videoItem('officialMV1', {
        title: 'Gölge - Sokak Lambası (Official Video)',
        channelTitle: 'Gölge',
        channelId: 'UCgolgeofficial000000000',
      }),
    ],
    free: { [audioDbUrl('Gölge', 'Sokak Lambası')]: [ok(audioDbTrack('Gölge', 'officialMV1'))] },
  });
  const running = recordFixtures({
    fixtures: [SOKAK_FIXTURE],
    key: KEY,
    region: null,
    userAgent: 'vibes test',
    caps: { searches: 2, units: 20 },
    fetch: world.fetch,
    now: clock.read,
    timers: clock.timers,
    sleep: clock.sleep,
    save: (recording) => {
      writeRecording(recordings, recording, KEY);
    },
    progress: () => undefined,
  });
  const driven = await runUntil(clock, running, 60 * 60_000);
  if (driven.status !== 'done' || driven.value.saved.length !== 1) throw new Error('not recorded');
}

/** A recording for the second fixture made 31 days ago: past the 30-day rule. */
function writeExpired(): string {
  const recording = createRecordingBook().finish({
    fixtureId: 'golge-gece-yarisi',
    track: GECE,
    recordedAt: Date.now() - 31 * DAY,
    region: null,
    spent: { searches: 0, units: 0, freeRequests: 0 },
  });
  writeRecording(recordings, recording, KEY);
  return recordingFile(recordings, 'golge-gece-yarisi');
}

describe('fixtures-report.mjs', () => {
  it(
    'replays what is recorded, says how to record the rest, and deletes what is too old',
    async () => {
      await recordSokak();
      const expired = writeExpired();
      const result = await run(REPORT, ['--fixtures', fixturesFile, '--recordings', recordings]);
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      for (const expected of [
        'no request is made',
        'Deleted 1 recording 30 days old or more (YouTube API data, D-031): golge-gece-yarisi.json',
        '1/2  golge-sokak-lambasi  RIGHT',
        'Spotify    Gölge - Sokak Lambası · Invented Album · 3:34',
        'Pick       https://youtu.be/officialMV1  music-video',
        '2/2  golge-gece-yarisi  (not replayed)',
        'Make it: npm run fixtures:record -- --only golge-gece-yarisi',
        'Summary: 2 fixtures, 1 replayed offline (1 without a usable recording), 1 labelled.',
      ]) {
        expect(result.stdout).toContain(expected);
      }
      expect(existsSync(expired)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    'refuses an id no fixture has, and options it does not know',
    async () => {
      const unknown = await run(REPORT, ['--fixtures', fixturesFile, '--only', 'nope']);
      expect(unknown.code).toBe(1);
      expect(unknown.stderr).toContain('No fixture has the id "nope"');
      const bogus = await run(REPORT, ['--bogus']);
      expect(bogus.code).toBe(2);
      expect(bogus.stderr).toContain('Usage: npm run fixtures:report');
    },
    TIMEOUT_MS,
  );
});

describe('fixtures-record.mjs', () => {
  const common = () => [
    '--fixtures',
    fixturesFile,
    '--recordings',
    recordings,
    '--key-file',
    noKeyFile,
  ];

  it(
    'plans a dry run, and asks, writes and deletes nothing',
    async () => {
      const expired = writeExpired();
      const result = await run(RECORD, [...common(), '--dry-run', '--region', 'tr']);
      expect(result.code).toBe(0);
      for (const expected of [
        'Would delete 1 recording 30 days old or more',
        '  record  golge-sokak-lambasi: no recording yet',
        '  record  golge-gece-yarisi: the recording cannot be used: it is older than 30 days',
        "At most 6 searches of today's 100 (budget 6), and a few units each; region TR.",
        'Dry run: nothing was asked and nothing was written.',
      ]) {
        expect(result.stdout).toContain(expected);
      }
      expect(existsSync(expired)).toBe(true);
    },
    TIMEOUT_MS,
  );

  it(
    'keeps recent recordings, and has nothing to do when all are recent',
    async () => {
      await recordSokak();
      const one = await run(RECORD, [...common(), '--dry-run']);
      expect(one.stdout).toContain(
        '  keep    golge-sokak-lambasi (recorded less than an hour ago)',
      );
      expect(one.stdout).toContain("At most 3 searches of today's 100 (budget 6)");
      const none = await run(RECORD, [
        ...common(),
        '--only',
        'golge-sokak-lambasi',
        '--max-age',
        '1',
        '--dry-run',
      ]);
      // Named with --only: recorded whatever its age.
      expect(none.stdout).toContain('  record  golge-sokak-lambasi: named with --only');
      writeFileSync(fixturesFile, JSON.stringify([SOKAK_FIXTURE]));
      const nothing = await run(RECORD, common());
      expect(nothing.code).toBe(0);
      expect(nothing.stdout).toContain('Nothing to record.');
    },
    TIMEOUT_MS,
  );

  it(
    'refuses a run that could go over the budget, before asking anything',
    async () => {
      const result = await run(RECORD, [...common(), '--budget', '3']);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain(
        'This could take 6 searches, more than the budget of 3. Record fewer (--only) or raise --budget.',
      );
      expect(existsSync(recordings)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    'stops without a key, after deleting what is too old, and before asking anything',
    async () => {
      const expired = writeExpired();
      const result = await run(RECORD, common());
      expect(result.code).toBe(1);
      expect(result.stdout).toContain('Deleted 1 recording 30 days old or more');
      expect(result.stderr).toContain(
        `No YouTube API key: put VIBES_YOUTUBE_API_KEY=<your key> in ${noKeyFile}`,
      );
      expect(result.stderr).toContain('Nothing was asked.');
      expect(existsSync(expired)).toBe(false);
      expect(readdirSync(recordings)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    'refuses what it does not understand',
    async () => {
      for (const args of [
        ['--bogus'],
        ['--region', 'TUR'],
        ['--budget', 'ten'],
        ['--max-age', '-1'],
      ]) {
        const result = await run(RECORD, [...common(), ...args]);
        expect(result.code).toBe(2);
        expect(result.stderr).toContain('Usage: npm run fixtures:record');
      }
      const unknown = await run(RECORD, [...common(), '--only', 'nope', '--dry-run']);
      expect(unknown.code).toBe(1);
      expect(unknown.stderr).toContain('No fixture has the id "nope"');
      const help = await run(RECORD, ['--help']);
      expect(help.code).toBe(0);
      expect(help.stdout).toContain('--budget <n>');
    },
    TIMEOUT_MS,
  );
});

/**
 * Runs scripts/fixtures-capture.mjs end to end against its stand-in helper
 * (scripts/fixtures-capture.fake-helper.mjs), never against Spotify: the command line, the
 * messages, the merge into an existing file and the file it writes. It also proves that Node can
 * load capture.ts and fixtures.ts as they are, which the script depends on (see fixtures.ts).
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { format, resolveConfig } from 'prettier';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseFixtureFile } from './fixtures';

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts', 'fixtures-capture.mjs');
const FAKE_HELPER = join(ROOT, 'scripts', 'fixtures-capture.fake-helper.mjs');
/** What the script prints for the stand-in's last song; Return is pressed after it. */
const LAST_LINE = 'Played again, recorded once: 1. İpek Örnek - Işığı Söndür';
const TIMEOUT_MS = 20_000;

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Runs the script with the stand-in helper and presses Return once `returnAfter` has been
 * printed (never, if null: the script must end by itself).
 */
function run(args: readonly string[], returnAfter: string | null, env = {}): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, '--helper', FAKE_HELPER, ...args], {
      cwd: ROOT,
      env: { ...process.env, FAKE_HELPER_STEP_MS: '0', ...env },
      stdio: 'pipe',
    });
    let stdout = '';
    let stderr = '';
    let pressed = false;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      if (!pressed && returnAfter !== null && stdout.includes(returnAfter)) {
        pressed = true;
        child.stdin.write('\n');
      }
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
}

let directory = '';
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'vibes-fixtures-'));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('fixtures-capture.mjs', () => {
  it(
    'records the songs played, skips the rest, and merges them into the file',
    async () => {
      const out = join(directory, 'tracks.json');
      // Already in the file, labelled by hand: the stand-in's remastered song.
      const labelled = {
        id: 'placeholder-anthem',
        kinds: ['other'],
        track: {
          uri: 'spotify:track:0000000000000000000004',
          kind: 'track',
          name: 'Placeholder Anthem - Remastered 2011',
          artist: 'The Placeholders',
          album: 'Placeholder Hits',
          albumArtist: 'Various Artists',
          durationSeconds: 210,
        },
        expect: { verdict: 'no-video' },
        note: 'Labelled by hand before this run.',
      };
      writeFileSync(out, JSON.stringify([labelled]));

      const result = await run(['--out', out], LAST_LINE);
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      const lines = result.stdout.split('\n');
      for (const expected of [
        'Spotify is not running. Open it: this waits for it.',
        'To allow it: System Settings > Privacy & Security > Automation, then turn on Spotify under',
        '1. İpek Örnek - Işığı Söndür · Deneme Şarkıları · 3:21',
        '2. Test Artist - Long Intro Song (feat. Example Guest) · Test Album · 4:05',
        'Skipped an ad.',
        '3. The Placeholders - Placeholder Anthem - Remastered 2011 · Placeholder Hits · 3:30  [already in the file as "placeholder-anthem"]',
        'Played again, recorded once: 2. Test Artist - Long Intro Song (feat. Example Guest)',
        'Skipped a podcast episode.',
        'Skipped Test Artist - Seconds Not Milliseconds: Spotify gives its length as 215, which cannot be right.',
        '4. Örnek Kaset - Mutfakta İlk Prova · Ev Kayıtları · 3:07 (local file)',
        'Spotify did not answer (error -1712: AppleEvent timed out.). Still trying.',
        'Skipped something that is not a song (spotify:chapter).',
        '5. Test Artist - Example Song - Live at Example Hall · Live at Example Hall · 4:48',
        LAST_LINE,
        'Recorded 5 songs: 4 new, 1 already in',
        'entries added, 5 in all.',
      ]) {
        expect(lines.some((line) => line.startsWith(expected) || line.endsWith(expected))).toBe(
          true,
        );
      }
      expect(result.stdout).not.toContain('Paused Before Start');

      const text = readFileSync(out, 'utf8');
      // Formatted with the repo's settings, as if it were the committed file.
      const config =
        (await resolveConfig(join(ROOT, 'src/main/resolver/fixtures/tracks.json'))) ?? {};
      expect(await format(text, { ...config, parser: 'json' })).toBe(text);
      const entries = parseFixtureFile(text);
      expect((JSON.parse(text) as unknown[])[0]).toEqual(labelled);
      expect(entries.map((entry) => entry.id)).toEqual([
        'placeholder-anthem',
        'ipek-ornek-isigi-sondur',
        'test-artist-long-intro-song-feat-example-guest',
        'ornek-kaset-mutfakta-ilk-prova',
        'test-artist-example-song-live-at-example-hall',
      ]);
      expect(entries[1]).toEqual({
        id: 'ipek-ornek-isigi-sondur',
        kinds: [],
        track: {
          uri: 'spotify:track:0000000000000000000002',
          kind: 'track',
          name: 'Işığı Söndür',
          artist: 'İpek Örnek',
          album: 'Deneme Şarkıları',
          albumArtist: 'İpek Örnek',
          durationSeconds: 201.733,
        },
        expect: null,
        note: null,
      });
      expect(entries[3]?.track).toMatchObject({ kind: 'local', albumArtist: '' });

      // A second run finds nothing new and leaves the file alone.
      const again = await run(['--out', out], LAST_LINE);
      expect(again.code).toBe(0);
      expect(again.stdout).toContain('Recorded 5 songs: 0 new, 5 already in');
      expect(readFileSync(out, 'utf8')).toBe(text);
    },
    TIMEOUT_MS,
  );

  it(
    'writes nothing in a dry run',
    async () => {
      const out = join(directory, 'tracks.json');
      const result = await run(['--dry-run', '--out', out], LAST_LINE);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain('Dry run: nothing written.');
      expect(result.stdout).toContain('would have 5 entries');
      expect(existsSync(out)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it(
    'saves what it recorded when the helper stops by itself, and says so',
    async () => {
      const out = join(directory, 'tracks.json');
      // The stand-in's 14th line is the second song's second reading.
      const result = await run(['--out', out], null, { FAKE_HELPER_EXIT: '14' });
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('The Spotify helper stopped by itself (exit code 3).');
      expect(result.stderr).toContain('fake helper: exiting as FAKE_HELPER_EXIT asked');
      expect(parseFixtureFile(readFileSync(out, 'utf8'))).toHaveLength(2);
    },
    TIMEOUT_MS,
  );

  it(
    'refuses an invalid file before recording anything',
    async () => {
      const out = join(directory, 'tracks.json');
      writeFileSync(out, '[{"id": "Not A Slug"}]');
      const result = await run(['--out', out], null);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain('entry 1 ("Not A Slug"), id: must be a slug');
      expect(result.stdout).not.toContain('Connected to Spotify');
      expect(readFileSync(out, 'utf8')).toBe('[{"id": "Not A Slug"}]');
    },
    TIMEOUT_MS,
  );

  it(
    'refuses options it does not know',
    async () => {
      const result = await run(['--bogus'], null);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain('Usage: node scripts/fixtures-capture.mjs');
    },
    TIMEOUT_MS,
  );
});

/**
 * The recordings folder: `recordings/` next to this file, one `<fixture id>.json` per fixture
 * track (recording.ts has the format). Ignored by git (.gitignore): YouTube API data may be kept
 * for 30 days at most (CLAUDE.md, D-031), so recordings are never committed, and
 * `deleteExpiredRecordings` removes older ones; the recorder and the report call it every time
 * they run. A fresh clone has no folder, and every reader treats that as "no recordings".
 *
 * The file side only: what a recording means, and whether it may be used, is recording.ts.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FixtureEntry } from './fixtures';
import {
  formatRecording,
  isExpired,
  parseRecording,
  recordingStatus,
  type Recording,
} from './recording';

/**
 * A temporary file this old was left by a write that never finished (one takes milliseconds);
 * a younger one may belong to a write in progress.
 */
const LEFTOVER_AGE_MS = 60 * 60_000;

/** Where recordings live unless a script is told otherwise. */
export const RECORDINGS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'recordings');

/** Fixture ids are slugs (fixtures.ts), so they make safe file names. */
export function recordingFile(dir: string, fixtureId: string): string {
  return join(dir, `${fixtureId}.json`);
}

export type LoadedRecording =
  | { status: 'missing' }
  | { status: 'unusable'; why: string; recording: Recording | null }
  | { status: 'usable'; recording: Recording; ageMs: number };

/** The recording for `fixture`, and whether it may be replayed at `now`. */
export function loadRecording(dir: string, fixture: FixtureEntry, now: number): LoadedRecording {
  const file = recordingFile(dir, fixture.id);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (isMissing(error)) return { status: 'missing' };
    return { status: 'unusable', why: 'it cannot be read', recording: null };
  }
  const parsed = parseRecording(text);
  if (!parsed.ok) return { status: 'unusable', why: parsed.problem, recording: null };
  const usable = recordingStatus(parsed.recording, fixture, now);
  return usable.usable
    ? { status: 'usable', recording: parsed.recording, ageMs: usable.ageMs }
    : { status: 'unusable', why: usable.why, recording: parsed.recording };
}

/**
 * Writes a recording, whole or not at all. Refuses (throws, writing nothing) if `secret`, the
 * API key, appears anywhere in it: nothing should ever put it there, and this makes sure.
 */
export function writeRecording(dir: string, recording: Recording, secret: string): void {
  const text = formatRecording(recording);
  if (secret !== '' && text.includes(secret)) {
    throw new Error('refused to write a recording that contains the API key');
  }
  mkdirSync(dir, { recursive: true });
  const file = recordingFile(dir, recording.fixtureId);
  const temporary = join(dir, `.${recording.fixtureId}.${String(process.pid)}.tmp`);
  try {
    writeFileSync(temporary, text);
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * The files in `dir` that must go by the 30-day rule at `now`: recordings recorded 30 days ago or
 * more, files there that are not readable recordings and were last changed that long ago, and
 * what interrupted writes left behind (LEFTOVER_AGE_MS). With `remove`, they are deleted too.
 * File names, sorted.
 */
export function expiredRecordings(dir: string, now: number, remove: boolean): string[] {
  if (!existsSync(dir)) return [];
  const expired: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const file = join(dir, name);
    let stats;
    try {
      stats = statSync(file);
    } catch {
      continue;
    }
    if (!stats.isFile()) continue;
    if (name.startsWith('.') && name.endsWith('.tmp')) {
      if (now - stats.mtimeMs >= LEFTOVER_AGE_MS) expired.push(name);
    } else if (name.endsWith('.json')) {
      let recordedAt = stats.mtimeMs;
      try {
        const parsed = parseRecording(readFileSync(file, 'utf8'));
        if (parsed.ok) recordedAt = parsed.recording.recordedAt;
      } catch {
        // Unreadable: its age is the file's.
      }
      if (isExpired(recordedAt, now)) expired.push(name);
    }
  }
  if (remove) for (const name of expired) rmSync(join(dir, name), { force: true });
  return expired;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

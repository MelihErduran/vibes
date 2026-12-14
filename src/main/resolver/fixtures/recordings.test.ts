/**
 * The recordings folder, on a temporary folder: writing and loading, the key guard, and the
 * 30-day rule. Made-up tracks throughout; the real folder is never touched.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { song } from '../test-support';
import type { FixtureEntry } from './fixtures';
import { planRecording, DEFAULT_MAX_AGE_MS } from './record';
import { createRecordingBook, type Recording } from './recording';
import { expiredRecordings, loadRecording, recordingFile, writeRecording } from './recordings';

const T0 = Date.UTC(2026, 11, 14, 18);
const DAY = 24 * 60 * 60 * 1_000;
const KEY = 'AIzaTESTfolderKEYnotREAL000000000000000';
const TRACK = song(1, 'Sokak Lambası', 'Gölge', 214);
const FIXTURE: FixtureEntry = {
  id: 'golge-sokak',
  kinds: [],
  track: TRACK,
  expect: null,
  note: null,
};

function recording(recordedAt: number, fixture = FIXTURE): Recording {
  return createRecordingBook().finish({
    fixtureId: fixture.id,
    track: fixture.track,
    recordedAt,
    region: null,
    spent: { searches: 0, units: 0, freeRequests: 0 },
  });
}

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibes-recordings-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('writing and loading', () => {
  it('loads what it wrote, and says how old it is', () => {
    const written = recording(T0);
    writeRecording(join(dir, 'new'), written, KEY);
    expect(loadRecording(join(dir, 'new'), FIXTURE, T0 + DAY)).toEqual({
      status: 'usable',
      recording: written,
      ageMs: DAY,
    });
    expect(readdirSync(join(dir, 'new'))).toEqual(['golge-sokak.json']);
  });

  it('refuses to write a recording with the key in it, and writes nothing', () => {
    const leaky = recording(T0);
    leaky.free.push({
      url: `https://musicbrainz.org/?k=${KEY}`,
      source: 'musicbrainz',
      attempts: [],
      answer: null,
      at: T0,
    });
    expect(() => {
      writeRecording(dir, leaky, KEY);
    }).toThrow('contains the API key');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('says why a recording cannot be used', () => {
    expect(loadRecording(dir, FIXTURE, T0)).toEqual({ status: 'missing' });
    writeFileSync(recordingFile(dir, FIXTURE.id), 'not json');
    expect(loadRecording(dir, FIXTURE, T0)).toEqual({
      status: 'unusable',
      why: 'it is not JSON',
      recording: null,
    });
    writeRecording(dir, recording(T0), KEY);
    const changed = { ...FIXTURE, track: { ...TRACK, name: 'Sokak Lambası (Akustik)' } };
    const loaded = loadRecording(dir, changed, T0);
    expect(loaded).toMatchObject({
      status: 'unusable',
      why: 'the fixture track has changed since it was recorded',
    });
    // ...and so the recorder records it again.
    const plan = planRecording([changed], new Map([[changed.id, loaded]]), {
      only: null,
      force: false,
      maxAgeMs: DEFAULT_MAX_AGE_MS,
    });
    expect(plan.record.map((r) => r.fixture.id)).toEqual([changed.id]);
  });
});

describe('the 30-day rule', () => {
  it('finds recordings 30 days old or more, by when they were recorded, and deletes them when asked', () => {
    const other: FixtureEntry = {
      ...FIXTURE,
      id: 'other-song',
      track: song(2, 'Ayna', 'Mavi', 200),
    };
    writeRecording(dir, recording(T0 - 30 * DAY), KEY);
    writeRecording(dir, recording(T0 - 29 * DAY, other), KEY);
    expect(expiredRecordings(dir, T0, false)).toEqual(['golge-sokak.json']);
    expect(existsSync(recordingFile(dir, FIXTURE.id))).toBe(true);
    expect(expiredRecordings(dir, T0, true)).toEqual(['golge-sokak.json']);
    expect(readdirSync(dir)).toEqual(['other-song.json']);
  });

  it('goes by the file time for what it cannot read, and clears what interrupted writes left', () => {
    const old = new Date(T0 - 31 * DAY);
    const damaged = join(dir, 'damaged.json');
    writeFileSync(damaged, '{');
    utimesSync(damaged, old, old);
    const leftover = join(dir, '.golge-sokak.123.tmp');
    writeFileSync(leftover, '{}');
    utimesSync(leftover, old, old);
    // A write that may still be going on.
    const young = join(dir, '.golge-sokak.456.tmp');
    writeFileSync(young, '{}');
    utimesSync(young, new Date(T0 - 60_000), new Date(T0 - 60_000));
    writeFileSync(join(dir, 'notes.txt'), 'not a recording');
    // `now` is the test's T0; the files' times were set relative to it.
    expect(expiredRecordings(dir, T0, true)).toEqual(['.golge-sokak.123.tmp', 'damaged.json']);
    expect(readdirSync(dir).sort()).toEqual(['.golge-sokak.456.tmp', 'notes.txt']);
  });

  it('is nothing to do without a folder', () => {
    expect(expiredRecordings(join(dir, 'none'), T0, true)).toEqual([]);
  });
});

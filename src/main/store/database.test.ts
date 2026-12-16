import { createHash } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  closeSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BUSY_TIMEOUT_MS,
  isCorruption,
  openDatabase,
  quarantineName,
  StoreOpenError,
} from './database';
import { trackParams } from './rows';
import { checkMigrations, MIGRATIONS, SCHEMA_VERSION, type Migration } from './schema';
import { openSqliteStore, type OpenedStore } from './sqlite-store';
import { testCandidate, testFacts, testTrack, videoId } from './test-data';

let dir: string;
let file: string;
const toClose: { close(): void }[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibes-store-test-'));
  file = join(dir, 'vibes.sqlite3');
});

afterEach(() => {
  for (const item of toClose.splice(0)) item.close();
  rmSync(dir, { recursive: true, force: true });
});

function opened(location = file, migrations?: readonly Migration[]): OpenedStore {
  const store = openSqliteStore(location, migrations === undefined ? {} : { migrations });
  toClose.push(store);
  return store;
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** What `openSqliteStore` threw, so its `problem` can be checked. */
function openError(location = file, migrations?: readonly Migration[]): StoreOpenError {
  try {
    opened(location, migrations);
  } catch (error) {
    if (error instanceof StoreOpenError) return error;
    throw error;
  }
  throw new Error('it opened');
}

/** A database written by someone else, in whatever state the test needs. */
function rawDatabase(setup: (db: Database.Database) => void, path = file): void {
  const db = new Database(path);
  setup(db);
  db.close();
}

describe('a new database', () => {
  it('is created at the path, at the current version, in WAL mode', () => {
    const store = opened();
    expect(store.opened).toEqual({
      location: file,
      found: 'nothing',
      fromVersion: 0,
      recovery: null,
    });
    expect(store.describe()).toMatchObject({ userVersion: SCHEMA_VERSION, journalMode: 'wal' });
    expect(readdirSync(dir)).toContain('vibes.sqlite3');
  });

  it('runs with foreign keys on, synchronous NORMAL and the busy timeout', () => {
    const { db } = openDatabase(file);
    toClose.push(db);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('synchronous', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(BUSY_TIMEOUT_MS);
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
  });

  it('treats an empty file as a new database', () => {
    writeFileSync(file, '');
    expect(opened().opened.found).toBe('nothing');
  });

  it('cannot be created in a folder that does not exist', () => {
    expect(openError(join(dir, 'missing', 'vibes.sqlite3')).problem).toBe('cannot-open');
  });

  it('cannot be opened where a folder is', () => {
    mkdirSync(file);
    expect(openError().problem).toBe('cannot-open');
  });
});

describe('reopening', () => {
  it('finds everything where it was left', () => {
    const first = opened();
    first.saveResolution({
      track: testTrack(1),
      candidates: [],
      chosenVideoId: videoId(1),
      at: 1,
      how: 'found',
      officialChannels: [],
      queriesRun: 0,
    });
    first.pinVideo(testTrack(1), videoId(2), 2);
    first.setSetting('latencyMs', 120);
    first.upsertVideoFacts([testFacts(videoId(1), 3)]);
    first.close();

    const second = opened();
    expect(second.opened.found).toBe('current');
    expect(second.opened.fromVersion).toBe(SCHEMA_VERSION);
    expect(second.getTrack(testTrack(1).uri)).toMatchObject({
      chosenVideoId: videoId(1),
      pin: { videoId: videoId(2), at: 2 },
    });
    expect(second.getSetting('latencyMs')).toBe(120);
    expect(second.getVideoFacts([videoId(1)]).size).toBe(1);
  });

  it('reads what another connection left in the WAL without closing', () => {
    const first = opened();
    first.setSetting('a', 'still in the WAL');
    // No close: a crash, or the smoke check's app.exit().
    const second = opened();
    expect(second.getSetting('a')).toBe('still in the WAL');
  });
});

describe('migrations', () => {
  /** A migration after the app's last one, as a later version of the app would add. */
  const NEXT: Migration = {
    version: SCHEMA_VERSION + 1,
    description: 'a test migration: a note on every setting',
    up(db) {
      db.exec(`ALTER TABLE settings ADD COLUMN note TEXT; UPDATE settings SET note = 'migrated';`);
    },
  };

  it('upgrades a database from an older version, keeping its data', () => {
    const old = opened();
    old.setSetting('kept', { yes: true });
    old.close();

    const upgraded = opened(file, [...MIGRATIONS, NEXT]);
    expect(upgraded.opened).toMatchObject({ found: 'older', fromVersion: SCHEMA_VERSION });
    expect(upgraded.describe().userVersion).toBe(SCHEMA_VERSION + 1);
    expect(upgraded.getSetting('kept')).toEqual({ yes: true });
    upgraded.close();

    const db = new Database(file, { readonly: true });
    toClose.push(db);
    expect(db.prepare(`SELECT note FROM settings`).pluck().get()).toBe('migrated');
  });

  it('rolls a failed migration back completely and says so', () => {
    const old = opened();
    old.setSetting('kept', 1);
    old.close();

    const broken: Migration = {
      version: SCHEMA_VERSION + 1,
      description: 'creates a table, then fails',
      up(db) {
        db.exec(`CREATE TABLE half_done (x INTEGER)`);
        throw new Error('invented failure');
      },
    };
    expect(openError(file, [...MIGRATIONS, broken]).problem).toBe('migration-failed');

    const after = opened();
    expect(after.opened.found).toBe('current');
    expect(after.describe().userVersion).toBe(SCHEMA_VERSION);
    expect(after.getSetting('kept')).toBe(1);
    const db = new Database(file, { readonly: true });
    toClose.push(db);
    expect(
      db.prepare(`SELECT count(*) FROM sqlite_schema WHERE name = 'half_done'`).pluck().get(),
    ).toBe(0);
  });

  it('numbers migrations 1, 2, 3 with no gaps', () => {
    expect(() => {
      checkMigrations(MIGRATIONS);
    }).not.toThrow();
    expect(() => {
      checkMigrations([{ ...NEXT }]);
    }).toThrow(new RegExp(`numbered ${String(SCHEMA_VERSION + 1)}`));
    expect(MIGRATIONS.at(-1)?.version).toBe(SCHEMA_VERSION);
  });
});

/**
 * A database as version 1 of the app left it, before the sync offsets: its schema, and rows as
 * its store wrote them. Track 1 has a pick, a pin, a "wrong video" and facts; track 2 found
 * nothing; there is one setting, and `facts` more facts to fill pages with.
 */
function versionOneDatabase(path = file, facts = 1): void {
  const { db } = openDatabase(path, MIGRATIONS.slice(0, 1));
  const track = (n: number): Record<string, string | number> => trackParams(testTrack(n));
  db.prepare(
    `INSERT INTO tracks (uri, kind, name, artist, album, album_artist, duration_seconds,
                         chosen_video_id, pinned_video_id, pinned_at, resolved_at, validated_at,
                         official_channels, queries_run)
     VALUES (@uri, @kind, @name, @artist, @album, @album_artist, @duration_seconds,
             @chosen, @pinned, 100, 50, 50, '[]', 1)`,
  ).run({ ...track(1), chosen: videoId(1), pinned: videoId(3) });
  db.prepare(
    `INSERT INTO tracks (uri, kind, name, artist, album, album_artist, duration_seconds,
                         no_match_reason, no_match_at)
     VALUES (@uri, @kind, @name, @artist, @album, @album_artist, @duration_seconds,
             'nothing-found', 60)`,
  ).run(track(2));
  const candidate = testCandidate(videoId(1));
  db.prepare(
    `INSERT INTO candidates (track_uri, video_id, rank, kind, score, confidence, rejected,
                             reasons, sources, search_rank, facts_fetched_at)
     VALUES (?, ?, 0, ?, ?, ?, NULL, ?, ?, ?, ?)`,
  ).run(
    testTrack(1).uri,
    candidate.videoId,
    candidate.kind,
    candidate.score,
    candidate.confidence,
    JSON.stringify(candidate.reasons),
    JSON.stringify(candidate.sources),
    candidate.searchRank,
    candidate.factsFetchedAt,
  );
  db.prepare(`INSERT INTO rejections (track_uri, video_id, rejected_at) VALUES (?, ?, 200)`).run(
    testTrack(1).uri,
    videoId(2),
  );
  const insertFacts = db.prepare(
    `INSERT INTO video_facts (video_id, title, channel_id, channel_title, description,
                              duration_seconds, view_count, category_id, published_at,
                              embeddable, age_restricted, region_blocked, live,
                              licensed_content, made_for_kids, fetched_at)
     VALUES (?, 'A title', 'UCtestchannel000000000001', 'A channel', '', 215, 1, '10', NULL,
             1, 0, 0, 0, 1, 0, ?)`,
  );
  for (let n = 1; n <= facts; n += 1) insertFacts.run(videoId(n), candidate.factsFetchedAt);
  db.prepare(`INSERT INTO settings (key, value) VALUES ('latencyMs', '80')`).run();
  db.close();
}

describe('a database from version 1 (before the sync offsets)', () => {
  it('is upgraded with everything in it kept, and takes offsets from then on', () => {
    versionOneDatabase();

    const upgraded = opened();
    expect(upgraded.opened).toMatchObject({ found: 'older', fromVersion: 1, recovery: null });
    expect(upgraded.describe().userVersion).toBe(SCHEMA_VERSION);
    expect(upgraded.getTrack(testTrack(1).uri)).toMatchObject({
      track: testTrack(1),
      candidates: [testCandidate(videoId(1))],
      chosenVideoId: videoId(1),
      pin: { videoId: videoId(3), at: 100 },
      rejections: [{ videoId: videoId(2), at: 200 }],
      queriesRun: 1,
    });
    expect(upgraded.getTrack(testTrack(2).uri)?.noMatch?.reason).toBe('nothing-found');
    expect(upgraded.getVideoFacts([videoId(1)]).size).toBe(1);
    expect(upgraded.getSetting('latencyMs')).toBe(80);

    expect(upgraded.getOffset(testTrack(1).uri, videoId(1))).toBeNull();
    upgraded.setOffset(testTrack(1), videoId(1), 12.345, 300);
    upgraded.close();

    const again = opened();
    expect(again.opened).toMatchObject({ found: 'current', fromVersion: SCHEMA_VERSION });
    expect(again.getOffset(testTrack(1).uri, videoId(1))).toEqual({ seconds: 12.345, at: 300 });
    expect(again.getTrack(testTrack(1).uri)?.pin).toEqual({ videoId: videoId(3), at: 100 });
  });

  it("when damaged, still gives up the user's pins, rejections and settings", () => {
    versionOneDatabase(file, 300);
    overwritePageOf(file, 'video_facts_by_age');

    const store = opened();
    expect(store.opened.found).toBe('damaged');
    // It has no offsets table: that is no offsets, not a reason to lose the rest.
    expect(store.opened.recovery?.salvaged).toEqual({
      pins: 1,
      rejections: 1,
      offsets: 0,
      songOptions: 0,
      settings: 1,
    });
    expect(store.getTrack(testTrack(1).uri)).toMatchObject({
      pin: { videoId: videoId(3), at: 100 },
      rejections: [{ videoId: videoId(2), at: 200 }],
    });
    expect(store.getSetting('latencyMs')).toBe(80);
    expect(store.describe().userVersion).toBe(SCHEMA_VERSION);
  });
});

describe('a database from a newer version of the app', () => {
  it('is refused and left byte for byte as it was', () => {
    rawDatabase((db) => {
      db.pragma('journal_mode = DELETE');
      db.exec(`CREATE TABLE from_the_future (x TEXT); INSERT INTO from_the_future VALUES ('y');`);
      db.pragma('user_version = 99');
    });
    const before = sha256(file);
    const filesBefore = readdirSync(dir).sort();

    const error = openError();
    expect(error.problem).toBe('newer-version');
    expect(error.message).toMatch(/version 99/);

    expect(sha256(file)).toBe(before);
    expect(readdirSync(dir).sort()).toEqual(filesBefore);
  });

  it('in WAL mode, keeps its contents and its version', () => {
    rawDatabase((db) => {
      db.pragma('journal_mode = WAL');
      db.exec(`CREATE TABLE from_the_future (x TEXT); INSERT INTO from_the_future VALUES ('y');`);
      db.pragma('user_version = 7');
    });
    const before = sha256(file);
    expect(openError().problem).toBe('newer-version');
    expect(sha256(file)).toBe(before);

    const db = new Database(file, { readonly: true });
    toClose.push(db);
    expect(db.pragma('user_version', { simple: true })).toBe(7);
    expect(db.prepare(`SELECT x FROM from_the_future`).pluck().get()).toBe('y');
  });
});

describe('a damaged file', () => {
  it('that is not a database at all is moved aside and replaced', () => {
    writeFileSync(
      file,
      'this is not a database, but it is long enough to have a header'.repeat(20),
    );
    const before = sha256(file);

    const store = opened();
    expect(store.opened).toEqual({
      location: file,
      found: 'damaged',
      fromVersion: 0,
      recovery: {
        quarantinedAs: `${file}.corrupt-1`,
        salvaged: { pins: 0, rejections: 0, offsets: 0, songOptions: 0, settings: 0 },
      },
    });
    expect(sha256(`${file}.corrupt-1`)).toBe(before);
    store.setSetting('works', true);
    expect(store.getSetting('works')).toBe(true);
    expect(store.describe().journalMode).toBe('wal');
  });

  it('takes its WAL and shared-memory files with it, and never reuses a name', () => {
    writeFileSync(file, 'garbage'.repeat(200));
    writeFileSync(`${file}-wal`, 'old wal');
    writeFileSync(`${file}-shm`, 'old shm');
    writeFileSync(`${file}.corrupt-1`, 'an earlier one');

    const store = opened();
    expect(store.opened.recovery?.quarantinedAs).toBe(`${file}.corrupt-2`);
    expect(readFileSync(`${file}.corrupt-2-wal`, 'utf8')).toBe('old wal');
    // SQLite rebuilds the shared-memory index when it opens a WAL, so only its place matters.
    expect(readdirSync(dir)).toContain('vibes.sqlite3.corrupt-2-shm');
    expect(readFileSync(`${file}.corrupt-1`, 'utf8')).toBe('an earlier one');
  });

  it("with damage in a cache table keeps the user's pins, rejections, offsets, song options and settings", () => {
    const first = opened();
    const track = testTrack(1);
    first.pinVideo(track, videoId(1), 100);
    first.rejectVideo(track, videoId(2), 200);
    first.rejectVideo(testTrack(2), videoId(3), 300);
    first.setOffset(track, videoId(1), -4.25, 400);
    first.setOffset(testTrack(3), videoId(4), 0, 500);
    first.setOffset(testTrack(3), videoId(5), 7, 600);
    first.setSongOptions(track, { cover: true, lyrics: null, lyricsShiftSeconds: 0.5 }, 700);
    first.setSongOptions(testTrack(4), { cover: null, lyrics: false, lyricsShiftSeconds: 0 }, 800);
    first.setSetting('latencyMs', 80);
    first.setSetting('window', { x: 1, y: 2 });
    first.upsertVideoFacts(Array.from({ length: 300 }, (_, n) => testFacts(videoId(n), n)));
    first.close();
    // A row the app would never have written is skipped, and the others are copied.
    rawDatabase((db) => {
      db.prepare(`UPDATE offsets SET seconds = 1e9 WHERE video_id = ?`).run(videoId(5));
    });
    overwritePageOf(file, 'video_facts_by_age');

    const second = opened();
    expect(second.opened.found).toBe('damaged');
    expect(second.opened.recovery?.salvaged).toEqual({
      pins: 1,
      rejections: 2,
      offsets: 2,
      songOptions: 2,
      settings: 2,
    });
    expect(second.getOffset(track.uri, videoId(1))).toEqual({ seconds: -4.25, at: 400 });
    expect(second.getOffset(testTrack(3).uri, videoId(4))).toEqual({ seconds: 0, at: 500 });
    expect(second.getOffset(testTrack(3).uri, videoId(5))).toBeNull();
    expect(second.getSongOptions(track.uri)).toEqual({
      options: { cover: true, lyrics: null, lyricsShiftSeconds: 0.5 },
      at: 700,
    });
    expect(second.getSongOptions(testTrack(4).uri)?.options.lyrics).toBe(false);
    expect(second.getTrack(testTrack(3).uri)?.track).toEqual(testTrack(3));
    expect(second.getTrack(track.uri)).toMatchObject({
      track,
      pin: { videoId: videoId(1), at: 100 },
      rejections: [{ videoId: videoId(2), at: 200 }],
      candidates: [],
    });
    expect(second.getTrack(testTrack(2).uri)?.rejections).toEqual([
      { videoId: videoId(3), at: 300 },
    ]);
    expect(second.getSetting('window')).toEqual({ x: 1, y: 2 });
    expect(second.getVideoFacts([videoId(1)]).size).toBe(0);
  });

  it('is found when the database is opened again later', () => {
    opened().close();
    overwritePageOf(file, 'tracks');
    expect(opened().opened.found).toBe('damaged');
  });
});

describe('helpers', () => {
  it('recognises SQLite corruption errors by code', () => {
    expect(isCorruption({ code: 'SQLITE_CORRUPT' })).toBe(true);
    expect(isCorruption({ code: 'SQLITE_CORRUPT_INDEX' })).toBe(true);
    expect(isCorruption({ code: 'SQLITE_NOTADB' })).toBe(true);
    expect(isCorruption({ code: 'SQLITE_BUSY' })).toBe(false);
    expect(isCorruption(new Error('SQLITE_CORRUPT'))).toBe(false);
    expect(isCorruption(null)).toBe(false);
  });

  it('names quarantined files with the next free number', () => {
    expect(quarantineName(file)).toBe(`${file}.corrupt-1`);
    writeFileSync(`${file}.corrupt-1-wal`, '');
    expect(quarantineName(file)).toBe(`${file}.corrupt-2`);
  });
});

/** Fills the root page of a table or index with junk, as a failing disk might. */
function overwritePageOf(path: string, name: string): void {
  const db = new Database(path, { readonly: true });
  const page = db
    .prepare<[string], number>(`SELECT rootpage FROM sqlite_schema WHERE name = ?`)
    .pluck()
    .get(name);
  const pageSize = db.pragma('page_size', { simple: true }) as number;
  db.close();
  if (page === undefined) throw new Error(`no ${name} in the test database`);
  const fd = openSync(path, 'r+');
  writeSync(fd, Buffer.alloc(pageSize, 0xab), 0, pageSize, (page - 1) * pageSize);
  closeSync(fd);
}

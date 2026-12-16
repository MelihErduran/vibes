/**
 * Opening the SQLite database: settings, the version check, migrations, and what happens to a
 * damaged file. better-sqlite3 was chosen in the brief and kept in D-016.
 *
 * - Settings: WAL (readers never wait for the writer, and a crash cannot leave a half-written
 *   transaction), `synchronous = NORMAL` (WAL stays consistent through a power cut; at worst
 *   the last transactions before it are lost), foreign keys on, and a busy timeout.
 * - A file written by a newer version of the app (`user_version` above SCHEMA_VERSION) is
 *   refused with `StoreOpenError('newer-version')` and left exactly as it was: it is looked at
 *   through a read-only connection, which can neither write nor checkpoint, and closed. The app
 *   then runs on a memory store for the session (`app-store.ts`).
 * - A damaged file (not a database, or failing `PRAGMA quick_check`) is moved aside, never
 *   deleted: `vibes.sqlite3` becomes `vibes.sqlite3.corrupt-1` (the next free number), with its
 *   `-wal` and `-shm` files, and a new database is started in its place. Most of what was in it
 *   is a cache that fills again as songs play, but pins, rejections, sync offsets and settings
 *   are the user's, so `salvage.ts` copies whatever of them can still be read into the new
 *   database, and the moved file stays for anyone who wants to try harder (`sqlite3 .recover`).
 *
 * Damage that appears while the app runs (a failing disk, say) is not handled here: statements
 * throw, and the next launch's check moves the file aside.
 */
import { existsSync, renameSync } from 'node:fs';
import Database from 'better-sqlite3';
import { MIGRATIONS, migrate, userVersionOf, type Migration } from './schema';

/** better-sqlite3's name for a database that lives in memory only. */
export const MEMORY = ':memory:';

/**
 * How long a statement waits for a lock held by another connection before it fails. vibes has
 * one connection (the app holds a single-instance lock, `src/main/index.ts`), so this only matters
 * if something else opens the file, such as the sqlite3 shell. better-sqlite3 waits on the main
 * thread, which freezes the app, so keep it short: a stuck lock should be an error, not a hang.
 */
export const BUSY_TIMEOUT_MS = 1_000;

export type OpenProblem =
  /** The file was written by a newer version of vibes. It has not been touched. */
  | 'newer-version'
  /** The file or its folder cannot be opened or read (permissions, a full disk). */
  | 'cannot-open'
  /** A migration failed. The database stays at the last version that succeeded. */
  | 'migration-failed'
  /** The file is damaged and could not be moved aside, or no new database could be started. */
  | 'cannot-recover';

/** Opening failed. The message names no file contents; `cause` has SQLite's own error. */
export class StoreOpenError extends Error {
  readonly problem: OpenProblem;

  constructor(problem: OpenProblem, message: string, options?: ErrorOptions) {
    super(`store: ${message}`, options);
    this.name = 'StoreOpenError';
    this.problem = problem;
  }
}

export interface OpenedDatabase {
  db: Database.Database;
  /** What was at `location` before: nothing (or an empty file), an older or the current schema, or a damaged file. */
  found: 'memory' | 'nothing' | 'older' | 'current' | 'damaged';
  /** The schema version found; 0 for a new database, and for one that replaced a damaged file. */
  fromVersion: number;
  /** Where a damaged file was moved to; null otherwise. */
  quarantinedAs: string | null;
}

/** Opens (creating if needed) and migrates the database at `location`, a file or MEMORY. */
export function openDatabase(
  location: string,
  migrations: readonly Migration[] = MIGRATIONS,
): OpenedDatabase {
  if (location === MEMORY) {
    const db = new Database(MEMORY, { timeout: BUSY_TIMEOUT_MS });
    configure(db);
    migrateOrThrow(db, migrations);
    return { db, found: 'memory', fromVersion: 0, quarantinedAs: null };
  }

  let fromVersion = 0;
  if (existsSync(location)) {
    const inspection = inspect(location, migrations.length);
    if (inspection.status === 'damaged') return recover(location, migrations);
    if (inspection.status === 'newer') {
      throw new StoreOpenError(
        'newer-version',
        `the database is at version ${String(inspection.version)}, newer than this app's ${String(migrations.length)}; it was left as it was`,
      );
    }
    fromVersion = inspection.version;
  }

  try {
    const db = openReadWrite(location, migrations);
    const found =
      fromVersion === 0 ? 'nothing' : fromVersion < migrations.length ? 'older' : 'current';
    return { db, found, fromVersion, quarantinedAs: null };
  } catch (error) {
    if (isCorruption(error)) return recover(location, migrations);
    throw error;
  }
}

/** True for SQLite's "this is not a database" and "the database is damaged" errors. */
export function isCorruption(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) return false;
  const { code } = error;
  return typeof code === 'string' && /^SQLITE_(CORRUPT|NOTADB)/.test(code);
}

/** `PRAGMA quick_check`: the checks of `integrity_check` that take linear time. */
export function passesQuickCheck(db: Database.Database): boolean {
  return db.pragma('quick_check(1)', { simple: true }) === 'ok';
}

/** The database file and the files SQLite keeps next to it, which belong with it. */
const SIDE_FILES = ['', '-wal', '-shm', '-journal'] as const;

/** Where the database at `file` would be moved to now: the first free `<file>.corrupt-<n>`. */
export function quarantineName(file: string): string {
  for (let n = 1; ; n += 1) {
    const candidate = `${file}.corrupt-${String(n)}`;
    if (!SIDE_FILES.some((suffix) => existsSync(candidate + suffix))) return candidate;
  }
}

type Inspection =
  | { status: 'readable'; version: number }
  | { status: 'newer'; version: number }
  | { status: 'damaged' };

/** Looks at an existing file without changing it. */
function inspect(file: string, latest: number): Inspection {
  let db: Database.Database | undefined;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true, timeout: BUSY_TIMEOUT_MS });
    const version = userVersionOf(db);
    if (!passesQuickCheck(db)) return { status: 'damaged' };
    return version > latest ? { status: 'newer', version } : { status: 'readable', version };
  } catch (error) {
    if (isCorruption(error)) return { status: 'damaged' };
    throw new StoreOpenError('cannot-open', 'the database file cannot be read', { cause: error });
  } finally {
    db?.close();
  }
}

function configure(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
}

function migrateOrThrow(db: Database.Database, migrations: readonly Migration[]): void {
  try {
    migrate(db, migrations);
  } catch (error) {
    if (isCorruption(error)) throw error;
    throw new StoreOpenError('migration-failed', 'a schema migration failed', { cause: error });
  }
}

function openReadWrite(file: string, migrations: readonly Migration[]): Database.Database {
  let db: Database.Database;
  try {
    db = new Database(file, { timeout: BUSY_TIMEOUT_MS });
  } catch (error) {
    throw new StoreOpenError('cannot-open', 'the database file cannot be opened', {
      cause: error,
    });
  }
  try {
    configure(db);
    migrateOrThrow(db, migrations);
    return db;
  } catch (error) {
    db.close();
    if (error instanceof StoreOpenError || isCorruption(error)) throw error;
    throw new StoreOpenError('cannot-open', 'the database cannot be set up', { cause: error });
  }
}

/** Moves a damaged database aside and starts a new one in its place. */
function recover(file: string, migrations: readonly Migration[]): OpenedDatabase {
  const quarantinedAs = quarantineName(file);
  try {
    for (const suffix of SIDE_FILES) {
      if (existsSync(file + suffix)) renameSync(file + suffix, quarantinedAs + suffix);
    }
  } catch (error) {
    throw new StoreOpenError('cannot-recover', 'a damaged database could not be moved aside', {
      cause: error,
    });
  }
  try {
    const db = openReadWrite(file, migrations);
    return { db, found: 'damaged', fromVersion: 0, quarantinedAs };
  } catch (error) {
    throw new StoreOpenError('cannot-recover', 'no new database could be started', {
      cause: error,
    });
  }
}

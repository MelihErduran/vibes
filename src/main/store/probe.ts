/**
 * The smoke check's look at the store (D-014; `src/main/smoke.ts`): proof that a build, the
 * packaged app above all, can load better-sqlite3's native module and keep data in a real file
 * (D-016: the `.node` file has to be unpacked from the asar).
 *
 * It writes a setting through the store, reads it back through a second, read-only connection
 * to the file (so the row really reached the file, through the WAL), and deletes it again. It
 * also says which native binary the process loaded, as the operating system reports it.
 */
import Database from 'better-sqlite3';
import type { AppStore } from './app-store';
import { SCHEMA_VERSION } from './schema';

const PROBE_KEY = 'smoke.probe';

export interface StoreProbe {
  ok: boolean;
  /** What went wrong, in a few words; null when `ok`. */
  problem: string | null;
  persistent: boolean;
  /** What opening found: `nothing`, `older`, `current`, `damaged`, or `memory`. */
  found: string;
  userVersion: number | null;
  /** `wal` for a working file. */
  journalMode: string | null;
  sqliteVersion: string | null;
  /**
   * The better-sqlite3 binary this process loaded, from the Resources folder of the app (or
   * from `node_modules`) on. In a packaged app it must be under `app.asar.unpacked`.
   */
  nativeModule: string | null;
}

/** `token` is any value unique to this run, so an old row cannot pass for the new one. */
export function probeStore({ store, persistent }: AppStore, token: string): StoreProbe {
  const probe: StoreProbe = {
    ok: false,
    problem: null,
    persistent,
    found: store.opened.found,
    userVersion: null,
    journalMode: null,
    sqliteVersion: null,
    nativeModule: null,
  };
  try {
    const description = store.describe();
    probe.userVersion = description.userVersion;
    probe.journalMode = description.journalMode;
    probe.sqliteVersion = description.sqliteVersion;
    probe.nativeModule = loadedSqliteBinary();

    store.setSetting(PROBE_KEY, { token });
    const readBack = persistent ? readSettingFromFile(store.opened.location) : null;
    store.deleteSetting(PROBE_KEY);

    if (!persistent) probe.problem = 'the store is in memory, not in its file';
    else if (readBack !== JSON.stringify({ token })) probe.problem = 'the row did not read back';
    else if (probe.journalMode !== 'wal') probe.problem = 'the database is not in WAL mode';
    else if (probe.userVersion !== SCHEMA_VERSION) probe.problem = 'the schema is not current';
  } catch (error) {
    probe.problem = error instanceof Error ? error.message : 'the probe threw';
  }
  probe.ok = probe.problem === null;
  return probe;
}

function readSettingFromFile(file: string): unknown {
  const reader = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return reader
      .prepare<[string]>('SELECT value FROM settings WHERE key = ?')
      .pluck()
      .get(PROBE_KEY);
  } finally {
    reader.close();
  }
}

/** The loaded better-sqlite3 binary as the process report lists it, shortened; null if none. */
export function loadedSqliteBinary(): string | null {
  try {
    const report = process.report.getReport() as { sharedObjects?: unknown };
    const objects = Array.isArray(report.sharedObjects) ? (report.sharedObjects as unknown[]) : [];
    const binary = objects.find(
      (path): path is string =>
        typeof path === 'string' && path.endsWith('.node') && path.includes('better-sqlite3'),
    );
    if (binary === undefined) return null;
    const resources = '/Contents/Resources/';
    const inApp = binary.indexOf(resources);
    if (inApp !== -1) return binary.slice(inApp + resources.length);
    const inModules = binary.indexOf('/node_modules/');
    return inModules === -1 ? binary : binary.slice(inModules + 1);
  } catch {
    return null;
  }
}

/**
 * The app's own store: `<userData>/vibes.sqlite3` (docs/BRIEF.md, "Architecture": SQLite in
 * userData).
 *
 * When the file cannot be used, the app still runs: this session's store lives in memory, and
 * the file is left as it was. That covers a file from a newer version of vibes (it must not be
 * changed, or going back to that version would lose data), a folder that cannot be written, and
 * a migration that failed. A damaged file is not one of these: `database.ts` moves it aside and
 * starts a new one, and that store is on disk again.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { MEMORY, StoreOpenError, type OpenProblem } from './database';
import { openSqliteStore, type OpenedStore, type SqliteStoreOptions } from './sqlite-store';

export const STORE_FILE_NAME = 'vibes.sqlite3';

export interface AppStore {
  store: OpenedStore;
  /** False when the file could not be used and this session's store lives in memory. */
  persistent: boolean;
  /** Why the file could not be used; null when it is in use. `failed`: an unexpected error. */
  problem: OpenProblem | 'failed' | null;
}

export function openAppStore(userDataDir: string, options: SqliteStoreOptions = {}): AppStore {
  try {
    mkdirSync(userDataDir, { recursive: true });
    const store = openSqliteStore(join(userDataDir, STORE_FILE_NAME), options);
    return { store, persistent: true, problem: null };
  } catch (error) {
    const problem = error instanceof StoreOpenError ? error.problem : 'failed';
    return { store: openSqliteStore(MEMORY, options), persistent: false, problem };
  }
}

/**
 * A line for the log when opening the store went other than plainly, or null. It names no file
 * contents, only what happened.
 */
export function describeOpening({ store, problem }: AppStore): string | null {
  if (problem !== null) {
    return `vibes: the store file could not be used (${problem}); this session keeps matches in memory only`;
  }
  const { recovery } = store.opened;
  if (recovery === null) return null;
  const { pins, rejections, offsets, settings } = recovery.salvaged;
  return (
    'vibes: the store file was damaged; it was moved aside and a new one started ' +
    `(${String(pins)} pins, ${String(rejections)} rejections, ${String(offsets)} sync offsets ` +
    `and ${String(settings)} settings copied over)`
  );
}

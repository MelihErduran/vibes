import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openAppStore, type AppStore } from './app-store';
import { MEMORY } from './database';
import { loadedSqliteBinary, probeStore } from './probe';
import { SCHEMA_VERSION } from './schema';
import { openSqliteStore } from './sqlite-store';

let dir: string;
const stores: AppStore[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibes-probe-test-'));
});

afterEach(() => {
  for (const { store } of stores.splice(0)) store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('probeStore', () => {
  it('passes for a store in its file, and leaves nothing behind', () => {
    const appStore = openAppStore(dir);
    stores.push(appStore);
    const probe = probeStore(appStore, 'run-1');
    expect(probe).toEqual({
      ok: true,
      problem: null,
      persistent: true,
      found: 'nothing',
      userVersion: SCHEMA_VERSION,
      journalMode: 'wal',
      sqliteVersion: expect.stringMatching(/^3\./) as unknown,
      nativeModule: expect.stringMatching(/better-sqlite3.*\.node$/) as unknown,
    });
    expect(appStore.store.getSetting('smoke.probe')).toBeUndefined();
  });

  it('fails for a store that lives in memory', () => {
    const appStore: AppStore = {
      store: openSqliteStore(MEMORY),
      persistent: false,
      problem: 'newer-version',
    };
    stores.push(appStore);
    const probe = probeStore(appStore, 'run-2');
    expect(probe).toMatchObject({ ok: false, persistent: false, found: 'memory' });
    expect(probe.problem).toMatch(/memory/);
  });

  it('fails, without throwing, for a store that has been closed', () => {
    const appStore = openAppStore(dir);
    appStore.store.close();
    expect(probeStore(appStore, 'run-3')).toMatchObject({ ok: false });
  });
});

describe('loadedSqliteBinary', () => {
  it('names the binary from node_modules on, once one is loaded', () => {
    openSqliteStore(MEMORY).close();
    expect(loadedSqliteBinary()).toMatch(/^node_modules\/better-sqlite3\/.*\.node$/);
  });
});

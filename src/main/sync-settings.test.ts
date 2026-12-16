import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_SYNC_SETTINGS, MAX_OUTPUT_LATENCY_SECONDS, type SyncSettings } from '@shared/sync';
import { MEMORY } from './store/database';
import { openSqliteStore, type OpenedStore } from './store/sqlite-store';
import type { Store } from './store/store';
import { createSyncSettings, SYNC_SETTINGS_KEY } from './sync-settings';

const stores: OpenedStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function memoryStore(): OpenedStore {
  const store = openSqliteStore(MEMORY);
  stores.push(store);
  return store;
}

function owner(store: Pick<Store, 'getSetting' | 'setSetting'> = memoryStore()) {
  const changes: SyncSettings[] = [];
  const settings = createSyncSettings({
    store,
    onChange: (next) => {
      changes.push(next);
    },
  });
  return { settings, changes };
}

describe('createSyncSettings', () => {
  it('starts from the defaults when nothing is stored', () => {
    const { settings, changes } = owner();
    expect(settings.current()).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(changes).toEqual([]);
  });

  it('stores a new latency in whole milliseconds, and says so once', () => {
    const store = memoryStore();
    const { settings, changes } = owner(store);
    expect(settings.setOutputLatency(0.18049)).toBe(true);
    expect(settings.current()).toEqual({ outputLatencySeconds: 0.18 });
    expect(store.getSetting(SYNC_SETTINGS_KEY)).toEqual({ outputLatencySeconds: 0.18 });

    // The same value again is no change.
    expect(settings.setOutputLatency(0.1804)).toBe(true);
    expect(changes).toEqual([{ outputLatencySeconds: 0.18 }]);

    expect(settings.setOutputLatency(0)).toBe(true);
    expect(changes).toEqual([{ outputLatencySeconds: 0.18 }, { outputLatencySeconds: 0 }]);
  });

  it('finds what was stored when it starts again', () => {
    const store = memoryStore();
    owner(store).settings.setOutputLatency(MAX_OUTPUT_LATENCY_SECONDS);
    expect(owner(store).settings.current()).toEqual({
      outputLatencySeconds: MAX_OUTPUT_LATENCY_SECONDS,
    });
  });

  it('refuses a latency out of range, changing nothing', () => {
    const store = memoryStore();
    const { settings, changes } = owner(store);
    settings.setOutputLatency(0.2);
    for (const bad of [-0.001, MAX_OUTPUT_LATENCY_SECONDS + 0.001, Number.NaN, '0.1']) {
      expect(settings.setOutputLatency(bad as number)).toBe(false);
    }
    expect(settings.current()).toEqual({ outputLatencySeconds: 0.2 });
    expect(store.getSetting(SYNC_SETTINGS_KEY)).toEqual({ outputLatencySeconds: 0.2 });
    expect(changes).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ['a latency out of range', { outputLatencySeconds: 40 }],
    ['a latency in a string', { outputLatencySeconds: '0.2' }],
    ['a bare number', 0.2],
    ['null', null],
  ])('reads %s as the defaults, and leaves it stored until the user sets one', (_name, value) => {
    const store = memoryStore();
    store.setSetting(SYNC_SETTINGS_KEY, value as never);
    const { settings } = owner(store);
    expect(settings.current()).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(store.getSetting(SYNC_SETTINGS_KEY)).toEqual(value);
  });

  it('keeps only the fields it knows of', () => {
    const store = memoryStore();
    store.setSetting(SYNC_SETTINGS_KEY, { outputLatencySeconds: 0.1, from: 'the future' });
    const { settings } = owner(store);
    expect(settings.current()).toEqual({ outputLatencySeconds: 0.1 });
    settings.setOutputLatency(0.25);
    expect(store.getSetting(SYNC_SETTINGS_KEY)).toEqual({ outputLatencySeconds: 0.25 });
  });

  it('runs on the defaults when the store cannot be read', () => {
    const { settings } = owner({
      getSetting: () => {
        throw new Error('SQLITE_IOERR');
      },
      setSetting: () => undefined,
    });
    expect(settings.current()).toEqual(DEFAULT_SYNC_SETTINGS);
  });

  it('changes nothing when the store cannot be written', () => {
    const store = memoryStore();
    const { settings, changes } = owner({
      getSetting: (key) => store.getSetting(key),
      setSetting: () => {
        throw new Error('SQLITE_FULL');
      },
    });
    expect(settings.setOutputLatency(0.2)).toBe(false);
    expect(settings.current()).toEqual(DEFAULT_SYNC_SETTINGS);
    expect(changes).toEqual([]);
  });
});

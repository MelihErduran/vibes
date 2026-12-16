import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeOpening, openAppStore, STORE_FILE_NAME, type AppStore } from './app-store';
import { testTrack, videoId } from './test-data';

let dir: string;
const stores: AppStore[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibes-app-store-test-'));
});

afterEach(() => {
  for (const { store } of stores.splice(0)) store.close();
  rmSync(dir, { recursive: true, force: true });
});

function open(userData = dir): AppStore {
  const appStore = openAppStore(userData);
  stores.push(appStore);
  return appStore;
}

describe('openAppStore', () => {
  it('keeps the store in userData/vibes.sqlite3', () => {
    const appStore = open();
    expect(STORE_FILE_NAME).toBe('vibes.sqlite3');
    expect(appStore).toMatchObject({ persistent: true, problem: null });
    expect(appStore.store.opened.location).toBe(join(dir, 'vibes.sqlite3'));
    expect(describeOpening(appStore)).toBeNull();
  });

  it('creates the userData folder if it is not there yet', () => {
    const appStore = open(join(dir, 'not', 'yet'));
    expect(appStore.persistent).toBe(true);
    appStore.store.setSetting('a', 1);
    expect(appStore.store.getSetting('a')).toBe(1);
  });

  it('falls back to memory for a file from a newer version, and leaves the file alone', () => {
    const file = join(dir, STORE_FILE_NAME);
    const db = new Database(file);
    db.pragma('user_version = 42');
    db.close();
    const before = createHash('sha256').update(readFileSync(file)).digest('hex');

    const appStore = open();
    expect(appStore).toMatchObject({ persistent: false, problem: 'newer-version' });
    expect(appStore.store.opened.found).toBe('memory');
    appStore.store.pinVideo(testTrack(1), videoId(1), 1);
    expect(appStore.store.getTrack(testTrack(1).uri)?.pin?.videoId).toBe(videoId(1));
    expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(before);

    const line = describeOpening(appStore);
    expect(line).toContain('newer-version');
    expect(line).not.toContain(dir);
  });

  it('says what a damaged file cost, without naming anything in it', () => {
    writeFileSync(join(dir, STORE_FILE_NAME), 'not a database '.repeat(100));
    const appStore = open();
    expect(appStore).toMatchObject({ persistent: true, problem: null });
    expect(appStore.store.opened.found).toBe('damaged');
    expect(describeOpening(appStore)).toBe(
      'vibes: the store file was damaged; it was moved aside and a new one started ' +
        '(0 pins, 0 rejections, 0 sync offsets and 0 settings copied over)',
    );
  });
});

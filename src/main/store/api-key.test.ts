import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_KEY_FILE_NAME, createApiKeyStore, type SafeStorageLike } from './api-key';

/** An invented key in the shape of a real one. */
const KEY = 'AIzaTESTtestTESTtestTESTtestTESTtest123';

/**
 * Stands in for Electron's safeStorage: reversible, and never leaves the plaintext readable in
 * its output. `decryptString` refuses what it did not encrypt, as a changed Keychain would.
 */
class FakeSafeStorage implements SafeStorageLike {
  available = true;
  failEncrypt = false;
  failDecrypt = false;

  isEncryptionAvailable(): boolean {
    return this.available;
  }

  encryptString(plainText: string): Buffer {
    if (this.failEncrypt) throw new Error('encryption failed');
    const body = Buffer.from(plainText, 'utf8').map((byte) => byte ^ 0x5a);
    return Buffer.concat([Buffer.from('v10'), body]);
  }

  decryptString(encrypted: Buffer): string {
    if (this.failDecrypt || encrypted.subarray(0, 3).toString() !== 'v10') {
      throw new Error('cannot decrypt');
    }
    return Buffer.from(encrypted.subarray(3).map((byte) => byte ^ 0x5a)).toString('utf8');
  }
}

let dir: string;
let safeStorage: FakeSafeStorage;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vibes-api-key-test-'));
  file = join(dir, API_KEY_FILE_NAME);
  safeStorage = new FakeSafeStorage();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const keys = () => createApiKeyStore({ userDataDir: dir, safeStorage });

describe('the YouTube API key', () => {
  it('is missing until set', () => {
    expect(keys().has()).toBe(false);
    expect(keys().get()).toEqual({ status: 'missing' });
  });

  it('is stored encrypted, owner-only, and read back for use', () => {
    expect(keys().set(`  ${KEY}\n`)).toBe('stored');
    expect(keys().has()).toBe(true);
    expect(keys().get()).toEqual({ status: 'present', key: KEY });

    const bytes = readFileSync(file);
    expect(bytes.includes(Buffer.from(KEY))).toBe(false);
    expect(bytes.toString('latin1')).not.toContain('AIza');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual([API_KEY_FILE_NAME]);
  });

  it('replaces a key, and clears it', () => {
    const store = keys();
    store.set(KEY);
    store.set(`${KEY}X`);
    expect(store.get()).toEqual({ status: 'present', key: `${KEY}X` });
    store.clear();
    expect(store.has()).toBe(false);
    expect(store.get()).toEqual({ status: 'missing' });
    expect(existsSync(file)).toBe(false);
    store.clear();
  });

  it('refuses an empty key and keeps the old one', () => {
    keys().set(KEY);
    expect(keys().set('   \n')).toBe('empty');
    expect(keys().get()).toEqual({ status: 'present', key: KEY });
  });

  it('refuses to store anything when encryption is not available', () => {
    safeStorage.available = false;
    expect(keys().set(KEY)).toBe('encryption-unavailable');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses when encryption fails, keeping the old key', () => {
    keys().set(KEY);
    safeStorage.failEncrypt = true;
    expect(keys().set('AIzaANOTHER')).toBe('encryption-unavailable');
    safeStorage.failEncrypt = false;
    expect(keys().get()).toEqual({ status: 'present', key: KEY });
  });

  it('reports a key it cannot decrypt as unreadable, not missing', () => {
    keys().set(KEY);
    safeStorage.failDecrypt = true;
    expect(keys().has()).toBe(true);
    expect(keys().get()).toEqual({ status: 'unreadable' });
    safeStorage.failDecrypt = false;
    safeStorage.available = false;
    expect(keys().get()).toEqual({ status: 'unreadable' });
  });

  it('says a write failed, and leaves nothing half-written', () => {
    const missing = join(dir, 'gone');
    const store = createApiKeyStore({ userDataDir: missing, safeStorage });
    expect(store.set(KEY)).toBe('write-failed');
    expect(existsSync(missing)).toBe(false);
  });

  it('never logs', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    const store = keys();
    store.set(KEY);
    store.get();
    safeStorage.failDecrypt = true;
    store.get();
    safeStorage.available = false;
    store.set(KEY);
    store.clear();
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});

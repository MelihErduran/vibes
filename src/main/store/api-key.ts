/**
 * The user's YouTube Data API key, kept encrypted with Electron's `safeStorage` (CLAUDE.md: "No
 * backend server. Bring-your-own API keys, stored with Electron `safeStorage`, never written to
 * the repo, logs, or the renderer"; docs/BRIEF.md, M5).
 *
 * Only the ciphertext is ever written, to its own file, `<userData>/youtube-api-key.bin`, with
 * owner-only permissions. Not in the database, because:
 *
 * - the database is mostly a cache: a damaged one is moved aside and started again
 *   (`database.ts`), and someone resetting their matches may delete it. The key should survive
 *   both;
 * - SQLite keeps deleted values in free pages and the WAL until they are reused, whereas
 *   clearing the key here removes the one file that held it;
 * - the key needs neither SQLite nor the store, so it works and is tested on its own.
 *
 * On macOS `safeStorage` encrypts with a key held in the login Keychain. If encryption is not
 * available, the key is not stored at all (there is no plaintext fallback) and `set` says so.
 * Neither the key nor anything derived from it appears in an error, a log line, or a return
 * value other than `get`'s. The module takes the `safeStorage`-like object as a parameter, so it
 * can be tested without Electron.
 */
import { renameSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const API_KEY_FILE_NAME = 'youtube-api-key.bin';

/** What vibes needs of Electron's `safeStorage`. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

/**
 * `stored`; `empty`: nothing but whitespace was given; `encryption-unavailable`: the operating
 * system offers no encryption now, so nothing was written; `write-failed`: the file could not be
 * written. On every outcome but `stored` an existing key is left as it was.
 */
export type SetApiKeyResult = 'stored' | 'empty' | 'encryption-unavailable' | 'write-failed';

export type ApiKeyRead =
  | { status: 'present'; key: string }
  | { status: 'missing' }
  /** There is a stored key, but it cannot be decrypted now (encryption unavailable, a changed Keychain, a damaged file). */
  | { status: 'unreadable' };

export interface ApiKeyStore {
  set(key: string): SetApiKeyResult;
  /** A key is stored. Does not decrypt it (on macOS decrypting may ask for the Keychain). */
  has(): boolean;
  /** The key, decrypted, for a request that needs it now. Not cached. */
  get(): ApiKeyRead;
  clear(): void;
}

export function createApiKeyStore(options: {
  userDataDir: string;
  safeStorage: SafeStorageLike;
}): ApiKeyStore {
  const file = join(options.userDataDir, API_KEY_FILE_NAME);
  const { safeStorage } = options;

  return {
    set(key) {
      const trimmed = key.trim();
      if (trimmed === '') return 'empty';
      let ciphertext: Buffer;
      try {
        if (!safeStorage.isEncryptionAvailable()) return 'encryption-unavailable';
        ciphertext = safeStorage.encryptString(trimmed);
      } catch {
        return 'encryption-unavailable';
      }
      // Written next to the target and renamed over it, so a crash leaves the old key or the
      // new one, never half of one.
      const partial = `${file}.partial`;
      try {
        writeFileSync(partial, ciphertext, { mode: 0o600 });
        renameSync(partial, file);
        return 'stored';
      } catch {
        try {
          rmSync(partial, { force: true });
        } catch {
          // Only ciphertext, and the next `set` overwrites it.
        }
        return 'write-failed';
      }
    },

    has() {
      const stat = statSync(file, { throwIfNoEntry: false });
      return stat !== undefined && stat.isFile() && stat.size > 0;
    },

    get() {
      let ciphertext: Buffer;
      try {
        ciphertext = readFileSync(file);
      } catch {
        return { status: 'missing' };
      }
      if (ciphertext.length === 0) return { status: 'missing' };
      try {
        if (!safeStorage.isEncryptionAvailable()) return { status: 'unreadable' };
        const key = safeStorage.decryptString(ciphertext);
        return key === '' ? { status: 'unreadable' } : { status: 'present', key };
      } catch {
        return { status: 'unreadable' };
      }
    },

    clear() {
      rmSync(file, { force: true });
    },
  };
}

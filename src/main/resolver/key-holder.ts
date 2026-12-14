/**
 * The YouTube API key as the resolver service holds it (CLAUDE.md: keys are "never written to
 * the repo, logs, or the renderer").
 *
 * The key is decrypted once, the first time a request needs it, and then kept in this closure
 * only: on macOS decrypting can involve the Keychain, which is not something to do per request.
 * Until then the service knows only whether a key is stored (`ApiKeyStore.has`, no decrypting).
 * A stored key wins over the fallback from the environment (D-029). When YouTube refuses the
 * key, that key is not used again; a new key, or clearing the stored one, ends that.
 *
 * Nothing here puts the key into a return value other than `key()`'s, an error or a log line.
 */
import type { ApiKeyStatus, SetApiKeyResult } from '@shared/match';
import type { ApiKeyStore } from '../store/api-key';

export interface KeyHolder {
  /** What the UI is told. Never decrypts. */
  status(): ApiKeyStatus;
  /** Whether a request could be sent: there is a key YouTube has not refused. Never decrypts. */
  available(): boolean;
  /** The key for a request, or null when there is none or it was refused. */
  key(): string | null;
  /** YouTube refused `key`. */
  reject(key: string): void;
  set(key: string): SetApiKeyResult;
  clear(): void;
}

/** The stored key: not decrypted yet (only whether there is one is known), or read. */
type Stored = { read: false; exists: boolean } | { read: true; key: string | null };

export function createKeyHolder(apiKeys: ApiKeyStore, fallbackApiKey: string | null): KeyHolder {
  const fallback = fallbackApiKey?.trim() ?? '';
  const fallbackKey = fallback === '' ? null : fallback;
  let stored: Stored = { read: false, exists: hasKey(apiKeys) };
  let refused: string | null = null;

  const effective = (): string | null => {
    if (!stored.read) {
      let key: string | null = null;
      try {
        const read = apiKeys.get();
        if (read.status === 'present') key = read.key;
      } catch {
        // An unreadable key is no key: the user is asked for one again.
      }
      stored = { read: true, key };
    }
    return stored.key ?? fallbackKey;
  };

  const status = (): ApiKeyStatus => {
    if (!stored.read) return stored.exists || fallbackKey !== null ? 'present' : 'missing';
    const key = stored.key ?? fallbackKey;
    if (key === null) return 'missing';
    return key === refused ? 'rejected' : 'present';
  };

  return {
    status,
    available: () => status() === 'present',
    key() {
      const key = effective();
      return key === null || key === refused ? null : key;
    },
    reject(key) {
      refused = key;
    },
    set(key) {
      let result: ReturnType<ApiKeyStore['set']>;
      try {
        result = apiKeys.set(key);
      } catch {
        result = 'write-failed';
      }
      if (result !== 'stored') return { ok: false, reason: result };
      // What the store encrypted: the same trimmed text. Kept so it need not be decrypted again.
      stored = { read: true, key: key.trim() };
      return { ok: true };
    },
    clear() {
      try {
        apiKeys.clear();
      } catch {
        // The file stays behind, but this run no longer uses the key, as the user asked.
      }
      stored = { read: true, key: null };
    },
  };
}

function hasKey(apiKeys: ApiKeyStore): boolean {
  try {
    return apiKeys.has();
  } catch {
    return false;
  }
}

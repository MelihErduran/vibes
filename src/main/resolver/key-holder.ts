/**
 * The YouTube API key as the resolver service holds it (CLAUDE.md: keys are "never written to
 * the repo, logs, or the renderer").
 *
 * The key is decrypted once, the first time a request needs it, and then kept in this closure
 * only: on macOS decrypting can involve the Keychain, which is not something to do per request.
 * Until then the service knows only whether a key is stored (`ApiKeyStore.has`, no decrypting).
 * A stored key wins over the fallback from the environment (D-029). When YouTube refuses the
 * key, that key is not used again; a new key, clearing the stored one, or the user's "check
 * again" ends that. When YouTube answers a request made with it, the key `works` (D-069).
 *
 * Nothing here puts the key into a return value other than `key()`'s, an error or a log line.
 */
import type { ApiKeyRefusal, ApiKeyStatus, SetApiKeyResult } from '@shared/match';
import type { ApiKeyStore } from '../store/api-key';

/** Storing a key: done, or why not. What YouTube makes of it is the service's to ask. */
export type StoreKeyResult = { ok: true } | Extract<SetApiKeyResult, { ok: false }>;

export interface KeyHolder {
  /** What the UI is told. Never decrypts. */
  status(): ApiKeyStatus;
  /** Why YouTube refused the key: set exactly when `status()` is `rejected`. */
  refusal(): ApiKeyRefusal | null;
  /** Whether a request could be sent: there is a key YouTube has not refused. Never decrypts. */
  available(): boolean;
  /** The key for a request, or null when there is none or it was refused. */
  key(): string | null;
  /** YouTube refused `key`, for `why`. */
  reject(key: string, why: ApiKeyRefusal): void;
  /** YouTube answered a request made with `key`. True if that is news. */
  confirm(key: string): boolean;
  /** Forget that YouTube refused the key in use, so that it may be tried once more. */
  forgetRefusal(): void;
  set(key: string): StoreKeyResult;
  clear(): void;
}

/** The stored key: not decrypted yet (only whether there is one is known), or read. */
type Stored = { read: false; exists: boolean } | { read: true; key: string | null };

export function createKeyHolder(apiKeys: ApiKeyStore, fallbackApiKey: string | null): KeyHolder {
  const fallback = fallbackApiKey?.trim() ?? '';
  const fallbackKey = fallback === '' ? null : fallback;
  let stored: Stored = { read: false, exists: hasKey(apiKeys) };
  let refused: { key: string; why: ApiKeyRefusal } | null = null;
  let confirmed: string | null = null;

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
    if (key === refused?.key) return 'rejected';
    return key === confirmed ? 'works' : 'present';
  };

  return {
    status,
    refusal: () => (status() === 'rejected' ? (refused?.why ?? null) : null),
    available: () => {
      const now = status();
      return now === 'present' || now === 'works';
    },
    key() {
      const key = effective();
      return key === null || key === refused?.key ? null : key;
    },
    reject(key, why) {
      refused = { key, why };
      if (confirmed === key) confirmed = null;
    },
    confirm(key) {
      if (confirmed === key) return false;
      confirmed = key;
      if (refused?.key === key) refused = null;
      return true;
    },
    forgetRefusal() {
      refused = null;
    },
    set(key): StoreKeyResult {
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

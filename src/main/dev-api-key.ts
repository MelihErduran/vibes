/**
 * The YouTube API key for development (docs/DECISIONS.md, D-029): in an unpackaged build, and
 * only there, a key in the environment variable `VIBES_YOUTUBE_API_KEY` stands in while none is
 * stored. It usually comes from `.env.local` at the top of the repository, which git ignores.
 *
 * A packaged app never reads it: there the key is the one the user entered, kept encrypted
 * (src/main/store/api-key.ts). The key goes to the resolver service and nowhere else, and is
 * never logged.
 */
import { join } from 'node:path';

export const DEV_API_KEY_VARIABLE = 'VIBES_YOUTUBE_API_KEY';
export const DEV_ENV_FILE = '.env.local';

export interface DevApiKeyOptions {
  packaged: boolean;
  /** The app's folder: the top of the repository in an unpackaged build. */
  appPath: string;
  env: Record<string, string | undefined>;
  /** `process.loadEnvFile`: adds a file's variables to the environment, keeping those already set. */
  loadEnvFile: (path: string) => void;
}

/** The key, or null when the build is packaged or there is none. */
export function readDevApiKey({
  packaged,
  appPath,
  env,
  loadEnvFile,
}: DevApiKeyOptions): string | null {
  if (packaged) return null;
  try {
    loadEnvFile(join(appPath, DEV_ENV_FILE));
  } catch {
    // No such file (or one that cannot be read): the variable may still be set by hand.
  }
  const key = env[DEV_API_KEY_VARIABLE]?.trim();
  return key === undefined || key === '' ? null : key;
}

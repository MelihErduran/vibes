import { describe, expect, it } from 'vitest';
import { DEV_API_KEY_VARIABLE, readDevApiKey } from './dev-api-key';

const KEY = 'made-up-key-for-tests';

function read(options: {
  packaged?: boolean;
  env?: Record<string, string | undefined>;
  file?: Record<string, string> | 'missing';
}) {
  const env = { ...options.env };
  const loaded: string[] = [];
  const key = readDevApiKey({
    packaged: options.packaged ?? false,
    appPath: '/repo',
    env,
    loadEnvFile: (path) => {
      loaded.push(path);
      if (options.file === undefined || options.file === 'missing') throw new Error('ENOENT');
      for (const [name, value] of Object.entries(options.file)) env[name] ??= value;
    },
  });
  return { key, loaded };
}

describe('readDevApiKey', () => {
  it('reads the key from .env.local at the top of the repository', () => {
    const { key, loaded } = read({ file: { [DEV_API_KEY_VARIABLE]: KEY } });
    expect(key).toBe(KEY);
    expect(loaded).toEqual(['/repo/.env.local']);
  });

  it('takes a key already in the environment when there is no file', () => {
    expect(read({ env: { [DEV_API_KEY_VARIABLE]: ` ${KEY}\n` }, file: 'missing' }).key).toBe(KEY);
  });

  it('is null without a key, and for a blank one', () => {
    expect(read({ file: 'missing' }).key).toBeNull();
    expect(read({ file: { [DEV_API_KEY_VARIABLE]: '   ' } }).key).toBeNull();
  });

  it('never reads anything in a packaged build', () => {
    const { key, loaded } = read({
      packaged: true,
      env: { [DEV_API_KEY_VARIABLE]: KEY },
      file: { [DEV_API_KEY_VARIABLE]: KEY },
    });
    expect(key).toBeNull();
    expect(loaded).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { HELP_TOPICS } from '@shared/ipc';
import { KEY_GUIDE } from './settings-text';

describe('the way to a YouTube key', () => {
  it('has three steps, in order, each opening its own page by name', () => {
    expect(KEY_GUIDE.map(({ topic }) => topic)).toEqual([
      'cloud-project',
      'cloud-enable-api',
      'cloud-credentials',
    ]);
    for (const { topic } of KEY_GUIDE) expect(HELP_TOPICS).toContain(topic);
    expect(new Set(KEY_GUIDE.map(({ button }) => button)).size).toBe(KEY_GUIDE.length);
  });
});

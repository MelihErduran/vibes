import { describe, expect, it } from 'vitest';
import { HELP_TOPICS } from '@shared/ipc';
import { CREDIT_LINKS, POLICY_LINKS, PROJECT_LINKS, versionLine } from './about-text';

describe('the About window', () => {
  it('links to what YouTube’s policies ask for, and to every source it credits', () => {
    const topics = [...POLICY_LINKS, ...CREDIT_LINKS, ...PROJECT_LINKS].map(({ topic }) => topic);
    expect(topics).toEqual(
      expect.arrayContaining(['privacy-policy', 'youtube-terms', 'google-privacy']),
    );
    expect(topics).toEqual(
      expect.arrayContaining(['theaudiodb', 'musicbrainz', 'wikidata', 'lrclib']),
    );
    for (const topic of topics) expect(HELP_TOPICS).toContain(topic);
    expect(new Set(topics).size).toBe(topics.length);
  });

  it('says which version this is, and when it is not the packaged app', () => {
    expect(versionLine({ version: '0.1.0', packaged: true })).toBe('Version 0.1.0');
    expect(versionLine({ version: '0.1.0', packaged: false })).toBe(
      'Version 0.1.0, development build',
    );
  });
});

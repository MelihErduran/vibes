import { describe, expect, it } from 'vitest';
import { HELP_TOPICS } from '@shared/ipc';
import { HELP_URLS, youtubeWatchUrl } from './help';

describe('the pages outside vibes', () => {
  it('has one for every topic the UI can name', () => {
    for (const topic of HELP_TOPICS) expect(HELP_URLS[topic]).toMatch(/^(https|x-apple\.\w+):/);
  });

  it('gives a video’s own page on youtube.com', () => {
    expect(youtubeWatchUrl('M7lc1UVf-VE')).toBe('https://www.youtube.com/watch?v=M7lc1UVf-VE');
  });

  it('gives no address for anything that is not a video id', () => {
    for (const text of [
      '',
      'short',
      'M7lc1UVf-VE&list=PL1',
      'M7lc1UVf-V/',
      'https://evil.example',
    ]) {
      expect(youtubeWatchUrl(text)).toBeNull();
    }
  });
});

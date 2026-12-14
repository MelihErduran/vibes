import { describe, expect, it } from 'vitest';
import { isEmbedDocumentRequest, withReferer } from './youtube-referer';

describe('isEmbedDocumentRequest', () => {
  it('matches the navigation of a frame to an embed page', () => {
    expect(
      isEmbedDocumentRequest({
        url: 'https://www.youtube.com/embed/M7lc1UVf-VE?enablejsapi=1&origin=vibes%3A%2F%2Fplayer',
        resourceType: 'subFrame',
      }),
    ).toBe(true);
    // An empty player (created before the first video is known) is still an embed page.
    expect(
      isEmbedDocumentRequest({
        url: 'https://www.youtube.com/embed/?enablejsapi=1',
        resourceType: 'subFrame',
      }),
    ).toBe(true);
  });

  it('leaves requests made from inside the player frame alone', () => {
    for (const resourceType of ['xhr', 'script', 'image', 'media', 'stylesheet', 'other']) {
      expect(
        isEmbedDocumentRequest({ url: 'https://www.youtube.com/embed/M7lc1UVf-VE', resourceType }),
      ).toBe(false);
    }
    expect(
      isEmbedDocumentRequest({
        url: 'https://www.youtube.com/youtubei/v1/player',
        resourceType: 'xhr',
      }),
    ).toBe(false);
  });

  it('ignores other paths, other hosts, and plain http', () => {
    const subFrame = (url: string) => isEmbedDocumentRequest({ url, resourceType: 'subFrame' });
    expect(subFrame('https://www.youtube.com/watch?v=M7lc1UVf-VE')).toBe(false);
    expect(subFrame('https://www.youtube.com/embedded/x')).toBe(false);
    expect(subFrame('https://www.youtube.com.evil.example/embed/x')).toBe(false);
    expect(subFrame('https://evil.example/embed/x')).toBe(false);
    expect(subFrame('http://www.youtube.com/embed/x')).toBe(false);
    expect(subFrame('not a url')).toBe(false);
  });

  it('does not apply to a top-level navigation', () => {
    expect(
      isEmbedDocumentRequest({
        url: 'https://www.youtube.com/embed/M7lc1UVf-VE',
        resourceType: 'mainFrame',
      }),
    ).toBe(false);
  });
});

describe('withReferer', () => {
  it('adds the header when there is none', () => {
    expect(withReferer({ Accept: '*/*' }, 'https://io.github.meliherduran.vibes/')).toEqual({
      Accept: '*/*',
      Referer: 'https://io.github.meliherduran.vibes/',
    });
  });

  it('replaces an existing header whatever its capitalisation', () => {
    const result = withReferer(
      { referer: 'http://localhost:5173/', 'User-Agent': 'x' },
      'https://io.github.meliherduran.vibes/',
    );
    expect(result).toEqual({ 'User-Agent': 'x', Referer: 'https://io.github.meliherduran.vibes/' });
  });

  it('does not mutate its input', () => {
    const headers = { Referer: 'old' };
    withReferer(headers, 'new');
    expect(headers).toEqual({ Referer: 'old' });
  });
});

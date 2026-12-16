import { describe, expect, it } from 'vitest';
import { track } from '../resolver/core/testing';
import { fakeHttp, noReply, reply } from '../resolver/sources/testing';
import { createLrclib, parseEntries, searchUrl } from './lrclib';

const SOKAK = track('Sokak Lambası (feat. Ayaz)', 'Gölge, Mert', 210);
const ENTRY = {
  id: 7,
  trackName: 'Sokak Lambası',
  artistName: 'Gölge',
  albumName: 'Gece',
  duration: 214,
  instrumental: false,
  plainLyrics: 'bir',
  syncedLyrics: '[00:01.00]bir',
};

describe('LRCLIB', () => {
  it('searches by the plain title and the main artist, and says which app asks', async () => {
    const http = fakeHttp(() => reply([ENTRY]));
    const answer = await createLrclib(http, '1.2.3').search(SOKAK);
    expect(answer).toEqual({
      ok: true,
      value: [
        {
          trackName: 'Sokak Lambası',
          artistName: 'Gölge',
          durationSeconds: 214,
          instrumental: false,
          plain: 'bir',
          synced: '[00:01.00]bir',
        },
      ],
    });
    const url = http.urls()[0];
    expect(url?.origin).toBe('https://lrclib.net');
    expect(Object.fromEntries(url?.searchParams ?? [])).toEqual({
      track_name: 'Sokak Lambası',
      artist_name: 'Gölge',
    });
    const agent = http.requests[0]?.headers?.['User-Agent'];
    expect(agent).toBe('vibes/1.2.3 (desktop app)');
    // The contact was chosen for the services that require one (D-029).
    expect(agent).not.toContain('github');
  });

  it('asks nothing for a song it cannot name', async () => {
    const http = fakeHttp(() => reply([]));
    const nameless = track('Sokak Lambası', '', 210, { albumArtist: '' });
    expect(searchUrl(nameless)).toBeNull();
    expect(await createLrclib(http, '1').search(nameless)).toEqual({ ok: true, value: [] });
    expect(http.requests).toEqual([]);
  });

  it('says what went wrong', async () => {
    const answers = [
      [reply(null, 503, 4_000), { kind: 'busy', retryAfterMs: 4_000 }],
      [reply({ message: 'no' }), { kind: 'unexpected', detail: 'lrclib: not a list' }],
      [reply([], 400), { kind: 'unexpected', detail: 'lrclib: HTTP 400' }],
      [noReply({ kind: 'offline' }), { kind: 'offline' }],
    ] as const;
    for (const [answer, failure] of answers) {
      const source = createLrclib(
        fakeHttp(() => answer),
        '1',
      );
      expect(await source.search(SOKAK)).toEqual({ ok: false, failure });
    }
  });

  it('leaves out what is not an entry, and reads odd fields as missing', () => {
    expect(
      parseEntries([
        null,
        3,
        { trackName: 'x' },
        { ...ENTRY, duration: 0, plainLyrics: ' ', syncedLyrics: 5 },
      ]),
    ).toEqual([
      {
        trackName: 'Sokak Lambası',
        artistName: 'Gölge',
        durationSeconds: null,
        instrumental: false,
        plain: null,
        synced: null,
      },
    ]);
  });
});

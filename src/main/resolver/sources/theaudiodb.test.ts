import { describe, expect, it } from 'vitest';
import { fakeHttp, noReply, reply } from './testing';
import { createTheAudioDb, parseSearchTrack } from './theaudiodb';

/** A `searchtrack.php` track as the spike recorded it, trimmed, with invented names. */
function track(more: Record<string, unknown> = {}) {
  return {
    idTrack: '30000001',
    idAlbum: '2000001',
    idArtist: '110001',
    idLyric: null,
    idIMVDB: null,
    strTrack: 'Sokak Lambası',
    strAlbum: 'Gece',
    strArtist: 'Gölge',
    strArtistAlternate: null,
    intDuration: '213000',
    strMusicVid: 'http://www.youtube.com/watch?v=testvid0001',
    strMusicBrainzID: '11111111-1111-4111-8111-111111111111',
    strMusicBrainzArtistID: '22222222-2222-4222-8222-222222222222',
    ...more,
  };
}

describe('parseSearchTrack', () => {
  it('reads the artist and the video link', () => {
    expect(parseSearchTrack({ track: [track()] })).toEqual({
      ok: true,
      value: { artistId: '110001', artistNames: ['Gölge'], videoId: 'testvid0001' },
    });
  });

  it('keeps the alternative spelling of the artist', () => {
    const result = parseSearchTrack({ track: [track({ strArtistAlternate: 'Golge' })] });
    expect(result).toMatchObject({ ok: true, value: { artistNames: ['Gölge', 'Golge'] } });
  });

  it.each([
    ['no link', null],
    ['an empty link', ''],
    ['a link elsewhere', 'https://vimeo.com/123456'],
  ])('has no video for %s', (_name, link) => {
    expect(parseSearchTrack({ track: [track({ strMusicVid: link })] })).toMatchObject({
      ok: true,
      value: { videoId: null },
    });
  });

  it('reads every YouTube link shape the field has held', () => {
    for (const link of [
      'https://www.youtube.com/watch?v=testvid0001',
      'www.youtube.com/watch?v=testvid0001',
      'https://youtu.be/testvid0001',
    ]) {
      expect(parseSearchTrack({ track: [track({ strMusicVid: link })] })).toMatchObject({
        ok: true,
        value: { videoId: 'testvid0001' },
      });
    }
  });

  it('is nothing found for {"track": null} and an empty list', () => {
    expect(parseSearchTrack({ track: null })).toEqual({ ok: true, value: null });
    expect(parseSearchTrack({ track: [] })).toEqual({ ok: true, value: null });
  });

  it('is unexpected for anything else', () => {
    for (const body of [undefined, {}, { track: 'none' }, { Message: 'Not found' }]) {
      expect(parseSearchTrack(body)).toMatchObject({ ok: false, failure: { kind: 'unexpected' } });
    }
    expect(parseSearchTrack({ track: [track({ strArtist: 5 })] })).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'theaudiodb searchtrack: track[0].strArtist' },
    });
  });
});

describe('createTheAudioDb', () => {
  it('asks searchtrack.php on the free key with the names as given', async () => {
    const http = fakeHttp(() => reply({ track: null }));
    const signal = new AbortController().signal;
    await createTheAudioDb(http).searchTrack('Gölge & Ayaz', "İstanbul'da", signal);
    const url = http.urls()[0];
    expect(url?.href.split('?')[0]).toBe(
      'https://www.theaudiodb.com/api/v1/json/123/searchtrack.php',
    );
    expect(url?.searchParams.get('s')).toBe('Gölge & Ayaz');
    expect(url?.searchParams.get('t')).toBe("İstanbul'da");
    expect(http.requests[0]?.signal).toBe(signal);
  });

  it('passes failures on and reads other statuses', async () => {
    const offline = fakeHttp(() => noReply({ kind: 'offline' }));
    expect(await createTheAudioDb(offline).searchTrack('a', 'b')).toEqual({
      ok: false,
      failure: { kind: 'offline' },
    });
    const missing = fakeHttp(() => reply({ Message: 'Not found' }, 404));
    expect(await createTheAudioDb(missing).searchTrack('a', 'b')).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'theaudiodb searchtrack: HTTP 404' },
    });
    const busy = fakeHttp(() => reply(undefined, 429, 60_000));
    expect(await createTheAudioDb(busy).searchTrack('a', 'b')).toEqual({
      ok: false,
      failure: { kind: 'busy', retryAfterMs: 60_000 },
    });
  });
});

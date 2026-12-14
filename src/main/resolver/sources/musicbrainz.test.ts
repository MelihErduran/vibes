import { describe, expect, it } from 'vitest';
import { parseTrack } from '../core';
import { track } from '../core/testing';
import {
  artistIdFor,
  createMusicBrainz,
  parseArtistLinks,
  parseRecordingLinks,
  parseRecordingSearch,
  pickRecordings,
  recordingQuery,
  type MbRecording,
} from './musicbrainz';
import { channelId, fakeHttp, mbid, reply } from './testing';

const GOLGE = mbid(1);
const OTHER = mbid(2);

/** A search result recording as the spike recorded it, trimmed, with invented names. */
function searched(
  id: string,
  title: string,
  more: {
    length?: number | null;
    disambiguation?: string | null;
    video?: boolean | null;
    artist?: [string, string];
  } = {},
) {
  const [artistId, artistName] = more.artist ?? [GOLGE, 'Gölge'];
  return {
    id,
    score: 100,
    'artist-credit-id': mbid(9),
    title,
    length: more.length ?? 213_000,
    disambiguation: more.disambiguation ?? null,
    video: more.video ?? null,
    'artist-credit': [
      {
        name: artistName,
        artist: { id: artistId, name: artistName, 'sort-name': artistName, aliases: [] },
      },
    ],
    'first-release-date': '2019-05',
    releases: [{ id: mbid(8), title: 'Gece', status: 'Official' }],
  };
}

/** A URL relationship as a lookup with `inc=url-rels` returns it. */
function urlRel(type: string, resource: string, ended = false, attributes: string[] = []) {
  return {
    type,
    'type-id': mbid(7),
    direction: 'forward',
    ended,
    begin: null,
    end: null,
    'target-type': 'url',
    attributes,
    url: { resource, id: mbid(6) },
  };
}

/** A recording relationship as `inc=recording-rels` returns it. */
function recordingRel(type: string, id: string, video: boolean, direction = 'forward') {
  return {
    type,
    direction,
    ended: false,
    'target-type': 'recording',
    attributes: [],
    recording: { id, title: 'Sokak Lambası', video, length: 214_000, disambiguation: '' },
  };
}

function value<T>(result: { ok: true; value: T } | { ok: false }): T {
  if (!result.ok) throw new Error('expected a value');
  return result.value;
}

describe('recordingQuery', () => {
  it('is the search D-032 measured, with phrases escaped', () => {
    expect(recordingQuery('Sokak Lambası', { name: 'Gölge' })).toBe(
      'recording:"Sokak Lambası" AND artist:"Gölge"',
    );
    expect(recordingQuery('Say "Hi" \\o/', { name: 'A "B"' })).toBe(
      'recording:"Say \\"Hi\\" \\\\o/" AND artist:"A \\"B\\""',
    );
  });

  it('names the artist by id when it is known', () => {
    expect(recordingQuery('Sokak Lambası', { id: GOLGE })).toBe(
      `recording:"Sokak Lambası" AND arid:${GOLGE}`,
    );
  });
});

describe('parseRecordingSearch', () => {
  it('reads recordings and their credits', () => {
    const body = {
      created: '2026-12-14T03:21:52.450Z',
      count: 2,
      offset: 0,
      recordings: [
        searched(mbid(3), 'Sokak Lambası', { disambiguation: 'radio edit' }),
        searched(mbid(4), 'Sokak Lambası', { video: true, length: null }),
      ],
    };
    expect(value(parseRecordingSearch(body))).toEqual([
      {
        id: mbid(3),
        title: 'Sokak Lambası',
        disambiguation: 'radio edit',
        lengthMs: 213_000,
        video: false,
        credits: [{ artistId: GOLGE, artistName: 'Gölge', creditedAs: 'Gölge' }],
      },
      {
        id: mbid(4),
        title: 'Sokak Lambası',
        disambiguation: '',
        lengthMs: 213_000,
        video: true,
        credits: [{ artistId: GOLGE, artistName: 'Gölge', creditedAs: 'Gölge' }],
      },
    ]);
  });

  it('is an empty answer when nothing was found', () => {
    expect(value(parseRecordingSearch({ count: 0, offset: 0, recordings: [] }))).toEqual([]);
  });

  it('leaves out a malformed recording, unless all are', () => {
    const broken = { ...searched(mbid(5), 'X'), id: 'not-an-mbid' };
    expect(
      value(parseRecordingSearch({ recordings: [broken, searched(mbid(3), 'Y')] })).map(
        (r) => r.id,
      ),
    ).toEqual([mbid(3)]);
    expect(parseRecordingSearch({ recordings: [broken] })).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'musicbrainz search: recordings[0].id' },
    });
    expect(parseRecordingSearch({ error: 'busy' })).toMatchObject({
      ok: false,
      failure: { kind: 'unexpected' },
    });
  });
});

describe('parseArtistLinks', () => {
  const official = channelId('golgeofficial');
  const topic = channelId('golgetopic');
  const vevo = channelId('golgevevo');

  it('reads the official channels, the Topic channel and the Wikidata item', () => {
    const body = {
      id: GOLGE,
      name: 'Gölge',
      relations: [
        urlRel('discogs', 'https://www.discogs.com/artist/1'),
        urlRel('youtube', `https://www.youtube.com/channel/${official}`),
        urlRel('youtube', `https://www.youtube.com/channel/${vevo}`, true),
        urlRel('youtube', 'https://www.youtube.com/@GolgeOfficial'),
        urlRel('youtube music', `https://music.youtube.com/browse/${topic}`),
        urlRel('free streaming', 'https://open.spotify.com/artist/x'),
        urlRel('wikidata', 'https://www.wikidata.org/wiki/Q123456'),
      ],
    };
    expect(value(parseArtistLinks(body))).toEqual({
      channelIds: [official],
      topicChannelIds: [topic],
      wikidataId: 'Q123456',
    });
  });

  it('never calls a Topic channel official', () => {
    const body = {
      relations: [
        urlRel('youtube', `https://www.youtube.com/channel/${topic}`),
        urlRel('youtube music', `https://music.youtube.com/channel/${topic}`),
      ],
    };
    expect(value(parseArtistLinks(body))).toEqual({
      channelIds: [],
      topicChannelIds: [topic],
      wikidataId: null,
    });
  });

  it('is empty for an artist with no links', () => {
    expect(value(parseArtistLinks({ id: GOLGE, relations: [] }))).toEqual({
      channelIds: [],
      topicChannelIds: [],
      wikidataId: null,
    });
  });

  it('is unexpected without a list of relationships', () => {
    expect(parseArtistLinks({ id: GOLGE })).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'musicbrainz artist: relations' },
    });
  });
});

describe('parseRecordingLinks', () => {
  it('reads videos on www.youtube.com and the music video recording', () => {
    const video = mbid(4);
    const body = {
      id: mbid(3),
      title: 'Sokak Lambası',
      video: false,
      relations: [
        urlRel('free streaming', 'https://www.youtube.com/watch?v=testvid0001', false, ['video']),
        urlRel('free streaming', 'https://music.youtube.com/watch?v=testvid0002'),
        urlRel('free streaming', 'https://www.youtube.com/watch?v=testvid0003', true),
        urlRel('streaming', 'https://www.youtube.com/watch?v=testvid0004'),
        urlRel('free streaming', 'https://open.spotify.com/track/x'),
        recordingRel('music video', video, true),
        recordingRel('remix', mbid(5), false, 'backward'),
      ],
    };
    expect(value(parseRecordingLinks(body))).toEqual({
      videoIds: ['testvid0001'],
      musicVideoIds: [video],
    });
  });

  it('does not take the audio recording a video recording points back to', () => {
    const body = { relations: [recordingRel('music video', mbid(3), false, 'backward')] };
    expect(value(parseRecordingLinks(body))).toEqual({ videoIds: [], musicVideoIds: [] });
  });

  it('leaves out a malformed relationship, unless all are', () => {
    const good = urlRel('free streaming', 'https://www.youtube.com/watch?v=testvid0001');
    expect(value(parseRecordingLinks({ relations: [{ url: {} }, good] })).videoIds).toEqual([
      'testvid0001',
    ]);
    expect(parseRecordingLinks({ relations: [{ type: 3 }] })).toMatchObject({
      ok: false,
      failure: { kind: 'unexpected', detail: 'musicbrainz recording: relations[0].type' },
    });
  });
});

describe('artistIdFor', () => {
  const recordings = value(
    parseRecordingSearch({
      recordings: [
        searched(mbid(5), 'Sokak Lambası', { artist: [OTHER, 'Gölgeler'] }),
        searched(mbid(3), 'Sokak Lambası'),
      ],
    }),
  );

  it('finds the credited artist in comparison form', () => {
    expect(artistIdFor(recordings, 'GÖLGE')).toBe(GOLGE);
    expect(artistIdFor(recordings, 'Golge')).toBe(GOLGE);
  });

  it('also by the name on the credit', () => {
    const credited: MbRecording[] = [
      {
        id: mbid(3),
        title: 'x',
        disambiguation: '',
        lengthMs: null,
        video: false,
        credits: [{ artistId: GOLGE, artistName: 'Gölge Band', creditedAs: 'Gölge' }],
      },
    ];
    expect(artistIdFor(credited, 'Gölge')).toBe(GOLGE);
  });

  it('is null when nobody of that name is credited', () => {
    expect(artistIdFor(recordings, 'Ayaz')).toBeNull();
    expect(artistIdFor(recordings, '')).toBeNull();
  });
});

describe('pickRecordings', () => {
  const recordings = (...list: ReturnType<typeof searched>[]) =>
    value(parseRecordingSearch({ recordings: list }));
  const studio = parseTrack(track('Sokak Lambası', 'Gölge', 214));

  it('takes the audio and the video recording of the song', () => {
    const found = recordings(
      searched(mbid(3), 'Sokak Lambası'),
      searched(mbid(4), 'Sokak Lambası', { video: true }),
    );
    expect(pickRecordings(found, studio, GOLGE)).toEqual({ audio: mbid(3), video: mbid(4) });
  });

  it('only takes recordings credited to the artist', () => {
    const found = recordings(searched(mbid(3), 'Sokak Lambası', { artist: [OTHER, 'Gölge'] }));
    expect(pickRecordings(found, studio, GOLGE)).toEqual({ audio: null, video: null });
  });

  it('only takes the same song', () => {
    const found = recordings(searched(mbid(3), 'Sokak Çocukları'));
    expect(pickRecordings(found, studio, GOLGE).audio).toBeNull();
  });

  it('never takes another version: a remix or a live recording is not the studio track', () => {
    const found = recordings(
      searched(mbid(3), 'Sokak Lambası (Kuzey remix)'),
      searched(mbid(4), 'Sokak Lambası', { disambiguation: 'live, 2019-05-01: Harbiye' }),
    );
    expect(pickRecordings(found, studio, GOLGE).audio).toBeNull();
  });

  it('takes the live recording for a live track', () => {
    const live = parseTrack(track('Sokak Lambası - Live at Harbiye', 'Gölge', 230));
    const found = recordings(
      searched(mbid(3), 'Sokak Lambası'),
      searched(mbid(4), 'Sokak Lambası', { disambiguation: 'live, 2019-05-01: Harbiye' }),
    );
    expect(pickRecordings(found, live, GOLGE).audio).toBe(mbid(4));
  });

  it('reads decorations as the same version', () => {
    const remaster = parseTrack(track('Sokak Lambası - Remastered 2021', 'Gölge', 214));
    const found = recordings(searched(mbid(3), 'Sokak Lambası', { disambiguation: 'radio edit' }));
    expect(pickRecordings(found, remaster, GOLGE).audio).toBe(mbid(3));
  });

  it('prefers the exact title, then the closest length, then the search order', () => {
    const found = recordings(
      searched(mbid(3), 'Sokak Lambası', { length: 300_000 }),
      searched(mbid(4), 'Sokak Lambası', { length: 215_000 }),
      searched(mbid(5), 'Sokak Lambası (Gece)', { length: 214_000 }),
      searched(mbid(6), 'Sokak Lambası', { length: 215_000 }),
    );
    expect(pickRecordings(found, studio, GOLGE).audio).toBe(mbid(4));
  });
});

describe('createMusicBrainz', () => {
  it('asks the search with the query, a limit and JSON', async () => {
    const http = fakeHttp(() => reply({ recordings: [] }));
    await createMusicBrainz(http).searchRecordings('recording:"A" AND artist:"B"');
    const url = http.urls()[0];
    expect(url?.pathname).toBe('/ws/2/recording');
    expect(url?.searchParams.get('query')).toBe('recording:"A" AND artist:"B"');
    expect(url?.searchParams.get('limit')).toBe('25');
    expect(url?.searchParams.get('fmt')).toBe('json');
  });

  it('looks up an artist and a recording with their relationships', async () => {
    const http = fakeHttp(() => reply({ relations: [] }));
    const mb = createMusicBrainz(http);
    await mb.artistLinks(GOLGE);
    await mb.recordingLinks(mbid(3));
    expect(http.requests.map((request) => request.url)).toEqual([
      `https://musicbrainz.org/ws/2/artist/${GOLGE}?inc=url-rels&fmt=json`,
      `https://musicbrainz.org/ws/2/recording/${mbid(3)}?inc=url-rels+recording-rels&fmt=json`,
    ]);
  });

  it('refuses an id that is not an MBID without asking', async () => {
    const http = fakeHttp(() => reply({ relations: [] }));
    const mb = createMusicBrainz(http);
    expect(await mb.artistLinks('../../artist')).toMatchObject({
      ok: false,
      failure: { kind: 'unexpected' },
    });
    expect(await mb.recordingLinks('x')).toMatchObject({ ok: false });
    expect(http.requests).toHaveLength(0);
  });

  it('reads statuses it has no use for', async () => {
    const http = fakeHttp(() => reply({ error: 'Invalid mbid.' }, 400));
    expect(await createMusicBrainz(http).artistLinks(GOLGE)).toEqual({
      ok: false,
      failure: { kind: 'unexpected', detail: 'musicbrainz artist: HTTP 400' },
    });
  });
});

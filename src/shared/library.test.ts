import { describe, expect, it } from 'vitest';
import {
  MAX_LIBRARY_SONGS,
  MAX_LIBRARY_VIDEOS,
  parseLibraryAnswer,
  parseLibraryChange,
  parseLibraryList,
  type LibrarySong,
  type LibrarySongDetail,
  type LibraryVideo,
} from './library';
import { MAX_MATCH_TEXT_LENGTH } from './match';
import { MAX_OFFSET_SECONDS } from './sync';

// Invented: no song and no video here is a real one.
const uri = (n: number): string => `spotify:track:${String(n).padStart(22, '0')}`;
const id = (n: number): string => `testvid${String(n).padStart(4, '0')}`;

const VIDEO: LibraryVideo = {
  videoId: id(1),
  title: 'Test Sanatçı - Deneme Şarkısı (Resmi Video)',
  channelTitle: 'Test Sanatçı',
  durationSeconds: 215,
  kind: 'music-video',
  standing: 'shown',
  pinned: false,
  offset: { seconds: 3.5, origin: 'user' },
};

const SONG: LibrarySong = {
  trackUri: uri(1),
  name: 'Deneme Şarkısı',
  artist: 'Test Sanatçı',
  album: 'Test Albüm',
  durationSeconds: 201,
  video: VIDEO,
  noVideo: null,
  choices: 2,
  cover: null,
  showsCover: false,
  edited: true,
  playing: false,
};

const NO_VIDEO: LibrarySong = { ...SONG, trackUri: uri(2), video: null, noVideo: 'nothing-found' };

const DETAIL: LibrarySongDetail = {
  ...SONG,
  videos: [
    VIDEO,
    { ...VIDEO, videoId: id(2), standing: 'available', offset: { seconds: 0, origin: 'guess' } },
    {
      videoId: id(3),
      title: null,
      channelTitle: null,
      durationSeconds: null,
      kind: null,
      standing: 'turned-down',
      pinned: false,
      offset: { seconds: 0, origin: 'guess' },
    },
  ],
};

describe('the list of songs', () => {
  it('is rebuilt from its known fields', () => {
    const sent = {
      songs: [{ ...SONG, more: 1, video: { ...VIDEO, more: 1 } }, NO_VIDEO],
      more: 0,
      extra: true,
    };
    expect(parseLibraryList(sent)).toEqual({ songs: [SONG, NO_VIDEO], more: 0 });
    expect(parseLibraryList({ songs: [], more: 3 })).toEqual({ songs: [], more: 3 });
  });

  it('takes a song that waits to be looked up: no video and no reason', () => {
    const waiting = { ...NO_VIDEO, noVideo: null };
    expect(parseLibraryList({ songs: [waiting], more: 0 })?.songs).toEqual([waiting]);
  });

  it.each([
    ['nothing', null],
    ['songs that are no list', { songs: {}, more: 0 }],
    ['no count of the rest', { songs: [] }],
    ['a count below 0', { songs: [], more: -1 }],
    ['the same song twice', { songs: [SONG, SONG], more: 0 }],
    [
      'more songs than a list holds',
      { songs: new Array(MAX_LIBRARY_SONGS + 1).fill(SONG), more: 0 },
    ],
    ['another kind of URI', { songs: [{ ...SONG, trackUri: 'spotify:episode:1' }], more: 0 }],
    ['a name that is no text', { songs: [{ ...SONG, name: 5 }], more: 0 }],
    [
      'a name longer than any',
      { songs: [{ ...SONG, artist: 'a'.repeat(MAX_MATCH_TEXT_LENGTH + 1) }], more: 0 },
    ],
    ['a length below 0', { songs: [{ ...SONG, durationSeconds: -1 }], more: 0 }],
    ['a video and a reason for none', { songs: [{ ...SONG, noVideo: 'quota' }], more: 0 }],
    ['an unknown reason', { songs: [{ ...NO_VIDEO, noVideo: 'gremlins' }], more: 0 }],
    ['a video that is no video', { songs: [{ ...SONG, video: 'testvid0001' }], more: 0 }],
    ['a video with a bad id', { songs: [{ ...SONG, video: { ...VIDEO, videoId: 'x' } }], more: 0 }],
    ['an unknown kind', { songs: [{ ...SONG, video: { ...VIDEO, kind: 'short' } }], more: 0 }],
    [
      'an unknown standing',
      { songs: [{ ...SONG, video: { ...VIDEO, standing: 'toString' } }], more: 0 },
    ],
    [
      'an offset past the limit',
      {
        songs: [
          {
            ...SONG,
            video: { ...VIDEO, offset: { seconds: MAX_OFFSET_SECONDS + 1, origin: 'user' } },
          },
        ],
        more: 0,
      },
    ],
    ['a cover that is neither yes, no nor no choice', { songs: [{ ...SONG, cover: 1 }], more: 0 }],
    ['choices that are no count', { songs: [{ ...SONG, choices: 1.5 }], more: 0 }],
    ['a flag left out', { songs: [{ ...SONG, playing: undefined }], more: 0 }],
  ])('refuses %s', (_name, value) => {
    expect(parseLibraryList(value)).toBeNull();
  });
});

describe('the answer to an action', () => {
  it('is the song with its videos, rebuilt from the known fields', () => {
    expect(parseLibraryAnswer({ ok: true, song: { ...DETAIL, more: 1 }, more: 1 })).toEqual({
      ok: true,
      song: DETAIL,
    });
  });

  it('or one of the refusals', () => {
    for (const reason of ['unknown-song', 'not-a-video', 'not-found', 'not-playable', 'failed']) {
      expect(parseLibraryAnswer({ ok: false, reason, song: DETAIL })).toEqual({
        ok: false,
        reason,
      });
    }
  });

  it.each([
    ['nothing', undefined],
    ['neither yes nor no', { ok: 1, song: DETAIL }],
    ['a refusal it does not know', { ok: false, reason: 'constructor' }],
    ['a refusal with no reason', { ok: false }],
    ['a song without its videos', { ok: true, song: SONG }],
    [
      'a video that does not fit',
      { ok: true, song: { ...DETAIL, videos: [{ ...VIDEO, pinned: 1 }] } },
    ],
    ['the same video twice', { ok: true, song: { ...DETAIL, videos: [VIDEO, VIDEO] } }],
    [
      'more videos than a song has',
      {
        ok: true,
        song: {
          ...DETAIL,
          videos: Array.from({ length: MAX_LIBRARY_VIDEOS + 1 }, (_, n) => ({
            ...VIDEO,
            videoId: id(n),
          })),
        },
      },
    ],
  ])('refuses %s', (_name, value) => {
    expect(parseLibraryAnswer(value)).toBeNull();
  });
});

describe('the news that a song changed', () => {
  it('names the song, or none for any of them', () => {
    expect(parseLibraryChange({ trackUri: uri(1), more: 1 })).toEqual({ trackUri: uri(1) });
    expect(parseLibraryChange({ trackUri: null })).toEqual({ trackUri: null });
  });

  it.each([
    ['nothing', null],
    ['no song at all', {}],
    ['another kind of URI', { trackUri: 'spotify:ad:1' }],
  ])('refuses %s', (_name, value) => {
    expect(parseLibraryChange(value)).toBeNull();
  });
});

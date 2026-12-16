import { describe, expect, it } from 'vitest';
import {
  coverShows,
  INITIAL_SHOWING,
  isNoChoice,
  MAX_LYRICS_SHIFT_SECONDS,
  NO_SONG_OPTIONS,
  parseShowing,
  type Showing,
} from './showing';

const SHOWING: Showing = {
  trackUri: 'spotify:track:0TestTrack000000000000a',
  song: { cover: true, lyrics: false, lyricsShiftSeconds: -1.5 },
  coverAlways: false,
};

describe('what shows with a song', () => {
  it('is its own choice, and otherwise that of every song', () => {
    for (const coverAlways of [false, true]) {
      expect(coverShows({ song: NO_SONG_OPTIONS, coverAlways })).toBe(coverAlways);
      expect(coverShows({ song: { ...NO_SONG_OPTIONS, cover: true }, coverAlways })).toBe(true);
      expect(coverShows({ song: { ...NO_SONG_OPTIONS, cover: false }, coverAlways })).toBe(false);
    }
  });

  it('knows a song nothing was chosen for', () => {
    expect(isNoChoice(NO_SONG_OPTIONS)).toBe(true);
    expect(isNoChoice({ ...NO_SONG_OPTIONS, cover: false })).toBe(false);
    expect(isNoChoice({ ...NO_SONG_OPTIONS, lyrics: false })).toBe(false);
    expect(isNoChoice({ ...NO_SONG_OPTIONS, lyricsShiftSeconds: 0.5 })).toBe(false);
  });

  it('is rebuilt from its known fields', () => {
    expect(parseShowing({ ...SHOWING, more: 1, song: { ...SHOWING.song, more: 1 } })).toEqual(
      SHOWING,
    );
    expect(parseShowing(INITIAL_SHOWING)).toEqual(INITIAL_SHOWING);
  });

  it.each([
    ['nothing', null],
    ['another thing', 'cover'],
    ['no song options', { ...SHOWING, song: undefined }],
    ['a cover that is neither yes, no nor no choice', { ...SHOWING, song: { cover: 1 } }],
    ['lyrics left out', { ...SHOWING, song: { cover: null, lyricsShiftSeconds: 0 } }],
    [
      'a shift past the limit',
      { ...SHOWING, song: { ...SHOWING.song, lyricsShiftSeconds: MAX_LYRICS_SHIFT_SECONDS + 1 } },
    ],
    [
      'a shift that is no number',
      { ...SHOWING, song: { ...SHOWING.song, lyricsShiftSeconds: NaN } },
    ],
    ['another kind of URI', { ...SHOWING, trackUri: 'spotify:ad:1' }],
    ['no setting for every song', { ...SHOWING, coverAlways: null }],
  ])('refuses %s', (_name, value) => {
    expect(parseShowing(value)).toBeNull();
  });
});

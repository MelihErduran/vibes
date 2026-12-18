import { describe, expect, it } from 'vitest';
import {
  compareSongs,
  countByFilter,
  fold,
  LIBRARY_FILTERS,
  matchesSearch,
  passesFilter,
  visibleSongs,
  withoutSong,
  withSong,
} from './library-view';
import { bare, song, uri, video } from './testing';

const WITH_VIDEO = song(1);
const WITHOUT = bare(2);
const WAITING = bare(3, null);
const PINNED = song(4, { video: video(4, { pinned: true }), edited: true });
const COVER_ONLY = song(5, { video: null, cover: true, showsCover: true, edited: true });
const ALL = [WITH_VIDEO, WITHOUT, WAITING, PINNED, COVER_ONLY];

describe('the filters', () => {
  it('list every song, the ones with a video, the ones without, and the ones the user changed', () => {
    const listed = (filter: (typeof LIBRARY_FILTERS)[number]): number[] =>
      ALL.filter((one) => passesFilter(one, filter)).map((one) => ALL.indexOf(one) + 1);
    expect(listed('all')).toEqual([1, 2, 3, 4, 5]);
    expect(listed('video')).toEqual([1, 4]);
    expect(listed('no-video')).toEqual([2, 3, 5]);
    expect(listed('changed')).toEqual([4, 5]);
  });

  it('are counted in one go', () => {
    expect(countByFilter(ALL)).toEqual({ all: 5, video: 2, 'no-video': 3, changed: 2 });
    expect(countByFilter([])).toEqual({ all: 0, video: 0, 'no-video': 0, changed: 0 });
  });
});

describe('the search', () => {
  it('compares without case and without accents, the Turkish letters among them', () => {
    expect(fold('Şarkı İÇİN Öğle')).toBe('sarki icin ogle');
    expect(fold('Beyoncé')).toBe('beyonce');
    expect(fold('IŞIK')).toBe('isik');
  });

  it('finds a song by its name, artist, album, video title or channel', () => {
    const one = song(1, {
      name: 'Sokak Lambası',
      artist: 'Gölge',
      album: 'Gece Yürüyüşü',
      video: video(1, { title: 'Official Video', channelTitle: 'Kuzey Plak' }),
    });
    for (const query of [
      'sokak',
      'LAMBASI',
      'golge',
      'yuruyusu',
      'official',
      'kuzey',
      ' gölge  sokak ',
    ]) {
      expect(matchesSearch(one, query)).toBe(true);
    }
    for (const query of ['ayna', 'golge ayna', 'sokakk']) {
      expect(matchesSearch(one, query)).toBe(false);
    }
  });

  it('lists every song for an empty search, and a song with no video by its own fields', () => {
    expect(matchesSearch(WITHOUT, '')).toBe(true);
    expect(matchesSearch(WITHOUT, '   ')).toBe(true);
    expect(matchesSearch(WITHOUT, 'deneme 2')).toBe(true);
    expect(matchesSearch(WITHOUT, 'resmi')).toBe(false);
  });
});

describe('the order', () => {
  it('is by artist, then by name, numbers as numbers, whatever the case', () => {
    const songs = [
      song(1, { artist: 'mavi duman', name: 'Ayna' }),
      song(2, { artist: 'Gölge', name: 'Şarkı 10' }),
      song(3, { artist: 'Gölge', name: 'Şarkı 2' }),
      song(4, { artist: 'Çınar', name: 'Zil' }),
    ];
    expect([...songs].sort(compareSongs).map((one) => one.name)).toEqual([
      'Zil',
      'Şarkı 2',
      'Şarkı 10',
      'Ayna',
    ]);
  });

  it('has the song that is playing first', () => {
    const songs = [song(1, { artist: 'A' }), song(2, { artist: 'Z', playing: true })];
    expect([...songs].sort(compareSongs).map((one) => one.trackUri)).toEqual([uri(2), uri(1)]);
  });

  it('never wavers between two songs of the same name', () => {
    const [a, b] = [song(1, { name: 'Same' }), song(2, { name: 'Same' })];
    expect([b, a].sort(compareSongs)).toEqual([a, b]);
    expect([a, b].sort(compareSongs)).toEqual([a, b]);
    expect(compareSongs(a, a)).toBe(0);
  });
});

describe('the songs listed', () => {
  it('pass the filter and the search, in order, and leave the list as it was', () => {
    const songs = [song(3, { name: 'C' }), bare(2), song(1, { name: 'A' })];
    const before = [...songs];
    expect(visibleSongs(songs, 'video', '').map((one) => one.name)).toEqual(['A', 'C']);
    expect(visibleSongs(songs, 'all', 'şarkısı 2').map((one) => one.trackUri)).toEqual([uri(2)]);
    expect(visibleSongs(songs, 'changed', '')).toEqual([]);
    expect(songs).toEqual(before);
  });
});

describe('a song that changed', () => {
  it('takes the place of the one the list had, or is added', () => {
    const songs = [song(1), song(2)];
    const changed = song(2, { edited: true });
    expect(withSong(songs, changed)).toEqual([song(1), changed]);
    expect(withSong(songs, song(3))).toEqual([song(1), song(2), song(3)]);
    expect(songs).toEqual([song(1), song(2)]);
  });

  it('leaves the list when vibes no longer has it', () => {
    expect(withoutSong([song(1), song(2)], uri(1))).toEqual([song(2)]);
    expect(withoutSong([song(1)], uri(9))).toEqual([song(1)]);
  });
});

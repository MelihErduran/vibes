import { describe, expect, it } from 'vitest';
import { searchQueries } from './queries';
import { track } from './testing';

function qs(name: string, artist: string, more = {}): string[] {
  return searchQueries(track(name, artist, 200, more)).map((query) => query.q);
}

describe('searchQueries', () => {
  it.each<[string, string, string[]]>([
    ['Sokak Lambası', 'Gölge', ['Gölge Sokak Lambası', 'Gölge Sokak Lambası official video']],
    [
      'SEVMEYİ DENEMEDİN',
      'İlkiz',
      ['İlkiz SEVMEYİ DENEMEDİN', 'İlkiz SEVMEYİ DENEMEDİN official video'],
    ],
    [
      'Bohemian Rhapsody - Remastered 2011',
      'Queen',
      ['Queen Bohemian Rhapsody', 'Queen Bohemian Rhapsody official video'],
    ],
    [
      'Rüzgar Gibi (feat. Ayaz)',
      'Deniz Yolu',
      ['Deniz Yolu Rüzgar Gibi', 'Deniz Yolu Rüzgar Gibi official video'],
    ],
    ['Gece (with Selin)', 'Gölge, Ayaz, Mert', ['Gölge Ayaz Gece', 'Gölge Gece official video']],
    ['Sokak Lambası - Kuzey Remix', 'Gölge', ['Gölge Sokak Lambası Kuzey Remix']],
    [
      'Neon Harbour - Live at Brixton Academy',
      'The Velvet Static',
      ['The Velvet Static Neon Harbour Live at Brixton Academy'],
    ],
    [
      "(I Can't Get No) Satisfaction",
      'The Rolling Stones',
      [
        "The Rolling Stones (I Can't Get No) Satisfaction",
        'The Rolling Stones Satisfaction official video',
      ],
    ],
  ])('%j by %j', (name, artist, expected) => {
    expect(qs(name, artist)).toEqual(expected);
  });

  it('says what each query is for', () => {
    const [first, second] = searchQueries(track('Sokak Lambası', 'Gölge', 214));
    expect(first?.purpose).toMatch(/as Spotify spells them/u);
    expect(second?.purpose).toMatch(/^only if the first finds nothing acceptable/u);
  });

  it('defuses the search operators a title can contain', () => {
    expect(qs('-Gece | Gündüz', 'Gölge')).toEqual([
      'Gölge Gece Gündüz',
      'Gölge Gece Gündüz official video',
    ]);
    expect(qs('Interlude - Sevgilim', 'Gölge')[0]).toBe('Gölge Interlude Sevgilim');
  });

  it('searches by title alone when nobody is credited', () => {
    const [first] = searchQueries(
      track('Sokak Lambası', '', 214, { kind: 'local', albumArtist: '' }),
    );
    expect(first).toEqual({ q: 'Sokak Lambası', purpose: 'the title alone: nobody is credited' });
  });

  it('recovers the artist from a local file name', () => {
    expect(qs('04 - Gölge - Sokak Lambası', '', { kind: 'local', albumArtist: '' })[0]).toBe(
      'Gölge Sokak Lambası',
    );
  });

  it('has nothing to search for without a title', () => {
    expect(searchQueries(track('', 'Gölge', 214))).toEqual([]);
    expect(searchQueries(track('🔥', 'Gölge', 214))).toEqual([]);
  });
});

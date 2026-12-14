import { describe, expect, it } from 'vitest';
import { track } from './testing';
import { parseTrack, remixerTokens } from './track';

describe('parseTrack: titles', () => {
  it.each<[string, string, string]>([
    // [Spotify title, title, short title]
    ['Sokak Lambası', 'Sokak Lambası', 'Sokak Lambası'],
    ['Bohemian Rhapsody - Remastered 2011', 'Bohemian Rhapsody', 'Bohemian Rhapsody'],
    ['Paper Lanterns - 2011 Remaster', 'Paper Lanterns', 'Paper Lanterns'],
    ['Paper Lanterns - Radio Edit', 'Paper Lanterns', 'Paper Lanterns'],
    ['Paper Lanterns - Single Version', 'Paper Lanterns', 'Paper Lanterns'],
    ['Paper Lanterns (Deluxe Edition)', 'Paper Lanterns', 'Paper Lanterns'],
    ['Paper Lanterns - Bonus Track', 'Paper Lanterns', 'Paper Lanterns'],
    ['Paper Lanterns [Explicit]', 'Paper Lanterns', 'Paper Lanterns'],
    ['Paper Lanterns - Extended Mix', 'Paper Lanterns', 'Paper Lanterns'],
    ['Paper Lanterns - 25th Anniversary Edition', 'Paper Lanterns', 'Paper Lanterns'],
    ['Yalnızlık - From "Yeşilçam" Soundtrack', 'Yalnızlık', 'Yalnızlık'],
    ['Yalnızlık (Orijinal Dizi Müziği)', 'Yalnızlık', 'Yalnızlık'],
    ['Rüzgar Gibi (feat. Ayaz)', 'Rüzgar Gibi', 'Rüzgar Gibi'],
    ['Rüzgar Gibi [feat. Ayaz & Selin]', 'Rüzgar Gibi', 'Rüzgar Gibi'],
    ['Rüzgar Gibi feat. Ayaz', 'Rüzgar Gibi', 'Rüzgar Gibi'],
    ['Rüzgar Gibi (with Ayaz)', 'Rüzgar Gibi', 'Rüzgar Gibi'],
    ['Rüzgar Gibi (Prod. by Kuzey)', 'Rüzgar Gibi', 'Rüzgar Gibi'],
    ['Rüzgar Gibi (feat. Ayaz) - Remastered', 'Rüzgar Gibi', 'Rüzgar Gibi'],
    // Parts the parser cannot place stay in the title, and leave the short title.
    ["(I Can't Get No) Satisfaction", "(I Can't Get No) Satisfaction", 'Satisfaction'],
    ['Ara Sokak (Interlude)', 'Ara Sokak (Interlude)', 'Ara Sokak'],
    ['Gel - Git', 'Gel - Git', 'Gel'],
    // Spotify's collaborations are lower-case "with"; a capital one is the title's.
    ['Stay (With Me)', 'Stay (With Me)', 'Stay'],
    // Version parts leave the title too: their flags are kept.
    ['Sokak Lambası - Live at Harbiye', 'Sokak Lambası', 'Sokak Lambası'],
    ['Sokak Lambası - Kuzey Remix', 'Sokak Lambası', 'Sokak Lambası'],
    ['Sokak Lambası (Akustik)', 'Sokak Lambası', 'Sokak Lambası'],
    // Nothing left after taking parts out: the title stays as it was.
    ['(Intro)', '(Intro)', '(Intro)'],
    ['', '', ''],
  ])('%j → %j, short %j', (name, title, shortTitle) => {
    const parsed = parseTrack(track(name, 'Gölge', 200));
    expect(parsed.title).toBe(title);
    expect(parsed.shortTitle).toBe(shortTitle);
  });
});

describe('parseTrack: versions', () => {
  it.each<[string, string[], string | null, string[]]>([
    // [Spotify title, flags, remixer, version words]
    ['Sokak Lambası', [], null, []],
    ['Sokak Lambası - Remastered 2011', [], null, []],
    ['Sokak Lambası - Live', ['live'], null, ['Live']],
    ['Sokak Lambası - Live at Harbiye / 2019', ['live'], null, ['Live at Harbiye / 2019']],
    ['Sokak Lambası (Canlı)', ['live'], null, ['Canlı']],
    ['Sokak Lambası - Live / Remastered', ['live'], null, ['Live / Remastered']],
    ['Sokak Lambası - Kuzey Remix', ['remix'], 'Kuzey', ['Kuzey Remix']],
    ['Sokak Lambası (Kuzey Remix)', ['remix'], 'Kuzey', ['Kuzey Remix']],
    ['Sokak Lambası - Remix by DJ Mert', ['remix'], 'DJ Mert', ['Remix by DJ Mert']],
    ['Sokak Lambası - Remix', ['remix'], null, ['Remix']],
    ['Sokak Lambası (Official Remix)', ['remix'], null, ['Official Remix']],
    ['Sokak Lambası - Acoustic Version', ['acoustic'], null, ['Acoustic Version']],
    ['Sokak Lambası (Akustik)', ['acoustic'], null, ['Akustik']],
    ['Sokak Lambası - Instrumental', ['instrumental'], null, ['Instrumental']],
    ['Sokak Lambası - Sped Up', ['altered'], null, ['Sped Up']],
    ['Sokak Lambası (Slowed + Reverb)', ['altered'], null, ['Slowed + Reverb']],
    ['Sokak Lambası - MTV Unplugged', ['live', 'acoustic'], null, ['MTV Unplugged']],
  ])('%j is %j', (name, flags, remixer, words) => {
    const { version } = parseTrack(track(name, 'Gölge', 200));
    expect(version.flags).toEqual(flags);
    expect(version.remixer).toBe(remixer);
    expect(version.words).toEqual(words);
  });

  it('names a remixer without the words that are not a name', () => {
    expect(remixerTokens('Kuzey')).toEqual(['kuzey']);
    expect(remixerTokens('Kuzey Club')).toEqual(['kuzey']);
  });
});

describe('parseTrack: artists', () => {
  it.each<[string, string, string[], string[]]>([
    // [artist field, Spotify title, main artists, featured]
    ['Gölge', 'Song', ['Gölge'], []],
    ['Ezhel, Murda', 'Song', ['Ezhel', 'Murda'], []],
    ['Gölge & Ayaz', 'Song', ['Gölge', 'Ayaz'], []],
    ['Gölge x Ayaz', 'Song', ['Gölge', 'Ayaz'], []],
    ['Gölge X Ayaz', 'Song', ['Gölge', 'Ayaz'], []],
    ['Gölge feat. Ayaz', 'Song', ['Gölge'], ['Ayaz']],
    ['Gölge ft. Ayaz, Selin', 'Song', ['Gölge'], ['Ayaz', 'Selin']],
    // The title repeats a name the artist field has: featured, not main.
    ['Deniz Yolu, Ayaz', 'Rüzgar Gibi (feat. Ayaz)', ['Deniz Yolu'], ['Ayaz']],
    ['Deniz Yolu', 'Rüzgar Gibi (feat. AYAZ)', ['Deniz Yolu'], ['AYAZ']],
    ['Gölge, Gölge', 'Song', ['Gölge'], []],
    ['', 'Song', [], []],
  ])('%j with %j', (artist, name, artists, featured) => {
    const parsed = parseTrack(track(name, artist, 200));
    expect(parsed.artists).toEqual(artists);
    expect(parsed.featured).toEqual(featured);
  });

  it('keeps the whole artist field for names with a comma in them', () => {
    expect(parseTrack(track('EARFQUAKE', 'Tyler, The Creator', 190)).credit).toBe(
      'Tyler, The Creator',
    );
  });

  it('falls back to the album artist, unless it names nobody', () => {
    expect(parseTrack(track('Song', '', 200, { albumArtist: 'Gölge' })).artists).toEqual(['Gölge']);
    expect(parseTrack(track('Song', '', 200, { albumArtist: 'Various Artists' })).artists).toEqual(
      [],
    );
  });
});

describe('parseTrack: local files', () => {
  const local = (name: string, artist = '') =>
    parseTrack(track(name, artist, 214, { kind: 'local', albumArtist: '', album: '' }));

  it('splits a file name into artist and title when nobody is credited', () => {
    const parsed = local('03 - Gölge - Sokak Lambası');
    expect(parsed.artists).toEqual(['Gölge']);
    expect(parsed.title).toBe('Sokak Lambası');
  });

  it('does not split off a version as if it were a title', () => {
    const parsed = local('Sokak Lambası - Live');
    expect(parsed.artists).toEqual([]);
    expect(parsed.title).toBe('Sokak Lambası');
    expect(parsed.version.flags).toEqual(['live']);
  });

  it('leaves a credited local file alone, but for its track number', () => {
    const parsed = local('07. Sokak Lambası', 'Gölge');
    expect(parsed.artists).toEqual(['Gölge']);
    expect(parsed.title).toBe('Sokak Lambası');
  });

  it('does not take a number that is part of the title for a track number', () => {
    expect(local('7 Rings', 'Ariana Grande').title).toBe('7 Rings');
  });
});

describe('parseTrack: duration', () => {
  it.each<[number, number | null]>([
    [214, 214],
    [214.5, 214.5],
    [0, null],
    [-1, null],
    [Number.NaN, null],
    [Number.POSITIVE_INFINITY, null],
  ])('%d s is %j', (seconds, expected) => {
    expect(parseTrack(track('Song', 'Gölge', seconds)).durationSeconds).toBe(expected);
  });
});

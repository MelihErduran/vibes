/**
 * Which songs the library window lists, and in what order: the search, the filters and the
 * sorting, and how the list takes a song that changed. Pure (library-view.test.ts); the words are
 * in library-text.ts.
 */
import type { LibrarySong } from '@shared/library';

/** `changed`: the user has had a say in the song (a pin, a video turned down, an offset, the cover). */
export const LIBRARY_FILTERS = ['all', 'video', 'no-video', 'changed'] as const;
export type LibraryFilter = (typeof LIBRARY_FILTERS)[number];

export function passesFilter(song: LibrarySong, filter: LibraryFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'video':
      return song.video !== null;
    case 'no-video':
      return song.video === null;
    case 'changed':
      return song.edited;
  }
}

/** How many songs each filter would list. */
export function countByFilter(songs: readonly LibrarySong[]): Record<LibraryFilter, number> {
  const counts: Record<LibraryFilter, number> = { all: 0, video: 0, 'no-video': 0, changed: 0 };
  for (const song of songs) {
    for (const filter of LIBRARY_FILTERS) if (passesFilter(song, filter)) counts[filter] += 1;
  }
  return counts;
}

/**
 * Text as it is compared in a search: without case and without accents, so that `sarki` finds
 * `Şarkı` and `beyonce` finds `Beyoncé`. The Turkish dotless ı has no accent to drop, so it is
 * named.
 */
export function fold(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('ı', 'i');
}

/** Every word of `query` is somewhere in the song's name, artist, album or video. */
export function matchesSearch(song: LibrarySong, query: string): boolean {
  const words = fold(query).split(/\s+/u).filter(Boolean);
  if (words.length === 0) return true;
  const text = fold(
    [song.name, song.artist, song.album, song.video?.title, song.video?.channelTitle]
      .filter(Boolean)
      .join('\n'),
  );
  return words.every((word) => text.includes(word));
}

const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });

/** The song playing first; then by artist, by name, and by URI so that the order never wavers. */
export function compareSongs(a: LibrarySong, b: LibrarySong): number {
  return (
    Number(b.playing) - Number(a.playing) ||
    collator.compare(a.artist, b.artist) ||
    collator.compare(a.name, b.name) ||
    (a.trackUri < b.trackUri ? -1 : a.trackUri > b.trackUri ? 1 : 0)
  );
}

/** The songs to list, in order. */
export function visibleSongs(
  songs: readonly LibrarySong[],
  filter: LibraryFilter,
  query: string,
): LibrarySong[] {
  return songs
    .filter((song) => passesFilter(song, filter) && matchesSearch(song, query))
    .sort(compareSongs);
}

/** The list with `song` in it: in place of the one it had for that track, or added. */
export function withSong(songs: readonly LibrarySong[], song: LibrarySong): LibrarySong[] {
  return songs.some((known) => known.trackUri === song.trackUri)
    ? songs.map((known) => (known.trackUri === song.trackUri ? song : known))
    : [...songs, song];
}

export function withoutSong(songs: readonly LibrarySong[], trackUri: string): LibrarySong[] {
  return songs.filter((song) => song.trackUri !== trackUri);
}

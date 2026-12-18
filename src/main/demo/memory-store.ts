/**
 * The store as what shows with a song (src/main/showing.ts) and the lyrics (src/main/lyrics/)
 * see it, with demo songs kept in memory (D-070). A song in the store's `tracks` table is in
 * the Library, so a demo song must never be written: what is chosen for it, and its lyrics, last
 * as long as the app runs. Everything else goes to the store as before.
 */
import { isNoChoice } from '@shared/showing';
import type { StoredLyrics, StoredSongOptions, Store } from '../store/store';

export type ShowingAndLyricsStore = Pick<
  Store,
  | 'getSongOptions'
  | 'setSongOptions'
  | 'getSetting'
  | 'setSetting'
  | 'getLyrics'
  | 'putLyrics'
  | 'deleteLyricsFetchedBefore'
>;

export function keepDemoSongsInMemory(
  store: ShowingAndLyricsStore,
  isDemo: (uri: string) => boolean,
): ShowingAndLyricsStore {
  const options = new Map<string, StoredSongOptions>();
  const lyrics = new Map<string, StoredLyrics>();
  return {
    getSongOptions: (uri) => (isDemo(uri) ? (options.get(uri) ?? null) : store.getSongOptions(uri)),
    setSongOptions(track, chosen, at) {
      if (!isDemo(track.uri)) {
        store.setSongOptions(track, chosen, at);
        return;
      }
      // As the store does: options with no choice in them are not kept.
      if (isNoChoice(chosen)) options.delete(track.uri);
      else options.set(track.uri, { options: chosen, at });
    },
    getSetting: (key) => store.getSetting(key),
    setSetting(key, value) {
      store.setSetting(key, value);
    },
    getLyrics: (uri) => (isDemo(uri) ? (lyrics.get(uri) ?? null) : store.getLyrics(uri)),
    putLyrics(uri, found, fetchedAt) {
      if (isDemo(uri)) lyrics.set(uri, { lyrics: found, fetchedAt });
      else store.putLyrics(uri, found, fetchedAt);
    },
    // What is in memory goes with the app; LRCLIB is asked again in the next run's demo.
    deleteLyricsFetchedBefore: (cutoff) => store.deleteLyricsFetchedBefore(cutoff),
  };
}

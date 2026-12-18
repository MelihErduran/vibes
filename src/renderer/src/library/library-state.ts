/**
 * What the library window holds: the list, and the videos of the songs whose rows are open. A
 * reducer, so that every way the main process can answer is covered by a test
 * (library-state.test.ts); useLibrary.ts does the asking.
 */
import {
  summaryOf,
  type LibraryAnswer,
  type LibraryList,
  type LibrarySong,
  type LibrarySongDetail,
} from '@shared/library';
import { withoutSong, withSong } from './library-view';

export interface LibraryState {
  /** `failed`: the list could not be read, and there is none to show. */
  status: 'loading' | 'ready' | 'failed';
  songs: readonly LibrarySong[];
  /** How many more the main process has than it sent. */
  more: number;
  /** The songs whose rows are open, each with its videos once they have arrived. */
  open: Readonly<Record<string, LibrarySongDetail | null>>;
}

export const INITIAL_LIBRARY: LibraryState = { status: 'loading', songs: [], more: 0, open: {} };

export type LibraryEvent =
  /** The list is asked for. One there already is stays on screen meanwhile. */
  | { type: 'asked' }
  | { type: 'listed'; list: LibraryList }
  | { type: 'unreadable' }
  | { type: 'opened'; trackUri: string }
  | { type: 'closed'; trackUri: string }
  /** The main process's answer about one song: to an action, or to asking for it. */
  | { type: 'answered'; trackUri: string; answer: LibraryAnswer };

function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([known]) => known !== key));
}

export function reduceLibrary(state: LibraryState, event: LibraryEvent): LibraryState {
  switch (event.type) {
    case 'asked':
      return state.status === 'failed' ? { ...state, status: 'loading' } : state;
    case 'unreadable':
      // A list that was read once is better than none.
      return state.status === 'ready' ? state : { ...state, status: 'failed' };
    case 'listed': {
      const listed = new Set(event.list.songs.map((song) => song.trackUri));
      return {
        status: 'ready',
        songs: event.list.songs,
        more: event.list.more,
        // A row stays open only while its song is listed.
        open: Object.fromEntries(Object.entries(state.open).filter(([uri]) => listed.has(uri))),
      };
    }
    case 'opened':
      return Object.hasOwn(state.open, event.trackUri)
        ? state
        : { ...state, open: { ...state.open, [event.trackUri]: null } };
    case 'closed':
      return { ...state, open: without(state.open, event.trackUri) };
    case 'answered': {
      const { trackUri, answer } = event;
      if (answer.ok) {
        // The answer names its own song; one for another song than was asked about is a bug.
        if (answer.song.trackUri !== trackUri) return state;
        return {
          ...state,
          songs: withSong(state.songs, summaryOf(answer.song)),
          open: Object.hasOwn(state.open, trackUri)
            ? { ...state.open, [trackUri]: answer.song }
            : state.open,
        };
      }
      if (answer.reason !== 'unknown-song') return state;
      return {
        ...state,
        songs: withoutSong(state.songs, trackUri),
        open: without(state.open, trackUri),
      };
    }
  }
}

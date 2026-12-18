/**
 * What shows with the song that is playing (src/shared/showing.ts): its video or its cover, its
 * lyrics or not, and the lyrics' times. The choices for a song are kept with it in the store;
 * the one for every other song in the store's settings.
 *
 * The UI names the song it was looking at, and an action for another one is ignored, as with the
 * match. A choice that cannot be stored still holds while the song plays.
 */
import {
  coverShows,
  INITIAL_SHOWING,
  isLyricsShiftSeconds,
  NO_SONG_OPTIONS,
  type Showing,
  type SongOptions,
} from '@shared/showing';
import { roundToMs } from '@shared/sync';
import type { TrackQuery } from './resolver/types';
import type { Store } from './store/store';

/** The key in the store's `settings` table. */
export const SHOWING_SETTINGS_KEY = 'showing';

export interface ShowingOwner {
  /** The song that is playing, or null. */
  setTrack(track: TrackQuery | null): void;
  current(): Showing;
  /** The cover is what shows with the song: there is no use in looking for a video. */
  cover(): boolean;
  /** For the song; null forgets its choice. */
  setCover(trackUri: string, cover: boolean | null): void;
  setLyricsShown(trackUri: string, shown: boolean | null): void;
  setLyricsShift(trackUri: string, seconds: number): void;
  /**
   * For any song, playing or not (the library): as `setCover` for the one that is playing. For
   * another song the choice goes into the store and nothing else changes, so a store that
   * fails throws: nothing else would hold the choice.
   */
  setCoverFor(track: TrackQuery, cover: boolean | null): void;
  /** For every song without a choice of its own. */
  setCoverAlways(always: boolean): void;
  /** The hotkey and the menu bar: the other of cover and video, for this song. */
  toggleCover(): void;
}

export interface ShowingOwnerOptions {
  store: Pick<Store, 'getSongOptions' | 'setSongOptions' | 'getSetting' | 'setSetting'>;
  now: () => number;
  onChange: (showing: Showing) => void;
  /** After `onChange`, when the user chose something; not when the song changed. */
  onChoice: () => void;
}

export function createShowing(options: ShowingOwnerOptions): ShowingOwner {
  const { store, now, onChange, onChoice } = options;
  let track: TrackQuery | null = null;
  let showing: Showing = { ...INITIAL_SHOWING, coverAlways: readCoverAlways() };

  function readCoverAlways(): boolean {
    try {
      const stored = store.getSetting(SHOWING_SETTINGS_KEY);
      if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return false;
      return stored.coverAlways === true;
    } catch {
      return false;
    }
  }

  function chosenFor(uri: string): SongOptions {
    try {
      return store.getSongOptions(uri)?.options ?? NO_SONG_OPTIONS;
    } catch {
      return NO_SONG_OPTIONS;
    }
  }

  function update(change: Partial<Showing>): void {
    showing = { ...showing, ...change };
    onChange(showing);
  }

  function choose(trackUri: string, change: Partial<SongOptions>): void {
    if (track?.uri !== trackUri) return;
    const song = { ...showing.song, ...change };
    try {
      store.setSongOptions(track, song, now());
    } catch {
      // Holds while the song plays.
    }
    update({ song });
    onChoice();
  }

  /** A choice that is what every song does anyway is none, so the song goes on following them. */
  function setCover(trackUri: string, cover: boolean | null): void {
    choose(trackUri, { cover: cover === showing.coverAlways ? null : cover });
  }

  return {
    setTrack(next) {
      if ((next?.uri ?? null) === showing.trackUri) return;
      track = next;
      update({
        trackUri: next?.uri ?? null,
        song: next === null ? NO_SONG_OPTIONS : chosenFor(next.uri),
      });
    },
    current: () => showing,
    cover: () => coverShows(showing),
    setCover,
    setCoverFor(song, cover) {
      if (track?.uri === song.uri) {
        setCover(song.uri, cover);
        return;
      }
      const chosen = store.getSongOptions(song.uri)?.options ?? NO_SONG_OPTIONS;
      store.setSongOptions(
        song,
        { ...chosen, cover: cover === showing.coverAlways ? null : cover },
        now(),
      );
    },
    setLyricsShown(trackUri, lyrics) {
      choose(trackUri, { lyrics });
    },
    setLyricsShift(trackUri, seconds) {
      if (!isLyricsShiftSeconds(seconds)) return;
      choose(trackUri, { lyricsShiftSeconds: roundToMs(seconds) });
    },
    setCoverAlways(coverAlways) {
      if (coverAlways === showing.coverAlways) return;
      try {
        store.setSetting(SHOWING_SETTINGS_KEY, { coverAlways });
      } catch {
        // In force for this session only.
      }
      update({ coverAlways });
      onChoice();
    },
    toggleCover() {
      if (showing.trackUri !== null) setCover(showing.trackUri, !coverShows(showing));
    },
  };
}

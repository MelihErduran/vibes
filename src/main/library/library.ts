/**
 * The library's owner in the main process: every song the store has something for, as the
 * library window is sent it (src/shared/library.ts), and the user's say in any of them, playing
 * or not.
 *
 * It writes to the store what the user decided (a pin, a video turned down or allowed again, an
 * offset), then tells the resolver service, which shows the track playing again from the store
 * if it was that one (`storeChanged`, src/main/resolver/controller.ts). For a song that is not
 * playing the store is all there is: it is read when the song plays. The cover is the showing
 * owner's (src/main/showing.ts), for any song.
 *
 * Asking YouTube about a pasted link goes through the resolver service too, and so through the
 * quota gate: one unit, never a search. Nothing here asks any outside service by itself.
 *
 * It also turns the news of the other owners (the match, what shows) into "this song changed",
 * so the window can ask for that song again. Nothing here throws into the caller: a store that
 * fails is answered with `failed`. No name, URI, title or id reaches an error or a log line.
 */
import {
  MAX_LIBRARY_SONGS,
  type LibraryAnswer,
  type LibraryChange,
  type LibraryList,
  type LibrarySongDetail,
  summaryOf,
} from '@shared/library';
import { isKeyUsable, isTrackUri, type MatchSnapshot } from '@shared/match';
import { isVideoId } from '@shared/player-protocol';
import { NO_SONG_OPTIONS, type Showing } from '@shared/showing';
import { isOffsetSeconds, roundToMs } from '@shared/sync';
import { videoIdsOf } from '../resolver/candidates';
import type { MatchController } from '../resolver/controller';
import { videoIdFromUrl } from '../resolver/core';
import { pinInStore } from '../resolver/pinning';
import type { ShowingOwner } from '../showing';
import type { Store, StoredTrack } from '../store/store';
import { describeSong } from './describe';

export interface LibraryOwner {
  /** Every song, without its other videos. Throws when the store cannot be read. */
  list(): LibraryList;
  /** One song with every video known for it. */
  song(trackUri: string): LibraryAnswer;
  /**
   * Pin the video that `input` names (a pasted YouTube link, or the id of one of the song's
   * videos) to the song. Checked with YouTube when there is a key.
   */
  pin(trackUri: string, input: string): Promise<LibraryAnswer>;
  /** Remove the pin: the song goes back to the resolver's own pick. */
  unpin(trackUri: string): LibraryAnswer;
  /**
   * `true`: "wrong video" for this song, as under the video. `false`: allow it again, and let
   * the player try again a video it failed on.
   */
  setTurnedDown(trackUri: string, videoId: string, turnedDown: boolean): LibraryAnswer;
  /** The user's offset for this video of this song; null forgets it, for vibes's first guess. */
  setOffset(trackUri: string, videoId: string, seconds: number | null): LibraryAnswer;
  /** The song's own choice of cover or video; null for what every song does. */
  setCover(trackUri: string, cover: boolean | null): LibraryAnswer;
  /** News from the resolver: a new match snapshot. */
  matchChanged(snapshot: MatchSnapshot): void;
  /** News from the showing owner: another song, or another choice. */
  showingChanged(showing: Showing): void;
}

export interface LibraryOptions {
  store: Store;
  match: Pick<MatchController, 'current' | 'checkVideo' | 'storeChanged'>;
  showing: Pick<ShowingOwner, 'current' | 'setCoverFor'>;
  /** Epoch milliseconds. */
  now: () => number;
  /** A song changed, or with null any of them: for the library window. */
  onChange: (change: LibraryChange) => void;
}

const UNKNOWN: LibraryAnswer = { ok: false, reason: 'unknown-song' };
const FAILED: LibraryAnswer = { ok: false, reason: 'failed' };

/** Every video id a stored track mentions: its candidates, its pin and the ones turned down. */
function allVideoIds(stored: StoredTrack): string[] {
  return [...new Set([...videoIdsOf(stored), ...stored.rejections.map(({ videoId }) => videoId)])];
}

export function createLibrary(options: LibraryOptions): LibraryOwner {
  const { store, match, showing, now, onChange } = options;

  /** What is true of every song at this moment, read once for a whole list. */
  function moment() {
    const snapshot = match.current();
    const { trackUri, coverAlways } = showing.current();
    const shown = snapshot.match;
    return {
      now: now(),
      keyAvailable: isKeyUsable(snapshot.apiKey),
      coverAlways,
      playing: trackUri,
      onScreen:
        shown.status === 'matched'
          ? { trackUri: shown.trackUri, videoId: shown.video.videoId }
          : null,
    };
  }

  /** Reads the store: may throw. */
  function describe(stored: StoredTrack, at: ReturnType<typeof moment>): LibrarySongDetail {
    const { uri } = stored.track;
    const ids = allVideoIds(stored);
    return describeSong({
      stored,
      facts: ids.length === 0 ? new Map() : store.getVideoFacts(ids),
      unplayable: new Set(ids.length === 0 ? [] : store.getUnplayable(ids).keys()),
      offsets: store.getOffsets(uri),
      options: store.getSongOptions(uri)?.options ?? NO_SONG_OPTIONS,
      coverAlways: at.coverAlways,
      playing: at.playing === uri,
      onScreen: at.onScreen?.trackUri === uri ? at.onScreen.videoId : null,
      now: at.now,
      keyAvailable: at.keyAvailable,
    });
  }

  function answer(trackUri: string): LibraryAnswer {
    try {
      const stored = store.getTrack(trackUri);
      return stored === null ? UNKNOWN : { ok: true, song: describe(stored, moment()) };
    } catch {
      return FAILED;
    }
  }

  /**
   * One of the user's decisions about a stored song: `write` changes the store, the resolver
   * hears of it, and the answer is the song as it stands then.
   */
  function act(
    trackUri: string,
    write: (stored: StoredTrack) => void,
    change: Parameters<MatchController['storeChanged']>[1] | null,
  ): LibraryAnswer {
    try {
      const stored = store.getTrack(trackUri);
      if (stored === null) return UNKNOWN;
      write(stored);
    } catch {
      return FAILED;
    }
    if (change !== null) match.storeChanged(trackUri, change);
    return answer(trackUri);
  }

  let lastMatch = '';
  let lastShowing: Showing = showing.current();

  return {
    list() {
      const at = moment();
      // One transaction, so that the list is the store at one moment.
      const songs = store.transaction(() =>
        store
          .listTracks()
          // A URI the window's check would refuse would cost the whole list.
          .filter((stored) => isTrackUri(stored.track.uri))
          .map((stored) => summaryOf(describe(stored, at))),
      );
      return {
        songs: songs.slice(0, MAX_LIBRARY_SONGS),
        more: Math.max(0, songs.length - MAX_LIBRARY_SONGS),
      };
    },

    song: answer,

    async pin(trackUri, input) {
      let stored: StoredTrack | null;
      try {
        stored = store.getTrack(trackUri);
      } catch {
        return FAILED;
      }
      if (stored === null) return UNKNOWN;
      // Typed as a string, but it came from the UI: checked all the same.
      const text: unknown = input;
      const videoId = typeof text === 'string' ? videoIdFromUrl(text) : null;
      if (videoId === null) return { ok: false, reason: 'not-a-video' };
      const { track } = stored;
      let checked: Awaited<ReturnType<MatchController['checkVideo']>>;
      try {
        checked = await match.checkVideo(track, videoId);
      } catch {
        return FAILED;
      }
      if (checked.status !== 'ok') return { ok: false, reason: checked.status };
      const { facts } = checked;
      return act(
        trackUri,
        () => {
          pinInStore(store, track, videoId, facts, now());
        },
        'pin',
      );
    },

    unpin(trackUri) {
      return act(
        trackUri,
        () => {
          store.unpinVideo(trackUri);
        },
        'pin',
      );
    },

    setTurnedDown(trackUri, videoId, turnedDown) {
      if (!isVideoId(videoId)) return FAILED;
      return act(
        trackUri,
        (stored) => {
          store.transaction(() => {
            if (turnedDown) {
              store.rejectVideo(stored.track, videoId, now());
              // A pin on a video that is wrong for the song makes no sense: as under the video.
              if (stored.pin?.videoId === videoId) store.unpinVideo(trackUri);
            } else {
              store.unrejectVideo(trackUri, videoId);
              store.clearUnplayable(videoId);
            }
          });
        },
        'standing',
      );
    },

    setOffset(trackUri, videoId, seconds) {
      if (!isVideoId(videoId) || !(seconds === null || isOffsetSeconds(seconds))) return FAILED;
      return act(
        trackUri,
        (stored) => {
          if (seconds === null) store.clearOffset(trackUri, videoId);
          else store.setOffset(stored.track, videoId, roundToMs(seconds), now());
        },
        'offset',
      );
    },

    setCover(trackUri, cover) {
      return act(
        trackUri,
        (stored) => {
          showing.setCoverFor(stored.track, cover);
        },
        // What shows is not the resolver's: the showing owner tells whoever needs to know.
        null,
      );
    },

    matchChanged({ match: next }) {
      // A verdict, or a change in one: while a video is looked for, the store has nothing new.
      if (next.status !== 'matched' && next.status !== 'no-match') {
        lastMatch = '';
        return;
      }
      const key = JSON.stringify(next);
      if (key === lastMatch) return;
      lastMatch = key;
      onChange({ trackUri: next.trackUri });
    },

    showingChanged(next) {
      const before = lastShowing;
      lastShowing = next;
      if (next.coverAlways !== before.coverAlways) {
        // What every song shows changed.
        onChange({ trackUri: null });
        return;
      }
      // The song that was playing and the one that is: each row says whether it is playing.
      if (before.trackUri !== null && before.trackUri !== next.trackUri) {
        onChange({ trackUri: before.trackUri });
      }
      if (next.trackUri !== null) onChange({ trackUri: next.trackUri });
    },
  };
}

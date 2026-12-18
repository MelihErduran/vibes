/**
 * The library's owner over the real store, the real resolver service and the real showing
 * owner, with YouTube faked (src/main/resolver/test-support.ts): what the library window is
 * sent, and what each of the user's decisions does to a song that is playing and to one that is
 * not.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseLibraryAnswer,
  parseLibraryList,
  type LibraryAnswer,
  type LibraryChange,
  type LibrarySongDetail,
} from '@shared/library';
import { INITIAL_MATCH_SNAPSHOT } from '@shared/match';
import { INITIAL_SHOWING } from '@shared/showing';
import { START_WAIT_MS } from '../resolver/decisions';
import {
  closeHarnesses,
  harness,
  HOUR,
  IDS,
  known,
  OTHER,
  seedResolved,
  SOKAK,
  T0,
  THIRD,
  type Harness,
  type HarnessOptions,
} from '../resolver/test-support';
import { createShowing, type ShowingOwner } from '../showing';
import type { TrackQuery } from '../resolver/types';
import type { Store } from '../store/store';
import { createLibrary, type LibraryOwner } from './library';

afterEach(closeHarnesses);

interface Rig {
  h: Harness;
  showing: ShowingOwner;
  library: LibraryOwner;
  changes: LibraryChange[];
}

/**
 * Two songs are in the store and nothing is playing: SOKAK with three videos to choose from,
 * OTHER with its one.
 */
function rig(options: HarnessOptions = {}, libraryStore?: (store: Store) => Store): Rig {
  const h = harness({
    prepare: (store) => {
      seedResolved(store, SOKAK, [IDS.official, IDS.label, IDS.live], T0 - HOUR);
      seedResolved(store, OTHER, [IDS.otherSong], T0 - HOUR);
    },
    ...options,
  });
  const changes: LibraryChange[] = [];
  let library: LibraryOwner | null = null;
  const showing = createShowing({
    store: h.store,
    now: () => h.clock.now,
    onChange: (state) => library?.showingChanged(state),
    onChoice: () => undefined,
  });
  library = createLibrary({
    store: libraryStore?.(h.store) ?? h.store,
    match: h.service,
    showing,
    now: () => h.clock.now,
    onChange: (change) => changes.push(change),
  });
  return { h, showing, library, changes };
}

/** The song starts playing, and shows its video from the store. */
function play(r: Rig, track: TrackQuery = SOKAK): void {
  r.showing.setTrack(track);
  r.h.service.setTrack(track);
  expect(r.h.shown()).toBe(track === SOKAK ? IDS.official : IDS.otherSong);
}

/** The song of an answer that must be one, checked as the preload checks it. */
function songOf(answer: LibraryAnswer): LibrarySongDetail {
  expect(parseLibraryAnswer(answer)).toEqual(answer);
  if (!answer.ok) throw new Error(`refused: ${answer.reason}`);
  return answer.song;
}

const standings = (song: LibrarySongDetail): [string, string][] =>
  song.videos.map((video) => [video.videoId, video.standing]);

describe('the list', () => {
  it('is empty for an empty store', () => {
    const { library } = rig({ prepare: () => undefined });
    expect(library.list()).toEqual({ songs: [], more: 0 });
  });

  it('has every song the store has something for, and says which one is playing', () => {
    const r = rig();
    play(r);
    r.h.store.setSongOptions(THIRD, { cover: true, lyrics: null, lyricsShiftSeconds: 0 }, T0);

    const list = r.library.list();
    expect(parseLibraryList(list)).toEqual(list);
    expect(list.more).toBe(0);
    expect(list.songs.map((song) => [song.trackUri, song.playing])).toEqual([
      [SOKAK.uri, true],
      [OTHER.uri, false],
      [THIRD.uri, false],
    ]);
    expect(list.songs[0]).toMatchObject({
      name: SOKAK.name,
      artist: SOKAK.artist,
      video: { videoId: IDS.official, standing: 'shown', title: known(IDS.official).title },
      noVideo: null,
      choices: 3,
      edited: false,
    });
    // Known only by a choice of the user's: no video yet, and none looked for.
    expect(list.songs[2]).toMatchObject({
      video: null,
      noVideo: null,
      cover: true,
      showsCover: true,
      edited: true,
    });
    // A row carries no other videos.
    expect(list.songs[0]).not.toHaveProperty('videos');
  });

  it('leaves out a row the window could not take, and keeps the rest', () => {
    const r = rig();
    r.h.store.pinVideo({ ...THIRD, uri: 'spotify:episode:0000000000000000000009' }, IDS.pasted, T0);
    expect(r.library.list().songs.map((song) => song.trackUri)).toEqual([SOKAK.uri, OTHER.uri]);
  });

  it('throws when the store cannot be read', () => {
    const r = rig({}, (store) => ({
      ...store,
      listTracks: () => {
        throw new Error('SQLITE_IOERR');
      },
    }));
    expect(() => r.library.list()).toThrow();
  });
});

describe('one song', () => {
  it('comes with every video known for it', () => {
    const song = songOf(rig().library.song(SOKAK.uri));
    expect(standings(song)).toEqual([
      [IDS.official, 'shown'],
      [IDS.label, 'available'],
      [IDS.live, 'available'],
    ]);
  });

  it('is refused when the store has none such, or cannot be read', () => {
    expect(rig().library.song(THIRD.uri)).toEqual({ ok: false, reason: 'unknown-song' });
    const broken = rig({}, (store) => ({
      ...store,
      getTrack: () => {
        throw new Error('SQLITE_IOERR');
      },
    }));
    expect(broken.library.song(SOKAK.uri)).toEqual({ ok: false, reason: 'failed' });
  });
});

describe('pinning', () => {
  it('pins a pasted link to a song that is not playing, checked with YouTube for one unit', async () => {
    const r = rig();
    play(r, OTHER);
    const before = { ...r.h.youtube.requests };

    const song = songOf(
      await r.library.pin(SOKAK.uri, `https://www.youtube.com/watch?v=${IDS.pasted}`),
    );
    expect(song.video).toMatchObject({
      videoId: IDS.pasted,
      title: 'Some Clip I Like',
      pinned: true,
      standing: 'shown',
    });
    expect(song).toMatchObject({ edited: true, playing: false });
    expect(r.h.youtube.requests).toEqual({ ...before, units: before.units + 1 });
    expect(r.h.store.getTrack(SOKAK.uri)?.pin?.videoId).toBe(IDS.pasted);
    // The song playing is another one, and goes on showing its own video.
    expect(r.h.shown()).toBe(IDS.otherSong);
    expect(r.h.match()).toMatchObject({ trackUri: OTHER.uri, pinned: false });

    // And the pin shows when the song plays.
    r.h.service.setTrack(SOKAK);
    expect(r.h.shown()).toBe(IDS.pasted);
  });

  it('"use this video" is a pin of one of the song’s own videos, and lifts "wrong video"', async () => {
    const r = rig();
    songOf(r.library.setTurnedDown(SOKAK.uri, IDS.label, true));
    const song = songOf(await r.library.pin(SOKAK.uri, IDS.label));
    expect(song.video).toMatchObject({ videoId: IDS.label, pinned: true });
    expect(standings(song)).toEqual([
      [IDS.label, 'shown'],
      [IDS.official, 'available'],
      [IDS.live, 'available'],
    ]);
    expect(r.h.store.getTrack(SOKAK.uri)?.rejections).toEqual([]);
  });

  it('shows at once for the song that is playing', async () => {
    const r = rig();
    play(r);
    const song = songOf(await r.library.pin(SOKAK.uri, IDS.live));
    expect(song.video?.videoId).toBe(IDS.live);
    expect(r.h.shown()).toBe(IDS.live);
    expect(r.h.match()).toMatchObject({ pinned: true });
  });

  it('refuses what is no video, what YouTube does not know and what cannot be embedded', async () => {
    const r = rig();
    expect(await r.library.pin(SOKAK.uri, 'hello')).toEqual({ ok: false, reason: 'not-a-video' });
    expect(r.h.youtube.requests.units).toBe(0);
    expect(await r.library.pin(SOKAK.uri, IDS.gone)).toEqual({ ok: false, reason: 'not-found' });
    expect(await r.library.pin(SOKAK.uri, IDS.blocked)).toEqual({
      ok: false,
      reason: 'not-playable',
    });
    expect(await r.library.pin(THIRD.uri, IDS.pasted)).toEqual({
      ok: false,
      reason: 'unknown-song',
    });
    expect(r.h.store.getTrack(SOKAK.uri)?.pin).toBeNull();
  });

  it('pins on trust without a key, asking nobody', async () => {
    const r = rig({ key: null });
    const song = songOf(await r.library.pin(SOKAK.uri, IDS.pasted));
    expect(song.video).toMatchObject({ videoId: IDS.pasted, title: null, pinned: true });
    expect(r.h.youtube.requests).toEqual({ searches: 0, units: 0 });
  });

  it('says so when the pin cannot be stored', async () => {
    const r = rig({}, (store) => ({
      ...store,
      pinVideo: () => {
        throw new Error('SQLITE_FULL');
      },
    }));
    expect(await r.library.pin(SOKAK.uri, IDS.pasted)).toEqual({ ok: false, reason: 'failed' });
  });

  it('unpins: back to the resolver’s own pick, for the song playing at once', async () => {
    const r = rig();
    play(r);
    songOf(await r.library.pin(OTHER.uri, IDS.pasted));
    expect(songOf(r.library.unpin(OTHER.uri)).video).toMatchObject({
      videoId: IDS.otherSong,
      pinned: false,
    });

    songOf(await r.library.pin(SOKAK.uri, IDS.live));
    expect(r.h.shown()).toBe(IDS.live);
    expect(songOf(r.library.unpin(SOKAK.uri)).video?.videoId).toBe(IDS.official);
    expect(r.h.shown()).toBe(IDS.official);
    expect(r.h.match()).toMatchObject({ pinned: false });
  });
});

describe('"wrong video", and allowing a video again', () => {
  it('turns a video down for a song that is not playing, and steps to the next', () => {
    const r = rig();
    const song = songOf(r.library.setTurnedDown(SOKAK.uri, IDS.official, true));
    expect(song.video?.videoId).toBe(IDS.label);
    expect(standings(song)).toEqual([
      [IDS.label, 'shown'],
      [IDS.live, 'available'],
      [IDS.official, 'turned-down'],
    ]);
    expect(song).toMatchObject({ choices: 2, edited: true });

    const again = songOf(r.library.setTurnedDown(SOKAK.uri, IDS.official, false));
    expect(again.video?.videoId).toBe(IDS.official);
    expect(again).toMatchObject({ choices: 3, edited: false });
  });

  it('takes the pin off a video that is turned down', async () => {
    const r = rig();
    songOf(await r.library.pin(SOKAK.uri, IDS.pasted));
    const song = songOf(r.library.setTurnedDown(SOKAK.uri, IDS.pasted, true));
    expect(song.video).toMatchObject({ videoId: IDS.official, pinned: false });
    expect(r.h.store.getTrack(SOKAK.uri)?.pin).toBeNull();
  });

  it('for the song playing, does what "wrong video" under the video does', () => {
    const r = rig();
    play(r);
    const song = songOf(r.library.setTurnedDown(SOKAK.uri, IDS.official, true));
    expect(r.h.shown()).toBe(IDS.label);
    expect(song.video?.videoId).toBe(IDS.label);

    // Allowed again, the better video does not take the place of the one on screen, here or there.
    const again = songOf(r.library.setTurnedDown(SOKAK.uri, IDS.official, false));
    expect(r.h.shown()).toBe(IDS.label);
    expect(standings(again)).toEqual([
      [IDS.label, 'shown'],
      [IDS.official, 'available'],
      [IDS.live, 'available'],
    ]);
  });

  it('lets the player try again a video it failed on', () => {
    const r = rig();
    r.h.store.markUnplayable(IDS.official, 150, T0);
    expect(songOf(r.library.song(SOKAK.uri)).videos.at(-1)).toMatchObject({
      videoId: IDS.official,
      standing: 'unplayable',
    });
    const song = songOf(r.library.setTurnedDown(SOKAK.uri, IDS.official, false));
    expect(song.video?.videoId).toBe(IDS.official);
    expect(r.h.store.getUnplayable([IDS.official]).size).toBe(0);
  });
});

describe('offsets', () => {
  it('keeps one for any video of a song, in whole milliseconds, and forgets it', () => {
    const r = rig();
    const song = songOf(r.library.setOffset(SOKAK.uri, IDS.label, 12.34567));
    expect(song.videos[1]).toMatchObject({
      videoId: IDS.label,
      offset: { seconds: 12.346, origin: 'user' },
    });
    expect(song.edited).toBe(true);
    expect(r.h.store.getOffset(SOKAK.uri, IDS.label)?.seconds).toBe(12.346);

    const reset = songOf(r.library.setOffset(SOKAK.uri, IDS.label, null));
    expect(reset.videos[1]?.offset.origin).not.toBe('user');
    expect(r.h.store.getOffset(SOKAK.uri, IDS.label)).toBeNull();
  });

  it('moves the video on screen for the song that is playing', () => {
    const r = rig();
    play(r);
    songOf(r.library.setOffset(SOKAK.uri, IDS.official, -3));
    expect(r.h.match()).toMatchObject({ offset: { seconds: -3, origin: 'user' } });
    expect(r.h.shown()).toBe(IDS.official);
  });

  it('refuses a number that is no offset, or a video that is none', () => {
    const r = rig();
    for (const seconds of [NaN, Infinity, 1e9]) {
      expect(r.library.setOffset(SOKAK.uri, IDS.label, seconds)).toEqual({
        ok: false,
        reason: 'failed',
      });
    }
    expect(r.library.setOffset(SOKAK.uri, 'nope', 1).ok).toBe(false);
    expect(r.library.setTurnedDown(SOKAK.uri, 'nope', true).ok).toBe(false);
    expect(r.h.store.getOffsets(SOKAK.uri).size).toBe(0);
  });
});

describe('the cover', () => {
  it('is chosen for a song that is not playing, and kept with it', () => {
    const r = rig();
    const song = songOf(r.library.setCover(SOKAK.uri, true));
    expect(song).toMatchObject({ cover: true, showsCover: true, edited: true });
    expect(r.h.store.getSongOptions(SOKAK.uri)?.options.cover).toBe(true);
    expect(songOf(r.library.setCover(SOKAK.uri, null))).toMatchObject({
      cover: null,
      showsCover: false,
      edited: false,
    });
  });

  it('is the window’s own choice for the song that is playing', () => {
    const r = rig();
    play(r);
    expect(songOf(r.library.setCover(SOKAK.uri, true)).showsCover).toBe(true);
    expect(r.showing.cover()).toBe(true);
  });
});

describe('a song the store does not have', () => {
  it('is refused by every action, and nothing is written', async () => {
    const r = rig();
    const refused = { ok: false, reason: 'unknown-song' };
    expect(r.library.unpin(THIRD.uri)).toEqual(refused);
    expect(r.library.setTurnedDown(THIRD.uri, IDS.official, true)).toEqual(refused);
    expect(r.library.setOffset(THIRD.uri, IDS.official, 1)).toEqual(refused);
    expect(r.library.setCover(THIRD.uri, true)).toEqual(refused);
    expect(await r.library.pin(THIRD.uri, IDS.official)).toEqual(refused);
    expect(r.h.store.getTrack(THIRD.uri)).toBeNull();
  });
});

describe('the news that a song changed', () => {
  it('follows a verdict, not the search for one', async () => {
    const r = rig({ prepare: () => undefined });
    r.h.youtube.searchAnswers.push([IDS.official, IDS.label]);
    r.h.service.setTrack(SOKAK);
    for (const snapshot of r.h.snapshots) r.library.matchChanged(snapshot);
    expect(r.changes).toEqual([]);

    await r.h.clock.advance(START_WAIT_MS);
    for (const snapshot of r.h.snapshots) r.library.matchChanged(snapshot);
    expect(r.changes).toEqual([{ trackUri: SOKAK.uri }]);

    // The same verdict again (the day's quota moved, say) is no news.
    r.library.matchChanged(r.h.service.current());
    expect(r.changes).toHaveLength(1);
    r.h.service.wrongVideo(SOKAK.uri, IDS.official);
    r.library.matchChanged(r.h.service.current());
    expect(r.changes).toHaveLength(2);
    r.library.matchChanged(INITIAL_MATCH_SNAPSHOT);
    expect(r.changes).toHaveLength(2);
  });

  it('names the song that was playing and the one that is', () => {
    const r = rig();
    r.showing.setTrack(SOKAK);
    expect(r.changes).toEqual([{ trackUri: SOKAK.uri }]);
    r.showing.setTrack(OTHER);
    expect(r.changes.slice(1)).toEqual([{ trackUri: SOKAK.uri }, { trackUri: OTHER.uri }]);
    r.showing.setTrack(null);
    expect(r.changes.slice(3)).toEqual([{ trackUri: OTHER.uri }]);
  });

  it('names the song a choice was made for, and no song when every song’s changed', () => {
    const r = rig();
    r.showing.setTrack(SOKAK);
    r.changes.length = 0;
    r.showing.setCover(SOKAK.uri, true);
    expect(r.changes).toEqual([{ trackUri: SOKAK.uri }]);
    r.showing.setCoverAlways(true);
    expect(r.changes.at(-1)).toEqual({ trackUri: null });
  });

  it('starts from what shows when the library is made', () => {
    const r = rig();
    r.library.showingChanged(INITIAL_SHOWING);
    expect(r.changes).toEqual([]);
  });
});

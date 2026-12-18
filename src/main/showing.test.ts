import { describe, expect, it, vi } from 'vitest';
import { MAX_LYRICS_SHIFT_SECONDS, NO_SONG_OPTIONS, type Showing } from '@shared/showing';
import { createShowing, SHOWING_SETTINGS_KEY, type ShowingOwnerOptions } from './showing';
import { MEMORY, openDatabase } from './store/database';
import { createSqliteStore } from './store/sqlite-store';
import { testTrack } from './store/test-data';

const A = testTrack(1);
const B = testTrack(2);

function rig(store: ShowingOwnerOptions['store'] = createSqliteStore(openDatabase(MEMORY).db, {})) {
  const states: Showing[] = [];
  const onChoice = vi.fn();
  const showing = createShowing({
    store,
    now: () => 7,
    onChange: (state) => states.push(state),
    onChoice,
  });
  return { showing, states, store, onChoice };
}

describe('what shows with a song', () => {
  it('is kept with the song, and back when it plays again', () => {
    const { showing, store } = rig();
    showing.setTrack(A);
    showing.setCover(A.uri, true);
    showing.setLyricsShown(A.uri, false);
    showing.setLyricsShift(A.uri, -0.5004);
    const chosen = { cover: true, lyrics: false, lyricsShiftSeconds: -0.5 };
    expect(showing.current()).toEqual({ trackUri: A.uri, song: chosen, coverAlways: false });

    showing.setTrack(B);
    expect(showing.current().song).toEqual(NO_SONG_OPTIONS);
    expect(showing.cover()).toBe(false);
    showing.setTrack(null);
    showing.setTrack(A);
    expect(showing.current().song).toEqual(chosen);
    expect(store.getSongOptions(A.uri)).toEqual({ options: chosen, at: 7 });
  });

  it('follows every other song until it has a choice of its own', () => {
    const { showing, store } = rig();
    showing.setTrack(A);
    showing.setCoverAlways(true);
    expect(showing.cover()).toBe(true);
    showing.toggleCover();
    expect(showing.cover()).toBe(false);
    expect(store.getSongOptions(A.uri)?.options.cover).toBe(false);
    // Back to what the others do: that is no choice, and nothing is kept.
    showing.toggleCover();
    expect(showing.cover()).toBe(true);
    expect(store.getSongOptions(A.uri)).toBeNull();
    showing.setCoverAlways(false);
    expect(showing.cover()).toBe(false);
  });

  it('takes a choice for a song that is not playing, into the store and nowhere else', () => {
    const { showing, states, store, onChoice } = rig();
    showing.setTrack(A);
    showing.setLyricsShift(A.uri, 2);
    showing.setTrack(B);
    const before = states.length;
    onChoice.mockClear();

    showing.setCoverFor(A, true);
    expect(store.getSongOptions(A.uri)?.options).toEqual({
      cover: true,
      lyrics: null,
      lyricsShiftSeconds: 2,
    });
    // The song that is playing is another one: nothing to tell the window.
    expect(states).toHaveLength(before);
    expect(onChoice).not.toHaveBeenCalled();
    showing.setTrack(A);
    expect(showing.cover()).toBe(true);
  });

  it('for a song that is not playing, too, a choice that is what every song does is none', () => {
    const { showing, store } = rig();
    showing.setCoverFor(A, false);
    expect(store.getSongOptions(A.uri)).toBeNull();
    showing.setCoverFor(A, true);
    showing.setCoverFor(A, null);
    expect(store.getSongOptions(A.uri)).toBeNull();
    showing.setCoverAlways(true);
    showing.setCoverFor(A, true);
    expect(store.getSongOptions(A.uri)).toBeNull();
    showing.setCoverFor(A, false);
    expect(store.getSongOptions(A.uri)?.options.cover).toBe(false);
  });

  it('for the song that is playing, the library’s choice is the window’s own', () => {
    const { showing, onChoice } = rig();
    showing.setTrack(A);
    showing.setCoverFor(A, true);
    expect(showing.current().song.cover).toBe(true);
    expect(showing.cover()).toBe(true);
    expect(onChoice).toHaveBeenCalledTimes(1);
  });

  it('tells a choice from a change of song', () => {
    const { showing, states, onChoice } = rig();
    showing.setTrack(A);
    showing.setTrack(B);
    expect(states).toHaveLength(2);
    expect(onChoice).not.toHaveBeenCalled();
    showing.setCover(B.uri, true);
    showing.setCoverAlways(true);
    expect(onChoice).toHaveBeenCalledTimes(2);
  });

  it('remembers the choice for every song', () => {
    const { showing, store } = rig();
    showing.setCoverAlways(true);
    expect(rig(store).showing.current().coverAlways).toBe(true);
    store.setSetting(SHOWING_SETTINGS_KEY, ['damaged']);
    expect(rig(store).showing.current().coverAlways).toBe(false);
  });

  it('ignores an action about another song, and a shift that is none', () => {
    const { showing, states } = rig();
    showing.toggleCover();
    showing.setCover(A.uri, true);
    showing.setTrack(A);
    states.length = 0;
    showing.setTrack({ ...A });
    showing.setCover(B.uri, true);
    showing.setLyricsShift(A.uri, MAX_LYRICS_SHIFT_SECONDS + 1);
    showing.setLyricsShift(A.uri, Number.NaN);
    showing.setCoverAlways(false);
    expect(states).toEqual([]);
  });

  it('holds while the song plays when nothing can be stored or read', () => {
    const broken = (): never => {
      throw new Error('a failing disk');
    };
    const { showing } = rig({
      getSongOptions: broken,
      setSongOptions: broken,
      getSetting: broken,
      setSetting: broken,
    });
    showing.setTrack(A);
    showing.setCover(A.uri, true);
    showing.setCoverAlways(true);
    expect(showing.cover()).toBe(true);
    expect(showing.current().coverAlways).toBe(true);
  });
});

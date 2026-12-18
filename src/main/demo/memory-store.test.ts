import { describe, expect, it } from 'vitest';
import type { Lyrics } from '@shared/lyrics';
import { NO_SONG_OPTIONS } from '@shared/showing';
import { MEMORY, openDatabase } from '../store/database';
import { createSqliteStore } from '../store/sqlite-store';
import { testTrack } from '../store/test-data';
import { keepDemoSongsInMemory } from './memory-store';
import { isDemoUri } from './songs';

const DEMO = testTrack(1, { uri: 'spotify:track:vibesdemo0000000000001' });
const OTHER = testTrack(2);
const LYRICS: Lyrics = { status: 'plain', lines: ['La la la'] };

function rig() {
  const store = createSqliteStore(openDatabase(MEMORY).db, {});
  return { store, demo: keepDemoSongsInMemory(store, isDemoUri) };
}

describe('the store with demo songs kept in memory', () => {
  it("keeps a demo song's options and lyrics, and writes nothing about it", () => {
    const { store, demo } = rig();
    const chosen = { ...NO_SONG_OPTIONS, lyrics: false };
    demo.setSongOptions(DEMO, chosen, 1_000);
    demo.putLyrics(DEMO.uri, LYRICS, 2_000);

    expect(demo.getSongOptions(DEMO.uri)).toEqual({ options: chosen, at: 1_000 });
    expect(demo.getLyrics(DEMO.uri)).toEqual({ lyrics: LYRICS, fetchedAt: 2_000 });
    expect(store.getSongOptions(DEMO.uri)).toBeNull();
    expect(store.getLyrics(DEMO.uri)).toBeNull();
    expect(store.listTracks()).toEqual([]);

    // As the store does: no choice at all is nothing kept.
    demo.setSongOptions(DEMO, NO_SONG_OPTIONS, 3_000);
    expect(demo.getSongOptions(DEMO.uri)).toBeNull();
  });

  it('writes every other song, and the settings, to the store', () => {
    const { store, demo } = rig();
    const chosen = { ...NO_SONG_OPTIONS, cover: true };
    demo.setSongOptions(OTHER, chosen, 1_000);
    demo.putLyrics(OTHER.uri, LYRICS, 2_000);
    demo.setSetting('showing', { coverAlways: false });

    expect(store.getSongOptions(OTHER.uri)).toEqual({ options: chosen, at: 1_000 });
    expect(store.getLyrics(OTHER.uri)).toEqual({ lyrics: LYRICS, fetchedAt: 2_000 });
    expect(demo.getSetting('showing')).toEqual({ coverAlways: false });
    expect(store.listTracks().map((track) => track.track.uri)).toEqual([OTHER.uri]);
    expect(demo.deleteLyricsFetchedBefore(3_000)).toBe(1);
  });
});

import { describe, expect, expectTypeOf, it } from 'vitest';
import type { SystemPreferences } from 'electron';
import {
  SPOTIFY_PLAYBACK_CHANGED,
  parseSpotifyNotice,
  subscribeSpotifyPlaybackChanged,
  type DistributedNotifications,
  type SpotifyNotice,
} from './spotify-notification';

/** The payload's shape as seen in M0 (D-011), with made-up values. */
const USER_INFO = {
  'Track ID': 'spotify:track:0000000000000000000001',
  Name: 'Test Song',
  Artist: 'Test Artist',
  Album: 'Test Album',
  Duration: 215_000,
  'Playback Position': 12.5,
  'Player State': 'Playing',
};

/** A notification centre the test drives. */
function fakeCentre() {
  type Callback = Parameters<DistributedNotifications['subscribeNotification']>[1];
  const subscribers = new Map<number, { event: string; callback: Callback }>();
  let nextId = 41;
  const centre: DistributedNotifications = {
    subscribeNotification(event, callback) {
      nextId += 1;
      subscribers.set(nextId, { event, callback });
      return nextId;
    },
    unsubscribeNotification(id) {
      subscribers.delete(id);
    },
  };
  return {
    centre,
    subscribers,
    post: (event: string, userInfo: unknown): void => {
      for (const subscriber of [...subscribers.values()]) {
        if (subscriber.event === event) subscriber.callback(event, userInfo, '');
      }
    },
  };
}

describe('parseSpotifyNotice', () => {
  it('reads the state, the position and the track id', () => {
    expect(parseSpotifyNotice(USER_INFO)).toEqual({
      state: 'Playing',
      position: 12.5,
      trackId: 'spotify:track:0000000000000000000001',
    });
  });

  it('keeps nothing else from the payload', () => {
    const text = JSON.stringify(parseSpotifyNotice(USER_INFO));
    for (const secret of ['Test Song', 'Test Artist', 'Test Album', '215000']) {
      expect(text).not.toContain(secret);
    }
  });

  it('gives null for anything missing or of the wrong type', () => {
    const none: SpotifyNotice = { state: null, position: null, trackId: null };
    for (const value of [undefined, null, 'Playing', 42, [USER_INFO], {}]) {
      expect(parseSpotifyNotice(value)).toEqual(none);
    }
    expect(
      parseSpotifyNotice({
        'Player State': 1,
        'Playback Position': '12.5',
        'Track ID': '',
      }),
    ).toEqual(none);
    expect(parseSpotifyNotice({ 'Playback Position': Number.NaN })).toEqual(none);
    expect(parseSpotifyNotice({ 'Playback Position': Number.POSITIVE_INFINITY })).toEqual(none);
  });

  it('keeps what it can when only some fields are usable', () => {
    expect(parseSpotifyNotice({ 'Player State': 'Paused', 'Playback Position': 'x' })).toEqual({
      state: 'Paused',
      position: null,
      trackId: null,
    });
  });

  it('cuts a state that is far too long to be one', () => {
    const notice = parseSpotifyNotice({ 'Player State': 'x'.repeat(10_000) });
    expect(notice.state).toHaveLength(40);
  });
});

describe('subscribeSpotifyPlaybackChanged', () => {
  it("is satisfied by Electron's systemPreferences", () => {
    expectTypeOf<SystemPreferences>().toExtend<DistributedNotifications>();
  });

  it('subscribes to the playback notification and reports each one', () => {
    const { centre, subscribers, post } = fakeCentre();
    const notices: SpotifyNotice[] = [];
    subscribeSpotifyPlaybackChanged(centre, (notice) => notices.push(notice));

    expect([...subscribers.values()].map((subscriber) => subscriber.event)).toEqual([
      SPOTIFY_PLAYBACK_CHANGED,
    ]);
    expect(SPOTIFY_PLAYBACK_CHANGED).toBe('com.spotify.client.PlaybackStateChanged');

    post(SPOTIFY_PLAYBACK_CHANGED, USER_INFO);
    post(SPOTIFY_PLAYBACK_CHANGED, { 'Player State': 'Paused' });
    post(SPOTIFY_PLAYBACK_CHANGED, 'garbage');
    expect(notices).toEqual([
      { state: 'Playing', position: 12.5, trackId: 'spotify:track:0000000000000000000001' },
      { state: 'Paused', position: null, trackId: null },
      { state: null, position: null, trackId: null },
    ]);
  });

  it('unsubscribes once, and reports nothing afterwards', () => {
    const { centre, subscribers, post } = fakeCentre();
    const notices: SpotifyNotice[] = [];
    const unsubscribe = subscribeSpotifyPlaybackChanged(centre, (notice) => notices.push(notice));

    unsubscribe();
    unsubscribe();
    expect(subscribers.size).toBe(0);
    post(SPOTIFY_PLAYBACK_CHANGED, USER_INFO);
    expect(notices).toEqual([]);
  });
});

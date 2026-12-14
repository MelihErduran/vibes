import { describe, expect, it } from 'vitest';
import { INITIAL_MATCH_SNAPSHOT, parseMatchSnapshot } from '@shared/match';
import {
  createFixedMatchController,
  createIdleResolver,
  isResolverOff,
  SMOKE_VIDEO_ID,
} from './fixed';

describe('createFixedMatchController', () => {
  it('always shows the one video, in a snapshot the UI accepts', async () => {
    const controller = createFixedMatchController(SMOKE_VIDEO_ID);
    const snapshot = controller.current();
    expect(parseMatchSnapshot(snapshot)).toEqual(snapshot);
    expect(snapshot.match).toMatchObject({ status: 'matched', video: { videoId: SMOKE_VIDEO_ID } });

    controller.wrongVideo('spotify:track:A', SMOKE_VIDEO_ID);
    controller.playerFailed(SMOKE_VIDEO_ID, 150);
    expect(await controller.pinVideo('spotify:track:A', 'dQw4w9WgXcQ')).toEqual({
      ok: false,
      reason: 'track-changed',
    });
    expect(controller.setApiKey('made-up-key')).toEqual({ ok: false, reason: 'write-failed' });
    expect(controller.current()).toBe(snapshot);
  });

  it('takes the video away and gives it back, telling the listener each time', () => {
    const pushed: unknown[] = [];
    const controller = createFixedMatchController(SMOKE_VIDEO_ID, (snapshot) => {
      pushed.push(snapshot.match.status);
    });
    const withVideo = controller.current();

    controller.setHasVideo(false);
    const without = controller.current();
    expect(parseMatchSnapshot(without)).toEqual(without);
    expect(without.match).toMatchObject({ status: 'no-match', reason: 'nothing-found' });
    controller.setHasVideo(false);
    controller.setHasVideo(true);
    expect(controller.current()).toBe(withVideo);
    expect(pushed).toEqual(['no-match', 'matched']);
  });
});

describe('createIdleResolver', () => {
  it('hears about tracks and never has a video', () => {
    const resolver = createIdleResolver();
    resolver.setTrack({
      uri: 'spotify:track:A',
      kind: 'track',
      name: 'Song A',
      artist: 'Artist',
      album: 'Album',
      albumArtist: 'Artist',
      durationSeconds: 200,
    });
    resolver.retry('spotify:track:A');
    expect(resolver.current()).toBe(INITIAL_MATCH_SNAPSHOT);
  });
});

describe('isResolverOff', () => {
  it('is off only for VIBES_RESOLVER=off', () => {
    expect(isResolverOff({ VIBES_RESOLVER: 'off' })).toBe(true);
    expect(isResolverOff({ VIBES_RESOLVER: 'OFF' })).toBe(false);
    expect(isResolverOff({ VIBES_RESOLVER: '' })).toBe(false);
    expect(isResolverOff({})).toBe(false);
  });
});

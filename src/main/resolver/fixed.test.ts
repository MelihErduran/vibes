import { describe, expect, it } from 'vitest';
import { INITIAL_MATCH_SNAPSHOT, parseMatchSnapshot } from '@shared/match';
import { MAX_OFFSET_SECONDS } from '@shared/sync';
import {
  createFixedMatchController,
  createIdleResolver,
  FIXED_TRACK_URI,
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
    expect(controller.current()).toEqual(withVideo);
    expect(pushed).toEqual(['no-match', 'matched']);
  });

  it('starts at an unconfirmed 0 s', () => {
    const controller = createFixedMatchController(SMOKE_VIDEO_ID);
    expect(controller.current().match).toMatchObject({
      trackUri: FIXED_TRACK_URI,
      offset: { seconds: 0, origin: 'guess' },
    });
  });

  it('really nudges, sets, confirms and resets the offset, telling the listener each time', () => {
    const offsets: unknown[] = [];
    const controller = createFixedMatchController(SMOKE_VIDEO_ID, (snapshot) => {
      expect(parseMatchSnapshot(snapshot)).toEqual(snapshot);
      offsets.push(snapshot.match.status === 'matched' ? snapshot.match.offset : null);
    });
    const offset = () => {
      const { match } = controller.current();
      return match.status === 'matched' ? match.offset : null;
    };

    controller.confirmOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID);
    expect(offset()).toEqual({ seconds: 0, origin: 'user' });
    // Ten quick nudges of 0.1 s add up to exactly 1 s.
    for (let i = 0; i < 10; i += 1) controller.nudgeOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, 0.1);
    expect(offset()).toEqual({ seconds: 1, origin: 'user' });
    controller.setOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, 2.5);
    expect(offset()).toEqual({ seconds: 2.5, origin: 'user' });
    controller.nudgeOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, MAX_OFFSET_SECONDS);
    expect(offset()).toEqual({ seconds: MAX_OFFSET_SECONDS, origin: 'user' });
    controller.resetOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID);
    expect(offset()).toEqual({ seconds: 0, origin: 'guess' });
    // Nothing changes, so nothing is sent.
    controller.resetOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID);
    expect(offsets).toHaveLength(14);
  });

  it('keeps the offset while the video is away, and ignores actions meanwhile', () => {
    const controller = createFixedMatchController(SMOKE_VIDEO_ID);
    controller.setOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, 4);
    controller.setHasVideo(false);
    controller.nudgeOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, 1);
    controller.setHasVideo(true);
    expect(controller.current().match).toMatchObject({ offset: { seconds: 4, origin: 'user' } });
  });

  it('ignores offset actions for another track or video, or with numbers out of range', () => {
    const pushed: unknown[] = [];
    const controller = createFixedMatchController(SMOKE_VIDEO_ID, (snapshot) => {
      pushed.push(snapshot);
    });
    const before = controller.current();
    controller.nudgeOffset('spotify:track:A', SMOKE_VIDEO_ID, 1);
    controller.setOffset(FIXED_TRACK_URI, 'dQw4w9WgXcQ', 1);
    controller.confirmOffset(FIXED_TRACK_URI, 'dQw4w9WgXcQ');
    controller.nudgeOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, Number.NaN);
    controller.setOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, MAX_OFFSET_SECONDS + 1);
    expect(controller.current()).toBe(before);
    expect(pushed).toEqual([]);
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
    resolver.nudgeOffset('spotify:track:A', 'dQw4w9WgXcQ', 1);
    resolver.setOffset('spotify:track:A', 'dQw4w9WgXcQ', 1);
    resolver.confirmOffset('spotify:track:A', 'dQw4w9WgXcQ');
    resolver.resetOffset('spotify:track:A', 'dQw4w9WgXcQ');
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

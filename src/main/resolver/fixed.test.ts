import { describe, expect, it } from 'vitest';
import { INITIAL_MATCH_SNAPSHOT, parseMatchSnapshot, type MatchSnapshot } from '@shared/match';
import { MAX_OFFSET_SECONDS } from '@shared/sync';
import {
  createFixedMatchController,
  createFixedResolver,
  createIdleResolver,
  FIXED_GUESS,
  FIXED_TRACK_URI,
  isResolverFixed,
  isResolverOff,
  SMOKE_VIDEO_ID,
} from './fixed';
import type { TrackQuery } from './types';

function track(id: string): TrackQuery {
  return {
    uri: `spotify:track:${id}`,
    kind: 'track',
    name: `Song ${id}`,
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    durationSeconds: 200,
  };
}

const A = track('A');
const B = track('B');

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
    expect(await controller.setApiKey('made-up-key')).toEqual({
      ok: false,
      reason: 'write-failed',
    });
    expect(await controller.checkApiKey()).toBe('not-checked');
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

describe('createFixedMatchController for a track of its own', () => {
  it('names that track, and takes offset actions for it only', () => {
    const controller = createFixedMatchController(SMOKE_VIDEO_ID, undefined, A.uri);
    expect(controller.current().match).toMatchObject({ status: 'matched', trackUri: A.uri });
    controller.setOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, 3);
    controller.setOffset(A.uri, SMOKE_VIDEO_ID, 2);
    expect(controller.current().match).toMatchObject({ offset: { seconds: 2, origin: 'user' } });
    controller.setHasVideo(false);
    expect(controller.current().match).toMatchObject({ status: 'no-match', trackUri: A.uri });
  });
});

describe('createFixedResolver', () => {
  /** A fixed resolver, with every snapshot it pushed (each checked as the preload would). */
  function setup() {
    const pushed: MatchSnapshot[] = [];
    const resolver = createFixedResolver(
      () => ({ videoId: SMOKE_VIDEO_ID, start: FIXED_GUESS }),
      (snapshot) => {
        expect(parseMatchSnapshot(snapshot)).toEqual(snapshot);
        pushed.push(snapshot);
      },
    );
    const offset = () => {
      const { match } = resolver.current();
      return match.status === 'matched' ? match.offset : null;
    };
    return { resolver, pushed, offset };
  }

  it('gives every track the one video, under its own URI, and nothing without a track', () => {
    const { resolver, pushed } = setup();
    expect(resolver.current()).toBe(INITIAL_MATCH_SNAPSHOT);

    resolver.setTrack(A);
    expect(resolver.current().match).toMatchObject({
      status: 'matched',
      trackUri: A.uri,
      video: { videoId: SMOKE_VIDEO_ID },
      offset: { seconds: 0, origin: 'guess' },
    });
    resolver.setTrack(A); // the same track again is not a change
    resolver.setTrack({ ...B, kind: 'local', uri: 'spotify:local:Artist:Album:Song+B:200' });
    expect(resolver.current().match).toMatchObject({
      status: 'matched',
      trackUri: 'spotify:local:Artist:Album:Song+B:200',
    });
    resolver.setTrack(null);
    expect(resolver.current()).toBe(INITIAL_MATCH_SNAPSHOT);
    resolver.setTrack(null);

    expect(pushed.map((snapshot) => snapshot.match.status)).toEqual(['matched', 'matched', 'none']);
  });

  it('gives each track the video it is told of, from its own start, and none to the others', () => {
    const own = 'M7lc1UVf-VF';
    const pushed: MatchSnapshot[] = [];
    const resolver = createFixedResolver(
      (uri) => (uri === A.uri ? { videoId: own, start: { seconds: 3, origin: 'expected' } } : null),
      (snapshot) => pushed.push(snapshot),
    );
    resolver.setTrack(A);
    expect(resolver.current().match).toMatchObject({
      status: 'matched',
      trackUri: A.uri,
      video: { videoId: own },
      offset: { seconds: 3, origin: 'expected' },
    });
    resolver.nudgeOffset(A.uri, own, 0.5);
    expect(resolver.current().match).toMatchObject({ offset: { seconds: 3.5, origin: 'user' } });
    resolver.resetOffset(A.uri, own);
    expect(resolver.current().match).toMatchObject({ offset: { seconds: 3, origin: 'expected' } });

    resolver.setTrack(B);
    expect(resolver.current()).toBe(INITIAL_MATCH_SNAPSHOT);
    expect(pushed.map((snapshot) => snapshot.match.status)).toEqual([
      'matched',
      'matched',
      'matched',
      'none',
    ]);
  });

  it("keeps each track's offset in memory, and changes it as the service does", () => {
    const { resolver, pushed, offset } = setup();
    resolver.setTrack(A);
    for (let i = 0; i < 10; i += 1) resolver.nudgeOffset(A.uri, SMOKE_VIDEO_ID, 0.1);
    expect(offset()).toEqual({ seconds: 1, origin: 'user' });

    resolver.setTrack(B);
    expect(offset()).toEqual({ seconds: 0, origin: 'guess' });
    resolver.confirmOffset(B.uri, SMOKE_VIDEO_ID);
    expect(offset()).toEqual({ seconds: 0, origin: 'user' });
    resolver.setOffset(B.uri, SMOKE_VIDEO_ID, 4.5);
    expect(offset()).toEqual({ seconds: 4.5, origin: 'user' });

    resolver.setTrack(A);
    expect(offset()).toEqual({ seconds: 1, origin: 'user' });
    resolver.resetOffset(A.uri, SMOKE_VIDEO_ID);
    expect(offset()).toEqual({ seconds: 0, origin: 'guess' });

    resolver.setTrack(B);
    expect(offset()).toEqual({ seconds: 4.5, origin: 'user' });
    expect(pushed.at(-1)).toBe(resolver.current());
  });

  it('ignores actions for a track that is not playing, another video, or no track', async () => {
    const { resolver, pushed } = setup();
    resolver.nudgeOffset(A.uri, SMOKE_VIDEO_ID, 1);
    resolver.setTrack(A);
    const before = resolver.current();
    resolver.nudgeOffset(B.uri, SMOKE_VIDEO_ID, 1);
    resolver.setOffset(A.uri, 'dQw4w9WgXcQ', 1);
    resolver.nudgeOffset(A.uri, SMOKE_VIDEO_ID, Number.NaN);
    resolver.wrongVideo(A.uri, SMOKE_VIDEO_ID);
    resolver.playerFailed(SMOKE_VIDEO_ID, 150);
    resolver.unpinVideo(A.uri);
    resolver.retry(A.uri);
    resolver.clearApiKey();
    expect(await resolver.pinVideo(A.uri, 'dQw4w9WgXcQ')).toEqual({
      ok: false,
      reason: 'track-changed',
    });
    expect(await resolver.setApiKey('made-up-key')).toEqual({ ok: false, reason: 'write-failed' });
    expect(await resolver.checkApiKey()).toBe('not-checked');
    expect(resolver.current()).toBe(before);
    expect(pushed).toHaveLength(1);
  });

  it('sends nothing once stopped', () => {
    const { resolver, pushed } = setup();
    resolver.setTrack(A);
    resolver.stop();
    resolver.setOffset(A.uri, SMOKE_VIDEO_ID, 2);
    resolver.setTrack(B);
    expect(pushed).toHaveLength(1);
  });
});

describe('createIdleResolver', () => {
  it('hears about tracks and never has a video', () => {
    const resolver = createIdleResolver();
    resolver.setTrack(A);
    resolver.retry('spotify:track:A');
    resolver.nudgeOffset('spotify:track:A', 'dQw4w9WgXcQ', 1);
    resolver.setOffset('spotify:track:A', 'dQw4w9WgXcQ', 1);
    resolver.confirmOffset('spotify:track:A', 'dQw4w9WgXcQ');
    resolver.resetOffset('spotify:track:A', 'dQw4w9WgXcQ');
    expect(resolver.current()).toBe(INITIAL_MATCH_SNAPSHOT);
  });
});

describe('isResolverOff and isResolverFixed', () => {
  it('is off only for VIBES_RESOLVER=off', () => {
    expect(isResolverOff({ VIBES_RESOLVER: 'off' })).toBe(true);
    expect(isResolverOff({ VIBES_RESOLVER: 'fixed' })).toBe(false);
    expect(isResolverOff({ VIBES_RESOLVER: 'OFF' })).toBe(false);
    expect(isResolverOff({ VIBES_RESOLVER: '' })).toBe(false);
    expect(isResolverOff({})).toBe(false);
  });

  it('is fixed only for VIBES_RESOLVER=fixed', () => {
    expect(isResolverFixed({ VIBES_RESOLVER: 'fixed' })).toBe(true);
    expect(isResolverFixed({ VIBES_RESOLVER: 'off' })).toBe(false);
    expect(isResolverFixed({ VIBES_RESOLVER: 'FIXED' })).toBe(false);
    expect(isResolverFixed({ VIBES_RESOLVER: '' })).toBe(false);
    expect(isResolverFixed({})).toBe(false);
  });
});

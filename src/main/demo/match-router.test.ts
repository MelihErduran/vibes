import { describe, expect, it, vi } from 'vitest';
import { INITIAL_MATCH_SNAPSHOT, type MatchSnapshot } from '@shared/match';
import type { TrackInfo } from '@shared/now-playing';
import type { ResolverService } from '../resolver/controller';
import { createFixedResolver, createIdleResolver } from '../resolver/fixed';
import type { TrackQuery } from '../resolver/types';
import { createMatchRouter } from './match-router';
import { DEMO_TRACKS, demoVideoFor, isDemoUri } from './songs';

function first(): TrackInfo {
  const [song] = DEMO_TRACKS;
  if (song === undefined) throw new Error('The demo has no songs');
  return song;
}

function track(uri: string): TrackQuery {
  const { name, artist, album, albumArtist, durationSeconds } = first();
  return { uri, kind: 'track', name, artist, album, albumArtist, durationSeconds };
}

const SPOTIFY_SONG = track('spotify:track:4ygJHbpMGwZknVFaRikdFr');
const DEMO_SONG = track(first().uri);
const DEMO_VIDEO = demoVideoFor(DEMO_SONG.uri)?.videoId ?? '';
const DEMO_OFFSET = demoVideoFor(DEMO_SONG.uri)?.start.seconds ?? 0;

/** The real resolver's snapshot, with a key and a quota a demo resolver does not have. */
const REAL_SNAPSHOT: MatchSnapshot = {
  ...INITIAL_MATCH_SNAPSHOT,
  apiKey: 'works',
  quota: {
    day: '2026-12-18',
    searchesUsed: 5,
    searchLimit: 95,
    unitsUsed: 12,
    unitLimit: 9_500,
    resetsAt: Date.UTC(2026, 11, 19, 8),
  },
  queued: 2,
};

/** A real resolver, and a spy on each thing it is asked that the tests look at. */
function fakeReal() {
  const spies = {
    setTrack: vi.fn<ResolverService['setTrack']>(),
    startBackground: vi.fn<ResolverService['startBackground']>(),
    nudgeOffset: vi.fn<ResolverService['nudgeOffset']>(),
    playerFailed: vi.fn<ResolverService['playerFailed']>(),
    clearApiKey: vi.fn<ResolverService['clearApiKey']>(),
    storeChanged: vi.fn<ResolverService['storeChanged']>(),
    stop: vi.fn<ResolverService['stop']>(),
  };
  const real: ResolverService = { ...createIdleResolver(), current: () => REAL_SNAPSHOT, ...spies };
  return { real, spies };
}

function setup() {
  const sent: MatchSnapshot[] = [];
  const router = createMatchRouter({ isDemo: isDemoUri, onSnapshot: (s) => sent.push(s) });
  const { real: resolver, spies: real } = fakeReal();
  router.setReal(resolver);
  const demo = createFixedResolver(demoVideoFor, (snapshot) => {
    router.fromDemo(snapshot);
  });
  return { router, real, demo, sent };
}

describe('the match router', () => {
  it('is the real resolver while no demo runs', () => {
    const { router, real, sent } = setup();
    expect(router.current()).toBe(REAL_SNAPSHOT);
    router.setTrack(SPOTIFY_SONG);
    expect(real.setTrack).toHaveBeenCalledWith(SPOTIFY_SONG);
    router.fromReal(REAL_SNAPSHOT);
    expect(sent).toEqual([REAL_SNAPSHOT]);
  });

  it("gives the UI the demo song's match, with the real key and quota", () => {
    const { router, real, demo, sent } = setup();
    router.setDemo(demo);
    router.setTrack(DEMO_SONG);
    expect(real.setTrack).not.toHaveBeenCalled();
    const expected = { ...REAL_SNAPSHOT, match: demo.current().match };
    expect(demo.current().match).toMatchObject({
      status: 'matched',
      trackUri: DEMO_SONG.uri,
      video: { videoId: DEMO_VIDEO },
      offset: { origin: 'expected' },
    });
    expect(router.current()).toEqual(expected);
    expect(sent.at(-1)).toEqual(expected);

    // News from the real resolver keeps the demo's song.
    router.fromReal({ ...REAL_SNAPSHOT, queued: 3 });
    expect(sent.at(-1)).toEqual({ ...expected, queued: 3 });
  });

  it('sends a demo song to nobody once the demo is over', () => {
    const { router, real, demo, sent } = setup();
    router.setDemo(demo);
    router.setDemo(null);
    expect(sent.at(-1)).toBe(REAL_SNAPSHOT);
    const count = sent.length;

    router.setTrack(DEMO_SONG);
    router.nudgeOffset(DEMO_SONG.uri, DEMO_VIDEO, 1);
    router.storeChanged(DEMO_SONG.uri, 'offset');
    demo.setTrack(DEMO_SONG); // a demo resolver left running says something
    expect(real.setTrack).not.toHaveBeenCalled();
    expect(real.nudgeOffset).not.toHaveBeenCalled();
    expect(real.storeChanged).not.toHaveBeenCalled();
    expect(sent).toHaveLength(count);
  });

  it("sends every other song's actions to the real resolver, demo or not", () => {
    const { router, real, demo } = setup();
    router.setDemo(demo);
    router.setTrack(DEMO_SONG);
    router.nudgeOffset(SPOTIFY_SONG.uri, 'abcdefghijk', 1);
    router.storeChanged(SPOTIFY_SONG.uri, 'pin');
    router.clearApiKey();
    router.startBackground();
    expect(real.nudgeOffset).toHaveBeenCalledWith(SPOTIFY_SONG.uri, 'abcdefghijk', 1);
    expect(real.storeChanged).toHaveBeenCalledWith(SPOTIFY_SONG.uri, 'pin');
    expect(real.clearApiKey).toHaveBeenCalled();
    expect(real.startBackground).toHaveBeenCalled();

    router.nudgeOffset(DEMO_SONG.uri, DEMO_VIDEO, 0.5);
    expect(router.current().match).toMatchObject({
      offset: { seconds: DEMO_OFFSET + 0.5, origin: 'user' },
    });
  });

  it("tells the demo of the player's failure while it runs, and the real resolver after", () => {
    const { router, real, demo } = setup();
    router.setDemo(demo);
    router.playerFailed(DEMO_VIDEO, 150);
    expect(real.playerFailed).not.toHaveBeenCalled();
    router.setDemo(null);
    router.playerFailed('abcdefghijk', 150);
    expect(real.playerFailed).toHaveBeenCalledWith('abcdefghijk', 150);
  });

  it('tells both that there is no track, and stops both', () => {
    const { router, real, demo } = setup();
    router.setDemo(demo);
    router.setTrack(DEMO_SONG);
    router.setTrack(null);
    expect(real.setTrack).toHaveBeenCalledWith(null);
    expect(demo.current()).toBe(INITIAL_MATCH_SNAPSHOT);
    router.stop();
    demo.setTrack(DEMO_SONG); // stopped: says nothing more
    expect(demo.current()).toBe(INITIAL_MATCH_SNAPSHOT);
    expect(real.stop).toHaveBeenCalled();
  });
});

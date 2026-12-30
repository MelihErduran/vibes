/**
 * Whole songs through the sync lock and the simulated player together (testing-world.ts): the
 * player behaves as the real one was measured to, Spotify as D-027 says, and every scenario is
 * run with several seeds. Each asserts the safety rules on every step, the steady drift against
 * the truth (the brief's target: under 150 ms), and how many seeks it took.
 */
import { describe, expect, it } from 'vitest';
import { MAX_LOAD_RETRIES } from './sync-tuning';
import { World, type WorldSetup } from './testing-world';

const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

/** A four-minute video for a song with no intro. */
const VIDEO = { videoId: 'VIDEO000001', durationSeconds: 240.4 };
const OTHER = { videoId: 'VIDEO000002', durationSeconds: 200.7 };

function world(seed: number, setup: Partial<WorldSetup> = {}): World {
  return new World({ seed, video: VIDEO, song: { position: 60 }, ...setup });
}

/** The assertions every scenario makes. */
function expectSafeAndLocked(w: World, worstMs = 150): void {
  expect(w.violations, w.log()).toEqual([]);
  expect(w.player.endScreens, w.log()).toBe(0);
  expect(w.player.seeksPastEnd).toBe(0);
  const steady = w.steadyDrift();
  expect(steady.watchedMs, 'no steady spell to measure').toBeGreaterThan(0);
  expect(steady.stillMs, w.log()).toBe(0);
  expect(steady.worstMs, w.log()).toBeLessThan(worstMs);
}

/** Commands sent since `from` (an index into `w.sent`), of one type. */
function sentSince(w: World, from: number, type: string): number {
  return w.sent.slice(from).filter((sent) => sent.command.type === type).length;
}

/** The loads sent: when, in seconds since the first, where in the video, and why. */
function loadsOf(w: World): { after: number; start: number; reason: string }[] {
  const from = w.sent[0]?.at ?? 0;
  return w.sent.flatMap(({ at, command, reason }) =>
    command.type === 'load'
      ? [{ after: (at - from) / 1000, start: command.startSeconds, reason }]
      : [],
  );
}

describe.each(SEEDS)('seed %i', (seed) => {
  it('plays from the middle of a song', () => {
    const w = world(seed).run(60);
    expectSafeAndLocked(w);
    expect(w.count('load')).toBe(1);
    // Nothing that brings YouTube's title back (D-062).
    expect(w.count('seek'), w.log()).toBe(0);
    expect(w.phase).toBe('locked');
  });

  it('pauses with the song, at the right frame, and resumes with it', () => {
    const w = world(seed).run(20).pauseSong().run(5);
    expect(w.phase).toBe('paused');
    expect(w.player.state).toBe('paused');
    expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(100);
    const atPause = w.sent.length;
    w.resumeSong().run(20);
    expectSafeAndLocked(w);
    expect(w.count('pause')).toBe(1);
    expect(w.count('seek', 'song-paused'), w.log()).toBeLessThanOrEqual(1);
    expect(sentSince(w, atPause, 'seek'), w.log()).toBeLessThanOrEqual(1);
  });

  it('is in step within 1.5 s of every play, however Spotify starts (D-053)', () => {
    const w = world(seed).run(15);
    for (let i = 0; i < 4; i++) {
      // After a plain pause Spotify goes on a little past it, at once.
      w.pauseSong().run(3);
      const before = w.sent.length;
      w.resumeSong().run(1.5);
      expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(100);
      expect(sentSince(w, before, 'seek'), w.log()).toBeLessThanOrEqual(1);
      // After a seek while paused its position stands still for a moment first.
      w.run(5).pauseSong().run(3).seekSong(60).run(2);
      const beforeLate = w.sent.length;
      w.resumeSong().run(1.5);
      expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(150);
      expect(sentSince(w, beforeLate, 'seek'), w.log()).toBeLessThanOrEqual(1);
      w.run(5);
    }
    expectSafeAndLocked(w);
  });

  it('follows seeks in the song, playing and paused, with a seek each', () => {
    const w = world(seed).run(15);
    const before = w.sent.length;
    w.seekSong(150).run(15).seekSong(100).run(15);
    expect(sentSince(w, before, 'seek'), w.log()).toBeLessThanOrEqual(4);
    expect(w.count('seek', 'song-seeked')).toBe(2);
    w.pauseSong().run(3).seekSong(30).run(3);
    expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(100);
    w.resumeSong().run(15);
    expectSafeAndLocked(w);
    expect(w.count('load')).toBe(1);
  });

  it('carries out a burst of nudges with one seek, to where the last one put it', () => {
    const w = world(seed).run(15);
    const before = w.sent.length;
    for (let i = 0; i < 5; i++) w.nudge(0.1).run(0.15);
    w.run(10);
    expect(w.count('seek', 'offset-changed'), w.log()).toBe(1);
    expect(sentSince(w, before, 'seek'), w.log()).toBeLessThanOrEqual(2);
    expectSafeAndLocked(w);
  });

  it('moves the video for a nudge smaller than the drift tolerance', () => {
    const w = world(seed).run(15);
    for (const by of [-0.1, 0.1, 0.1, 0.3, -0.3]) {
      const before = w.sent.length;
      w.nudge(by).run(5);
      expect(w.sent[before], w.log()).toMatchObject({ command: { type: 'speed' } });
      // It went, and to within a frame or two of where it was sent.
      expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(40);
      expect(sentSince(w, before, 'seek'), w.log()).toBe(0);
    }
    expectSafeAndLocked(w);
  });

  it('follows slow clicks one after the other, unseen', () => {
    const w = world(seed).run(15);
    const before = w.sent.length;
    for (let i = 0; i < 8; i++) w.nudge(0.1).run(0.6);
    w.run(8);
    expect(sentSince(w, before, 'seek'), w.log()).toBe(0);
    expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(40);
    expectSafeAndLocked(w);
  });

  it('seeks for nudges and drift a video that has one speed only', () => {
    const w = world(seed, { quirks: { oneSpeed: true } }).run(15);
    w.nudge(0.1).run(8);
    expect(w.count('seek', 'offset-changed'), w.log()).toBe(1);
    w.nudge(0.1).run(8);
    expect(w.count('seek', 'offset-changed'), w.log()).toBe(2);
    expect(w.count('speed', 'offset-changed'), w.log()).toBeLessThanOrEqual(1);
    expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(100);
    expectSafeAndLocked(w);
  });

  it('is back at the normal speed whatever comes during a change of speed', () => {
    const during = (then: (w: World) => World): World =>
      then(world(seed).run(15).nudge(0.25).run(0.7));
    for (const w of [
      during((x) => x.seekSong(150)),
      during((x) => x.pauseSong().run(3).resumeSong()),
      during((x) => x.show(false).run(3).show(true)),
      during((x) => x.nudge(5)),
      during((x) => x.nextTrack('spotify:track:B', OTHER, 40)),
      during((x) => x.stall(1500)),
    ]) {
      expect(w.sent.some(({ command }) => command.type === 'speed')).toBe(true);
      w.run(20);
      expect(w.player.picture.rate, w.log()).toBe(1);
      expect(w.phase, w.log()).toBe('locked');
      expectSafeAndLocked(w);
    }
  });

  it('moves the video when the output latency changes', () => {
    const w = world(seed).run(15).setLatency(0.25).run(10);
    expect(w.count('speed', 'offset-changed'), w.log()).toBe(1);
    expectSafeAndLocked(w);
  });

  it('plays a loose clip from its start, round and round, pausing with the song', () => {
    const clip = { videoId: 'CLIP0000001', durationSeconds: 40.6, loose: true };
    const w = world(seed, { video: clip, song: { position: 100 } }).run(30);
    expect(w.sent[0]?.command).toEqual({ type: 'load', videoId: clip.videoId, startSeconds: 0 });
    expect(w.phase).toBe('loose');
    expect(w.driftMs).toBeNull();

    // A seek in the song means nothing to it.
    w.seekSong(10).run(5);
    expect(w.sent, w.log()).toHaveLength(1);

    // It goes round before YouTube's end screen can show.
    w.run(50);
    expect(w.count('seek', 'loop'), w.log()).toBe(2);
    expect(w.player.endScreens, w.log()).toBe(0);

    const before = w.sent.length;
    w.pauseSong().run(5);
    expect(w.phase).toBe('paused');
    expect(w.player.state).toBe('paused');
    w.resumeSong().run(5);
    expect(w.phase).toBe('loose');
    w.show(false).run(5);
    expect(w.player.state).toBe('paused');
    w.show(true).run(5);
    expect(w.phase).toBe('loose');
    // Pausing and resuming never moves it.
    expect(w.sent.slice(before).map((sent) => sent.command.type)).toEqual([
      'pause',
      'play',
      'pause',
      'play',
    ]);
    expect(w.violations, w.log()).toEqual([]);
  });

  it('starts a loose clip again if it ends where nothing said it would', () => {
    const clip = {
      videoId: 'CLIP0000002',
      durationSeconds: 30.3,
      resolverDurationSeconds: 45,
      loose: true,
    };
    const w = world(seed, { video: clip, quirks: { wrongDurationS: 45 } }).run(100);
    expect(w.phase).toBe('loose');
    expect(w.count('seek', 'loop') + w.count('load', 'loop'), w.log()).toBeGreaterThanOrEqual(2);
    expect(w.violations, w.log()).toEqual([]);
  });

  it('locks a loose clip once the user says where the song starts, and lets it loose again', () => {
    const clip = { videoId: 'CLIP0000003', durationSeconds: 240.4, loose: true };
    const w = world(seed, { video: clip, song: { position: 60 } }).run(20);
    w.setLoose(false, 12).run(20);
    expect(w.phase).toBe('locked');
    expect(w.count('seek', 'offset-changed'), w.log()).toBe(1);
    expectSafeAndLocked(w);
    const before = w.sent.length;
    w.setLoose(true).run(20);
    expect(w.phase).toBe('loose');
    expect(w.sent, w.log()).toHaveLength(before);
  });

  it('stops a video shorter than the song before its end, and loads it again for a seek back', () => {
    const short = { videoId: 'SHORT000001', durationSeconds: 120.6 };
    const w = world(seed, { video: short, song: { position: 100 } }).run(30);
    expect(w.phase).toBe('over');
    expect(w.count('stop', 'over')).toBe(1);
    expect(w.player.endScreens).toBe(0);
    w.run(10);
    expect(w.count('stop'), 'no flapping at the boundary').toBe(1);
    w.seekSong(60).run(20);
    expect(w.count('load')).toBe(2);
    expect(w.phase).toBe('locked');
    w.run(60);
    expect(w.phase).toBe('over');
    expectSafeAndLocked(w);
  });

  it('finds out the duration as the video plays when the resolver does not know it', () => {
    const short = { videoId: 'SHORT000002', durationSeconds: 90.3, resolverDurationSeconds: null };
    const w = world(seed, { video: short, song: { position: 60 } }).run(40);
    expect(w.phase).toBe('over');
    expect(w.player.endScreens, w.log()).toBe(0);
    expect(w.violations).toEqual([]);
  });

  it('does not restart a video that ended where nothing said it would', () => {
    const short = { videoId: 'SHORT000003', durationSeconds: 90.3, resolverDurationSeconds: null };
    const quirks = { wrongDurationS: 250 };
    const w = world(seed, { video: short, song: { position: 60 }, quirks }).run(60);
    expect(w.phase).toBe('over');
    expect(w.player.endScreens).toBe(1);
    expect(w.count('load'), w.log()).toBe(1);
    expect(w.violations).toEqual([]);
  });

  it('holds a video that starts after the song at its first frame, and starts it on time', () => {
    const late = { ...VIDEO, offsetSeconds: -5 };
    const w = world(seed, { video: late, song: { position: 0 } }).run(3);
    expect(w.phase).toBe('before-start');
    expect(w.player.state).toBe('paused');
    expect(w.player.picture.time, w.log()).toBeLessThan(0.1);
    w.run(30);
    expectSafeAndLocked(w);
    expect(w.count('play', 'before-start')).toBe(1);
  });

  it('pauses off screen, and comes back in the right place', () => {
    const w = world(seed).run(20).show(false).run(10);
    expect(w.phase).toBe('off-screen');
    expect(w.player.state).toBe('paused');
    const before = w.sent.length;
    w.show(true).run(15);
    expectSafeAndLocked(w);
    expect(w.count('play', 'on-screen')).toBe(1);
    expect(sentSince(w, before, 'seek'), w.log()).toBeLessThanOrEqual(2);
  });

  it('pauses off screen even when YouTube would play on', () => {
    const w = world(seed, { quirks: { pausesWhenHidden: false } })
      .run(20)
      .show(false)
      .run(10);
    expect(w.player.state).toBe('paused');
    w.show(true).run(15);
    expectSafeAndLocked(w);
  });

  it('catches up after a stall', () => {
    const w = world(seed).run(20).stall(3000).run(20);
    expectSafeAndLocked(w);
    expect(w.count('seek', 'drift'), w.log()).toBeLessThanOrEqual(3);
  });

  it('backs off on a connection that stalls after every seek, and never stutters', () => {
    const quirks = { stallAfterSeekMs: [1500, 2500] as const };
    const w = world(seed, { quirks }).run(10);
    w.stall(2000).run(60);
    const drift = w.sent.filter((sent) => sent.reason === 'drift').map((sent) => sent.at);
    expect(drift.length, w.log()).toBeLessThanOrEqual(7);
    for (let i = 1; i < drift.length; i++) {
      expect((drift[i] ?? 0) - (drift[i - 1] ?? 0)).toBeGreaterThanOrEqual(2000);
    }
    expect(w.violations).toEqual([]);
  });

  it('leaves a video that stops to buffer to the player, however long it takes (D-081)', () => {
    const w = world(seed).run(20).stall(60_000).run(80);
    expectSafeAndLocked(w);
    expect(w.count('load'), w.log()).toBe(1);
  });

  it('loads a video again that YouTube never answered, in step with the song (D-081)', () => {
    const w = world(seed).loadsWill('lost').run(40);
    expectSafeAndLocked(w);
    expect(w.phase).toBe('locked');
    const [first, again, ...more] = loadsOf(w);
    expect(more, w.log()).toEqual([]);
    expect(again?.reason).toBe('stalled');
    // Where the song was by then, not where it was at first, and not 0.
    const moved = (again?.start ?? 0) - (first?.start ?? 0);
    expect(Math.abs(moved - (again?.after ?? 0)), w.log()).toBeLessThan(1);
    expect(again?.after).toBeGreaterThan(8);
    expect(w.count('seek'), w.log()).toBeLessThanOrEqual(1);
  });

  it('gives up on a video that is never answered, and still plays the next song’s', () => {
    const lost = Array.from({ length: 20 }, () => 'lost' as const);
    const w = world(seed)
      .loadsWill(...lost)
      .run(170);
    const loads = loadsOf(w);
    expect(loads.length, w.log()).toBe(1 + MAX_LOAD_RETRIES);
    // Further and further apart.
    const gaps = loads.slice(1).map(({ after }, i) => after - (loads[i]?.after ?? 0));
    expect(gaps[0]).toBeGreaterThan(8);
    expect(gaps[1]).toBeGreaterThan(2 * 8 - 0.1);
    expect(gaps[2]).toBeGreaterThan(4 * 8 - 0.1);
    // Nothing else is tried: the player is left as it is.
    expect(w.sent.length, w.log()).toBe(loads.length);
    expect(w.violations, w.log()).toEqual([]);

    w.player.fates = [];
    w.nextTrack('spotify:track:B', OTHER, 1500).run(30);
    expectSafeAndLocked(w);
    expect(loadsOf(w).at(-1)?.reason).toBe('load');
  });

  it('leaves a video that is slow to come alone, once YouTube has answered', () => {
    const w = world(seed).loadsWill(45_000).run(70);
    expectSafeAndLocked(w);
    expect(w.count('load'), w.log()).toBe(1);
    // The same for one that was loaded again: the answer ends the waiting.
    const again = world(seed).loadsWill('lost', 45_000).run(80);
    expectSafeAndLocked(again);
    expect(again.count('load'), again.log()).toBe(2);
  });

  it('loads nothing again while the song is paused, and does soon after it plays on', () => {
    const w = world(seed).loadsWill('lost').run(4).pauseSong().run(40);
    expect(w.count('load'), w.log()).toBe(1);
    // It is waited for afresh: the pause does not count.
    w.resumeSong().run(7);
    expect(w.count('load'), w.log()).toBe(1);
    w.run(20);
    expect(w.count('load', 'stalled'), w.log()).toBe(1);
    expectSafeAndLocked(w);
  });

  it('loads nothing again while the window is away, and does soon after it is back', () => {
    const w = world(seed).loadsWill('lost').run(4).show(false).run(40);
    expect(w.count('load'), w.log()).toBe(1);
    expect(w.count('play'), w.log()).toBe(0);
    w.show(true).run(7);
    expect(w.count('load'), w.log()).toBe(1);
    w.run(20);
    expect(w.count('load', 'stalled'), w.log()).toBe(1);
    expectSafeAndLocked(w);
  });

  it('forgets a load that was not answered when the song changes', () => {
    const w = world(seed).loadsWill('lost').run(6).nextTrack('spotify:track:B', OTHER, 1500);
    w.run(30);
    expectSafeAndLocked(w);
    expect(w.player.videoId).toBe(OTHER.videoId);
    expect(w.count('load', 'stalled'), w.log()).toBe(0);
    expect(w.count('load'), w.log()).toBe(2);

    // Not answered either: it has a wait and retries of its own.
    const both = world(seed)
      .loadsWill('lost', 'lost')
      .run(7)
      .nextTrack('spotify:track:B', OTHER, 40);
    both.run(7);
    expect(both.count('load', 'stalled'), both.log()).toBe(0);
    both.run(20);
    expect(both.count('load', 'stalled'), both.log()).toBe(1);
    expectSafeAndLocked(both);
  });

  it('loads it again whatever was sought or nudged meanwhile, where that leads', () => {
    const w = world(seed).loadsWill('lost').run(3).seekSong(100).run(2).nudge(1).run(25);
    expectSafeAndLocked(w);
    expect(w.count('load', 'stalled'), w.log()).toBe(1);
    expect(loadsOf(w)[1]?.start, w.log()).toBeGreaterThan(105);
  });

  it('loads a loose clip and a held first frame again too', () => {
    const loose = world(seed, { video: { ...VIDEO, loose: true } })
      .loadsWill('lost')
      .run(20);
    expect(loadsOf(loose), loose.log()).toMatchObject([
      { start: 0 },
      { start: 0, reason: 'stalled' },
    ]);
    expect(loose.player.state).toBe('playing');
    expect(loose.violations, loose.log()).toEqual([]);

    const held = world(seed, { video: { ...VIDEO, offsetSeconds: -80 } })
      .loadsWill('lost')
      .run(18);
    expect(held.phase).toBe('before-start');
    expect(loadsOf(held), held.log()).toMatchObject([
      { start: 0 },
      { start: 0, reason: 'stalled' },
    ]);
    held.run(20);
    expectSafeAndLocked(held);
    expect(held.count('play', 'before-start'), held.log()).toBe(1);
  });

  it.each(['frozen', 'ad-clock'] as const)(
    'waits out a pre-roll ad that reports a %s time, then locks',
    (reports) => {
      const quirks = { preRollAd: { ms: 15_000, reports } };
      const w = world(seed, { quirks }).run(45);
      expectSafeAndLocked(w);
      expect(w.count('seek'), w.log()).toBeLessThanOrEqual(5);
    },
  );

  it('stops the old video at a track change, and loads the new one when it is found', () => {
    const w = world(seed).run(20).nextTrack('spotify:track:B', OTHER, 2500).run(1);
    expect(w.player.videoId).toBeNull();
    w.run(20);
    expectSafeAndLocked(w);
    expect(w.player.videoId).toBe(OTHER.videoId);
    expect(w.count('load')).toBe(2);
  });

  it('loads the next video at once when it comes from the cache', () => {
    const w = world(seed).run(20).nextTrack('spotify:track:B', OTHER, 40).run(20);
    expectSafeAndLocked(w);
    expect(w.count('load')).toBe(2);
    expect(w.count('stop'), w.log()).toBeLessThanOrEqual(1);
  });

  it('shows the right frame of a video loaded while the song is paused, and plays on resume', () => {
    const w = world(seed, { song: { position: 60, playing: false } }).run(5);
    expect(w.phase).toBe('paused');
    expect(w.player.state).toBe('paused');
    expect(Math.abs(w.trueDriftMs() ?? Infinity), w.log()).toBeLessThan(100);
    w.resumeSong().run(20);
    expectSafeAndLocked(w);
  });

  it('follows a whole song from its start into the next one', () => {
    const song = { videoId: 'WHOLE000001', durationSeconds: 215.2 };
    const w = world(seed, { video: song, song: { position: 0 } }).run(200);
    expectSafeAndLocked(w);
    w.nextTrack('spotify:track:B', OTHER, 1500).run(30);
    expectSafeAndLocked(w);
    expect(w.count('load')).toBe(2);
  });

  it('stops at a track change with no video', () => {
    const w = world(seed).run(20).nextTrack('spotify:track:C', null, 2500).run(5);
    expect(w.phase).toBe('idle');
    expect(w.player.videoId).toBeNull();
    expect(w.violations).toEqual([]);
  });

  it('survives a sleep, whether the song stood still or played on', () => {
    const w = world(seed).run(20).sleep(300).run(15);
    expectSafeAndLocked(w);
    expect(w.count('stop'), w.log()).toBe(0);
    w.sleep(120, true).run(15);
    expectSafeAndLocked(w);
    expect(w.count('stop'), w.log()).toBe(0);
  });
});

describe('with no song to follow', () => {
  it('sends nothing without a target', () => {
    const w = new World({ video: null, song: { position: 60 } }).run(10);
    expect(w.sent).toEqual([]);
    expect(w.phase).toBe('idle');
  });

  it('sends nothing for a target that belongs to another track', () => {
    const w = new World({ video: VIDEO, song: { position: 60 } });
    w.setTarget({
      trackUri: 'spotify:track:Z',
      videoId: VIDEO.videoId,
      offsetSeconds: 0,
      durationSeconds: 240,
      loose: false,
    });
    w.run(10);
    expect(w.sent).toEqual([]);
  });
});

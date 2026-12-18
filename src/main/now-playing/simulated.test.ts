import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseNowPlayingSnapshot,
  positionAt,
  type ClockAnchor,
  type NowPlayingSnapshot,
  type TrackInfo,
} from '@shared/now-playing';
import { FIXED_TRACK_URI } from '../resolver/fixed';
import { HELPER_CONFIG } from './macos/helper-protocol';
import {
  createSimulatedSong,
  SIMULATED_TRACK,
  type SimulatedSong,
  type SimulatedSongOptions,
} from './simulated';
import type { ClockEvent } from './song-clock';
import type { NowPlayingSample } from './source';

/** Any fixed wall-clock time will do. */
const T0 = Date.UTC(2026, 11, 15, 20);

let running: SimulatedSong | null = null;

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
});

afterEach(() => {
  running?.stop();
  running = null;
  vi.useRealTimers();
});

/** A song on vitest's fake clock, with everything its engine reported. */
function start(
  options: Partial<Pick<SimulatedSongOptions, 'startPosition' | 'stallMs' | 'tracks'>> = {},
) {
  const snapshots: NowPlayingSnapshot[] = [];
  const events: ClockEvent[] = [];
  const samples: NowPlayingSample[] = [];
  const song = createSimulatedSong({
    startPosition: 10,
    ...options,
    now: () => Date.now(),
    timers: {
      set: (run, delayMs) => setTimeout(run, delayMs),
      clear: (handle) => {
        clearTimeout(handle as ReturnType<typeof setTimeout>);
      },
    },
    onSnapshot: (snapshot) => {
      // What the preload does with every pushed snapshot: one that fails is dropped.
      expect(parseNowPlayingSnapshot(snapshot)).toEqual(snapshot);
      snapshots.push(snapshot);
    },
    onClockEvent: (event) => events.push(event),
    onSample: (sample) => samples.push(sample),
  });
  running = song;
  const anchor = (): ClockAnchor => {
    const { playback } = song.current();
    if (playback.status !== 'track') throw new Error('no track');
    return playback.anchor;
  };
  const playing = (): string => {
    const { playback } = song.current();
    if (playback.status !== 'track') throw new Error('no track');
    return playback.track.uri;
  };
  return {
    song,
    snapshots,
    samples,
    anchor,
    playing,
    types: () => events.map((event) => event.type),
    /** How far the anchor the UI has is from where the song really is, in ms. */
    aheadMs: () => Math.round((positionAt(anchor(), Date.now()) - song.position()) * 1000),
  };
}

describe('the simulated song', () => {
  it('starts playing the fixed track from the given position, as the engine says it', () => {
    const { song, snapshots, types } = start({ startPosition: 10 });
    expect(SIMULATED_TRACK).toMatchObject({
      uri: FIXED_TRACK_URI,
      kind: 'track',
      artworkUrl: null,
    });
    expect(SIMULATED_TRACK.durationSeconds).toBeGreaterThanOrEqual(180);
    expect(types()).toEqual(['found', 'track']);
    expect(snapshots).toEqual([
      {
        playback: {
          status: 'track',
          track: SIMULATED_TRACK,
          anchor: { position: 10, at: T0, playing: true },
        },
        lastEvent: { type: 'track', at: T0 },
      },
    ]);
    expect(song.current()).toBe(snapshots[0]);
  });

  it("is read at the helper's rates, and an unchanged song sends nothing", () => {
    const { song, snapshots, samples } = start();
    vi.advanceTimersByTime(10_000);
    expect(samples).toHaveLength(1 + 10_000 / HELPER_CONFIG.playingMs);
    expect(snapshots).toHaveLength(1);
    expect(song.position()).toBe(20);

    vi.advanceTimersByTime(100);
    song.pause();
    const before = samples.length;
    vi.advanceTimersByTime(10_000);
    expect(samples.length - before).toBe(10_000 / HELPER_CONFIG.pausedMs);
    expect(song.position()).toBe(20.1);
  });

  it('pauses and plays where the song is, with the event and the time of each', () => {
    const { song, snapshots, types, anchor } = start();
    vi.advanceTimersByTime(1_100);
    song.pause();
    expect(anchor()).toEqual({ position: 11.1, at: T0 + 1_100, playing: false });
    expect(song.current().lastEvent).toEqual({ type: 'pause', at: T0 + 1_100 });
    song.pause(); // already paused: nothing happens
    vi.advanceTimersByTime(4_900);
    expect(song.position()).toBe(11.1);

    song.play();
    expect(anchor()).toEqual({ position: 11.1, at: T0 + 6_000, playing: true });
    expect(song.current().lastEvent).toEqual({ type: 'play', at: T0 + 6_000 });
    song.play(); // already playing: nothing happens
    expect(types()).toEqual(['found', 'track', 'pause', 'play']);
    expect(snapshots).toHaveLength(3);
  });

  it('seeks while playing and while paused, keeping the play state', () => {
    const { song, types, anchor } = start();
    vi.advanceTimersByTime(2_100);
    song.seek(100);
    expect(anchor()).toEqual({ position: 100, at: T0 + 2_100, playing: true });
    expect(song.current().lastEvent).toEqual({ type: 'seek', at: T0 + 2_100 });

    vi.advanceTimersByTime(1_100);
    song.pause();
    vi.advanceTimersByTime(100);
    song.seek(50);
    expect(anchor()).toEqual({ position: 50, at: T0 + 3_300, playing: false });
    expect(types()).toEqual(['found', 'track', 'seek', 'pause', 'seek']);

    song.seek(-5);
    vi.advanceTimersByTime(600);
    song.seek(10_000);
    expect(song.position()).toBe(SIMULATED_TRACK.durationSeconds);
    vi.advanceTimersByTime(600);
    song.seek(0);
    expect(song.position()).toBe(0);
    expect(() => {
      song.seek(Number.NaN);
    }).toThrow(RangeError);
  });

  it('follows a seek too small to be one without an event, as for Spotify', () => {
    const { song, types, aheadMs } = start();
    vi.advanceTimersByTime(1_100);
    song.seek(song.position() + 0.5);
    vi.advanceTimersByTime(2_000);
    expect(types()).toEqual(['found', 'track']);
    expect(aheadMs()).toBe(0);
  });

  it('does not lose a command given in the same millisecond as a reading', () => {
    const { song, anchor } = start();
    vi.advanceTimersByTime(HELPER_CONFIG.playingMs * 4);
    song.pause();
    expect(song.current().lastEvent).toEqual({ type: 'pause', at: T0 + 1_001 });
    expect(anchor()).toEqual({ position: 11, at: T0 + 1_001, playing: false });
  });

  it('starts again at its end, which the clock calls a seek to the start', () => {
    const { song, types, anchor } = start();
    vi.advanceTimersByTime(100);
    song.seek(SIMULATED_TRACK.durationSeconds - 1);
    vi.advanceTimersByTime(1_200);
    expect(types()).toEqual(['found', 'track', 'seek', 'seek']);
    expect(anchor().playing).toBe(true);
    expect(song.position()).toBeCloseTo(0.2, 9);
  });

  it('goes back to the start with next, when it has one song', () => {
    const { song, types, anchor } = start();
    vi.advanceTimersByTime(1_100);
    song.next();
    expect(anchor()).toEqual({ position: 0, at: T0 + 1_100, playing: true });
    expect(types()).toEqual(['found', 'track', 'seek']);
  });

  describe('with a list of songs, as in demo mode', () => {
    const song = (id: string, durationSeconds: number): TrackInfo => ({
      ...SIMULATED_TRACK,
      uri: `spotify:track:${id.padStart(22, '0')}`,
      name: id,
      durationSeconds,
    });
    const a = song('a', 5);
    const b = song('b', 3);
    const tracks = [a, b];

    it('plays them in turn and round again, each new one a new track from 0', () => {
      const { song: list, types, anchor, playing } = start({ tracks, startPosition: 4 });
      expect(playing()).toBe(a.uri);
      vi.advanceTimersByTime(1_100);
      expect(playing()).toBe(b.uri);
      expect(list.position()).toBeCloseTo(0.1, 9);
      expect(anchor().position).toBeLessThan(0.5);
      vi.advanceTimersByTime(3_000);
      expect(playing()).toBe(a.uri);
      expect(list.position()).toBeCloseTo(0.1, 9);
      expect(types()).toEqual(['found', 'track', 'track', 'track']);
    });

    it('moves to the start of the next one with next, playing or paused as before', () => {
      const { song: list, types, anchor, playing } = start({ tracks, startPosition: 1 });
      vi.advanceTimersByTime(1_100);
      list.next();
      expect(playing()).toBe(b.uri);
      expect(anchor()).toEqual({ position: 0, at: T0 + 1_100, playing: true });

      vi.advanceTimersByTime(1_000);
      list.pause();
      list.next();
      expect(playing()).toBe(a.uri);
      // A millisecond or two later: commands are never dated at or before the last reading.
      expect(anchor()).toMatchObject({ position: 0, playing: false });
      vi.advanceTimersByTime(5_000);
      expect(list.position()).toBe(0);
      expect(types()).toEqual(['found', 'track', 'track', 'pause', 'track']);
    });

    it('keeps a seek within the song that is playing, and goes on from its end', () => {
      const { song: list, playing, types } = start({ tracks, startPosition: 1 });
      list.pause();
      list.next();
      list.seek(100);
      expect(playing()).toBe(b.uri);
      expect(list.position()).toBe(3);
      list.play();
      vi.advanceTimersByTime(1);
      expect(playing()).toBe(a.uri);
      expect(list.position()).toBeLessThan(0.1);
      // Played from its very end, the song is read out as the next one playing.
      expect(types()).toEqual(['found', 'track', 'pause', 'track', 'seek', 'track']);
    });

    it('knows where it is after many rounds without a reading', () => {
      const { song: list } = start({ tracks, startPosition: 1 });
      list.stop();
      // 100 rounds of 8 s and 6 s more: from 1 s into a, 6 s on is 2 s into b.
      vi.setSystemTime(T0 + 806_000);
      expect(list.position()).toBeCloseTo(2, 6);
    });

    it('refuses an empty list, and a song with no length', () => {
      expect(() => start({ tracks: [] })).toThrow(RangeError);
      expect(() => start({ tracks: [song('c', 0)] })).toThrow(RangeError);
    });
  });

  describe('with a stall, as Spotify does after play and seek', () => {
    it('sends an anchor that is ahead, and corrects it half a second later without an event', () => {
      const { song, snapshots, types, aheadMs } = start({ stallMs: 200 });
      vi.advanceTimersByTime(1_100);
      song.pause();
      vi.advanceTimersByTime(900);
      const paused = snapshots.length;

      song.play();
      expect(song.position()).toBe(11.1);
      expect(aheadMs()).toBe(0);
      vi.advanceTimersByTime(200);
      expect(aheadMs()).toBe(200);
      vi.advanceTimersByTime(HELPER_CONFIG.playingMs - 200);
      expect(aheadMs()).toBe(100); // half of it at the second reading
      vi.advanceTimersByTime(HELPER_CONFIG.playingMs);
      expect(aheadMs()).toBe(0); // and the rest at the third
      vi.advanceTimersByTime(5_000);
      expect(aheadMs()).toBe(0);

      expect(snapshots.slice(paused).map((snapshot) => snapshot.lastEvent)).toEqual([
        { type: 'play', at: T0 + 2_000 },
        { type: 'play', at: T0 + 2_000 },
        { type: 'play', at: T0 + 2_000 },
      ]);
      expect(types()).toEqual(['found', 'track', 'pause', 'play']);
    });

    it('stalls after a seek while playing, and not after one while paused', () => {
      const { song, types, aheadMs } = start({ stallMs: 300 });
      vi.advanceTimersByTime(1_100);
      song.seek(100);
      vi.advanceTimersByTime(300);
      expect(song.position()).toBe(100);
      expect(aheadMs()).toBe(300);
      vi.advanceTimersByTime(500);
      expect(aheadMs()).toBe(0);
      expect(types()).toEqual(['found', 'track', 'seek']);

      song.pause();
      vi.advanceTimersByTime(100);
      song.seek(50);
      vi.advanceTimersByTime(1_000);
      expect(song.position()).toBe(50);
      expect(aheadMs()).toBe(0);
    });

    it('does not stall at the start', () => {
      const { song, aheadMs } = start({ stallMs: 200 });
      vi.advanceTimersByTime(200);
      expect(song.position()).toBe(10.2);
      expect(aheadMs()).toBe(0);
    });
  });

  it('stops: no more readings or snapshots, and commands do nothing', () => {
    const { song, snapshots, samples } = start();
    const last = song.current();
    song.stop();
    song.stop();
    song.pause();
    song.seek(100);
    vi.advanceTimersByTime(10_000);
    expect(samples).toHaveLength(1);
    expect(snapshots).toHaveLength(1);
    expect(song.current()).toBe(last);
    expect(vi.getTimerCount()).toBe(0);
  });
});

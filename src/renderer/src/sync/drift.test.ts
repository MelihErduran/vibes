import { describe, expect, it } from 'vitest';
import type { ClockAnchor } from '@shared/now-playing';
import type { HostStatus } from '@shared/player-protocol';
import { readSync, videoTimeAt } from './drift';

const t0 = 1_797_190_000_000;

const video = (patch: Partial<HostStatus> = {}): HostStatus => ({
  state: 'playing',
  videoTime: 40,
  duration: 300,
  muted: true,
  seq: 1,
  sampledAt: t0,
  ...patch,
});

const song = (anchor: Partial<ClockAnchor> = {}, durationSeconds = 200) => ({
  anchor: { position: 40, at: t0, playing: true, ...anchor },
  durationSeconds,
});

describe('videoTimeAt', () => {
  it('extrapolates from the sample while playing', () => {
    expect(videoTimeAt(video(), t0 + 1500)).toBeCloseTo(41.5);
  });

  it('stands still in every other state', () => {
    for (const state of ['paused', 'buffering', 'cued', 'ended', 'unstarted'] as const) {
      expect(videoTimeAt(video({ state }), t0 + 60_000)).toBe(40);
    }
  });

  it('stays within the video', () => {
    expect(videoTimeAt(video(), t0 + 600_000)).toBe(300);
    expect(videoTimeAt(video({ videoTime: 0.1 }), t0 - 1000)).toBe(0);
    // Duration 0 means "not known yet": no upper bound.
    expect(videoTimeAt(video({ duration: 0 }), t0 + 600_000)).toBeCloseTo(640);
  });
});

describe('readSync', () => {
  const offsetSeconds = 0;
  const outputLatencySeconds = 0;

  it('is n/a without a song or without a video', () => {
    expect(
      readSync({ song: null, video: null, offsetSeconds, outputLatencySeconds, nowMs: t0 }),
    ).toEqual({
      songTime: null,
      videoTime: null,
      driftMs: null,
    });
    expect(
      readSync({ song: song(), video: null, offsetSeconds, outputLatencySeconds, nowMs: t0 + 500 }),
    ).toEqual({
      songTime: 40.5,
      videoTime: null,
      driftMs: null,
    });
    expect(
      readSync({
        song: null,
        video: video(),
        offsetSeconds,
        outputLatencySeconds,
        nowMs: t0 + 500,
      }),
    ).toEqual({
      songTime: null,
      videoTime: 40.5,
      driftMs: null,
    });
  });

  it('is zero when both are at the same place', () => {
    const readout = readSync({
      song: song(),
      video: video(),
      offsetSeconds,
      outputLatencySeconds,
      nowMs: t0 + 2000,
    });
    expect(readout.driftMs).toBe(0);
    expect(readout.songTime).toBeCloseTo(42);
  });

  it('is positive when the video is ahead, negative when it is behind', () => {
    const ahead = readSync({
      song: song(),
      video: video({ videoTime: 40.12 }),
      offsetSeconds,
      outputLatencySeconds,
      nowMs: t0 + 1000,
    });
    expect(ahead.driftMs).toBe(120);
    const behind = readSync({
      song: song({ position: 40.25 }),
      video: video(),
      offsetSeconds,
      outputLatencySeconds,
      nowMs: t0 + 1000,
    });
    expect(behind.driftMs).toBe(-250);
  });

  it('compares the video with the song position plus the offset', () => {
    // The song's 0:00 is 12 s into the video: video at 52 s is in step with song at 40 s.
    const readout = readSync({
      song: song(),
      video: video({ videoTime: 52 }),
      offsetSeconds: 12,
      outputLatencySeconds,
      nowMs: t0 + 300,
    });
    expect(readout.driftMs).toBe(0);
  });

  it('holds the video back by the output latency', () => {
    // Headphones 200 ms late: the video is in step 200 ms behind the song's position.
    const inStep = readSync({
      song: song(),
      video: video({ videoTime: 51.8 }),
      offsetSeconds: 12,
      outputLatencySeconds: 0.2,
      nowMs: t0 + 300,
    });
    expect(inStep.driftMs).toBe(0);
    const unheld = readSync({
      song: song(),
      video: video({ videoTime: 52 }),
      offsetSeconds: 12,
      outputLatencySeconds: 0.2,
      nowMs: t0 + 300,
    });
    expect(unheld.driftMs).toBe(200);
  });

  it('reads both at the same instant, even when the samples were taken at different times', () => {
    // Video sampled 180 ms after the song anchor, both playing and in step.
    const readout = readSync({
      song: song(),
      video: video({ videoTime: 40.18, sampledAt: t0 + 180 }),
      offsetSeconds,
      outputLatencySeconds,
      nowMs: t0 + 250,
    });
    expect(readout.driftMs).toBe(0);
  });

  it('gives the same drift when its own clock is a tick behind the samples', () => {
    const fresh = readSync({
      song: song(),
      video: video(),
      offsetSeconds,
      outputLatencySeconds,
      nowMs: t0 + 400,
    });
    const stale = readSync({
      song: song(),
      video: video(),
      offsetSeconds,
      outputLatencySeconds,
      nowMs: t0 - 5000,
    });
    expect(stale.driftMs).toBe(fresh.driftMs);
    expect(stale.songTime).toBe(40);
  });

  it('grows while the song is paused and the video plays', () => {
    const paused = song({ playing: false });
    expect(
      readSync({ song: paused, video: video(), offsetSeconds, outputLatencySeconds, nowMs: t0 })
        .driftMs,
    ).toBe(0);
    expect(
      readSync({
        song: paused,
        video: video(),
        offsetSeconds,
        outputLatencySeconds,
        nowMs: t0 + 3000,
      }).driftMs,
    ).toBe(3000);
  });

  it('holds while the video is paused and the song is paused too', () => {
    const readout = readSync({
      song: song({ playing: false }),
      video: video({ state: 'paused', videoTime: 39.9 }),
      offsetSeconds,
      outputLatencySeconds,
      nowMs: t0 + 60_000,
    });
    expect(readout.driftMs).toBe(-100);
  });
});

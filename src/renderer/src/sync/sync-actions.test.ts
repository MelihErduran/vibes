import { describe, expect, it } from 'vitest';
import type { Match } from '@shared/match';
import type { HostStatus, PlayerState } from '@shared/player-protocol';
import {
  isOffsetSeconds,
  MAX_OFFSET_SECONDS,
  type SyncPhase,
  type VideoOffset,
} from '@shared/sync';
import {
  MAX_LATENCY_MS,
  NUDGES,
  frameOnScreen,
  latencyEntry,
  latencyText,
  secondsEntry,
  songStartsNowOffset,
  syncActions,
  type FrameInput,
} from './sync-actions';
import { formatOffset } from './sync-text';

// Made-up track and video.
const T0 = Date.UTC(2026, 11, 15, 20);
const TRACK = 'spotify:track:0TestTrack000000000000a';
const VIDEO = 'AAAAAAAAAA1';
const SUBJECT = { trackUri: TRACK, videoId: VIDEO };

const matched = (offset: VideoOffset): Match => ({
  status: 'matched',
  trackUri: TRACK,
  video: {
    videoId: VIDEO,
    title: null,
    channelTitle: null,
    durationSeconds: 240,
    kind: 'music-video',
    score: 90,
    confidence: 0.8,
    reasons: [],
    sources: ['youtube-search'],
  },
  index: 0,
  count: 1,
  pinned: false,
  cached: false,
  offset,
});

const PHASES: readonly SyncPhase[] = [
  'idle',
  'off-screen',
  'before-start',
  'loading',
  'settling',
  'locked',
  'loose',
  'paused',
  'over',
  'failed',
];

describe('NUDGES', () => {
  it('moves by a second and a tenth either way, back first', () => {
    expect(NUDGES).toEqual([-5, -1, -0.1, 0.1, 1, 5]);
  });
});

describe('syncActions', () => {
  it('shows nothing but the latency when there is no song', () => {
    expect(syncActions({ status: 'none' }, 'idle')).toEqual({
      shown: false,
      video: null,
      nudges: false,
      loose: false,
      unconfirmed: false,
      songStartsNow: false,
      confirm: null,
      reset: null,
    });
  });

  it('shows the offset controls disabled while the song has no video', () => {
    const noVideo: Match[] = [
      { status: 'resolving', trackUri: TRACK, stage: 'search' },
      { status: 'no-match', trackUri: TRACK, reason: 'nothing-found', detail: null },
    ];
    for (const match of noVideo) {
      expect(syncActions(match, 'idle')).toEqual({
        shown: true,
        video: null,
        nudges: false,
        loose: false,
        unconfirmed: false,
        songStartsNow: false,
        confirm: null,
        reset: null,
      });
    }
  });

  it('marks a guess unconfirmed and offers to confirm it, not to reset it', () => {
    const offset: VideoOffset = { seconds: 0, origin: 'guess' };
    expect(syncActions(matched(offset), 'locked')).toEqual({
      shown: true,
      video: { ...SUBJECT, offset },
      nudges: true,
      loose: false,
      unconfirmed: true,
      songStartsNow: true,
      confirm: SUBJECT,
      reset: null,
    });
  });

  it("offers to reset the user's own offset, and nothing to confirm", () => {
    const offset: VideoOffset = { seconds: 12.345, origin: 'user' };
    expect(syncActions(matched(offset), 'locked')).toMatchObject({
      video: { ...SUBJECT, offset },
      unconfirmed: false,
      confirm: null,
      reset: SUBJECT,
    });
  });

  it('has nothing to nudge, confirm or reset for a loose clip, until "song starts now"', () => {
    const offset: VideoOffset = { seconds: 0, origin: 'loose' };
    expect(syncActions(matched(offset), 'loose')).toEqual({
      shown: true,
      video: { ...SUBJECT, offset },
      nudges: false,
      loose: true,
      unconfirmed: false,
      songStartsNow: true,
      confirm: null,
      reset: null,
    });
  });

  it('has no badge, and neither confirm nor reset, for an offset vibes expects', () => {
    const offset: VideoOffset = { seconds: 0, origin: 'expected' };
    expect(syncActions(matched(offset), 'locked')).toMatchObject({
      unconfirmed: false,
      confirm: null,
      reset: null,
    });
  });

  it('lets "song starts now" read a frame only while the video shows one', () => {
    const offset: VideoOffset = { seconds: 0, origin: 'guess' };
    const reading = PHASES.filter((phase) => syncActions(matched(offset), phase).songStartsNow);
    expect(reading).toEqual(['before-start', 'settling', 'locked', 'loose', 'paused']);
  });

  it('keeps the nudges, confirm and reset in every phase while there is a video', () => {
    const offset: VideoOffset = { seconds: 3, origin: 'user' };
    for (const phase of PHASES) {
      expect(syncActions(matched(offset), phase)).toMatchObject({ video: { ...SUBJECT, offset } });
      expect(syncActions(matched(offset), phase).reset).toEqual(SUBJECT);
    }
  });
});

function status(state: PlayerState, videoTime: number, atMs: number): HostStatus {
  return { seq: 3, state, videoTime, duration: 240, muted: true, sampledAt: T0 + atMs };
}

/** A song at 60 s at T0, playing; the offset 4.5 s and the latency 0.2 s. */
const AT_60: FrameInput = {
  status: null,
  anchor: { position: 60, at: T0, playing: true },
  offsetSeconds: 4.5,
  outputLatencySeconds: 0.2,
  nowMs: T0 + 1000,
};

describe('frameOnScreen', () => {
  it('runs a playing video on from its last status to the moment of the press', () => {
    expect(frameOnScreen({ ...AT_60, status: status('playing', 64, 800) })).toBeCloseTo(64.2, 9);
  });

  it('takes a paused video at its word: the time of a paused frame is exact', () => {
    expect(frameOnScreen({ ...AT_60, status: status('paused', 12.25, 200) })).toBe(12.25);
  });

  it('goes by where the lock says the video should be while it buffers (D-040)', () => {
    // The song is at 61 s; plus the offset, less the latency: 65.3 s. The status says 64.
    const frame = frameOnScreen({ ...AT_60, status: status('buffering', 64, 950) });
    expect(frame).toBeCloseTo(65.3, 9);
  });

  it('never puts a buffering video before its start', () => {
    const early = {
      ...AT_60,
      anchor: { position: 0.1, at: T0, playing: false },
      offsetSeconds: -5,
    };
    expect(frameOnScreen({ ...early, status: status('buffering', 0, 950) })).toBe(0);
  });

  it('has only the status to go by while buffering with no song', () => {
    expect(frameOnScreen({ ...AT_60, anchor: null, status: status('buffering', 7, 0) })).toBe(7);
  });

  it('has no frame to read without a status, or while unstarted, cued or ended', () => {
    expect(frameOnScreen(AT_60)).toBeNull();
    for (const state of ['unstarted', 'cued', 'ended'] as const) {
      expect(frameOnScreen({ ...AT_60, status: status(state, 30, 900) })).toBeNull();
    }
  });
});

describe('songStartsNowOffset', () => {
  it('is the time of the frame on screen, to the millisecond, whatever the song and latency', () => {
    const input = { ...AT_60, status: status('playing', 12.3456, 1000) };
    expect(songStartsNowOffset(input)).toBe(12.346);
    // The latency delays what is heard, not what is seen, and the song may be anywhere.
    expect(songStartsNowOffset({ ...input, outputLatencySeconds: 2 })).toBe(12.346);
    expect(
      songStartsNowOffset({ ...input, anchor: { position: 200, at: T0, playing: false } }),
    ).toBe(12.346);
  });

  it('is nothing when there is no frame to read', () => {
    expect(songStartsNowOffset(AT_60)).toBeNull();
    expect(songStartsNowOffset({ ...AT_60, status: status('cued', 0, 0) })).toBeNull();
  });

  it('is nothing for a frame further into the video than any offset may be', () => {
    const late = status('paused', MAX_OFFSET_SECONDS + 1, 0);
    expect(songStartsNowOffset({ ...AT_60, status: late })).toBeNull();
    const last = status('paused', MAX_OFFSET_SECONDS, 0);
    expect(songStartsNowOffset({ ...AT_60, status: last })).toBe(MAX_OFFSET_SECONDS);
  });
});

describe('secondsEntry', () => {
  const offsetEntry = (text: string, current: number | null) =>
    secondsEntry(text, current, isOffsetSeconds);

  it.each([
    ['12.5', 12.5],
    ['+12.5', 12.5],
    ['-0.5', -0.5],
    ['−0.5 s', -0.5],
    ['12,25', 12.25],
    [' 7s ', 7],
    ['.5', 0.5],
    ['3.', 3],
    ['1.23456', 1.235],
    [String(MAX_OFFSET_SECONDS), MAX_OFFSET_SECONDS],
  ])('sets %s', (text, seconds) => {
    expect(offsetEntry(text, 1)).toEqual({ kind: 'set', seconds });
  });

  it('sets an offset for a clip that has none, 0 included', () => {
    expect(offsetEntry('0', null)).toEqual({ kind: 'set', seconds: 0 });
  });

  it('never gives -0', () => {
    expect(offsetEntry('-0', 1)).toEqual({ kind: 'set', seconds: 0 });
  });

  it('takes back exactly what the field shows', () => {
    for (const seconds of [0, 0.05, 12.345, -30, MAX_OFFSET_SECONDS]) {
      expect(offsetEntry(formatOffset(seconds), seconds)).toEqual({ kind: 'unchanged' });
      expect(offsetEntry(formatOffset(seconds), 99)).toEqual({ kind: 'set', seconds });
    }
  });

  it('leaves a clip without an offset alone when nothing was typed', () => {
    expect(offsetEntry('', null)).toEqual({ kind: 'unchanged' });
  });

  it.each([
    ['nothing, where there is an offset', ''],
    ['words', 'late'],
    ['milliseconds', '200ms'],
    ['an exponent', '1e3'],
    ['two numbers', '1 2'],
    ['two signs', '--1'],
    ['past the limit', String(MAX_OFFSET_SECONDS + 1)],
    ['past the limit below 0', `-${String(MAX_OFFSET_SECONDS + 1)}`],
  ])('refuses %s', (_name, text) => {
    expect(offsetEntry(text, 1)).toEqual({ kind: 'invalid' });
  });
});

describe('latencyEntry', () => {
  it('sets a new latency in whole milliseconds, given in seconds', () => {
    expect(latencyEntry('180', 0)).toEqual({ kind: 'set', ms: 180, seconds: 0.18 });
    expect(latencyEntry(' 0250 ', 0)).toEqual({ kind: 'set', ms: 250, seconds: 0.25 });
    expect(latencyEntry('120.6', 0)).toEqual({ kind: 'set', ms: 121, seconds: 0.121 });
    expect(latencyEntry('0', 0.2)).toEqual({ kind: 'set', ms: 0, seconds: 0 });
    expect(latencyEntry(String(MAX_LATENCY_MS), 0)).toEqual({
      kind: 'set',
      ms: MAX_LATENCY_MS,
      seconds: 3,
    });
  });

  it('leaves the setting alone when it is what is in force', () => {
    expect(latencyEntry('180', 0.18)).toEqual({ kind: 'unchanged', ms: 180 });
    expect(latencyEntry('0', 0)).toEqual({ kind: 'unchanged', ms: 0 });
  });

  it.each([
    ['nothing', ''],
    ['blanks', '  '],
    ['a negative number', '-10'],
    ['more than the limit', String(MAX_LATENCY_MS + 1)],
    ['more than the limit once rounded', `${String(MAX_LATENCY_MS)}.6`],
    ['a number with a unit', '200ms'],
    ['seconds by mistake', '0.2s'],
    ['an exponent', '1e3'],
    ['a hexadecimal number', '0x10'],
    ['infinity', 'Infinity'],
    ['words', 'fast'],
    ['two numbers', '100 200'],
  ])('refuses %s', (_name, text) => {
    expect(latencyEntry(text, 0)).toEqual({ kind: 'invalid' });
  });
});

describe('latencyText', () => {
  it('shows the latency in force in whole milliseconds', () => {
    expect(latencyText(0)).toBe('0');
    expect(latencyText(0.18)).toBe('180');
    expect(latencyText(3)).toBe('3000');
  });
});

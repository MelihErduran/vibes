import { describe, expect, it, vi } from 'vitest';
import type { Match, MatchedVideo } from '@shared/match';
import {
  createUnplayableReporter,
  stageContent,
  unplayableReport,
  videoToShow,
  type PlayerFault,
} from './stage-plan';

// Made-up tracks and videos.
const TRACK = 'spotify:track:0TestTrack000000000000a';
const X = 'XXXXXXXXXX1';
const Y = 'YYYYYYYYYY2';

const video = (videoId: string): MatchedVideo => ({
  videoId,
  title: null,
  channelTitle: null,
  durationSeconds: null,
  kind: 'music-video',
  score: 100,
  confidence: 0.9,
  reasons: [],
  sources: ['youtube-search'],
});

const matched = (videoId: string): Match => ({
  status: 'matched',
  trackUri: TRACK,
  video: video(videoId),
  index: 0,
  count: 2,
  pinned: false,
  cached: false,
  offset: { seconds: 0, origin: 'guess' },
});

const noVideo: Match[] = [
  { status: 'none' },
  { status: 'resolving', trackUri: TRACK, stage: 'search' },
  { status: 'no-match', trackUri: TRACK, reason: 'none-left', detail: null },
];

describe('videoToShow', () => {
  it('is the matched video, and nothing in any other state', () => {
    expect(videoToShow(matched(X))).toBe(X);
    for (const match of noVideo) expect(videoToShow(match)).toBeNull();
  });
});

describe('stageContent', () => {
  const phases = [
    'idle',
    'off-screen',
    'before-start',
    'loading',
    'settling',
    'locked',
    'paused',
    'failed',
  ] as const;

  it('shows the player whenever there is a video, in every phase but over', () => {
    for (const phase of phases) {
      expect(stageContent(X, { phase, videoId: X })).toBe('player');
      expect(stageContent(X, { phase, videoId: null })).toBe('player');
    }
  });

  it('shows the end of the video in its place once the song has gone past it', () => {
    expect(stageContent(X, { phase: 'over', videoId: X })).toBe('video-over');
  });

  it('does not let a new video inherit the end of the one before', () => {
    expect(stageContent(Y, { phase: 'over', videoId: X })).toBe('player');
  });

  it('shows the message about the match whenever there is no video, whatever the lock says', () => {
    for (const phase of [...phases, 'over'] as const) {
      expect(stageContent(null, { phase, videoId: X })).toBe('no-video');
      expect(stageContent(null, { phase, videoId: null })).toBe('no-video');
    }
  });
});

describe('unplayableReport', () => {
  it('reports an error that is the video’s fault, for the matched video that was loaded', () => {
    for (const code of [2, 5, 100, 101, 150]) {
      expect(unplayableReport({ code, videoId: X }, matched(X))).toEqual({ videoId: X, code });
    }
  });

  it('does not report errors that are ours, such as a missing Referer', () => {
    expect(unplayableReport({ code: 153, videoId: X }, matched(X))).toBeNull();
    expect(unplayableReport({ code: 999, videoId: X }, matched(X))).toBeNull();
  });

  it('does not report an error for a video that is no longer the match', () => {
    expect(unplayableReport({ code: 150, videoId: X }, matched(Y))).toBeNull();
    for (const match of noVideo)
      expect(unplayableReport({ code: 150, videoId: X }, match)).toBeNull();
  });

  it('does not report an error that came with no video loaded, or no error', () => {
    expect(unplayableReport({ code: 150, videoId: null }, matched(X))).toBeNull();
    expect(unplayableReport(null, matched(X))).toBeNull();
  });
});

describe('createUnplayableReporter', () => {
  it('reports each error once, however often it is shown the same error', () => {
    const report = vi.fn();
    const consider = createUnplayableReporter(report);
    const error: PlayerFault = { code: 150, videoId: X };
    consider(null, matched(X));
    consider(error, matched(X));
    consider(error, matched(X));
    expect(report).toHaveBeenCalledExactlyOnceWith(X, 150);
  });

  it('judges an error against the match at the moment it arrived', () => {
    const report = vi.fn();
    const consider = createUnplayableReporter(report);
    const error: PlayerFault = { code: 150, videoId: X };
    // The match had already moved on when the error arrived: not reported then, nor later when
    // the same (old) error is seen alongside a match for that video again.
    consider(error, matched(Y));
    consider(error, matched(X));
    expect(report).not.toHaveBeenCalled();
  });

  it('passes on a repeat of the same failure only once while that video stays the match', () => {
    const report = vi.fn();
    const consider = createUnplayableReporter(report);
    consider({ code: 150, videoId: X }, matched(X));
    consider({ code: 150, videoId: X }, matched(X));
    expect(report.mock.calls).toEqual([[X, 150]]);
    // Another code is another failure.
    consider({ code: 100, videoId: X }, matched(X));
    expect(report.mock.calls).toEqual([
      [X, 150],
      [X, 100],
    ]);
  });

  it('reports the next video’s failure, and a video failing again after the match moved on', () => {
    const report = vi.fn();
    const consider = createUnplayableReporter(report);
    consider({ code: 150, videoId: X }, matched(X));
    consider(null, matched(Y));
    consider({ code: 150, videoId: Y }, matched(Y));
    consider(null, { status: 'resolving', trackUri: TRACK, stage: 'search' });
    consider(null, matched(X));
    consider({ code: 150, videoId: X }, matched(X));
    expect(report.mock.calls).toEqual([
      [X, 150],
      [Y, 150],
      [X, 150],
    ]);
  });
});

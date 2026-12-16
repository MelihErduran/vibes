import { describe, expect, it, vi } from 'vitest';
import type { Match, MatchedVideo } from '@shared/match';
import type { PlayerState } from '@shared/player-protocol';
import {
  correctPlayer,
  createUnplayableReporter,
  planPlayer,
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

describe('planPlayer', () => {
  const on = { ready: true, onScreen: true };
  const off = { ready: true, onScreen: false };

  it('does nothing until the host is listening', () => {
    for (const onScreen of [true, false]) {
      for (const videoId of [X, null]) {
        expect(planPlayer({ ready: false, onScreen, videoId, loaded: Y })).toBeNull();
      }
    }
  });

  it('loads a new video on screen, from the start', () => {
    expect(planPlayer({ ...on, videoId: X, loaded: null })).toEqual({
      type: 'load',
      videoId: X,
      startSeconds: 0,
    });
    expect(planPlayer({ ...on, videoId: Y, loaded: X })).toEqual({
      type: 'load',
      videoId: Y,
      startSeconds: 0,
    });
  });

  it('resumes the loaded video when the player is back on screen', () => {
    expect(planPlayer({ ...on, videoId: X, loaded: X })).toEqual({ type: 'play' });
  });

  it('never loads or plays anything off screen', () => {
    for (const loaded of [null, X, Y]) {
      expect(planPlayer({ ...off, videoId: X, loaded })).toEqual({ type: 'pause' });
    }
  });

  it('stops a loaded video when there is none to show, on screen or off', () => {
    for (const where of [on, off]) {
      expect(planPlayer({ ...where, videoId: null, loaded: X })).toEqual({ type: 'stop' });
    }
  });

  it('has nothing to stop when nothing was loaded', () => {
    for (const where of [on, off]) {
      expect(planPlayer({ ...where, videoId: null, loaded: null })).toBeNull();
    }
  });

  it('loads a video again after a stop, even the same one', () => {
    // A stop forgets the video (the host is told, and `loaded` goes back to null), so a video
    // that comes back is loaded afresh rather than resumed from where it was stopped.
    expect(planPlayer({ ...on, videoId: X, loaded: null })?.type).toBe('load');
  });
});

describe('correctPlayer', () => {
  const states: PlayerState[] = ['unstarted', 'ended', 'playing', 'paused', 'buffering', 'cued'];
  const moving = (state: PlayerState) => state === 'playing' || state === 'buffering';

  it('stops a player that plays with no video to show, on screen or off', () => {
    for (const onScreen of [true, false]) {
      for (const state of states) {
        expect(correctPlayer({ ready: true, onScreen, videoId: null, state })).toEqual(
          moving(state) ? { type: 'stop' } : null,
        );
      }
    }
  });

  it('pauses a player that plays off screen', () => {
    for (const state of states) {
      expect(correctPlayer({ ready: true, onScreen: false, videoId: X, state })).toEqual(
        moving(state) ? { type: 'pause' } : null,
      );
    }
  });

  it('leaves a player alone that plays on screen with a video, or has said nothing yet', () => {
    for (const state of states) {
      expect(correctPlayer({ ready: true, onScreen: true, videoId: X, state })).toBeNull();
    }
    expect(
      correctPlayer({ ready: true, onScreen: false, videoId: null, state: undefined }),
    ).toBeNull();
    expect(
      correctPlayer({ ready: false, onScreen: false, videoId: null, state: 'playing' }),
    ).toBeNull();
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

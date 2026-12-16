import { describe, expect, it } from 'vitest';
import { MAX_UI_TEXT_LENGTH } from '@shared/ipc';
import type { Match } from '@shared/match';
import { checkApiKeyInput, matchActions } from './match-actions';

// Made-up track and video.
const TRACK = 'spotify:local:Test+Artist:Test+Album:Test+Song:215';
const VIDEO = 'AAAAAAAAAA1';

const matched = (pinned: boolean): Match => ({
  status: 'matched',
  trackUri: TRACK,
  video: {
    videoId: VIDEO,
    title: null,
    channelTitle: null,
    durationSeconds: null,
    kind: 'music-video',
    score: 90,
    confidence: 0.8,
    reasons: [],
    sources: ['pasted'],
  },
  index: 0,
  count: 1,
  pinned,
  cached: true,
  offset: { seconds: 0, origin: 'guess' },
});

describe('matchActions', () => {
  it('offers nothing, not even pasting, when there is no song', () => {
    expect(matchActions({ status: 'none' })).toEqual({
      trackUri: null,
      wrongVideo: null,
      unpin: null,
      retry: null,
    });
  });

  it('offers only pasting while it looks for a video', () => {
    expect(matchActions({ status: 'resolving', trackUri: TRACK, stage: 'waiting' })).toEqual({
      trackUri: TRACK,
      wrongVideo: null,
      unpin: null,
      retry: null,
    });
  });

  it('offers "try again" for the track when it has no video, whatever the reason', () => {
    for (const reason of [
      'nothing-found',
      'none-left',
      'quota',
      'no-api-key',
      'offline',
      'failed',
    ] as const) {
      expect(matchActions({ status: 'no-match', trackUri: TRACK, reason, detail: null })).toEqual({
        trackUri: TRACK,
        wrongVideo: null,
        unpin: null,
        retry: { trackUri: TRACK },
      });
    }
  });

  it('offers "wrong video" for exactly the video on screen, and "unpin" only when pinned', () => {
    expect(matchActions(matched(false))).toEqual({
      trackUri: TRACK,
      wrongVideo: { trackUri: TRACK, videoId: VIDEO },
      unpin: null,
      retry: null,
    });
    expect(matchActions(matched(true))).toEqual({
      trackUri: TRACK,
      wrongVideo: { trackUri: TRACK, videoId: VIDEO },
      unpin: { trackUri: TRACK },
      retry: null,
    });
  });
});

describe('checkApiKeyInput', () => {
  it('lets a key through as it is, spaces and all: the main process decides about those', () => {
    expect(checkApiKeyInput('AIzaTestKeyThatIsNotReal')).toBeNull();
    expect(checkApiKeyInput(' AIzaTestKeyThatIsNotReal ')).toBeNull();
    expect(checkApiKeyInput('x'.repeat(MAX_UI_TEXT_LENGTH))).toBeNull();
  });

  it('stops a blank key, and one longer than the main process accepts', () => {
    expect(checkApiKeyInput('')).toBe('empty');
    expect(checkApiKeyInput(' \t\n')).toBe('empty');
    expect(checkApiKeyInput('x'.repeat(MAX_UI_TEXT_LENGTH + 1))).toBe('too-long');
  });
});

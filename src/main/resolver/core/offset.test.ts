import { describe, expect, it } from 'vitest';
import type { VideoKind } from '@shared/match';
import { CROSSFADE_MAX_S, SAME_AUDIO_SLACK_S } from './duration';
import { guessOffset } from './offset';

const SONG = 214;

const guess = (
  kind: VideoKind,
  videoDurationSeconds: number | null,
  trackDurationSeconds = SONG,
  sameVersion = false,
) => guessOffset({ kind, videoDurationSeconds, trackDurationSeconds, sameVersion });

describe('guessOffset', () => {
  it('expects a lyric video or a visualizer as long as the song to start with it', () => {
    for (const kind of ['lyric-video', 'visualizer'] as const) {
      expect(guess(kind, SONG)).toEqual({ seconds: 0, origin: 'expected' });
      expect(guess(kind, SONG + 1)).toEqual({ seconds: 0, origin: 'expected' });
      expect(guess(kind, SONG - 2)).toEqual({ seconds: 0, origin: 'expected' });
    }
  });

  it('allows for a crossfade as long as Spotify offers, and a few seconds more', () => {
    // Spotify reported the track short by the crossfade time (D-011): the same audio looks longer.
    const longest = SONG + CROSSFADE_MAX_S + SAME_AUDIO_SLACK_S;
    expect(guess('lyric-video', longest)).toEqual({ seconds: 0, origin: 'expected' });
    expect(guess('lyric-video', longest + 0.5)).toEqual({ seconds: 0, origin: 'guess' });
    // Shorter, there is no crossfade to blame: only YouTube's rounding and trimmed silence.
    expect(guess('visualizer', SONG - SAME_AUDIO_SLACK_S)).toEqual({
      seconds: 0,
      origin: 'expected',
    });
    expect(guess('visualizer', SONG - SAME_AUDIO_SLACK_S - 0.5)).toEqual({
      seconds: 0,
      origin: 'guess',
    });
  });

  it('lets another performance of the song play loosely', () => {
    for (const kind of ['live', 'session', 'behind-the-scenes'] as const) {
      expect(guess(kind, SONG)).toEqual({ seconds: 0, origin: 'loose' });
      expect(guess(kind, null)).toEqual({ seconds: 0, origin: 'loose' });
    }
    // A live track and a live video as long: it may be the same recording, so it is locked. With
    // another length it is another night.
    expect(guess('live', SONG + 2, SONG, true)).toEqual({ seconds: 0, origin: 'guess' });
    expect(guess('live', SONG + 60, SONG, true)).toEqual({ seconds: 0, origin: 'loose' });
  });

  it('only guesses for a lyric video with something the song does not have', () => {
    // A 40 s intro or outro: somewhere in there the song starts, and nobody knows where.
    expect(guess('lyric-video', SONG + 40)).toEqual({ seconds: 0, origin: 'guess' });
    expect(guess('visualizer', SONG * 0.7)).toEqual({ seconds: 0, origin: 'guess' });
  });

  it('only guesses for every other kind, whatever its length', () => {
    const kinds = ['music-video', 'art-track', 'other'] as const;
    for (const kind of kinds) {
      expect(guess(kind, SONG)).toEqual({ seconds: 0, origin: 'guess' });
      expect(guess(kind, SONG + 35)).toEqual({ seconds: 0, origin: 'guess' });
      expect(guess(kind, SONG - 53)).toEqual({ seconds: 0, origin: 'guess' });
    }
  });

  it('only guesses when a length is not known or cannot be believed', () => {
    expect(guess('lyric-video', null)).toEqual({ seconds: 0, origin: 'guess' });
    // YouTube says P0D for a live broadcast.
    expect(guess('lyric-video', 0)).toEqual({ seconds: 0, origin: 'guess' });
    expect(guess('lyric-video', Number.NaN)).toEqual({ seconds: 0, origin: 'guess' });
    expect(guess('lyric-video', SONG, 0)).toEqual({ seconds: 0, origin: 'guess' });
    expect(guess('lyric-video', SONG, Number.POSITIVE_INFINITY)).toEqual({
      seconds: 0,
      origin: 'guess',
    });
  });
});

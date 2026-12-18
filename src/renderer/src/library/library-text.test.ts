import { describe, expect, it } from 'vitest';
import type { LibraryRefusal, LibraryStanding } from '@shared/library';
import type { NoMatchReason, VideoKind } from '@shared/match';
import {
  countLine,
  describeRefusal,
  FILTER_LABELS,
  kindLabel,
  songStatus,
  standingLabel,
  videoActions,
  videoFacts,
  videoName,
} from './library-text';
import { LIBRARY_FILTERS } from './library-view';
import { bare, song, video } from './testing';

const KINDS: VideoKind[] = [
  'music-video',
  'visualizer',
  'lyric-video',
  'live',
  'session',
  'behind-the-scenes',
  'art-track',
  'other',
];
const REASONS: NoMatchReason[] = [
  'nothing-found',
  'none-left',
  'quota',
  'no-api-key',
  'offline',
  'failed',
];
const STANDINGS: LibraryStanding[] = [
  'shown',
  'available',
  'turned-down',
  'unplayable',
  'ruled-out',
];
const REFUSALS: LibraryRefusal[] = [
  'unknown-song',
  'not-a-video',
  'not-found',
  'not-playable',
  'failed',
];

describe('what a row says about its song', () => {
  it('names the kind of video, and the user’s say in it', () => {
    expect(songStatus(song(1))).toEqual({ text: 'Music video', tone: 'plain' });
    expect(
      songStatus(
        song(1, {
          video: video(1, {
            kind: 'live',
            pinned: true,
            offset: { seconds: -1.5, origin: 'user' },
          }),
        }),
      ),
    ).toEqual({ text: 'Live clip, pinned, −1.5 s', tone: 'plain' });
  });

  it('does not show an offset that is vibes’s own', () => {
    for (const origin of ['guess', 'expected', 'loose'] as const) {
      const one = song(1, { video: video(1, { offset: { seconds: 3, origin } }) });
      expect(songStatus(one).text).toBe('Music video');
    }
  });

  it('says when the cover shows in place of the video, with or without one', () => {
    expect(songStatus(song(1, { showsCover: true })).text).toBe('Music video, shows its cover');
    expect(songStatus(song(1, { video: null, showsCover: true }))).toEqual({
      text: 'Shows its cover',
      tone: 'quiet',
    });
  });

  it('gives each reason for no video its own words, and marks the song as missing one', () => {
    const texts = REASONS.map((reason) => songStatus(bare(1, reason)));
    expect(new Set(texts.map(({ text }) => text)).size).toBe(REASONS.length);
    for (const status of texts) expect(status.tone).toBe('missing');
  });

  it('is quiet about a song that only waits to be looked up', () => {
    expect(songStatus(bare(1, null))).toEqual({ text: 'Looked up when it plays', tone: 'quiet' });
  });
});

describe('what is said about a video', () => {
  it('has a word for every kind, and a plain one for none', () => {
    expect(new Set(KINDS.map(kindLabel)).size).toBe(KINDS.length);
    expect(kindLabel(null)).toBe(kindLabel('other'));
  });

  it('has a word for every standing', () => {
    expect(new Set(STANDINGS.map(standingLabel)).size).toBe(STANDINGS.length);
  });

  it('lists what is known, and leaves out what is not', () => {
    expect(videoFacts(video(1, { pinned: true }))).toBe(
      'Test Sanatçı · Music video · 3:35 · pinned · shown with the song',
    );
    expect(
      videoFacts(
        video(1, {
          channelTitle: null,
          kind: null,
          durationSeconds: null,
          standing: 'turned-down',
        }),
      ),
    ).toBe('wrong video');
  });

  it('is named by its title, or by its id when nothing else is known', () => {
    expect(videoName(video(1, { title: 'A Title' }))).toBe('A Title');
    expect(videoName(video(7, { title: null }))).toBe('YouTube video testvid0007');
  });
});

describe('what can be done to a video', () => {
  it('pins the one shown, and unpins it once it is', () => {
    expect(videoActions(video(1))).toEqual({ use: 'Pin', unpin: false, turnDown: 'Wrong video' });
    expect(videoActions(video(1, { pinned: true }))).toEqual({
      use: null,
      unpin: true,
      turnDown: 'Wrong video',
    });
  });

  it('uses another one, whatever its standing', () => {
    for (const standing of ['available', 'turned-down', 'unplayable', 'ruled-out'] as const) {
      expect(videoActions(video(1, { standing })).use).toBe('Use this video');
    }
    // A pin YouTube will not play here can be tried again, or taken off.
    expect(videoActions(video(1, { standing: 'ruled-out', pinned: true }))).toMatchObject({
      use: 'Use this video',
      unpin: true,
    });
  });

  it('takes "wrong video" back, and lets the player try again', () => {
    expect(videoActions(video(1, { standing: 'available' })).turnDown).toBe('Wrong video');
    expect(videoActions(video(1, { standing: 'ruled-out' })).turnDown).toBe('Wrong video');
    expect(videoActions(video(1, { standing: 'turned-down' })).turnDown).toBe('Allow again');
    expect(videoActions(video(1, { standing: 'unplayable' })).turnDown).toBe('Try again');
  });
});

describe('the rest of the words', () => {
  it('has a label for every filter and an answer for every refusal', () => {
    expect(new Set(LIBRARY_FILTERS.map((filter) => FILTER_LABELS[filter])).size).toBe(
      LIBRARY_FILTERS.length,
    );
    expect(new Set(REFUSALS.map(describeRefusal)).size).toBe(REFUSALS.length);
  });

  it('counts the songs listed', () => {
    expect(countLine(0, 0, 0)).toBe('0 songs');
    expect(countLine(1, 1, 0)).toBe('1 song');
    expect(countLine(12, 12, 0)).toBe('12 songs');
    expect(countLine(3, 12, 0)).toBe('3 of 12 songs');
    expect(countLine(1, 1, 0)).toBe('1 song');
    expect(countLine(10, 10, 5)).toBe('10 songs. 5 more are not listed.');
  });
});

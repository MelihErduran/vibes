import { describe, expect, it } from 'vitest';
import { INITIAL_MATCH_SNAPSHOT, type MatchSnapshot, type MatchedVideo } from '@shared/match';
import { readMatch } from './match-readout';

// Made-up track and video.
const TRACK = 'spotify:track:0TestTrack000000000000a';

const video: MatchedVideo = {
  videoId: 'AAAAAAAAAA1',
  title: 'Test Artist - Test Song (Official Video)',
  channelTitle: 'Test Artist',
  durationSeconds: 221,
  kind: 'music-video',
  score: 112,
  confidence: 0.934,
  reasons: [
    { code: 'official-channel', points: 40, detail: 'musicbrainz' },
    { code: 'no-official-evidence', points: -20, detail: null },
    { code: 'duration-unknown', points: 0, detail: null },
    { code: 'search-rank', points: 2.5, detail: '#2' },
  ],
  sources: ['musicbrainz', 'youtube-search'],
};

const resetsAt = new Date(2026, 11, 15, 9, 0).getTime();

const matched: MatchSnapshot = {
  match: {
    status: 'matched',
    trackUri: TRACK,
    video,
    index: 1,
    count: 4,
    pinned: true,
    cached: true,
    offset: { seconds: 0, origin: 'guess' },
  },
  quota: {
    day: '2026-12-14',
    searchesUsed: 12,
    searchLimit: 100,
    unitsUsed: 30,
    unitLimit: 10_000,
    resetsAt,
  },
  apiKey: 'present',
  apiKeyRefusal: null,
  queued: 3,
};

describe('readMatch', () => {
  it('says why a matched video was picked', () => {
    expect(readMatch(matched)).toEqual({
      match:
        'music-video · score 112 · confidence 0.93 · 2 of 4 · pinned · cached · ' +
        'from musicbrainz+youtube-search',
      reasons:
        'official-channel +40 (musicbrainz), no-official-evidence -20, duration-unknown 0, ' +
        'search-rank +2.5 (#2)',
      quota: 'searches 12/100 · units 30/10000 · resets 09:00',
      queued: '3',
      video: 'AAAAAAAAAA1 · “Test Artist - Test Song (Official Video)” · Test Artist',
    });
  });

  it('leaves out what is not true or not known', () => {
    const bare: MatchSnapshot = {
      ...matched,
      match: {
        status: 'matched',
        trackUri: TRACK,
        video: { ...video, title: null, channelTitle: null, reasons: [], sources: [], score: 0 },
        index: 0,
        count: 1,
        pinned: false,
        cached: false,
        offset: { seconds: 0, origin: 'guess' },
      },
      quota: null,
    };
    const readout = readMatch(bare);
    expect(readout.match).toBe('music-video · score 0 · confidence 0.93 · 1 of 1 · no sources');
    expect(readout.reasons).toBe('none');
    expect(readout.quota).toBe('not read yet');
    expect(readout.video).toBe('AAAAAAAAAA1');
  });

  it('describes every state without a video', () => {
    expect(readMatch(INITIAL_MATCH_SNAPSHOT)).toMatchObject({ match: 'no song', video: 'none' });
    expect(
      readMatch({ ...matched, match: { status: 'resolving', trackUri: TRACK, stage: 'search' } }),
    ).toMatchObject({ match: 'looking (search)', reasons: 'n/a', video: 'none' });
    expect(
      readMatch({
        ...matched,
        match: { status: 'no-match', trackUri: TRACK, reason: 'failed', detail: 'store closed' },
      }),
    ).toMatchObject({ match: 'none: failed (store closed)', video: 'none' });
    expect(
      readMatch({
        ...matched,
        match: { status: 'no-match', trackUri: TRACK, reason: 'quota', detail: null },
      }).match,
    ).toBe('none: quota');
  });
});

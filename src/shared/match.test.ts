import { describe, expect, it } from 'vitest';
import { MAX_OFFSET_SECONDS } from './sync';
import {
  INITIAL_MATCH_SNAPSHOT,
  MAX_MATCH_REASONS,
  MAX_MATCH_TEXT_LENGTH,
  MAX_TRACK_URI_LENGTH,
  isTrackUri,
  parseMatchSnapshot,
  parsePinResult,
  parseSetApiKeyResult,
  type Match,
  type MatchSnapshot,
  type MatchedVideo,
  type QuotaStatus,
} from './match';

// Made-up tracks and videos: none of these is real.
const TRACK = 'spotify:track:0TestTrack000000000000a';
const LOCAL = 'spotify:local:Test+Artist:Test+Album:%C5%9Eark%C4%B1:215';

const video: MatchedVideo = {
  videoId: 'AAAAAAAAAA1',
  title: 'Test Artist - Şarkı (Official Video)',
  channelTitle: 'Test Artist',
  durationSeconds: 221,
  kind: 'music-video',
  score: 112,
  confidence: 0.93,
  reasons: [
    { code: 'official-channel', points: 40, detail: 'musicbrainz' },
    { code: 'title-full', points: 25, detail: null },
    { code: 'duration-short', points: -5, detail: '221 s vs 215 s' },
    { code: 'no-facts', points: 0, detail: null },
  ],
  sources: ['musicbrainz', 'youtube-search'],
};

const quota: QuotaStatus = {
  day: '2026-12-14',
  searchesUsed: 12,
  searchLimit: 100,
  unitsUsed: 30,
  unitLimit: 10_000,
  resetsAt: 1_797_235_200_000,
};

const matchedMatch: Extract<Match, { status: 'matched' }> = {
  status: 'matched',
  trackUri: TRACK,
  video,
  index: 0,
  count: 3,
  pinned: false,
  cached: true,
  offset: { seconds: 0, origin: 'guess' },
};

const matched: MatchSnapshot = {
  match: matchedMatch,
  quota,
  apiKey: 'present',
  apiKeyRefusal: null,
  queued: 2,
};

describe('isTrackUri', () => {
  it('accepts catalogue and local-file URIs', () => {
    expect(isTrackUri(TRACK)).toBe(true);
    expect(isTrackUri(LOCAL)).toBe(true);
    // The now-playing source matches the scheme without regard to case, and so does this.
    expect(isTrackUri('Spotify:Track:0TestTrack000000000000a')).toBe(true);
    expect(isTrackUri(`spotify:local:${'x'.repeat(MAX_TRACK_URI_LENGTH - 14)}`)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['a number', 42],
    ['null', null],
    ['an empty string', ''],
    ['an id with nothing after the kind', 'spotify:track:'],
    ['an episode', 'spotify:episode:0TestEpisode00000000000'],
    ['an ad', 'spotify:ad:0TestAd'],
    ['another scheme', 'https://open.spotify.com/track/0TestTrack000000000000a'],
    ['a newline', 'spotify:track:abc\ndef'],
    ['a NUL', 'spotify:track:abc\u0000'],
    ['a leading space', ' spotify:track:abc'],
    ['an over-long URI', `spotify:local:${'x'.repeat(MAX_TRACK_URI_LENGTH - 13)}`],
  ])('refuses %s', (_name, value) => {
    expect(isTrackUri(value)).toBe(false);
  });
});

describe('parseMatchSnapshot', () => {
  it('accepts every well-formed shape unchanged', () => {
    const valid: MatchSnapshot[] = [
      INITIAL_MATCH_SNAPSHOT,
      matched,
      { ...matched, apiKey: 'missing', quota: null, queued: 0 },
      { ...matched, apiKey: 'works' },
      { ...matched, apiKey: 'rejected', apiKeyRefusal: 'invalid' },
      { ...matched, apiKey: 'rejected', apiKeyRefusal: 'api-disabled' },
      { ...matched, apiKey: 'rejected', apiKeyRefusal: 'restricted' },
      {
        ...matched,
        match: {
          status: 'matched',
          trackUri: LOCAL,
          video: {
            ...video,
            title: null,
            channelTitle: null,
            durationSeconds: null,
            kind: 'other',
            score: 0,
            confidence: 0,
            reasons: [],
            sources: [],
          },
          index: 4,
          count: 5,
          pinned: true,
          cached: false,
          offset: { seconds: -12.345, origin: 'user' },
        },
      },
      ...(['user', 'expected', 'guess'] as const).map((origin): MatchSnapshot => ({
        ...matched,
        match: { ...matchedMatch, offset: { seconds: MAX_OFFSET_SECONDS, origin } },
      })),
      ...(['waiting', 'free-sources', 'search', 'details'] as const).map(
        (stage): MatchSnapshot => ({
          ...matched,
          match: { status: 'resolving', trackUri: TRACK, stage },
        }),
      ),
      ...(['nothing-found', 'none-left', 'quota', 'no-api-key', 'offline', 'failed'] as const).map(
        (reason): MatchSnapshot => ({
          ...matched,
          match: { status: 'no-match', trackUri: TRACK, reason, detail: null },
        }),
      ),
      {
        ...matched,
        match: { status: 'no-match', trackUri: TRACK, reason: 'failed', detail: 'store closed' },
      },
    ];
    for (const snapshot of valid) expect(parseMatchSnapshot(snapshot)).toEqual(snapshot);
  });

  it('accepts every video kind and every source', () => {
    const kinds = [
      'music-video',
      'visualizer',
      'lyric-video',
      'live',
      'session',
      'behind-the-scenes',
      'art-track',
      'other',
    ] as const;
    for (const kind of kinds) {
      const snapshot = { ...matched, match: { ...matched.match, video: { ...video, kind } } };
      expect(parseMatchSnapshot(snapshot)).toEqual(snapshot);
    }
    const sources = ['theaudiodb', 'musicbrainz', 'youtube-search', 'pasted'] as const;
    const all = { ...matched, match: { ...matched.match, video: { ...video, sources } } };
    expect(parseMatchSnapshot(all)).toEqual(all);
  });

  it('accepts text and reasons up to the limits', () => {
    const long = 'x'.repeat(MAX_MATCH_TEXT_LENGTH);
    const reasons = Array.from({ length: MAX_MATCH_REASONS }, () => ({
      code: 'title-full',
      points: 25,
      detail: long,
    }));
    const snapshot = {
      ...matched,
      match: { ...matched.match, video: { ...video, title: long, channelTitle: long, reasons } },
    };
    expect(parseMatchSnapshot(snapshot)).toEqual(snapshot);
  });

  it('drops fields that are not part of the contract, at every level', () => {
    const parsed = parseMatchSnapshot({
      ...matched,
      debug: true,
      match: {
        ...matched.match,
        candidates: ['BBBBBBBBBB2'],
        offset: { seconds: 0, origin: 'guess', setAt: 5 },
        video: {
          ...video,
          viewCount: 1_000_000,
          reasons: [{ code: 'title-full', points: 25, detail: null, weight: 'x' }],
        },
      },
      quota: { ...quota, project: 'x' },
    });
    expect(parsed).toEqual({
      ...matched,
      match: {
        ...matched.match,
        video: { ...video, reasons: [{ code: 'title-full', points: 25, detail: null }] },
      },
    });
  });

  const withMatch = (patch: Record<string, unknown>) => ({
    ...matched,
    match: { ...matched.match, ...patch },
  });
  const withVideo = (patch: Record<string, unknown>) =>
    withMatch({ video: { ...video, ...patch } });
  const withReason = (reason: unknown) => withVideo({ reasons: [reason] });
  const withQuota = (patch: Record<string, unknown>) => ({
    ...matched,
    quota: { ...quota, ...patch },
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'matched'],
    ['an array', [matched]],
    ['no match', { ...matched, match: undefined }],
    ['no quota field', { match: matched.match, apiKey: 'present', queued: 0 }],
    ['an unknown status', withMatch({ status: 'searching' })],
    ['an inherited property as a status', withMatch({ status: 'toString' })],
    ['no track URI', { ...matched, match: { status: 'resolving', stage: 'search' } }],
    ['a track URI that is not one', withMatch({ trackUri: 'spotify:episode:x' })],
    [
      'an unknown stage',
      { ...matched, match: { status: 'resolving', trackUri: TRACK, stage: 'x' } },
    ],
    [
      'an unknown no-match reason',
      { ...matched, match: { status: 'no-match', trackUri: TRACK, reason: 'bored', detail: null } },
    ],
    [
      'a missing no-match detail',
      { ...matched, match: { status: 'no-match', trackUri: TRACK, reason: 'failed' } },
    ],
    [
      'an over-long no-match detail',
      {
        ...matched,
        match: {
          status: 'no-match',
          trackUri: TRACK,
          reason: 'failed',
          detail: 'x'.repeat(MAX_MATCH_TEXT_LENGTH + 1),
        },
      },
    ],
    ['a matched track without a video', withMatch({ video: undefined })],
    ['a fractional index', withMatch({ index: 0.5 })],
    ['a negative index', withMatch({ index: -1 })],
    ['an index past the count', withMatch({ index: 3, count: 3 })],
    ['no candidates at all', withMatch({ index: 0, count: 0 })],
    ['a count in a string', withMatch({ count: '3' })],
    ['an infinite count', withMatch({ count: Number.POSITIVE_INFINITY })],
    ['a pinned flag that is not a boolean', withMatch({ pinned: 1 })],
    ['a missing cached flag', withMatch({ cached: undefined })],
    ['a matched track without an offset', withMatch({ offset: undefined })],
    ['an offset that is a bare number', withMatch({ offset: 12 })],
    ['an offset in a string', withMatch({ offset: { seconds: '12', origin: 'user' } })],
    ['a NaN offset', withMatch({ offset: { seconds: Number.NaN, origin: 'user' } })],
    [
      'an offset past the limit',
      withMatch({ offset: { seconds: -MAX_OFFSET_SECONDS - 1, origin: 'user' } }),
    ],
    ['an offset of unknown origin', withMatch({ offset: { seconds: 0, origin: 'measured' } })],
    ['a malformed video id', withVideo({ videoId: 'not-an-id' })],
    ['a video id with a query', withVideo({ videoId: 'AAAA?x=1AAA' })],
    ['a numeric title', withVideo({ title: 5 })],
    ['an over-long title', withVideo({ title: 'x'.repeat(MAX_MATCH_TEXT_LENGTH + 1) })],
    ['an over-long channel', withVideo({ channelTitle: 'x'.repeat(MAX_MATCH_TEXT_LENGTH + 1) })],
    ['a missing channel', withVideo({ channelTitle: undefined })],
    ['a negative duration', withVideo({ durationSeconds: -1 })],
    ['a NaN duration', withVideo({ durationSeconds: Number.NaN })],
    ['an unknown kind', withVideo({ kind: 'trailer' })],
    ['a NaN score', withVideo({ score: Number.NaN })],
    ['an infinite score', withVideo({ score: Number.NEGATIVE_INFINITY })],
    ['a score in a string', withVideo({ score: '112' })],
    ['a confidence above 1', withVideo({ confidence: 1.01 })],
    ['a negative confidence', withVideo({ confidence: -0.1 })],
    ['reasons that are not a list', withVideo({ reasons: { code: 'title-full' } })],
    [
      'too many reasons',
      withVideo({
        reasons: Array.from({ length: MAX_MATCH_REASONS + 1 }, () => ({
          code: 'title-full',
          points: 25,
          detail: null,
        })),
      }),
    ],
    ['a reason that is not an object', withReason('title-full')],
    ['a reason without a code', withReason({ points: 25, detail: null })],
    ['a reason code with spaces', withReason({ code: 'title full', points: 25, detail: null })],
    ['a reason code in capitals', withReason({ code: 'TITLE-FULL', points: 25, detail: null })],
    ['an over-long reason code', withReason({ code: 'x'.repeat(65), points: 0, detail: null })],
    ['reason points in a string', withReason({ code: 'title-full', points: '25', detail: null })],
    ['NaN reason points', withReason({ code: 'title-full', points: Number.NaN, detail: null })],
    ['a missing reason detail', withReason({ code: 'title-full', points: 25 })],
    [
      'an over-long reason detail',
      withReason({ code: 'title-full', points: 25, detail: 'x'.repeat(MAX_MATCH_TEXT_LENGTH + 1) }),
    ],
    ['sources that are not a list', withVideo({ sources: 'musicbrainz' })],
    ['an unknown source', withVideo({ sources: ['spotify'] })],
    ['a source listed twice', withVideo({ sources: ['pasted', 'pasted'] })],
    ['an unknown key status', { ...matched, apiKey: 'valid' }],
    ['a missing key status', { ...matched, apiKey: undefined }],
    ['a refused key without its reason', { ...matched, apiKey: 'rejected' }],
    ['a reason for a key not refused', { ...matched, apiKeyRefusal: 'invalid' }],
    ['an unknown refusal', { ...matched, apiKey: 'rejected', apiKeyRefusal: 'other' }],
    ['a negative queue', { ...matched, queued: -1 }],
    ['a fractional queue', { ...matched, queued: 1.5 }],
    ['quota that is not an object', { ...matched, quota: 'full' }],
    ['a quota day of another shape', withQuota({ day: '14/12/2026' })],
    ['negative searches', withQuota({ searchesUsed: -1 })],
    ['fractional units', withQuota({ unitsUsed: 1.5 })],
    ['a limit in a string', withQuota({ searchLimit: '100' })],
    ['a missing unit limit', withQuota({ unitLimit: undefined })],
    ['an infinite reset time', withQuota({ resetsAt: Number.POSITIVE_INFINITY })],
  ])('refuses %s', (_name, value) => {
    expect(parseMatchSnapshot(value)).toBeNull();
  });
});

describe('parsePinResult', () => {
  it('accepts every well-formed answer', () => {
    expect(parsePinResult({ ok: true })).toEqual({ ok: true });
    const reasons = [
      'not-a-video',
      'track-changed',
      'not-found',
      'not-playable',
      'failed',
    ] as const;
    for (const reason of reasons) {
      expect(parsePinResult({ ok: false, reason })).toEqual({ ok: false, reason });
    }
  });

  it('drops fields that are not part of the contract', () => {
    expect(parsePinResult({ ok: true, videoId: 'AAAAAAAAAA1' })).toEqual({ ok: true });
  });

  it('refuses anything else', () => {
    const bad: unknown[] = [
      null,
      true,
      'ok',
      {},
      { ok: 'true' },
      { ok: 1 },
      { ok: false },
      { ok: false, reason: 'empty' },
      { ok: false, reason: 'toString' },
      [{ ok: true }],
    ];
    for (const value of bad) expect(parsePinResult(value)).toBeNull();
  });
});

describe('parseSetApiKeyResult', () => {
  it('accepts every well-formed answer', () => {
    for (const check of ['works', 'refused', 'offline', 'not-checked'] as const) {
      expect(parseSetApiKeyResult({ ok: true, check })).toEqual({ ok: true, check });
    }
    for (const reason of ['empty', 'encryption-unavailable', 'write-failed'] as const) {
      expect(parseSetApiKeyResult({ ok: false, reason })).toEqual({ ok: false, reason });
    }
  });

  it('refuses anything else', () => {
    const bad: unknown[] = [
      null,
      'ok',
      {},
      { ok: 'false', reason: 'empty' },
      { ok: true },
      { ok: true, check: 'maybe' },
      { ok: false },
      { ok: false, reason: 'not-a-video' },
      { ok: false, reason: 'hasOwnProperty' },
    ];
    for (const value of bad) expect(parseSetApiKeyResult(value)).toBeNull();
  });
});

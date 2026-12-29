import { describe, expect, it } from 'vitest';
import {
  INITIAL_MATCH_SNAPSHOT,
  type ApiKeyStatus,
  type MatchSnapshot,
  type NoMatchReason,
  type ResolveStage,
} from '@shared/match';
import {
  describeApiKeyAnswer,
  describeApiKeyRefusal,
  describeApiKeyStatus,
  describeKeyCheck,
  describeMatch,
  describePinRefusal,
  describeSearchesLeft,
} from './match-text';

// A made-up track.
const TRACK = 'spotify:track:0TestTrack000000000000a';

const STAGES: ResolveStage[] = ['waiting', 'free-sources', 'search', 'details'];
const REASONS: NoMatchReason[] = [
  'nothing-found',
  'none-left',
  'quota',
  'no-api-key',
  'offline',
  'failed',
];

const resolving = (stage: ResolveStage): MatchSnapshot => ({
  ...INITIAL_MATCH_SNAPSHOT,
  match: { status: 'resolving', trackUri: TRACK, stage },
});

const noMatch = (
  reason: NoMatchReason,
  patch: Partial<MatchSnapshot> = {},
  detail: string | null = null,
): MatchSnapshot => ({
  ...INITIAL_MATCH_SNAPSHOT,
  ...patch,
  match: { status: 'no-match', trackUri: TRACK, reason, detail },
});

describe('describeMatch', () => {
  it('says nothing when a video is showing, or when there is no song', () => {
    expect(describeMatch(INITIAL_MATCH_SNAPSHOT)).toBeNull();
    const matched: MatchSnapshot = {
      ...INITIAL_MATCH_SNAPSHOT,
      match: {
        status: 'matched',
        trackUri: TRACK,
        video: {
          videoId: 'AAAAAAAAAA1',
          title: null,
          channelTitle: null,
          durationSeconds: null,
          kind: 'other',
          score: 0,
          confidence: 0,
          reasons: [],
          sources: [],
        },
        index: 0,
        count: 1,
        pinned: false,
        cached: false,
        offset: { seconds: 0, origin: 'guess' },
      },
    };
    expect(describeMatch(matched)).toBeNull();
  });

  it('says it is looking, with a different detail for every stage', () => {
    const texts = STAGES.map((stage) => describeMatch(resolving(stage)));
    for (const text of texts) {
      expect(text?.title).toBe('Looking for a video…');
      expect(text?.needsAction).toBe(false);
    }
    expect(new Set(texts.map((text) => text?.detail)).size).toBe(STAGES.length);
  });

  it('has a distinct title and a detail for every reason there is no video', () => {
    const texts = REASONS.map((reason) => describeMatch(noMatch(reason)));
    expect(new Set(texts.map((text) => text?.title)).size).toBe(REASONS.length);
    for (const text of texts) {
      expect(text?.title).toBeTruthy();
      expect(text?.detail).toBeTruthy();
    }
  });

  it('points at pasting a link when the search came up empty', () => {
    for (const reason of ['nothing-found', 'none-left'] as const) {
      expect(describeMatch(noMatch(reason))?.detail).toMatch(
        / To choose one yourself, paste a YouTube link in Video and sync\.$/,
      );
    }
  });

  it('says when the searches start again, in local time', () => {
    const resetsAt = new Date(2026, 11, 15, 9, 0).getTime();
    const quota = {
      day: '2026-12-14',
      searchesUsed: 100,
      searchLimit: 100,
      unitsUsed: 140,
      unitLimit: 10_000,
      resetsAt,
    };
    const text = describeMatch(noMatch('quota', { quota }));
    expect(text?.title).toBe('Today’s YouTube searches are used up');
    expect(text?.detail).toBe('They start again at 09:00. This song is queued until then.');
    expect(describeMatch(noMatch('quota'))?.detail).toContain('midnight Pacific time');
  });

  it('asks for an API key, and says so differently when YouTube refused the one there is', () => {
    const missing = describeMatch(noMatch('no-api-key', { apiKey: 'missing' }));
    const rejected = describeMatch(
      noMatch('no-api-key', { apiKey: 'rejected', apiKeyRefusal: 'invalid' }),
    );
    expect(missing?.needsAction).toBe(true);
    expect(rejected?.needsAction).toBe(true);
    expect(missing?.detail).toContain('enter one in Settings');
    expect(rejected?.title).toBe('YouTube refused the API key');
    // Only a missing or refused key needs the user; every other state resolves by itself.
    for (const reason of REASONS.filter((reason) => reason !== 'no-api-key')) {
      expect(describeMatch(noMatch(reason))?.needsAction).toBe(false);
    }
  });

  it('says what went wrong when the main process says, and something plain when it does not', () => {
    expect(describeMatch(noMatch('failed', {}, 'the store is closed'))?.detail).toBe(
      'the store is closed',
    );
    expect(describeMatch(noMatch('failed'))?.detail).toBe('Something unexpected went wrong.');
  });

  it('never offers to control Spotify', () => {
    const all = [
      ...STAGES.map(resolving),
      ...REASONS.map((reason) => noMatch(reason)),
      noMatch('no-api-key', { apiKey: 'rejected', apiKeyRefusal: 'invalid' }),
    ];
    for (const snapshot of all) {
      const text = describeMatch(snapshot);
      expect(`${text?.title ?? ''} ${text?.detail ?? ''}`).not.toMatch(
        /\b(click|press|tap|button|spotify)\b/i,
      );
    }
  });
});

describe('describeApiKeyStatus', () => {
  it('has words for every status, and never more than a status', () => {
    const statuses: ApiKeyStatus[] = ['missing', 'present', 'rejected'];
    const words = statuses.map(describeApiKeyStatus);
    expect(words).toEqual(['none', 'set', 'refused by YouTube']);
  });
});

describe('describePinRefusal', () => {
  it('has distinct words for every refusal and for a failed request', () => {
    const reasons = [
      'not-a-video',
      'track-changed',
      'not-found',
      'not-playable',
      'failed',
    ] as const;
    const words = reasons.map(describePinRefusal);
    expect(new Set(words).size).toBe(reasons.length);
    for (const text of words) expect(text).toMatch(/\.$/);
  });
});

describe('describeApiKeyAnswer', () => {
  it('has distinct words for success, every refusal, and every problem found before sending', () => {
    const answers = [
      { ok: true, check: 'works' },
      { ok: true, check: 'refused' },
      { ok: true, check: 'offline' },
      { ok: true, check: 'not-checked' },
      { ok: false, reason: 'empty' },
      { ok: false, reason: 'encryption-unavailable' },
      { ok: false, reason: 'write-failed' },
      { ok: false, reason: 'too-long' },
      { ok: false, reason: 'failed' },
    ] as const;
    const words = answers.map(describeApiKeyAnswer);
    expect(new Set(words).size).toBe(answers.length);
    for (const text of words.slice(0, 4)) expect(text).toMatch(/^Saved/);
    for (const text of words.slice(5)) expect(text).toMatch(/^Not saved/);
  });
});

describe('the key’s check, its refusal and today’s searches', () => {
  it('has distinct words for every answer to a check, and every refusal', () => {
    const checks = ['works', 'refused', 'offline', 'not-checked', 'failed'] as const;
    expect(new Set(checks.map(describeKeyCheck)).size).toBe(checks.length);
    const refusals = ['invalid', 'api-disabled', 'restricted'] as const;
    expect(new Set(refusals.map(describeApiKeyRefusal)).size).toBe(refusals.length);
    expect(describeApiKeyRefusal('api-disabled')).toContain('not enabled');
  });

  it('says how many searches are left today, and when more come', () => {
    const resetsAt = new Date(2026, 11, 18, 9, 0).getTime();
    const quota = {
      day: '2026-12-18',
      searchesUsed: 12,
      searchLimit: 95,
      unitsUsed: 30,
      unitLimit: 9_800,
      resetsAt,
    };
    expect(describeSearchesLeft(null)).toBeNull();
    expect(describeSearchesLeft(quota)).toMatch(/^83 of today’s 95 searches left\./);
    expect(describeSearchesLeft({ ...quota, searchesUsed: 95 })).toMatch(
      /^Today’s searches are used up\./,
    );
    expect(describeSearchesLeft({ ...quota, searchesUsed: 99 })).toMatch(/used up/);
  });
});

import { describe, expect, it } from 'vitest';
import type { NoMatch, PendingEntry } from '../store/store';
import { nextPacificMidnight, rankCandidates } from './core';
import { facts, found, linked, NO_CONTEXT, track } from './core/testing';
import {
  FAILURE_FRESH_MS,
  NOTHING_FOUND_FRESH_MS,
  NO_KEY_FRESH_MS,
  QUEUE_SEARCH_RESERVE,
  RETRY_DELAYS_MS,
  failureVerdict,
  isClearlyRight,
  isDueToday,
  isNoMatchFresh,
  isTransient,
  queueMayProceed,
  retryDelay,
} from './decisions';
import type { ScoredCandidate } from './types';

const T0 = Date.UTC(2026, 11, 14, 18);

function verdict(reason: NoMatch['reason'], at: number): NoMatch {
  return { reason, detail: null, at };
}

describe('isNoMatchFresh', () => {
  it('believes "nothing found" and "none left" for a week', () => {
    for (const reason of ['nothing-found', 'none-left'] as const) {
      expect(isNoMatchFresh(verdict(reason, T0 - NOTHING_FOUND_FRESH_MS + 1), T0, true)).toBe(true);
      expect(isNoMatchFresh(verdict(reason, T0 - NOTHING_FOUND_FRESH_MS), T0, true)).toBe(false);
    }
  });

  it('believes "quota" until midnight Pacific', () => {
    const midnight = nextPacificMidnight(T0);
    expect(isNoMatchFresh(verdict('quota', T0), midnight - 1, true)).toBe(true);
    expect(isNoMatchFresh(verdict('quota', T0), midnight, true)).toBe(false);
  });

  it('believes "no key" while there is still none, for a week at most', () => {
    expect(isNoMatchFresh(verdict('no-api-key', T0), T0 + 1, false)).toBe(true);
    expect(isNoMatchFresh(verdict('no-api-key', T0), T0 + 1, true)).toBe(false);
    expect(isNoMatchFresh(verdict('no-api-key', T0), T0 + NO_KEY_FRESH_MS, false)).toBe(false);
  });

  it('believes a failure only briefly', () => {
    for (const reason of ['offline', 'failed'] as const) {
      expect(isNoMatchFresh(verdict(reason, T0), T0 + FAILURE_FRESH_MS - 1, true)).toBe(true);
      expect(isNoMatchFresh(verdict(reason, T0), T0 + FAILURE_FRESH_MS, true)).toBe(false);
      expect(isTransient(reason)).toBe(true);
    }
    expect(isTransient('quota')).toBe(false);
  });

  it('does not trust a verdict from the future', () => {
    expect(isNoMatchFresh(verdict('nothing-found', T0 + 1_000), T0, true)).toBe(false);
  });
});

describe('isClearlyRight', () => {
  const song = track('Sokak Lambası', 'Gölge', 214);
  const official = facts('officialMV1', 'Gölge - Sokak Lambası (Official Video)', 'Gölge', 261);
  const score = (candidate: Parameters<typeof rankCandidates>[1][number]): ScoredCandidate => {
    const [scored] = rankCandidates(song, [candidate], NO_CONTEXT);
    if (scored === undefined) throw new Error('nothing scored');
    return scored;
  };

  it('takes an official music video on the artist channel, with nothing against it', () => {
    expect(isClearlyRight(score(linked('officialMV1', ['theaudiodb'], official)))).toBe(true);
  });

  it('does not take a link it knows nothing about', () => {
    expect(isClearlyRight(score(linked('officialMV1', ['theaudiodb'])))).toBe(false);
  });

  it('does not take an upload on a channel that is not the artist', () => {
    const reupload = facts(
      'reupload001',
      'Gölge - Sokak Lambası (Official Video)',
      'Kuzey Plak',
      261,
    );
    expect(isClearlyRight(score(linked('reupload001', ['theaudiodb'], reupload)))).toBe(false);
  });

  it('does not take anything but a music video, nor one with a doubt against it', () => {
    const live = facts('liveVideo01', 'Gölge - Sokak Lambası (Live)', 'Gölge', 240);
    expect(isClearlyRight(score(linked('liveVideo01', ['musicbrainz'], live)))).toBe(false);
    const longFilm = facts('shortFilm01', 'Gölge - Sokak Lambası (Official Video)', 'Gölge', 460);
    expect(isClearlyRight(score(linked('shortFilm01', ['musicbrainz'], longFilm)))).toBe(false);
  });

  it('does not take a rejected candidate, however official', () => {
    const blocked = { ...official, embeddable: false };
    expect(isClearlyRight(score(found(blocked, 0)))).toBe(false);
  });
});

describe('failures and retries', () => {
  it('calls no answer "offline" and the rest "failed", in fixed words', () => {
    expect(failureVerdict({ kind: 'offline' }, 'youtube')).toEqual({
      reason: 'offline',
      detail: null,
      retryAfterMs: null,
    });
    expect(failureVerdict({ kind: 'busy', retryAfterMs: 5_000 }, 'youtube')).toEqual({
      reason: 'failed',
      detail: 'YouTube asked to come back later',
      retryAfterMs: 5_000,
    });
    const unexpected = failureVerdict({ kind: 'unexpected', detail: 'Gölge: 500' }, 'free');
    expect(unexpected.reason).toBe('failed');
    expect(unexpected.detail).not.toContain('Gölge');
  });

  it('tries again a few times, more slowly each time, and as late as asked', () => {
    expect(RETRY_DELAYS_MS.map((_, attempt) => retryDelay(attempt, null))).toEqual([
      ...RETRY_DELAYS_MS,
    ]);
    expect(retryDelay(RETRY_DELAYS_MS.length, null)).toBeNull();
    expect(retryDelay(0, 10 * 60_000)).toBe(10 * 60_000);
  });
});

describe('the queue', () => {
  const entry = (queuedAt: number, lastAttemptAt: number | null): PendingEntry => ({
    track: track('Sokak Lambası', 'Gölge', 214),
    queuedAt,
    attempts: lastAttemptAt === null ? 0 : 1,
    lastAttemptAt,
  });

  it('is due when it has not been tried on this Pacific day', () => {
    const midnight = nextPacificMidnight(T0);
    expect(isDueToday(entry(T0, null), T0 + 60_000)).toBe(false);
    expect(isDueToday(entry(T0, null), midnight)).toBe(true);
    expect(isDueToday(entry(T0 - 86_400_000, midnight), midnight + 60_000)).toBe(false);
  });

  it('keeps a reserve of searches for the tracks being played', () => {
    expect(queueMayProceed(QUEUE_SEARCH_RESERVE + 1)).toBe(true);
    expect(queueMayProceed(QUEUE_SEARCH_RESERVE)).toBe(false);
  });
});

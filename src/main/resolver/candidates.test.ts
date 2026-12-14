import { describe, expect, it } from 'vitest';
import { MAX_MATCH_REASONS, MAX_MATCH_TEXT_LENGTH } from '@shared/match';
import { YOUTUBE_DATA_MAX_AGE_MS, type StoredCandidate, type StoredTrack } from '../store/store';
import {
  isStillValid,
  matchedVideo,
  pickFromStored,
  storedCandidates,
  type PickInput,
} from './candidates';
import { candidatesToKeep, rankCandidates } from './core';
import { channelIdOf, facts } from './core/testing';
import type { OfficialChannel, ScoredCandidate, VideoFacts } from './types';
import { IDS, known as catalogFacts, SOKAK, T0 } from './test-support';

const DAY = 86_400_000;

/** SOKAK's candidates scored and kept as the pipeline would keep them. */
function kept(
  ids: readonly string[],
  channels: readonly OfficialChannel[] = [],
  fetchedAt = T0,
): { stored: StoredCandidate[]; facts: Map<string, VideoFacts> } {
  const candidates = ids.map((videoId, rank) => ({
    videoId,
    sources: ['youtube-search' as const],
    searchRank: rank,
    facts: { ...catalogFacts(videoId), fetchedAt },
  }));
  const ranking = rankCandidates(SOKAK, candidates, { officialChannels: channels });
  return {
    stored: storedCandidates(candidatesToKeep(ranking), candidates),
    facts: new Map(candidates.map((c) => [c.videoId, c.facts])),
  };
}

function track(candidates: StoredCandidate[], more: Partial<StoredTrack> = {}): StoredTrack {
  return {
    track: SOKAK,
    candidates,
    chosenVideoId: candidates[0]?.videoId ?? null,
    pin: null,
    rejections: [],
    resolvedAt: T0,
    validatedAt: T0,
    noMatch: null,
    officialChannels: [],
    queriesRun: 1,
    ...more,
  };
}

function pick(stored: StoredTrack, known: Map<string, VideoFacts>, more: Partial<PickInput> = {}) {
  return pickFromStored({
    stored,
    facts: known,
    unplayable: new Set(),
    now: T0,
    keyAvailable: true,
    keep: null,
    ...more,
  });
}

describe('storedCandidates', () => {
  it('keeps each candidate with its sources, search rank and the age of its facts', () => {
    const { stored } = kept([IDS.official, IDS.label], [], T0 - DAY);
    expect(stored.map((c) => [c.videoId, c.sources, c.searchRank, c.factsFetchedAt])).toEqual([
      [IDS.official, ['youtube-search'], 0, T0 - DAY],
      [IDS.label, ['youtube-search'], 1, T0 - DAY],
    ]);
  });
});

describe('isStillValid', () => {
  const [candidate] = kept([IDS.official]).stored;
  if (candidate === undefined) throw new Error('nothing kept');

  it('lasts as long as its facts may be kept', () => {
    const at = { ...candidate, factsFetchedAt: T0 - YOUTUBE_DATA_MAX_AGE_MS + 1 };
    expect(isStillValid(at, T0, true)).toBe(true);
    expect(isStillValid({ ...at, factsFetchedAt: T0 - YOUTUBE_DATA_MAX_AGE_MS }, T0, true)).toBe(
      false,
    );
  });

  it('takes an unchecked link only while there is no key to check it with', () => {
    const unchecked = { ...candidate, factsFetchedAt: null };
    expect(isStillValid(unchecked, T0, false)).toBe(true);
    expect(isStillValid(unchecked, T0, true)).toBe(false);
  });
});

describe('pickFromStored', () => {
  const { stored, facts: known } = kept([IDS.official, IDS.label, IDS.live]);

  it('picks the best, counting the playable ones', () => {
    expect(pick(track(stored), known)).toMatchObject({
      status: 'chosen',
      index: 0,
      count: 3,
      pinned: false,
      video: { videoId: IDS.official, title: catalogFacts(IDS.official).title },
    });
  });

  it('leaves out rejections and videos the player failed on', () => {
    const rejected = track(stored, { rejections: [{ videoId: IDS.official, at: T0 }] });
    expect(pick(rejected, known, { unplayable: new Set([IDS.label]) })).toMatchObject({
      status: 'chosen',
      index: 0,
      count: 1,
      video: { videoId: IDS.live },
    });
  });

  it('says none are left when every one is excluded, and nothing found when there are none', () => {
    const all = track(stored, {
      rejections: [IDS.official, IDS.label, IDS.live].map((videoId) => ({ videoId, at: T0 })),
    });
    expect(pick(all, known)).toEqual({ status: 'none', reason: 'none-left' });
    expect(pick(track([]), known)).toEqual({ status: 'none', reason: 'nothing-found' });
  });

  it('shows a pin first, even one nothing is known about', () => {
    const pinned = track(stored, { pin: { videoId: IDS.pasted, at: T0 } });
    const result = pick(pinned, known);
    expect(result).toMatchObject({ status: 'chosen', pinned: true, index: 0, count: 4 });
    if (result.status !== 'chosen') throw new Error('nothing chosen');
    expect(result.video).toMatchObject({ videoId: IDS.pasted, title: null, sources: ['pasted'] });
  });

  it('scores a pin with the official channels stored for the track', () => {
    const channels: OfficialChannel[] = [{ channelId: channelIdOf('Gölge'), source: 'wikidata' }];
    const codes = (officialChannels: OfficialChannel[]): string[] => {
      const result = pick(
        track([], { pin: { videoId: IDS.official, at: T0 }, officialChannels }),
        known,
      );
      if (result.status !== 'chosen') throw new Error('nothing chosen');
      return result.video.reasons.map((reason) => reason.code);
    };
    expect(codes(channels)).toContain('official-channel');
    expect(codes([])).not.toContain('official-channel');
  });

  it('shows a pin alone, with a count the UI accepts', () => {
    const result = pick(track([], { pin: { videoId: IDS.pasted, at: T0 } }), new Map());
    expect(result).toMatchObject({ status: 'chosen', pinned: true, index: 0, count: 1 });
  });

  it('marks a pinned candidate as pasted and found', () => {
    const result = pick(track(stored, { pin: { videoId: IDS.label, at: T0 } }), known);
    if (result.status !== 'chosen') throw new Error('nothing chosen');
    expect(result.video.sources).toEqual(['pasted', 'youtube-search']);
  });

  it('keeps showing the video asked for while it is still playable', () => {
    expect(pick(track(stored), known, { keep: IDS.live })).toMatchObject({
      video: { videoId: IDS.live },
      index: 2,
      count: 3,
    });
    const gone = track(stored, { rejections: [{ videoId: IDS.live, at: T0 }] });
    expect(pick(gone, known, { keep: IDS.live })).toMatchObject({
      video: { videoId: IDS.official },
    });
  });

  it('ignores candidates that are no longer valid', () => {
    expect(pick(track(stored), known, { now: T0 + YOUTUBE_DATA_MAX_AGE_MS })).toEqual({
      status: 'none',
      reason: 'nothing-found',
    });
  });
});

describe('matchedVideo', () => {
  it('cuts text and reasons to what the UI accepts', () => {
    const long = 'x'.repeat(MAX_MATCH_TEXT_LENGTH + 50);
    const scored: ScoredCandidate = {
      videoId: IDS.official,
      kind: 'music-video',
      score: 90,
      confidence: 1.5,
      rejected: null,
      reasons: [
        ...Array.from({ length: MAX_MATCH_REASONS + 5 }, () => ({
          code: 'title-full',
          points: 1,
          detail: long,
        })),
        { code: 'Not A Code', points: 1, detail: null },
      ],
    };
    const video = matchedVideo(scored, facts(IDS.official, long, long, -3), [
      'youtube-search',
      'youtube-search',
    ]);
    expect(video.title).toHaveLength(MAX_MATCH_TEXT_LENGTH);
    expect(video.channelTitle).toHaveLength(MAX_MATCH_TEXT_LENGTH);
    expect(video.durationSeconds).toBeNull();
    expect(video.confidence).toBe(1);
    expect(video.reasons).toHaveLength(MAX_MATCH_REASONS);
    expect(video.reasons[0]?.detail).toHaveLength(MAX_MATCH_TEXT_LENGTH);
    expect(video.sources).toEqual(['youtube-search']);
  });
});

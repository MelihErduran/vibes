import { describe, expect, it } from 'vitest';
import type { VideoKind } from '@shared/match';
import type { Candidate, ScoredCandidate } from '../types';
import {
  candidatesToKeep,
  chooseVideo,
  isAcceptable,
  KEPT_CANDIDATES,
  mergeCandidates,
  rankCandidates,
} from './rank';
import { facts, FETCHED_AT, found, linked, NO_CONTEXT, track } from './testing';

const SOKAK = track('Sokak Lambası', 'Gölge', 214);

/** A scored candidate made by hand, for the selection step. */
function scoredAs(
  videoId: string,
  score: number,
  rejected: ScoredCandidate['rejected'] = null,
  kind: VideoKind = 'music-video',
): ScoredCandidate {
  return { videoId, kind, score, confidence: 0.5, rejected, reasons: [] };
}

function ids(ranking: readonly ScoredCandidate[]): string[] {
  return ranking.map((candidate) => candidate.videoId);
}

describe('rankCandidates: ties', () => {
  // The same video facts under different ids score the same, so only the tie-breaks order them.
  const same = (videoId: string, more = {}) =>
    facts(videoId, 'Gölge - Sokak Lambası (Official Video)', 'Gölge', 261, more);

  it("breaks a tie in score by kind, in the brief's order, before search rank", () => {
    // A visualizer is worth 10 less than a music video; YouTube's first place (3), the Music
    // category (2) and a partner's claim (5) make that up exactly.
    const candidates = [
      found(
        facts('vis', 'Gölge - Sokak Lambası (Official Visualizer)', 'Gölge', 214, {
          licensedContent: true,
        }),
        0,
      ),
      found(
        facts('mv', 'Gölge - Sokak Lambası (Official Video)', 'Gölge', 214, { categoryId: null }),
        5,
      ),
    ];
    const ranking = rankCandidates(SOKAK, candidates, NO_CONTEXT);
    expect(ranking[0]?.score).toBe(ranking[1]?.score);
    expect(ids(ranking)).toEqual(['mv', 'vis']);
  });

  it('then by source: MusicBrainz before TheAudioDB', () => {
    const candidates: Candidate[] = [
      { videoId: 'a', sources: ['theaudiodb'], searchRank: null, facts: same('a') },
      { videoId: 'b', sources: ['musicbrainz'], searchRank: null, facts: same('b') },
    ];
    const ranking = rankCandidates(SOKAK, candidates, NO_CONTEXT);
    expect(ranking[0]?.score).toBe(ranking[1]?.score);
    expect(ids(ranking)).toEqual(['b', 'a']);
  });

  it('then by search rank, then by views, then by id', () => {
    const candidates: Candidate[] = [
      {
        videoId: 'd',
        sources: ['youtube-search'],
        searchRank: 4,
        facts: same('d', { viewCount: 10 }),
      },
      {
        videoId: 'c',
        sources: ['youtube-search'],
        searchRank: 3,
        facts: same('c', { viewCount: 10 }),
      },
      {
        videoId: 'b',
        sources: ['youtube-search'],
        searchRank: 3,
        facts: same('b', { viewCount: 99 }),
      },
      {
        videoId: 'a',
        sources: ['youtube-search'],
        searchRank: 3,
        facts: same('a', { viewCount: 10 }),
      },
      {
        videoId: 'e',
        sources: ['youtube-search'],
        searchRank: 3,
        facts: same('e', { viewCount: null }),
      },
    ];
    expect(ids(rankCandidates(SOKAK, candidates, NO_CONTEXT))).toEqual(['b', 'a', 'c', 'e', 'd']);
  });

  it('puts every rejected candidate after every other one, whatever it scores', () => {
    const candidates = [
      found(
        facts('blocked', 'Gölge - Sokak Lambası (Official Video)', 'Gölge', 261, {
          embeddable: false,
        }),
        0,
      ),
      found(facts('weak', 'Gölge - Sokak Lambası', 'Somebody', 214), 9),
    ];
    expect(ids(rankCandidates(SOKAK, candidates, NO_CONTEXT))).toEqual(['weak', 'blocked']);
  });
});

describe('mergeCandidates', () => {
  it('merges the same video found twice: sources, best rank, newest facts', () => {
    const older = facts('v', 'Old title', 'Gölge', 214, { fetchedAt: FETCHED_AT - 1000 });
    const newer = facts('v', 'New title', 'Gölge', 214, { fetchedAt: FETCHED_AT });
    const merged = mergeCandidates([
      { videoId: 'v', sources: ['youtube-search'], searchRank: 4, facts: newer },
      linked('v', ['theaudiodb']),
      { videoId: 'v', sources: ['musicbrainz', 'youtube-search'], searchRank: 1, facts: older },
      linked('w', ['pasted']),
    ]);
    expect(merged).toEqual([
      {
        videoId: 'v',
        sources: ['musicbrainz', 'theaudiodb', 'youtube-search'],
        searchRank: 1,
        facts: newer,
      },
      linked('w', ['pasted']),
    ]);
  });

  it('chooses between facts fetched at the same moment the same way in any order', () => {
    const a = facts('v', 'Title A', 'Gölge', 214);
    const b = facts('v', 'Title B', 'Gölge', 214);
    const one = mergeCandidates([found(a, 0), found(b, 0)]);
    const other = mergeCandidates([found(b, 0), found(a, 0)]);
    expect(one).toEqual(other);
  });
});

describe('chooseVideo', () => {
  const ranking = [
    scoredAs('first', 110),
    scoredAs('second', 90),
    scoredAs('third', 61),
    scoredAs('below', 40),
    scoredAs('cover', 80, 'cover'),
    scoredAs('blocked', 120, 'not-embeddable'),
  ];

  it('chooses the best acceptable video, and counts the acceptable ones', () => {
    expect(chooseVideo(ranking, { excluded: [], pinned: null })).toEqual({
      status: 'chosen',
      candidate: ranking[0],
      index: 0,
      count: 3,
      pinned: false,
    });
  });

  it('steps past what the user turned down and what could not play', () => {
    const choice = chooseVideo(ranking, { excluded: ['first'], pinned: null });
    expect(choice).toMatchObject({ status: 'chosen', index: 0, count: 2 });
    expect(choice.status === 'chosen' && choice.candidate.videoId).toBe('second');
    expect(
      chooseVideo(ranking, { excluded: new Set(['first', 'second']), pinned: null }),
    ).toMatchObject({ status: 'chosen', candidate: { videoId: 'third' }, count: 1 });
  });

  it('runs out: none left after exclusions, nothing found without', () => {
    expect(chooseVideo(ranking, { excluded: ['first', 'second', 'third'], pinned: null })).toEqual({
      status: 'none',
      reason: 'none-left',
    });
    expect(chooseVideo([scoredAs('below', 40)], { excluded: [], pinned: null })).toEqual({
      status: 'none',
      reason: 'nothing-found',
    });
    expect(chooseVideo([], { excluded: [], pinned: null })).toEqual({
      status: 'none',
      reason: 'nothing-found',
    });
  });

  it('shows a pinned video whatever it scores, in its place among the playable ones', () => {
    expect(chooseVideo(ranking, { excluded: [], pinned: 'below' })).toEqual({
      status: 'chosen',
      candidate: ranking[3],
      index: 3,
      count: 4,
      pinned: true,
    });
    expect(chooseVideo(ranking, { excluded: [], pinned: 'cover' })).toMatchObject({
      candidate: { videoId: 'cover' },
      index: 3,
      count: 4,
      pinned: true,
    });
  });

  it('ignores a pin that cannot play, is excluded, or is not in the ranking', () => {
    for (const options of [
      { excluded: [], pinned: 'blocked' },
      { excluded: ['below'], pinned: 'below' },
      { excluded: [], pinned: 'elsewhere' },
    ]) {
      expect(chooseVideo(ranking, options)).toMatchObject({
        candidate: { videoId: 'first' },
        pinned: false,
      });
    }
  });

  it('says "none left" when only an excluded pin could have been shown', () => {
    expect(chooseVideo([scoredAs('below', 40)], { excluded: ['below'], pinned: 'below' })).toEqual({
      status: 'none',
      reason: 'none-left',
    });
  });
});

describe('candidatesToKeep', () => {
  it('keeps the acceptable candidates, best first, up to the limit', () => {
    const many = Array.from({ length: 8 }, (_, i) => scoredAs(`v${i}`, 100 - i));
    const kept = candidatesToKeep([...many, scoredAs('below', 10), scoredAs('cover', 99, 'cover')]);
    expect(ids(kept)).toEqual(['v0', 'v1', 'v2', 'v3', 'v4']);
    expect(kept).toHaveLength(KEPT_CANDIDATES);
  });
});

describe('live and studio clips, for a song with no official video', () => {
  const ranked = (...videos: Parameters<typeof facts>[]) =>
    rankCandidates(
      SOKAK,
      videos.map((args, rank) => found(facts(...args), rank + 3)),
      NO_CONTEXT,
    );
  const shown = (...videos: Parameters<typeof facts>[]) =>
    ids(ranked(...videos).filter(isAcceptable));

  it("shows the artist's own, even if its title does not name the artist", () => {
    expect(shown(['own', 'Sokak Lambası (Canlı)', 'Gölge', 251])).toEqual(['own']);
    expect(shown(['own', 'Sokak Lambası (Akustik Performans)', 'Gölge', 251])).toEqual(['own']);
  });

  it('shows one from a channel known for filming artists', () => {
    expect(
      shown(
        ['kexp', 'Gölge - Sokak Lambası (Live on KEXP)', 'KEXP', 251],
        ['colors', 'Gölge - Sokak Lambası | A COLORS SHOW', 'COLORS', 205],
      ).sort(),
    ).toEqual(['colors', 'kexp']);
  });

  it("never shows a fan's recording, another song, or behind the scenes this way", () => {
    expect(
      shown(
        ['fan', 'Gölge - Sokak Lambası (Canlı, Harbiye)', 'Somebody', 251],
        ['other', 'Gece Yarısı (Canlı)', 'Gölge', 251],
        ['bts', 'Sokak Lambası (Kamera Arkası)', 'Gölge', 251],
      ),
    ).toEqual([]);
  });

  it('never puts one before the official video', () => {
    expect(
      ids(
        ranked(
          ['live', 'Gölge - Sokak Lambası (Canlı)', 'Gölge', 214],
          ['mv', 'Sokak Lambası (Official Video)', 'Gölge', 261],
        ),
      ),
    ).toEqual(['mv', 'live']);
  });
});

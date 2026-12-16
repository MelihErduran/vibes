/**
 * Ranks a track's candidates and chooses the one to show (docs/BRIEF.md, "Resolver", item 5:
 * "Keep the top ~5 candidates so 'wrong video' steps to the next one, and let me paste a
 * YouTube link to pin a match").
 *
 * The ranking is a total order, so it never depends on the order the candidates came in: score,
 * then the brief's preference between kinds, then the strongest source, then YouTube's search
 * rank, then the view count, then the video id. Views come in only here, as a tie-break between
 * candidates that are otherwise equal: YouTube's Developer Policies (III.E.4.h) frown on scores
 * that factor in views, while sorting by them is explicitly allowed.
 *
 * Nothing below its line (`isAcceptable`) is ever chosen, and nothing rejected, except that a pinned video
 * is shown whatever it scores as long as it can play. A track with nothing acceptable ends with
 * no pick, and the app shows its own fallback visuals.
 */
import type { CandidateSource, NoMatchReason, VideoKind } from '@shared/match';
import type { Candidate, ScoreContext, ScoredCandidate, TrackQuery, VideoFacts } from '../types';
import { ACCEPT_SCORE, CLIP_ACCEPT_SCORE, PLAYBACK_REJECTS } from './reasons';
import { scoreParsed } from './score';
import { parseTrack } from './track';

/** How many acceptable candidates the caller keeps per track for "wrong video" to step through. */
export const KEPT_CANDIDATES = 5;

/** The brief's visual priority, used to break ties in score. */
export const KIND_ORDER: readonly VideoKind[] = [
  'music-video',
  'visualizer',
  'lyric-video',
  'live',
  'session',
  'other',
  'behind-the-scenes',
  'art-track',
];

/** Strongest first: the user's choice, then the curated sources, then a search. */
export const SOURCE_ORDER: readonly CandidateSource[] = [
  'pasted',
  'musicbrainz',
  'theaudiodb',
  'youtube-search',
];

/** Channels that could have filmed a live or studio clip: the artist's, or one known for it. */
const CLIP_CHANNEL_CODES: ReadonlySet<string> = new Set([
  'official-channel',
  'vevo-channel',
  'artist-channel',
  'session-channel',
]);

/**
 * Not rejected, and scored at least ACCEPT_SCORE; or CLIP_ACCEPT_SCORE for a live or studio clip
 * on a channel that could have filmed it, which is what a song with no official video shows.
 */
export function isAcceptable(candidate: ScoredCandidate): boolean {
  if (candidate.rejected !== null) return false;
  if (candidate.score >= ACCEPT_SCORE) return true;
  return (
    candidate.score >= CLIP_ACCEPT_SCORE &&
    (candidate.kind === 'live' || candidate.kind === 'session') &&
    candidate.reasons.some((reason) => CLIP_CHANNEL_CODES.has(reason.code))
  );
}

/** Whether YouTube says the video can play here at all. */
export function canPlay(candidate: ScoredCandidate): boolean {
  return candidate.rejected === null || !PLAYBACK_REJECTS.has(candidate.rejected);
}

/**
 * Every candidate, scored and in order, best first; rejected ones last. The same video given
 * twice is merged first (`mergeCandidates`).
 */
export function rankCandidates(
  track: TrackQuery,
  candidates: readonly Candidate[],
  context: ScoreContext,
): ScoredCandidate[] {
  const parsed = parseTrack(track);
  return mergeCandidates(candidates)
    .map((candidate) => ({ candidate, scored: scoreParsed(parsed, candidate, context) }))
    .sort(compareEntries)
    .map(({ scored }) => scored);
}

interface Entry {
  candidate: Candidate;
  scored: ScoredCandidate;
}

function compareEntries(a: Entry, b: Entry): number {
  return (
    Number(a.scored.rejected !== null) - Number(b.scored.rejected !== null) ||
    b.scored.score - a.scored.score ||
    KIND_ORDER.indexOf(a.scored.kind) - KIND_ORDER.indexOf(b.scored.kind) ||
    sourceStrength(a.candidate) - sourceStrength(b.candidate) ||
    nullsLast(a.candidate.searchRank, b.candidate.searchRank) ||
    nullsLast(negated(a.candidate.facts?.viewCount), negated(b.candidate.facts?.viewCount)) ||
    compareStrings(a.scored.videoId, b.scored.videoId)
  );
}

/** The index in SOURCE_ORDER of the candidate's strongest source: lower is stronger. */
function sourceStrength(candidate: Candidate): number {
  const index = SOURCE_ORDER.findIndex((source) => candidate.sources.includes(source));
  return index < 0 ? SOURCE_ORDER.length : index;
}

/** Ascending, with nulls after every number. */
function nullsLast(a: number | null, b: number | null): number {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return a - b;
}

function negated(value: number | null | undefined): number | null {
  return value === null || value === undefined ? null : -value;
}

/** By UTF-16 code units, not by locale: the same everywhere. */
function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * One candidate per video id. Sources are combined (in SOURCE_ORDER), the best search rank is
 * kept, and of several facts the most recently fetched (then the first in a fixed order, so
 * input order never matters).
 */
export function mergeCandidates(candidates: readonly Candidate[]): Candidate[] {
  const byId = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const seen = byId.get(candidate.videoId);
    if (seen === undefined) {
      byId.set(candidate.videoId, {
        ...candidate,
        sources: SOURCE_ORDER.filter((source) => candidate.sources.includes(source)),
      });
      continue;
    }
    byId.set(candidate.videoId, {
      videoId: candidate.videoId,
      sources: SOURCE_ORDER.filter(
        (source) => seen.sources.includes(source) || candidate.sources.includes(source),
      ),
      searchRank: minRank(seen.searchRank, candidate.searchRank),
      facts: newerFacts(seen.facts, candidate.facts),
    });
  }
  return [...byId.values()];
}

function minRank(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

function newerFacts(a: VideoFacts | null, b: VideoFacts | null): VideoFacts | null {
  if (a === null) return b;
  if (b === null) return a;
  if (a.fetchedAt !== b.fetchedAt) return a.fetchedAt > b.fetchedAt ? a : b;
  return compareStrings(JSON.stringify(a), JSON.stringify(b)) <= 0 ? a : b;
}

/** The acceptable candidates worth storing for a track, best first: at most KEPT_CANDIDATES. */
export function candidatesToKeep(ranking: readonly ScoredCandidate[]): ScoredCandidate[] {
  return ranking.filter(isAcceptable).slice(0, KEPT_CANDIDATES);
}

export interface ChoiceOptions {
  /**
   * Videos not to show: the user said "wrong video", or the player could not play them
   * (errors 101 and 150, D-019).
   */
  readonly excluded: Iterable<string>;
  /** The video the user pinned for this track, if any. */
  readonly pinned: string | null;
}

export type Choice =
  | {
      readonly status: 'chosen';
      readonly candidate: ScoredCandidate;
      /** Position of the chosen video among the playable candidates, from 0. */
      readonly index: number;
      /** How many playable candidates there are: acceptable (or pinned) and not excluded. */
      readonly count: number;
      readonly pinned: boolean;
    }
  | {
      readonly status: 'none';
      /** `nothing-found`: nothing was ever acceptable. `none-left`: everything acceptable is excluded. */
      readonly reason: Extract<NoMatchReason, 'nothing-found' | 'none-left'>;
    };

/**
 * The video to show, from a ranking as `rankCandidates` returns it. The pinned video wins if it
 * is in the ranking, can play and is not excluded, whatever it scores. Otherwise the best
 * acceptable candidate that is not excluded.
 */
export function chooseVideo(ranking: readonly ScoredCandidate[], options: ChoiceOptions): Choice {
  const excluded = new Set(options.excluded);
  const pinned = ranking.find((c) => c.videoId === options.pinned && canPlay(c)) ?? null;
  const showable = (c: ScoredCandidate) => c === pinned || isAcceptable(c);
  const playable = ranking.filter((c) => showable(c) && !excluded.has(c.videoId));

  const chosen = pinned !== null && !excluded.has(pinned.videoId) ? pinned : playable[0];
  if (chosen === undefined) {
    return { status: 'none', reason: ranking.some(showable) ? 'none-left' : 'nothing-found' };
  }
  return {
    status: 'chosen',
    candidate: chosen,
    index: playable.indexOf(chosen),
    count: playable.length,
    pinned: chosen === pinned,
  };
}

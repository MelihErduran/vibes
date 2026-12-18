/**
 * Candidates as the service moves them between the scorer (core/), the store and the UI: what
 * is kept of a ranking, how stored candidates are scored again, and which video a stored track
 * shows, pin and "wrong video" included. Pure: the store's records, the facts and the time come
 * in as arguments.
 *
 * The pick itself is the core's (`chooseVideo`): the pinned video if it can play, otherwise the
 * best acceptable candidate the user has not turned down and the player has not failed on.
 */
import {
  MAX_MATCH_REASONS,
  MAX_MATCH_TEXT_LENGTH,
  type CandidateSource,
  type MatchedVideo,
} from '@shared/match';
import { YOUTUBE_DATA_MAX_AGE_MS, type StoredCandidate, type StoredTrack } from '../store/store';
import { chooseVideo, isAcceptable, mergeCandidates, scoreCandidate } from './core';
import type { Candidate, ScoredCandidate, VideoFacts } from './types';

/**
 * Whether a stored candidate may still be used at `now`. One scored with YouTube's facts lasts
 * as long as those facts may be kept (30 days; the backstop deletes it soon after). One scored
 * without facts (a free source's link, no key at the time) is only a guess: it stands while
 * there is still no key, and once there is one the track is resolved again, so the link is
 * checked with `videos.list`.
 */
export function isStillValid(
  candidate: StoredCandidate,
  now: number,
  keyAvailable: boolean,
): boolean {
  if (candidate.factsFetchedAt === null) return !keyAvailable;
  return candidate.factsFetchedAt > now - YOUTUBE_DATA_MAX_AGE_MS;
}

/**
 * The kept part of a ranking as the store keeps it: each candidate with its sources, its search
 * rank and the age of the facts it was scored with, taken from `pool` (the candidates as they
 * were ranked, facts attached).
 */
export function storedCandidates(
  kept: readonly ScoredCandidate[],
  pool: readonly Candidate[],
): StoredCandidate[] {
  const merged = new Map(mergeCandidates(pool).map((candidate) => [candidate.videoId, candidate]));
  return kept.map((scored) => {
    const candidate = merged.get(scored.videoId);
    return {
      videoId: scored.videoId,
      kind: scored.kind,
      score: scored.score,
      confidence: scored.confidence,
      rejected: scored.rejected,
      reasons: scored.reasons,
      sources: candidate?.sources ?? [],
      searchRank: candidate?.searchRank ?? null,
      factsFetchedAt: candidate?.facts?.fetchedAt ?? null,
    };
  });
}

/** Stored candidates as candidates again, with the facts known for them, to be scored anew. */
export function candidatesFromStored(
  stored: readonly StoredCandidate[],
  facts: ReadonlyMap<string, VideoFacts>,
): Candidate[] {
  return stored.map((candidate) => ({
    videoId: candidate.videoId,
    sources: [...candidate.sources],
    searchRank: candidate.searchRank,
    facts: facts.get(candidate.videoId) ?? null,
  }));
}

/** Reason codes as the UI accepts them (`parseMatchSnapshot` in src/shared/match.ts). */
const REASON_CODE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const MAX_REASON_CODE_LENGTH = 64;

/** Text cut to what the UI accepts, so a long title is shortened rather than the snapshot dropped. */
export function cut(text: string | null): string | null {
  return text === null || text.length <= MAX_MATCH_TEXT_LENGTH
    ? text
    : `${text.slice(0, MAX_MATCH_TEXT_LENGTH - 1)}…`;
}

/**
 * A scored candidate as the UI sees it, kept within what the UI's check accepts (src/shared/
 * match.ts): text cut to MAX_MATCH_TEXT_LENGTH, at most MAX_MATCH_REASONS reasons, each source
 * once, numbers in range. A snapshot that fails that check is dropped whole by the preload.
 */
export function matchedVideo(
  scored: ScoredCandidate,
  facts: VideoFacts | null,
  sources: readonly CandidateSource[],
): MatchedVideo {
  const duration = facts?.durationSeconds ?? null;
  return {
    videoId: scored.videoId,
    title: cut(facts?.title ?? null),
    channelTitle: cut(facts?.channelTitle ?? null),
    durationSeconds:
      duration !== null && Number.isFinite(duration) && duration >= 0 ? duration : null,
    kind: scored.kind,
    score: Number.isFinite(scored.score) ? scored.score : 0,
    confidence: Number.isFinite(scored.confidence)
      ? Math.min(1, Math.max(0, scored.confidence))
      : 0,
    reasons: scored.reasons
      .filter(
        (reason) =>
          reason.code.length <= MAX_REASON_CODE_LENGTH &&
          REASON_CODE.test(reason.code) &&
          Number.isFinite(reason.points),
      )
      .slice(0, MAX_MATCH_REASONS)
      .map((reason) => ({ code: reason.code, points: reason.points, detail: cut(reason.detail) })),
    sources: [...new Set(sources)],
  };
}

export type StoredPick =
  | {
      status: 'chosen';
      video: MatchedVideo;
      index: number;
      count: number;
      pinned: boolean;
    }
  | {
      status: 'none';
      /** `nothing-found`: no usable candidate at all. `none-left`: every one is excluded. */
      reason: 'nothing-found' | 'none-left';
    };

export interface PickInput {
  stored: StoredTrack;
  /** Facts for the stored candidates and the pin, as far as they are known. */
  facts: ReadonlyMap<string, VideoFacts>;
  /** Videos the embedded player could not play. */
  unplayable: ReadonlySet<string>;
  now: number;
  /** A YouTube key is there to check links with (see `isStillValid`). */
  keyAvailable: boolean;
  /**
   * A video to go on showing if it is still among the playable ones, rather than switching to
   * a new best: after the user has had a say in this track, a late answer does not change what
   * they are looking at.
   */
  keep: string | null;
}

/** A stored track's videos as they stand at one moment, before one of them is chosen. */
export interface StoredRanking {
  /** The pinned video first, scored now; then the candidates still valid, best first. */
  ranking: ScoredCandidate[];
  sourcesOf: ReadonlyMap<string, readonly CandidateSource[]>;
  /** Not to be shown: turned down by the user, or failed in the player. */
  excluded: ReadonlySet<string>;
  pinId: string | null;
}

/** The videos a stored track could show, in order, and the ones it may not. */
export function rankStored(input: Omit<PickInput, 'keep'>): StoredRanking {
  const { stored, facts, now, keyAvailable } = input;
  const valid = stored.candidates.filter((c) => isStillValid(c, now, keyAvailable));
  const sourcesOf = new Map<string, readonly CandidateSource[]>(
    valid.map((c) => [c.videoId, c.sources]),
  );

  const pinId = stored.pin?.videoId ?? null;
  let ranking: ScoredCandidate[] = valid;
  if (pinId !== null) {
    const found = valid.find((c) => c.videoId === pinId);
    // 'pasted' leads, as in the core's order of sources (rank.ts, SOURCE_ORDER).
    const sources = [...new Set<CandidateSource>(['pasted', ...(found?.sources ?? [])])];
    const pinned = scoreCandidate(
      stored.track,
      {
        videoId: pinId,
        sources,
        searchRank: found?.searchRank ?? null,
        facts: facts.get(pinId) ?? null,
      },
      { officialChannels: stored.officialChannels },
    );
    ranking = [pinned, ...valid.filter((c) => c.videoId !== pinId)];
    sourcesOf.set(pinId, sources);
  }

  const excluded = new Set([
    ...stored.rejections.map((rejection) => rejection.videoId),
    ...input.unplayable,
  ]);
  return { ranking, sourcesOf, excluded, pinId };
}

/** The video a stored track shows, or why it shows none. */
export function pickFromStored(input: PickInput): StoredPick {
  return pickFromRanking(rankStored(input), input.facts, input.keep);
}

/** The same, from a ranking already made (the library lists the ranking too). */
export function pickFromRanking(
  { ranking, sourcesOf, excluded, pinId }: StoredRanking,
  facts: ReadonlyMap<string, VideoFacts>,
  keep: string | null,
): StoredPick {
  const choice = chooseVideo(ranking, { excluded, pinned: pinId });
  if (choice.status === 'none') return { status: 'none', reason: choice.reason };

  let { candidate, index } = choice;
  if (!choice.pinned && keep !== null && keep !== candidate.videoId) {
    // The same list `chooseVideo` counts: with no pin showing, the acceptable ones not excluded.
    const playable = ranking.filter((c) => isAcceptable(c) && !excluded.has(c.videoId));
    const kept = playable.findIndex((c) => c.videoId === keep);
    const keptCandidate = playable[kept];
    if (keptCandidate !== undefined) {
      candidate = keptCandidate;
      index = kept;
    }
  }
  return {
    status: 'chosen',
    video: matchedVideo(
      candidate,
      facts.get(candidate.videoId) ?? null,
      sourcesOf.get(candidate.videoId) ?? [],
    ),
    index,
    // `chooseVideo` counts the shown video among the playable ones, so this is `choice.count`;
    // the UI drops a snapshot whose index is not below its count, so that is made certain.
    count: Math.max(choice.count, index + 1),
    pinned: choice.pinned,
  };
}

/** Every video id a stored track mentions: its candidates and its pin. */
export function videoIdsOf(stored: StoredTrack): string[] {
  const ids = stored.candidates.map((candidate) => candidate.videoId);
  if (stored.pin !== null && !ids.includes(stored.pin.videoId)) ids.push(stored.pin.videoId);
  return ids;
}

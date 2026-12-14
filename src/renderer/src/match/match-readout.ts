/**
 * The debug panel's account of the match: which video, why it was picked, and how much of
 * today's YouTube quota is left. A developer readout, dense on purpose.
 *
 * The score and the kind are the resolver's private reasoning (docs/DECISIONS.md, D-031): they
 * appear here and nowhere else in the window. Pure (match-readout.test.ts).
 */
import type { MatchReason, MatchSnapshot } from '@shared/match';
import { formatHourMinute } from '../now-playing/time-format';

export interface MatchReadout {
  /** The state, and for a matched video: kind, score, confidence, rank, pinned, cached, sources. */
  match: string;
  /** The scorer's reasons, `code points (detail)`, in its order. */
  reasons: string;
  /** Today's YouTube Data API use and when it resets. */
  quota: string;
  /** Tracks waiting for tomorrow's quota. */
  queued: string;
  /** The matched video's id, and its title and channel when they are known. */
  video: string;
}

/** A score as the scorer gives it: whole points as they are, anything else to one decimal. */
function formatScore(score: number): string {
  return Number.isInteger(score) ? String(score) : score.toFixed(1);
}

/** Points with their sign: `+40`, `-20`, `0`. */
function formatPoints(points: number): string {
  const text = formatScore(points);
  return points > 0 ? `+${text}` : text;
}

function formatReason({ code, points, detail }: MatchReason): string {
  return `${code} ${formatPoints(points)}${detail === null ? '' : ` (${detail})`}`;
}

export function readMatch({ match, quota, queued }: MatchSnapshot): MatchReadout {
  const quotaText =
    quota === null
      ? 'not read yet'
      : `searches ${quota.searchesUsed}/${quota.searchLimit} · units ${quota.unitsUsed}/` +
        `${quota.unitLimit} · resets ${formatHourMinute(quota.resetsAt)}`;
  const common = { quota: quotaText, queued: String(queued) };

  switch (match.status) {
    case 'none':
      return { ...common, match: 'no song', reasons: 'n/a', video: 'none' };
    case 'resolving':
      return { ...common, match: `looking (${match.stage})`, reasons: 'n/a', video: 'none' };
    case 'no-match':
      return {
        ...common,
        match: `none: ${match.reason}${match.detail === null ? '' : ` (${match.detail})`}`,
        reasons: 'n/a',
        video: 'none',
      };
    case 'matched': {
      const { video, index, count, pinned, cached } = match;
      const facts = [
        video.kind,
        `score ${formatScore(video.score)}`,
        `confidence ${video.confidence.toFixed(2)}`,
        `${index + 1} of ${count}`,
        ...(pinned ? ['pinned'] : []),
        ...(cached ? ['cached'] : []),
        video.sources.length > 0 ? `from ${video.sources.join('+')}` : 'no sources',
      ];
      const known = [
        video.videoId,
        ...(video.title === null ? [] : [`“${video.title}”`]),
        ...(video.channelTitle === null ? [] : [video.channelTitle]),
      ];
      return {
        ...common,
        match: facts.join(' · '),
        reasons: video.reasons.length > 0 ? video.reasons.map(formatReason).join(', ') : 'none',
        video: known.join(' · '),
      };
    }
  }
}

/**
 * Properties the whole core keeps, checked over every realistic scenario: the same input gives
 * the same output, candidate order never matters, every score is the sum of its reasons, and
 * every rejection has one.
 */
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { Candidate, RejectCode, ScoredCandidate } from '../types';
import { isAcceptable, rankCandidates } from './rank';
import {
  ACCEPT_SCORE,
  CLIP_ACCEPT_SCORE,
  REASON_CODES,
  REASONS,
  REJECT_ORDER,
  UNVERIFIED_CONFIDENCE_CAP,
  type ReasonCode,
} from './reasons';
import { SCENARIOS } from './scenarios.test';

/** A seeded shuffle (a linear congruential generator), so the test itself is deterministic. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const result = [...items];
  let state = seed;
  for (let i = result.length - 1; i > 0; i--) {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31;
    const j = state % (i + 1);
    const a = result[i];
    const b = result[j];
    if (a === undefined || b === undefined) continue;
    result[i] = b;
    result[j] = a;
  }
  return result;
}

const everyScored: [string, ScoredCandidate, Candidate | undefined][] = SCENARIOS.flatMap(
  (scenario) =>
    rankCandidates(scenario.track, scenario.candidates, scenario.context).map(
      (scored) =>
        [
          `${scenario.name}: ${scored.videoId}`,
          scored,
          scenario.candidates.find((candidate) => candidate.videoId === scored.videoId),
        ] as [string, ScoredCandidate, Candidate | undefined],
    ),
);

const KNOWN_CODES = new Set<string>(REASON_CODES);
/** Reasons whose points vary; the table gives their maximum. */
const VARIABLE: ReadonlySet<string> = new Set<ReasonCode>(['search-rank']);

describe('properties', () => {
  it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))(
    'ranks %s the same every time, and in any input order',
    (_, scenario) => {
      const reference = rankCandidates(scenario.track, scenario.candidates, scenario.context);
      expect(rankCandidates(scenario.track, scenario.candidates, scenario.context)).toEqual(
        reference,
      );
      for (let seed = 1; seed <= 25; seed++) {
        const order = shuffled(scenario.candidates, seed);
        expect(rankCandidates(scenario.track, order, scenario.context)).toEqual(reference);
      }
      const reversed = [...scenario.candidates].reverse();
      expect(rankCandidates(scenario.track, reversed, scenario.context)).toEqual(reference);
      // The same candidates given twice change nothing either.
      const doubled = [...scenario.candidates, ...shuffled(scenario.candidates, 99)];
      expect(rankCandidates(scenario.track, doubled, scenario.context)).toEqual(reference);
    },
  );

  it.each(everyScored)('%s: the score is the sum of its reasons', (_, scored) => {
    expect(scored.score).toBe(scored.reasons.reduce((sum, reason) => sum + reason.points, 0));
  });

  it.each(everyScored)('%s: every reason is a known code worth its weight', (_, scored) => {
    for (const reason of scored.reasons) {
      expect(KNOWN_CODES.has(reason.code), reason.code).toBe(true);
      const weight = REASONS[reason.code as ReasonCode].points;
      if (VARIABLE.has(reason.code)) {
        expect(reason.points).toBeGreaterThanOrEqual(0);
        expect(reason.points).toBeLessThanOrEqual(weight);
      } else {
        expect(reason.points, reason.code).toBe(weight);
      }
    }
  });

  it.each(everyScored)('%s: a rejection has its reason, and no confidence', (_, scored) => {
    const rejections = scored.reasons.filter((reason) => reason.code.startsWith('reject-'));
    if (scored.rejected === null) {
      expect(rejections).toEqual([]);
    } else {
      expect(rejections[0]?.code).toBe(`reject-${scored.rejected}`);
      expect(scored.confidence).toBe(0);
    }
  });

  it.each(everyScored)(
    '%s: confidence is between 0 and 1, and low without facts',
    (_, scored, candidate) => {
      expect(scored.confidence).toBeGreaterThanOrEqual(0);
      expect(scored.confidence).toBeLessThanOrEqual(1);
      if (candidate?.facts === null) {
        expect(scored.confidence).toBeLessThanOrEqual(UNVERIFIED_CONFIDENCE_CAP);
      }
      if (isAcceptable(scored)) {
        const clip = scored.kind === 'live' || scored.kind === 'session';
        expect(scored.score).toBeGreaterThanOrEqual(clip ? CLIP_ACCEPT_SCORE : ACCEPT_SCORE);
      }
    },
  );

  it.each(everyScored)('%s: a still image is never acceptable', (_, scored) => {
    if (scored.kind === 'art-track') expect(isAcceptable(scored)).toBe(false);
  });

  it('has a reason for every rejection, and an order that names them all', () => {
    for (const code of REJECT_ORDER) expect(KNOWN_CODES.has(`reject-${code}`)).toBe(true);
    expectTypeOf<Exclude<RejectCode, (typeof REJECT_ORDER)[number]>>().toEqualTypeOf<never>();
  });
});

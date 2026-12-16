/**
 * Replays one fixture track's recording (recording.ts) through the real resolver, offline and in
 * virtual time, and says what it picked and why: the test (replay.test.ts) checks it against the
 * owner's labels, and `npm run fixtures:report` prints it for tuning the scorer.
 *
 * The replay is the recorder's run (runner.ts) with two things swapped: a `fetch` that answers
 * from the recording (replay-fetch.ts), and a virtual clock that starts at the recording's time
 * and moves only from one timer to the next (virtual-clock.ts). So the service's waits, the free
 * sources' head start and MusicBrainz's pacing all happen, in a few milliseconds, the same way on
 * every run; and a recording replays as of the day it was made (the Pacific day, the facts' age).
 *
 * Because everything answers at once, a replay does not take exactly the live run's path (a link
 * TheAudioDB gave after the head start live comes within it here, and may save the search; the
 * pacing still holds MusicBrainz's answers 1.1 s apart, so they come after the head start and are
 * scored again, as they usually are live). That is by design: the recording holds answers by
 * meaning, not a script of requests.
 */
import type { NoMatchReason } from '@shared/match';
import type { FreeSourceName } from '../sources/types';
import type { FixtureExpectation } from './fixtures';
import type { Recording } from './recording';
import { createReplayFetch, type ReplayMiss, type ReplayRequests } from './replay-fetch';
import { createTrackRunner, SETTLE_LIMIT_MS, type CandidateLine } from './runner';
import { runUntil, VirtualClock } from './virtual-clock';

/** The key a replay hands the sources. It is never sent anywhere; it only has a key's shape. */
const REPLAY_KEY = 'replay-key-not-sent-anywhere';
const REPLAY_USER_AGENT = 'vibes fixture replay';

/** Virtual time past the runner's own limit, so that the runner reports "not settled" itself. */
const DRIVE_MARGIN_MS = 60_000;

export type ReplayVerdict =
  | { status: 'video'; videoId: string }
  | { status: 'no-video'; reason: NoMatchReason; detail: string | null }
  /** The resolution did not settle (runner.ts): `stage` is where it was. */
  | { status: 'unsettled'; stage: string };

export interface ReplayOutcome {
  fixtureId: string;
  verdict: ReplayVerdict;
  /** The video the resolver shows; null when it shows none. */
  pick: CandidateLine | null;
  /** The other candidates the store kept, in order: what "wrong video" would step through. */
  others: CandidateLine[];
  /** Every candidate the resolution saw, best first, the pick and the kept ones included. */
  ranking: CandidateLine[];
  /** Free sources that could not answer, by their first failure. */
  freeFailures: { source: FreeSourceName; kind: string }[];
  /** What the replay was asked. */
  requests: ReplayRequests;
  /** Requests the recording could not answer: none, or the recording is incomplete. */
  misses: ReplayMiss[];
}

export async function replayRecording(recording: Recording): Promise<ReplayOutcome> {
  const clock = new VirtualClock(recording.recordedAt);
  const replay = createReplayFetch(recording);
  const runner = createTrackRunner({
    fetch: replay.fetch,
    now: clock.read,
    timers: clock.timers,
    sleep: clock.sleep,
    userAgent: REPLAY_USER_AGENT,
    key: REPLAY_KEY,
    region: recording.region,
  });
  const work = runner.run(recording.track).then(
    (run) => ({ ok: true as const, run }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const driven = await runUntil(clock, work, SETTLE_LIMIT_MS + DRIVE_MARGIN_MS);
  const base = {
    fixtureId: recording.fixtureId,
    requests: replay.requests(),
    misses: replay.misses(),
  };
  if (driven.status !== 'done') {
    return {
      ...base,
      verdict: { status: 'unsettled', stage: driven.status },
      pick: null,
      others: [],
      ranking: [],
      freeFailures: [],
    };
  }
  if (!driven.value.ok) throw driven.value.error;
  const { run } = driven.value;
  const { match } = run;

  let verdict: ReplayVerdict;
  if (!run.settled) {
    verdict = {
      status: 'unsettled',
      stage: match.status === 'resolving' ? match.stage : match.status,
    };
  } else if (match.status === 'matched') {
    verdict = { status: 'video', videoId: match.video.videoId };
  } else if (match.status === 'no-match') {
    verdict = { status: 'no-video', reason: match.reason, detail: match.detail };
  } else {
    verdict = { status: 'unsettled', stage: match.status };
  }
  const pickId = verdict.status === 'video' ? verdict.videoId : null;
  const pick =
    pickId === null
      ? null
      : (run.kept.find((line) => line.videoId === pickId) ??
        run.ranking.find((line) => line.videoId === pickId) ??
        null);
  return {
    ...base,
    verdict,
    pick,
    others: run.kept.filter((line) => line.videoId !== pickId),
    ranking: run.ranking,
    freeFailures: (run.findings?.failures ?? []).map((entry) => ({
      source: entry.source,
      kind: entry.failure.kind,
    })),
  };
}

// ---- Against the owner's labels ----------------------------------------------------------------

/** How a replay compares with the fixture's `expect`. */
export type Judgement = 'right' | 'wrong' | 'unlabelled';

/**
 * `right` when the pick is one of the expected videos, or the resolver settled on no video and
 * none is expected; `unlabelled` while the owner has not said what is right. A replay that did
 * not settle is never right.
 */
export function judge(
  outcome: Pick<ReplayOutcome, 'pick' | 'verdict'>,
  expectation: FixtureExpectation | null,
): Judgement {
  if (expectation === null) return 'unlabelled';
  if (outcome.verdict.status === 'unsettled') return 'wrong';
  if (expectation.verdict === 'no-video') return outcome.pick === null ? 'right' : 'wrong';
  return outcome.pick !== null && expectation.videoIds.includes(outcome.pick.videoId)
    ? 'right'
    : 'wrong';
}

/** The brief's acceptance target: "correct top pick on at least 9 of 10 fixture tracks". */
export const ACCEPTANCE_SHARE = 0.9;

export interface Acceptance {
  fixtures: number;
  /** Fixtures whose `expect` is set. */
  labelled: number;
  /** Labelled fixtures that were replayed. */
  judged: number;
  right: number;
  /** Right picks the target asks for, over every fixture. */
  needed: number;
  /** Every fixture is labelled and was replayed, so the target can be checked. */
  checkable: boolean;
  met: boolean;
}

/** `judgement` is null for a fixture that could not be replayed. */
export function acceptance(
  entries: readonly { expect: FixtureExpectation | null; judgement: Judgement | null }[],
): Acceptance {
  const labelled = entries.filter((entry) => entry.expect !== null);
  const judged = labelled.filter((entry) => entry.judgement !== null);
  const right = judged.filter((entry) => entry.judgement === 'right').length;
  const needed = Math.ceil(ACCEPTANCE_SHARE * entries.length);
  return {
    fixtures: entries.length,
    labelled: labelled.length,
    judged: judged.length,
    right,
    needed,
    checkable: entries.length > 0 && judged.length === entries.length,
    met: right >= needed,
  };
}

/**
 * The fixture tracks (tracks.json), replayed offline from their recordings (recordings/, made by
 * `npm run fixtures:record` and never committed: YouTube API data may be kept 30 days at most).
 *
 * For each fixture with a usable recording: the replay settles, the recording answers every
 * request (otherwise it is incomplete and should be made again), and a second replay gives the
 * same result. A fixture without a recording, or with one that is too old or was made for a
 * different track, is skipped with the reason in its name, never failed: a fresh clone has no
 * recordings and `npm test` passes there.
 *
 * Against the owner's labels (`expect`): the summary test is the gate. Once every fixture is
 * labelled and replayed, it asserts the brief's target, a right pick on at least 9 of 10; until
 * then it only reports. A single wrong pick does not fail its own fixture's test, or the target's
 * one allowed miss could never pass.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseFixtureFile, type FixtureEntry } from './fixtures';
import { loadRecording, RECORDINGS_DIR, type LoadedRecording } from './recordings';
import { acceptance, judge, replayRecording, type ReplayOutcome } from './replay';

const fixtures = parseFixtureFile(readFileSync(new URL('./tracks.json', import.meta.url), 'utf8'));
// Whether a recording is too old depends on today: this is the one clock the tests read.
const NOW = Date.now();
const entries: { fixture: FixtureEntry; loaded: LoadedRecording }[] = fixtures.map((fixture) => ({
  fixture,
  loaded: loadRecording(RECORDINGS_DIR, fixture, NOW),
}));

/** Each fixture is replayed once for its own test and the summary to share. */
const replays = new Map<string, Promise<ReplayOutcome>>();
function replayed(fixture: FixtureEntry, loaded: LoadedRecording): Promise<ReplayOutcome> | null {
  if (loaded.status !== 'usable') return null;
  let replay = replays.get(fixture.id);
  if (replay === undefined) {
    replay = replayRecording(loaded.recording);
    replays.set(fixture.id, replay);
  }
  return replay;
}

function skipReason(loaded: LoadedRecording): string {
  return loaded.status === 'missing'
    ? 'no recording (npm run fixtures:record)'
    : `recording not used: ${loaded.status === 'unusable' ? loaded.why : ''}`;
}

describe('fixture tracks, replayed from their recordings', () => {
  for (const { fixture, loaded } of entries) {
    if (loaded.status !== 'usable') {
      it.skip(`${fixture.id}: ${skipReason(loaded)}`, () => undefined);
      continue;
    }
    it(`${fixture.id} replays completely, the same every time`, async () => {
      const first = await replayed(fixture, loaded);
      if (first === null) throw new Error('no replay');
      expect(
        first.misses,
        `the recording is incomplete: npm run fixtures:record -- --only ${fixture.id}`,
      ).toEqual([]);
      expect(first.verdict.status).not.toBe('unsettled');
      expect(await replayRecording(loaded.recording)).toEqual(first);
    });
  }

  it('picks right on at least 9 of 10 fixtures, once all are labelled', async () => {
    const judged = await Promise.all(
      entries.map(async ({ fixture, loaded }) => {
        const outcome = await replayed(fixture, loaded);
        return {
          fixture,
          outcome,
          expect: fixture.expect,
          judgement: outcome === null ? null : judge(outcome, fixture.expect),
        };
      }),
    );
    const result = acceptance(judged);
    const lines = judged
      .filter((entry) => entry.judgement !== null && entry.judgement !== 'unlabelled')
      .map(
        (entry) =>
          `  ${entry.judgement === 'right' ? 'right' : 'WRONG'}  ${entry.fixture.id}: picked ${entry.outcome?.pick?.videoId ?? 'no video'}`,
      );
    if (lines.length > 0) {
      console.log(
        [
          `Fixture picks against their labels: ${String(result.right)} of ${String(result.judged)} right` +
            (result.checkable
              ? ` (the target is ${String(result.needed)} of ${String(result.fixtures)}).`
              : `; the target (${String(result.needed)} of ${String(result.fixtures)}) is checked once all are labelled and recorded.`),
          ...lines,
          'npm run fixtures:report shows why.',
        ].join('\n'),
      );
    }
    if (result.checkable) expect(result.right).toBeGreaterThanOrEqual(result.needed);
  });
});

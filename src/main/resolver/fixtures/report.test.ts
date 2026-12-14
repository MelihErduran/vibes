/**
 * The fixture report's text, and how a replay is judged against a fixture's `expect`. Replays
 * are written by hand here; made-up tracks and ids throughout.
 */
import { describe, expect, it } from 'vitest';
import { song } from '../test-support';
import type { FixtureEntry, FixtureExpectation } from './fixtures';
import { createRecordingBook, type Recording } from './recording';
import { acceptance, judge, type Judgement, type ReplayOutcome } from './replay';
import { formatReport, type ReportEntry } from './report';
import type { CandidateLine } from './runner';

const T0 = Date.UTC(2026, 11, 14, 18);
const DAY = 24 * 60 * 60 * 1_000;
const TRACK = song(1, 'Sokak Lambası', 'Gölge', 214);
const OPTIONS = { all: false, recordCommand: 'npm run fixtures:record --' };

function line(videoId: string, score: number, more: Partial<CandidateLine> = {}): CandidateLine {
  return {
    videoId,
    title: `Gölge - Sokak Lambası (${videoId})`,
    channelTitle: 'Gölge',
    durationSeconds: 221,
    kind: 'music-video',
    score,
    confidence: 0.9,
    rejected: null,
    reasons: [
      { code: 'artist-channel', points: 30, detail: 'Gölge is Gölge' },
      { code: 'duration-off', points: -5, detail: '7 s longer' },
    ],
    sources: ['youtube-search'],
    searchRank: 0,
    ...more,
  };
}

const PICK = line('officialMV1', 87);
const NEXT = line('labelUpld01', 70, {
  channelTitle: 'Kuzey Plak',
  sources: ['youtube-search', 'theaudiodb'],
  searchRank: 2,
});
const LOW = line('lyricsFan01', 20, { kind: 'lyric-video', rejected: 'wrong-song' });

function outcome(more: Partial<ReplayOutcome> = {}): ReplayOutcome {
  return {
    fixtureId: 'golge-sokak',
    verdict: { status: 'video', videoId: PICK.videoId },
    pick: PICK,
    others: [NEXT],
    ranking: [PICK, NEXT, LOW],
    freeFailures: [],
    requests: { searches: 1, videos: 1, free: 3 },
    misses: [],
    ...more,
  };
}

function fixture(expectation: FixtureExpectation | null, id = 'golge-sokak'): FixtureEntry {
  return { id, kinds: ['turkish-letters'], track: TRACK, expect: expectation, note: null };
}

const RECORDING: Recording = createRecordingBook().finish({
  fixtureId: 'golge-sokak',
  track: TRACK,
  recordedAt: T0,
  region: 'TR',
  spent: { searches: 2, units: 3, freeRequests: 9 },
});

function replayed(expectation: FixtureExpectation | null, result = outcome()): ReportEntry {
  return { fixture: fixture(expectation), recording: RECORDING, ageMs: 2 * DAY, outcome: result };
}

describe('judge', () => {
  it('is right when the pick is expected, or no pick when none is', () => {
    expect(judge(outcome(), { verdict: 'video', videoIds: ['x0000000000', PICK.videoId] })).toBe(
      'right',
    );
    expect(judge(outcome(), { verdict: 'video', videoIds: [NEXT.videoId] })).toBe('wrong');
    expect(judge(outcome({ pick: null }), { verdict: 'no-video' })).toBe('right');
    expect(judge(outcome(), { verdict: 'no-video' })).toBe('wrong');
    expect(judge(outcome({ pick: null }), { verdict: 'video', videoIds: [PICK.videoId] })).toBe(
      'wrong',
    );
    expect(judge(outcome(), null)).toBe('unlabelled');
  });

  it('never calls a replay that did not settle right', () => {
    const unsettled = outcome({ pick: null, verdict: { status: 'unsettled', stage: 'timeout' } });
    expect(judge(unsettled, { verdict: 'no-video' })).toBe('wrong');
  });
});

describe('acceptance', () => {
  const video: FixtureExpectation = { verdict: 'video', videoIds: [PICK.videoId] };
  const entries = (judgements: (Judgement | null)[], labelled = true) =>
    judgements.map((judgement) => ({ expect: labelled ? video : null, judgement }));

  it('asks for 9 of 10 right, and checks it only when all are labelled and replayed', () => {
    const nine = acceptance(entries([...Array<Judgement>(9).fill('right'), 'wrong']));
    expect(nine).toMatchObject({
      fixtures: 10,
      labelled: 10,
      judged: 10,
      right: 9,
      needed: 9,
      checkable: true,
      met: true,
    });
    const eight = acceptance(entries([...Array<Judgement>(8).fill('right'), 'wrong', 'wrong']));
    expect(eight).toMatchObject({ checkable: true, met: false });
    const unrecorded = acceptance(entries([...Array<Judgement>(9).fill('right'), null]));
    expect(unrecorded).toMatchObject({ judged: 9, checkable: false });
    const unlabelled = acceptance(entries(Array<Judgement>(10).fill('unlabelled'), false));
    expect(unlabelled).toMatchObject({ labelled: 0, checkable: false });
  });
});

describe('formatReport', () => {
  it('shows the track, the verdict, the pick with every reason, and the next candidates', () => {
    const text = formatReport([replayed({ verdict: 'video', videoIds: [PICK.videoId] })], OPTIONS);
    expect(text).toContain('1/1  golge-sokak  RIGHT');
    expect(text).toContain('Spotify    Gölge - Sokak Lambası · Invented Album · 3:34');
    expect(text).toContain('Kinds      turkish-letters');
    expect(text).toContain('Expect     https://youtu.be/officialMV1');
    expect(text).toContain(
      'Recorded   2026-12-14 18:00 UTC (2 days ago), region TR; 2 searches, 3 units, 9 free requests',
    );
    expect(text).toContain('Verdict    a video');
    expect(text).toContain(
      'Pick       https://youtu.be/officialMV1  music-video  score 87  confidence 0.90',
    );
    expect(text).toContain('"Gölge - Sokak Lambası (officialMV1)" · Gölge · 3:41 · search #1');
    expect(text).toContain('  +30  artist-channel  Gölge is Gölge');
    expect(text).toContain('   -5  duration-off  7 s longer');
    expect(text).toContain('Next       2. https://youtu.be/labelUpld01  music-video  score 70');
    expect(text).toContain('Kuzey Plak · 3:41 · search #3, theaudiodb');
    expect(text).toContain('Also seen  1 more candidate below these (--all lists them)');
    expect(text).toContain('Summary: 1 fixture, 1 replayed offline, 1 labelled.');
    expect(text).toContain('Target met: 1 of 1 right (at least 1 of 1 right).');
  });

  it('says where the expected video ended up when the pick is wrong', () => {
    const text = formatReport(
      [replayed({ verdict: 'video', videoIds: [LOW.videoId, 'neverSeen01'] })],
      OPTIONS,
    );
    expect(text).toContain('golge-sokak  WRONG');
    expect(text).toContain(
      'Expected   https://youtu.be/lyricsFan01: ranked 3 of 3, lyric-video, score 20, rejected: wrong-song',
    );
    expect(text).toContain(
      'Expected   https://youtu.be/neverSeen01: not among the 3 candidates the resolver saw',
    );
  });

  it('lists every candidate with --all, and says what is wrong with a recording', () => {
    const text = formatReport(
      [
        replayed(
          null,
          outcome({
            misses: [{ kind: 'videos.list', detail: '1 of 2 ids not in the recording: x' }],
            freeFailures: [{ source: 'musicbrainz', kind: 'busy' }],
          }),
        ),
      ],
      { ...OPTIONS, all: true },
    );
    expect(text).toContain('golge-sokak  not labelled yet');
    expect(text).toContain('INCOMPLETE 1 request the recording cannot answer:');
    expect(text).toContain('videos.list: 1 of 2 ids not in the recording: x');
    expect(text).toContain('Record it again: npm run fixtures:record -- --only golge-sokak');
    expect(text).toContain('Free       musicbrainz could not answer (busy)');
    expect(text).toContain('Ranking    3 candidates scored, best first:');
    expect(text).toContain(
      ' 3. https://youtu.be/lyricsFan01  lyric-video  score 20  confidence 0.90  rejected: wrong-song',
    );
    expect(text).toContain('Incomplete recordings: golge-sokak. Record them again.');
  });

  it('says why a fixture was not replayed, and how to record it', () => {
    const text = formatReport(
      [
        { fixture: fixture(null, 'never-recorded'), recording: null, why: 'there is none' },
        replayed(
          { verdict: 'no-video' },
          outcome({
            pick: null,
            others: [],
            verdict: { status: 'no-video', reason: 'nothing-found', detail: null },
          }),
        ),
      ],
      OPTIONS,
    );
    expect(text).toContain('1/2  never-recorded  (not replayed)');
    expect(text).toContain('Recording  none usable: there is none');
    expect(text).toContain('Make it: npm run fixtures:record -- --only never-recorded');
    expect(text).toContain('2/2  golge-sokak  RIGHT');
    expect(text).toContain('Verdict    no video: nothing-found');
    expect(text).toContain(
      'Summary: 2 fixtures, 1 replayed offline (1 without a usable recording), 1 labelled.',
    );
    expect(text).toContain(
      'Right so far: 1 of 1 labelled and replayed. The target (at least 2 of 2 right) is checked once every fixture is labelled and recorded.',
    );
  });

  it('says whether the target is met once every fixture is labelled and replayed', () => {
    const met = formatReport(
      [replayed({ verdict: 'video', videoIds: [PICK.videoId] })].concat(
        Array.from({ length: 9 }, () => replayed({ verdict: 'video', videoIds: [PICK.videoId] })),
      ),
      OPTIONS,
    );
    expect(met).toContain('Target met: 10 of 10 right (at least 9 of 10 right).');
    const missed = formatReport(
      Array.from({ length: 10 }, (_, n) =>
        replayed({ verdict: 'video', videoIds: [n < 8 ? PICK.videoId : NEXT.videoId] }),
      ),
      OPTIONS,
    );
    expect(missed).toContain('Target NOT met: 8 of 10 right (at least 9 of 10 right).');
  });
});

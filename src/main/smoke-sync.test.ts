import { describe, expect, it } from 'vitest';
import type { HostStatus } from '@shared/player-protocol';
import type { SyncCommandReport, SyncPhase, SyncReport } from '@shared/sync';
import {
  EFFECT_FALLBACK_MS,
  IN_STEP_MS,
  IN_STEP_WITHIN_MS,
  isInStep,
  judgeInterruptions,
  judgeOver,
  judgePause,
  judgeSmallNudges,
  judgeStep,
  MAX_MOVES_FOR_THE_NETWORK,
  observe,
  overNumbers,
  pauseNumbers,
  saysWhereVideoIs,
  SENT_AGAIN_AFTER_MS,
  SENT_AGAIN_MARGIN_MS,
  SLOW_LAG_MS,
  SLOW_START_MS,
  songPositionAt,
  spread,
  STALE_REPORT_MS,
  stepNumbers,
  stepOutcome,
  trueDriftMs,
  unansweredLoads,
  waitedForYouTube,
  type Observation,
  type SongReading,
  type StepNumbers,
} from './smoke-sync';

/** Any fixed wall-clock time will do. */
const T0 = 1_797_190_000_000;

const status = (patch: Partial<HostStatus> = {}): HostStatus => ({
  seq: 1,
  state: 'playing',
  videoTime: 10,
  duration: 1343.6,
  muted: true,
  sampledAt: T0,
  ...patch,
});

/** A status as the check took it in, `ms` after T0. */
const seen = (
  ms: number,
  patch: Partial<HostStatus>,
  driftMs: number | null,
  telling = driftMs !== null,
): Observation => ({ status: status({ sampledAt: T0 + ms, ...patch }), telling, driftMs });

/** A report of the lock, `ms` after T0. */
const report = (
  ms: number,
  phase: SyncPhase,
  patch: Partial<Omit<SyncReport, 'at' | 'phase'>> = {},
): SyncReport => ({
  at: T0 + ms,
  phase,
  driftMs: null,
  offsetMs: 0,
  latencyMs: 0,
  command: null,
  ...patch,
});

const command = (
  seq: number,
  type: SyncCommandReport['type'],
  reason: SyncCommandReport['reason'],
  seconds: number | null = null,
): SyncCommandReport => ({ seq, type, reason, seconds });

const passed = { failures: [], environment: [] };

/**
 * The player waiting for YouTube's answer to a load, once a second, as the main process hears of
 * it: no length, and no word of an error (D-081).
 */
const waiting = (fromMs: number, toMs: number, seq: number, patch: Partial<HostStatus> = {}) =>
  Array.from({ length: Math.floor((toMs - fromMs) / 1000) + 1 }, (_, i) =>
    seen(fromMs + i * 1000, { seq, state: 'buffering', videoTime: 0, duration: 0, ...patch }, null),
  );

/** A lock that seeks again every `everyMs`, and the player that buffers after each seek. */
function seeksWithoutEnd(everyMs: number, untilMs: number, firstSeq = 10) {
  const at = Array.from({ length: Math.ceil(untilMs / everyMs) }, (_, i) => i * everyMs);
  return {
    reports: at.map((ms, i) =>
      report(ms, 'settling', { command: command(firstSeq + i, 'seek', 'drift', 50) }),
    ),
    observations: at.map((ms, i) => seen(ms + 10, { seq: firstSeq + i, state: 'buffering' }, null)),
  };
}

describe('isInStep', () => {
  it('is a drift under the brief’s 150 ms, either way', () => {
    expect(IN_STEP_MS).toBe(150);
    expect(isInStep(0)).toBe(true);
    expect(isInStep(149)).toBe(true);
    expect(isInStep(-149)).toBe(true);
    expect(isInStep(150)).toBe(false);
    expect(isInStep(-150)).toBe(false);
  });
});

describe('saysWhereVideoIs', () => {
  const sent = { sentAt: T0, speedOnly: false, sawStill: false };

  it('believes nothing after a command it has not heard of', () => {
    const late = status({ sampledAt: T0 + 5_000 });
    expect(saysWhereVideoIs(late, { ...sent, sentAt: null, sawStill: true })).toBe(false);
    expect(
      saysWhereVideoIs({ ...late, state: 'paused' }, { ...sent, sentAt: null, sawStill: true }),
    ).toBe(false);
  });

  it('believes nothing sampled within STALE_REPORT_MS of its command: it may show the player as it was', () => {
    const early = status({ sampledAt: T0 + STALE_REPORT_MS - 1 });
    expect(saysWhereVideoIs(early, { ...sent, sawStill: true })).toBe(false);
    expect(saysWhereVideoIs({ ...early, state: 'paused' }, sent)).toBe(false);
  });

  it('believes a paused video: it does not move', () => {
    expect(
      saysWhereVideoIs(status({ state: 'paused', sampledAt: T0 + STALE_REPORT_MS }), sent),
    ).toBe(true);
  });

  it('believes playing only once the player has come back to it, or a second on', () => {
    const soon = status({ sampledAt: T0 + 320 });
    expect(saysWhereVideoIs(soon, sent)).toBe(false);
    expect(saysWhereVideoIs(soon, { ...sent, sawStill: true })).toBe(true);
    expect(saysWhereVideoIs(status({ sampledAt: T0 + EFFECT_FALLBACK_MS }), sent)).toBe(true);
  });

  it('believes a video that only changed its speed, which never stops playing', () => {
    expect(saysWhereVideoIs(status({ sampledAt: T0 + 320 }), { ...sent, speedOnly: true })).toBe(
      true,
    );
    const early = status({ sampledAt: T0 + STALE_REPORT_MS - 1 });
    expect(saysWhereVideoIs(early, { ...sent, speedOnly: true })).toBe(false);
  });

  it('never believes buffering, which stands still while the picture moves, or the other states', () => {
    for (const state of ['buffering', 'unstarted', 'cued', 'ended'] as const) {
      const later = status({ state, sampledAt: T0 + 5_000 });
      expect(saysWhereVideoIs(later, { ...sent, sawStill: true })).toBe(false);
    }
  });
});

describe('songPositionAt', () => {
  const playing: SongReading = { position: 40, at: T0 + 1_000, playing: true, since: T0 };

  it('runs a playing song back, or on, from where it was read', () => {
    expect(songPositionAt(playing, T0 + 250)).toBeCloseTo(39.25);
    expect(songPositionAt(playing, T0 + 1_500)).toBeCloseTo(40.5);
  });

  it('keeps a paused song where it is', () => {
    expect(songPositionAt({ ...playing, playing: false }, T0 + 250)).toBe(40);
  });

  it('knows nothing from before the song’s last command, which may have moved it', () => {
    expect(songPositionAt(playing, T0 - 1)).toBeNull();
    expect(songPositionAt({ ...playing, position: 0.5 }, T0 + 400)).toBeNull();
  });
});

describe('trueDriftMs', () => {
  it('is the video minus song, offset and latency, in whole ms; positive is ahead', () => {
    expect(trueDriftMs(41.05, 40, 1, 0)).toBe(50);
    expect(trueDriftMs(40.93, 40, 1, 0)).toBe(-70);
    // The video waits for a song heard late: 0.2 s of latency puts it 0.2 s earlier.
    expect(trueDriftMs(40.8, 40, 1, 0.2)).toBe(0);
    expect(Object.is(trueDriftMs(40, 40, 0.0000001, 0), -0)).toBe(false);
  });
});

describe('observe', () => {
  const truth = {
    song: { position: 40, at: T0 + 1_000, playing: true, since: T0 - 10_000 },
    offsetSeconds: 1,
    latencySeconds: 0,
  };
  const context = { sentAt: T0 - 5_000, speedOnly: false, sawStill: true };

  it('works out the drift of a status that says where the video is, at the moment it was sampled', () => {
    // At T0 + 500 the song was at 39.5 s, so the video should have been at 40.5 s.
    const observed = observe(status({ videoTime: 40.56, sampledAt: T0 + 500 }), context, truth);
    expect(observed).toMatchObject({ telling: true, driftMs: 60 });
  });

  it('gives no drift for a status that says nothing, or with no offset to go by', () => {
    const buffering = observe(status({ state: 'buffering', sampledAt: T0 + 500 }), context, truth);
    expect(buffering).toMatchObject({ telling: false, driftMs: null });
    const noVideo = observe(status({ sampledAt: T0 + 500 }), context, {
      ...truth,
      offsetSeconds: null,
    });
    expect(noVideo).toMatchObject({ telling: true, driftMs: null });
    const noSong = observe(status({ sampledAt: T0 + 500 }), context, { ...truth, song: null });
    expect(noSong.driftMs).toBeNull();
  });
});

describe('spread', () => {
  it('gives the median and the drift furthest from 0, with its sign', () => {
    expect(spread([])).toBeNull();
    expect(spread([30, -170, 10])).toEqual({ count: 3, median: 10, worst: -170 });
    expect(spread([20, 40, -10, 100])).toEqual({ count: 4, median: 30, worst: 100 });
  });
});

/**
 * The song sought at T0, as a run sees it: a `locked` report the lock sent before it noticed,
 * its seek, a stale `playing` and a `buffering` after it, and the video in step from then on.
 */
function soughtSong() {
  const seconds = 160.07;
  const reports = [
    report(5, 'locked', { driftMs: 4 }),
    report(20, 'settling', { command: command(7, 'seek', 'song-seeked', seconds) }),
    report(1_500, 'locked', { driftMs: -40 }),
    report(2_500, 'locked', { driftMs: -42 }),
  ];
  const observations = [
    // Before the lock followed: two minutes behind.
    seen(10, { seq: 6, videoTime: 40 }, -120_000),
    seen(30, { seq: 7, videoTime: 40.03 }, null),
    seen(40, { seq: 7, state: 'buffering', videoTime: 160.07 }, null),
    // Landed 65 ms behind the time it was sent to, 330 ms after it was sent.
    seen(350, { seq: 7, videoTime: seconds + 0.33 - 0.065 }, -45),
    seen(1_350, { seq: 7 }, -44),
    seen(2_350, { seq: 7 }, -46),
    seen(3_350, { seq: 7 }, -43),
  ];
  return { reports, observations, span: { from: T0, to: T0 + 4_000 } };
}

describe('stepNumbers', () => {
  it('times the step from its start, and counts only what came after the lock’s first command', () => {
    const { reports, observations, span } = soughtSong();
    const numbers = stepNumbers(observations, reports, span);
    expect(numbers).toMatchObject({
      ms: 4_000,
      msToInStep: 350,
      // Not the stale `locked` at 5 ms: the first after the lock was disturbed.
      msToLocked: 1_500,
      commands: [[20, 'seek', 'song-seeked', 160.07]],
      corrections: 0,
      moves: [{ seq: 7, type: 'seek', sentMs: 20, msToPlaying: 330, lagMs: 65 }],
      waited: false,
    });
    expect(numbers.samples).toEqual([
      [350, 'playing', -45, 'settling'],
      [1_350, 'playing', -44, 'settling'],
      [2_350, 'playing', -46, 'locked'],
      [3_350, 'playing', -43, 'locked'],
    ]);
  });

  it('takes the steady drift from when the video was in step and the lock said locked', () => {
    const { reports, observations, span } = soughtSong();
    const numbers = stepNumbers(observations, reports, span);
    expect(numbers.drift).toEqual({ count: 2, median: -44, worst: -46 });
    expect(numbers.lockDrift).toEqual({ count: 2, median: -41, worst: -42 });
  });

  it('starts the steady drift at the first report in step, if the lock said locked before it', () => {
    const reports = [
      report(0, 'settling', { command: command(2, 'seek', 'drift', 13.2) }),
      report(400, 'locked', { driftMs: 120 }),
    ];
    const observations = [
      seen(500, { seq: 2 }, 160),
      seen(1_500, { seq: 2 }, 20),
      seen(2_500, { seq: 2 }, 25),
    ];
    const numbers = stepNumbers(observations, reports, { from: T0, to: T0 + 3_000 });
    expect(numbers.msToInStep).toBe(1_500);
    expect(numbers.msToLocked).toBe(400);
    expect(numbers.drift).toEqual({ count: 2, median: 23, worst: 25 });
  });

  it('counts statuses from before any command in the step when asked to (the first play)', () => {
    const observations = [seen(0, { seq: 1 }, 140), seen(1_000, { seq: 1 }, 30)];
    const reports = [report(-700, 'loading'), report(300, 'locked', { driftMs: 140 })];
    const span = { from: T0, to: T0 + 2_000 };
    expect(stepNumbers(observations, reports, span).msToInStep).toBeNull();
    const first = stepNumbers(observations, reports, span, { afterCommand: false });
    expect(first.msToInStep).toBe(0);
    expect(first.msToLocked).toBe(300);
  });

  it('counts the corrections, and leaves the lag of a seek that another overtook unknown', () => {
    const reports = [
      report(0, 'settling', { command: command(4, 'play', 'on-screen') }),
      report(8, 'settling', { command: command(5, 'seek', 'on-screen', 21.6) }),
      report(2_000, 'settling', { command: command(6, 'seek', 'drift', 23.7) }),
    ];
    const observations = [
      seen(10, { seq: 4, state: 'buffering' }, null),
      seen(300, { seq: 5, videoTime: 21.84 }, 180),
      seen(2_330, { seq: 6, videoTime: 23.96 }, 10),
    ];
    const numbers = stepNumbers(observations, reports, { from: T0, to: T0 + 3_000 });
    expect(numbers.corrections).toBe(1);
    expect(numbers.moves).toEqual([
      { seq: 4, type: 'play', sentMs: 0, msToPlaying: 300, lagMs: null },
      { seq: 5, type: 'seek', sentMs: 8, msToPlaying: 292, lagMs: 52 },
      { seq: 6, type: 'seek', sentMs: 2_000, msToPlaying: 330, lagMs: 70 },
    ]);
  });
});

describe('judgeStep', () => {
  const inStep = (): StepNumbers => {
    const { reports, observations, span } = soughtSong();
    return stepNumbers(observations, reports, span);
  };
  const withMoves = (numbers: StepNumbers, moves: StepNumbers['moves']): StepNumbers => ({
    ...numbers,
    moves,
  });

  it('passes a video in step in time that stays in step', () => {
    expect(judgeStep(inStep())).toBe('in-step');
  });

  it('fails a video in step too late', () => {
    const late = { ...inStep(), msToInStep: IN_STEP_WITHIN_MS + 1 };
    expect(judgeStep(late)).toBe('not-in-step');
  });

  it('fails a video that was in step and then drifted off', () => {
    const off = { ...inStep(), drift: { count: 2, median: -200, worst: -210 } };
    expect(judgeStep(off)).toBe('off-target');
  });

  it('fails a video that played but never in step, and one that never played', () => {
    const numbers = inStep();
    const never = { ...numbers, msToInStep: null, drift: null };
    expect(judgeStep(never)).toBe('not-in-step');
    expect(judgeStep({ ...never, samples: [[400, 'paused', 900, 'paused']] })).toBe('not-playing');
  });

  it('blames the network for a command that was slow to play or landed far behind', () => {
    const never = { ...inStep(), msToInStep: null, drift: null };
    const move = { seq: 7, type: 'seek' as const, sentMs: 20, msToPlaying: 330, lagMs: 65 };
    expect(judgeStep(withMoves(never, [{ ...move, msToPlaying: SLOW_START_MS + 1 }]))).toBe(
      'slow-network',
    );
    expect(judgeStep(withMoves(never, [{ ...move, lagMs: SLOW_LAG_MS.seek + 1 }]))).toBe(
      'slow-network',
    );
    expect(judgeStep(withMoves(never, [{ ...move, lagMs: SLOW_LAG_MS.seek }]))).toBe('not-in-step');
    const load = { ...move, type: 'load' as const, lagMs: SLOW_LAG_MS.load + 1 };
    expect(judgeStep(withMoves(never, [load]))).toBe('slow-network');
  });

  it('blames the network for a player still loading well after the command', () => {
    const step = (sentMs: number) =>
      stepNumbers(
        [
          seen(-500, { seq: 6 }, 0),
          seen(sentMs + 10, { seq: 7, state: 'buffering' }, null),
          seen(sentMs + 900, { seq: 7, state: 'buffering' }, null),
        ],
        [report(sentMs, 'settling', { command: command(7, 'seek', 'song-seeked', 60) })],
        { from: T0, to: T0 + 7_500 },
      );
    expect(judgeStep(step(20))).toBe('slow-network');
    // A seek sent just before the step ended has not had the time to play.
    expect(judgeStep(step(7_500 - SLOW_START_MS))).toBe('not-playing');
  });

  it('blames the network for a step in which the lock had nothing to send: it waits already', () => {
    // The song plays on at 0, while YouTube has still not answered the load of 7 s before.
    const reports = [
      report(-7_000, 'loading', { command: command(3, 'load', 'stalled', 50) }),
      report(-2_500, 'paused'),
      report(5, 'loading'),
    ];
    const span = { from: T0, to: T0 + 7_500 };
    const resumed = stepNumbers(waiting(-6_990, 7_500, 3), reports, span);
    expect(resumed).toMatchObject({ commands: [], moves: [], waited: true });
    expect(judgeStep(resumed)).toBe('slow-network');
    // The same lock with a player that stands paused has forgotten to play it.
    const forgotten = stepNumbers(
      [seen(-6_000, { seq: 3 }, 5), seen(-2_400, { seq: 3, state: 'paused' }, 5)],
      reports,
      span,
    );
    expect(judgeStep(forgotten)).toBe('not-playing');
  });

  it('never blames the network for a lock that stutters', () => {
    const never = { ...inStep(), msToInStep: null, drift: null };
    const slow = { seq: 7, type: 'seek' as const, sentMs: 20, msToPlaying: 2_000, lagMs: 65 };
    const moves = Array.from({ length: MAX_MOVES_FOR_THE_NETWORK + 1 }, (_, i) => ({
      ...slow,
      seq: 7 + i,
    }));
    expect(judgeStep(withMoves(never, moves))).toBe('not-in-step');
    expect(judgeStep({ ...withMoves(never, moves), waited: true })).toBe('not-in-step');
    for (const everyMs of [400, 1_400]) {
      const { observations, reports } = seeksWithoutEnd(everyMs, 7_500);
      const numbers = stepNumbers(observations, reports, { from: T0, to: T0 + 7_500 });
      expect(judgeStep(numbers)).toBe('not-playing');
    }
  });
});

describe('stepOutcome', () => {
  it('names a failure after the step, and a slow network as the environment', () => {
    expect(stepOutcome('seek-forward', 'in-step')).toEqual({ failure: null, environment: null });
    expect(stepOutcome('seek-forward', 'not-in-step').failure).toBe(
      'not-in-step-after-seek-forward',
    );
    expect(stepOutcome('hidden', 'not-playing').failure).toBe('not-playing-after-hidden');
    expect(stepOutcome('nudge', 'off-target').failure).toBe('drift-over-150ms-after-nudge');
    expect(stepOutcome('nudge', 'slow-network')).toEqual({
      failure: null,
      environment: 'slow-network-after-nudge',
    });
  });
});

describe('waitedForYouTube', () => {
  const load = report(0, 'loading', { command: command(1, 'load', 'load', 53) });
  const span = (fromMs: number, toMs: number) => ({ from: T0 + fromMs, to: T0 + toMs });

  it('is a player that waited for over a second, also if it began before the step', () => {
    const observations = waiting(50, 12_050, 1);
    for (const wanted of ['playing', 'paused', 'cued'] as const) {
      expect(waitedForYouTube(observations, [load], span(0, 6_000), wanted)).toBe(true);
      expect(waitedForYouTube(observations, [load], span(8_000, 10_500), wanted)).toBe(true);
    }
    expect(waitedForYouTube(observations, [load], span(0, 50 + SLOW_START_MS), 'playing')).toBe(
      false,
    );
  });

  it('may end in the state the step wanted, and in no other', () => {
    const until = (state: HostStatus['state']) => [
      ...waiting(50, 4_050, 1),
      seen(4_500, { state }, null),
    ];
    const wantedIn = (state: HostStatus['state'], wanted: HostStatus['state']) =>
      waitedForYouTube(until(state), [load], span(2_000, 8_000), wanted);
    expect(wantedIn('playing', 'playing')).toBe(true);
    expect(wantedIn('paused', 'paused')).toBe(true);
    // A window that came back to a video that stands, a song that paused while the video plays.
    expect(wantedIn('paused', 'playing')).toBe(false);
    expect(wantedIn('playing', 'paused')).toBe(false);
    expect(wantedIn('playing', 'cued')).toBe(false);
    // Over before the step began.
    expect(waitedForYouTube(until('playing'), [load], span(4_500, 9_000), 'playing')).toBe(false);
  });

  it('is not a player that nothing was asked of, or that was told to stop', () => {
    const observations = waiting(50, 6_050, 2, { state: 'unstarted' });
    const stop = report(20, 'idle', { command: command(2, 'stop', 'no-video') });
    expect(waitedForYouTube(observations, [], span(0, 6_000), 'playing')).toBe(false);
    expect(waitedForYouTube(observations, [load, stop], span(0, 6_000), 'playing')).toBe(false);
  });

  it('is one that came back on screen and is not answered', () => {
    const reports = [
      load,
      report(20_000, 'settling', { command: command(4, 'play', 'on-screen') }),
      report(20_010, 'settling', { command: command(5, 'seek', 'on-screen', 73) }),
    ];
    const observations = [
      seen(19_000, { seq: 3, state: 'paused' }, 0),
      ...waiting(20_020, 26_000, 5, { duration: 200 }),
    ];
    expect(waitedForYouTube(observations, reports, span(20_000, 26_000), 'playing')).toBe(true);
    // A lock that sends nothing leaves it paused, which YouTube has no part in.
    expect(
      waitedForYouTube(observations.slice(0, 1), [load], span(20_000, 26_000), 'playing'),
    ).toBe(false);
  });

  it('is never one that a lock keeps waiting by seeking without end', () => {
    // Faster than YouTube can answer: no wait is long enough, however few the seeks.
    for (const untilMs of [1_600, 6_000]) {
      const { observations, reports } = seeksWithoutEnd(400, untilMs);
      const step = span(0, untilMs);
      expect(waitedForYouTube(observations, reports, step, 'playing')).toBe(false);
    }
    // Slower, each wait is long enough: then it goes by how many there are.
    const slower = (count: number) => {
      const { observations, reports } = seeksWithoutEnd(1_400, count * 1_400);
      return waitedForYouTube(observations, reports, span(0, count * 1_400), 'playing');
    };
    expect(slower(MAX_MOVES_FOR_THE_NETWORK)).toBe(true);
    expect(slower(MAX_MOVES_FOR_THE_NETWORK + 1)).toBe(false);
  });
});

describe('judgeSmallNudges', () => {
  const span = { from: T0, to: T0 + 5_000 };
  const speed = report(500, 'settling', { command: command(8, 'speed', 'offset-changed') });
  const seek = report(500, 'settling', { command: command(8, 'seek', 'offset-changed', 51) });
  const load = report(-5_000, 'loading', { command: command(7, 'load', 'load', 45) });
  const playing = [seen(-1_000, { seq: 7 }, 5), seen(0, { seq: 7 }, 5)];
  const failed = { failures: ['small-nudges-not-by-speed'], environment: [] };

  it('passes a change of speed and nothing else', () => {
    expect(judgeSmallNudges(playing, [load, speed], span)).toEqual(passed);
    expect(judgeSmallNudges(playing, [load, seek], span)).toEqual(failed);
    expect(judgeSmallNudges(playing, [load], span)).toEqual(failed);
  });

  it('excuses a seek only for a player that waited before it', () => {
    const excused = { failures: [], environment: ['slow-network-before-small-nudges'] };
    expect(judgeSmallNudges(waiting(-4_990, 5_000, 7), [load, seek], span)).toEqual(excused);
    expect(judgeSmallNudges(waiting(-4_990, 5_000, 7), [load], span)).toEqual(excused);
    const after = [...playing, ...waiting(510, 5_000, 8, { duration: 200 })];
    expect(judgeSmallNudges(after, [load, seek], span)).toEqual(failed);
  });
});

describe('judgeInterruptions', () => {
  it('fails any but a player that only waited, and for long', () => {
    const failed = { failures: ['resizing-interrupted-the-video'], environment: [] };
    expect(judgeInterruptions([], false)).toEqual(passed);
    expect(judgeInterruptions(['buffering'], false)).toEqual(failed);
    expect(judgeInterruptions(['buffering', 'paused'], true)).toEqual(failed);
    expect(judgeInterruptions(['buffering', 'unstarted'], true)).toEqual({
      failures: [],
      environment: ['slow-network-while-resizing'],
    });
  });
});

describe('unansweredLoads', () => {
  const load = (ms: number, seq: number, reason: SyncCommandReport['reason'] = 'load') =>
    report(ms, 'loading', { command: command(seq, 'load', reason, 53) });
  const [first = 0, second = 0, third = 0] = SENT_AGAIN_AFTER_MS;
  /** When the load is sent, and sent again as often as the lock may. */
  const tries = [0, first, first + second, first + second + third].map((ms, i) => ms + i * 50);
  const retried = tries.map((ms, i) => load(ms, i + 1, i === 0 ? 'load' : 'stalled'));
  const unansweredUntil = (endMs: number) =>
    tries.flatMap((ms, i) => waiting(ms + 50, (tries[i + 1] ?? endMs) - 1, i + 1));

  it('finds nothing in a run whose loads were answered, however slow the video was', () => {
    const observations = [
      ...waiting(50, 4_050, 1),
      ...waiting(5_050, 60_050, 1, { duration: 200 }),
    ];
    expect(unansweredLoads(observations, [load(0, 1)])).toEqual({
      sentAgain: 0,
      leftWaiting: false,
      pending: false,
      neverAnswered: false,
      sentWithoutNeed: false,
    });
  });

  it('fails a lock that leaves a load without an answer', () => {
    const until = (ms: number) => unansweredLoads(waiting(50, ms, 1), [load(0, 1)]);
    expect(until(first)).toMatchObject({ leftWaiting: false, pending: true });
    expect(until(first + SENT_AGAIN_MARGIN_MS + 1_050)).toMatchObject({ leftWaiting: true });
    // A seek does not make up for it, although the player then says something else.
    const sought = [
      ...waiting(50, 5_050, 1),
      ...waiting(5_100, first + 4_100, 2, { state: 'unstarted' }),
    ];
    const seek = report(5_060, 'settling', { command: command(2, 'seek', 'offset-changed', 53) });
    expect(unansweredLoads(sought, [load(0, 1), seek])).toMatchObject({ leftWaiting: true });
  });

  it('is content with a lock that sends it again in time, and is answered in the end', () => {
    const last = tries.at(-1) ?? 0;
    const answered = [...unansweredUntil(last + 3_000), seen(last + 3_200, { seq: 4 }, null)];
    expect(unansweredLoads(answered, retried)).toEqual({
      sentAgain: 3,
      leftWaiting: false,
      pending: false,
      neverAnswered: false,
      sentWithoutNeed: false,
    });
  });

  it('gives up on one that is never answered, once the last has had as long as the first', () => {
    const last = tries.at(-1) ?? 0;
    // Just sent, and the player has said nothing yet: it is not answered for that.
    expect(unansweredLoads(unansweredUntil(last), retried)).toMatchObject({ pending: true });
    expect(unansweredLoads(unansweredUntil(last + first - 1_000), retried)).toMatchObject({
      pending: true,
      neverAnswered: false,
    });
    expect(unansweredLoads(unansweredUntil(last + first + 1_100), retried)).toMatchObject({
      leftWaiting: false,
      pending: false,
      neverAnswered: true,
    });
  });

  it('fails a lock that sends one again that was answered', () => {
    const observations = [...waiting(50, 1_050, 1), seen(1_300, {}, null), seen(9_000, {}, null)];
    const needless = unansweredLoads(observations, [load(0, 1), load(9_500, 2, 'stalled')]);
    expect(needless).toMatchObject({ sentAgain: 1, sentWithoutNeed: true });
  });

  it('starts over when the song was paused or the window away', () => {
    const observations = waiting(50, 16_050, 1);
    const reports = [load(0, 1), report(6_000, 'paused'), report(8_000, 'settling')];
    expect(unansweredLoads(observations, reports)).toMatchObject({
      leftWaiting: false,
      pending: true,
    });
  });

  it('says nothing of a player that was stopped', () => {
    const observations = waiting(50, 30_050, 2, { state: 'unstarted' });
    const reports = [
      load(-5_000, 1),
      report(0, 'idle', { command: command(2, 'stop', 'no-video') }),
    ];
    expect(unansweredLoads(observations, reports)).toMatchObject({
      leftWaiting: false,
      pending: false,
    });
  });
});

describe('pauseNumbers and judgePause', () => {
  /** The song paused at T0: the video pauses 8 ms on, and is sought to the song's frame. */
  function pausedSong() {
    const reports = [
      report(2, 'paused', { command: command(3, 'pause', 'song-paused') }),
      report(1_100, 'paused', { command: command(4, 'seek', 'song-paused', 52.31) }),
    ];
    const observations = [
      seen(8, { seq: 3, state: 'paused' }, null),
      seen(1_008, { seq: 3, state: 'paused' }, 180),
      seen(2_008, { seq: 4, state: 'paused' }, 3),
    ];
    return { reports, observations, span: { from: T0, to: T0 + 2_500 } };
  }

  it('times the pause and reads the frame after the lock’s last command', () => {
    const { reports, observations, span } = pausedSong();
    const numbers = pauseNumbers(observations, reports, span);
    expect(numbers).toEqual({
      msToPaused: 8,
      playedMeanwhile: false,
      frameDriftMs: 3,
      commands: [
        [2, 'pause', 'song-paused', null],
        [1_100, 'seek', 'song-paused', 52.31],
      ],
      waited: false,
    });
    expect(judgePause(numbers)).toEqual(passed);
  });

  it('has no frame to judge until a report after the seek', () => {
    const { reports, observations, span } = pausedSong();
    const numbers = pauseNumbers(observations.slice(0, 2), reports, span);
    expect(numbers.frameDriftMs).toBeNull();
    expect(judgePause(numbers).failures).toEqual(['paused-frame-not-with-the-song']);
  });

  it('fails a video that paused late, played again, or stands on another frame', () => {
    const { reports, observations, span } = pausedSong();
    const played = [...observations, seen(2_300, { seq: 4 }, 50)];
    const numbers = pauseNumbers(played, reports, span);
    expect(numbers.playedMeanwhile).toBe(true);
    expect(judgePause(numbers).failures).toEqual(['video-played-while-the-song-was-paused']);
    expect(
      judgePause({ ...numbers, msToPaused: 1_200, playedMeanwhile: false, frameDriftMs: -200 }),
    ).toEqual({
      failures: ['video-did-not-pause-with-the-song', 'paused-frame-not-with-the-song'],
      environment: [],
    });
  });

  it('proves nothing with a player that YouTube has not answered, unless it plays', () => {
    const reports = [
      report(-7_000, 'loading', { command: command(3, 'load', 'stalled', 50) }),
      report(2, 'paused'),
    ];
    const span = { from: T0, to: T0 + 2_500 };
    const stalled = waiting(-6_990, 1_500, 3);
    const judge = (...then: Observation[]) =>
      judgePause(pauseNumbers([...stalled, ...then], reports, span));
    const nothing = { failures: [], environment: ['slow-network-after-song-paused'] };
    expect(judge()).toEqual(nothing);
    // Answered meanwhile: it plays for a moment, and pauses later than it had to.
    const played = seen(1_800, { seq: 3 }, null);
    expect(judge(played, seen(1_810, { seq: 3, state: 'paused' }, 40))).toEqual(nothing);
    // It plays on, or again, with the song paused.
    expect(judge(played).failures).toContain('video-did-not-pause-with-the-song');
    const pausedAt = (ms: number) => seen(ms, { seq: 3, state: 'paused' }, 0);
    expect(judge(pausedAt(1_600), played, pausedAt(1_900)).failures).toContain(
      'video-played-while-the-song-was-paused',
    );
  });
});

describe('overNumbers and judgeOver', () => {
  /** The offset set at T0 so that the video ends 6 s on: the lock says `over` 5 s later. */
  function pastTheEnd() {
    const reports = [
      report(300, 'settling', { command: command(8, 'seek', 'offset-changed', 1338.03) }),
      report(1_500, 'locked', { driftMs: 5 }),
      report(5_000, 'over', { command: command(9, 'stop', 'over') }),
    ];
    const observations = [
      seen(4_800, { seq: 8, videoTime: 1342.4 }, 5),
      seen(5_014, { seq: 9, state: 'unstarted', videoTime: 0 }, null),
      seen(5_016, { seq: 9, state: 'cued', videoTime: 0 }, null),
      seen(6_016, { seq: 9, state: 'cued', videoTime: 0 }, null),
    ];
    return { reports, observations, span: { from: T0, to: T0 + 7_000 } };
  }

  it('times the end and the stop', () => {
    const { reports, observations, span } = pastTheEnd();
    const numbers = overNumbers(observations, reports, span);
    expect(numbers).toEqual({
      msToOver: 5_000,
      msToStopped: 14,
      playedMeanwhile: false,
      // At 5 s the video was at 1342.6 s, a second before the 1343.6 s the player gave.
      msBeforeEnd: 1_000,
      durationSeconds: 1343.6,
      commands: [
        [300, 'seek', 'offset-changed', 1338.03],
        [5_000, 'stop', 'over', null],
      ],
      waited: false,
    });
    expect(judgeOver(numbers)).toEqual(passed);
  });

  it('fails a lock that never says the video is over', () => {
    const { reports, observations, span } = pastTheEnd();
    const numbers = overNumbers(observations, reports.slice(0, 2), span);
    expect(numbers.msToOver).toBeNull();
    expect(judgeOver(numbers).failures).toEqual(['not-over-past-the-video-end']);
  });

  it('proves nothing of a lock that YouTube has not told how long the video is', () => {
    const { reports, span } = pastTheEnd();
    const judge = (observations: Observation[]) =>
      judgeOver(overNumbers(observations, reports.slice(0, 1), span));
    expect(judge(waiting(310, 7_000, 8))).toEqual({
      failures: [],
      environment: ['slow-network-after-video-over'],
    });
    // One that waited and then plays past the end has told.
    expect(judge([...waiting(310, 2_310, 8), seen(2_600, { seq: 8 }, 5)]).failures).toEqual([
      'not-over-past-the-video-end',
    ]);
  });

  it('fails a player that plays on past the end, or stops late', () => {
    const { reports, observations, span } = pastTheEnd();
    const played = overNumbers([...observations, seen(6_500, { seq: 9 }, null)], reports, span);
    expect(played.playedMeanwhile).toBe(true);
    expect(judgeOver(played).failures).toEqual(['kept-playing-past-the-video-end']);
    // Stopping takes nothing from YouTube, so a wait does not excuse it.
    const late = { ...played, playedMeanwhile: false, msToStopped: 1_500, waited: true };
    expect(judgeOver(late).failures).toEqual(['kept-playing-past-the-video-end']);
  });
});

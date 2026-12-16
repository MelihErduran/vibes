import { describe, expect, it } from 'vitest';
import type { Match } from '@shared/match';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type { HostStatus, NumberedCommand, PlayerState } from '@shared/player-protocol';
import type { SyncReport } from '@shared/sync';
import {
  INITIAL_SYNC_VIEW,
  SYNC_REPORT_INTERVAL_MS,
  createSyncDriver,
  isTargetFailed,
  reportCommand,
  syncTargetOf,
  type SyncInputs,
  type SyncTimers,
} from './sync-driver';
import type { SyncInput, SyncState, SyncStep, SyncTarget } from './sync-engine';

// Made-up track and videos.
const T0 = Date.UTC(2026, 11, 15, 20);
const TRACK = 'spotify:track:0TestTrack000000000000a';
const VIDEO = 'VIDEO000001';
const OTHER = 'VIDEO000002';

const TARGET: SyncTarget = {
  trackUri: TRACK,
  videoId: VIDEO,
  offsetSeconds: 4.5,
  durationSeconds: 240,
  loose: false,
};

function song(position: number, atMs = 0): NowPlayingSnapshot {
  return {
    playback: {
      status: 'track',
      track: {
        uri: TRACK,
        kind: 'track',
        name: 'Song',
        artist: 'Artist',
        album: 'Album',
        albumArtist: 'Artist',
        durationSeconds: 200,
        artworkUrl: null,
      },
      anchor: { position, at: T0 + atMs, playing: true },
    },
    lastEvent: null,
  };
}

const INPUTS: SyncInputs = {
  ready: true,
  onScreen: true,
  target: TARGET,
  nowPlaying: song(60),
  outputLatencySeconds: 0.2,
  failed: false,
};

function status(seq: number, state: PlayerState, videoTime: number, atMs: number): HostStatus {
  return { seq, state, videoTime, duration: 240, muted: true, sampledAt: T0 + atMs };
}

/** A clock and timers that move only when told to. */
class ManualTime implements SyncTimers {
  nowMs = T0;
  private pending = new Map<number, { at: number; run: () => void }>();
  private counter = 0;

  readonly now = (): number => this.nowMs;

  set(run: () => void, delayMs: number): unknown {
    const handle = ++this.counter;
    this.pending.set(handle, { at: this.nowMs + delayMs, run });
    return handle;
  }

  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }

  /** How many timers are set. */
  get armed(): number {
    return this.pending.size;
  }

  /** Moves the clock to `atMs` after T0, running every timer due on the way. */
  advanceTo(atMs: number): void {
    const end = T0 + atMs;
    for (;;) {
      const due = [...this.pending.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort(([, a], [, b]) => a.at - b.at)[0];
      if (due === undefined) break;
      const [handle, timer] = due;
      this.pending.delete(handle);
      this.nowMs = Math.max(this.nowMs, timer.at);
      timer.run();
    }
    this.nowMs = end;
  }
}

/** A fake engine: records what it is given and answers from a script, the last answer again. */
function scriptedEngine(answers: Partial<SyncStep>[]) {
  const inputs: SyncInput[] = [];
  let calls = 0;
  const step = (state: SyncState, input: SyncInput): SyncStep => {
    inputs.push(input);
    const answer = answers[Math.min(calls, answers.length - 1)] ?? {};
    calls += 1;
    return { state, phase: 'idle', command: null, wakeAtMs: null, driftMs: null, ...answer };
  };
  return { step, inputs };
}

/** The outlets, recording what they were sent. */
function outlets() {
  const sent: NumberedCommand[] = [];
  const reports: SyncReport[] = [];
  return {
    sent,
    reports,
    outlets: {
      send: (command: NumberedCommand) => sent.push(command),
      report: (report: SyncReport) => reports.push(report),
    },
  };
}

describe('syncTargetOf', () => {
  const matched: Match = {
    status: 'matched',
    trackUri: TRACK,
    video: {
      videoId: VIDEO,
      title: null,
      channelTitle: null,
      durationSeconds: 213,
      kind: 'music-video',
      score: 90,
      confidence: 0.8,
      reasons: [],
      sources: ['youtube-search'],
    },
    index: 0,
    count: 1,
    pinned: false,
    cached: false,
    offset: { seconds: -1.5, origin: 'user' },
  };

  it('is the matched video with its offset and the duration the resolver knows', () => {
    expect(syncTargetOf(matched)).toEqual({
      trackUri: TRACK,
      videoId: VIDEO,
      offsetSeconds: -1.5,
      durationSeconds: 213,
      loose: false,
    });
    expect(syncTargetOf({ ...matched, offset: { seconds: 0, origin: 'loose' } })).toMatchObject({
      offsetSeconds: 0,
      loose: true,
    });
  });

  it('is nothing for a track without a video', () => {
    expect(syncTargetOf({ status: 'none' })).toBeNull();
    expect(syncTargetOf({ status: 'resolving', trackUri: TRACK, stage: 'search' })).toBeNull();
    expect(
      syncTargetOf({ status: 'no-match', trackUri: TRACK, reason: 'offline', detail: null }),
    ).toBeNull();
  });
});

describe('isTargetFailed', () => {
  it('is true only for an error about the video to show', () => {
    expect(isTargetFailed({ code: 150, videoId: VIDEO }, TARGET)).toBe(true);
    expect(isTargetFailed({ code: 153, videoId: VIDEO }, TARGET)).toBe(true);
    expect(isTargetFailed({ code: 150, videoId: OTHER }, TARGET)).toBe(false);
    expect(isTargetFailed({ code: 150, videoId: null }, TARGET)).toBe(false);
    expect(isTargetFailed(null, TARGET)).toBe(false);
    expect(isTargetFailed({ code: 150, videoId: VIDEO }, null)).toBe(false);
  });
});

describe('reportCommand', () => {
  it('gives a load and a seek with their time in the video, and never the video id', () => {
    const load = reportCommand({
      seq: 1,
      command: { type: 'load', videoId: VIDEO, startSeconds: 64.78 },
      reason: 'load',
    });
    expect(load).toEqual({ seq: 1, type: 'load', reason: 'load', seconds: 64.78 });
    expect(JSON.stringify(load)).not.toContain(VIDEO);
    expect(
      reportCommand({ seq: 2, command: { type: 'seek', seconds: 3 }, reason: 'drift' }),
    ).toEqual({ seq: 2, type: 'seek', reason: 'drift', seconds: 3 });
  });

  it('gives the other commands without a time', () => {
    for (const type of ['play', 'pause', 'stop'] as const) {
      expect(reportCommand({ seq: 3, command: { type }, reason: 'off-screen' })).toEqual({
        seq: 3,
        type,
        reason: 'off-screen',
        seconds: null,
      });
    }
  });
});

describe('createSyncDriver', () => {
  it('decides nothing before it is started and has been given its inputs', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{ phase: 'loading' }]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    driver.update(INPUTS);
    driver.status(status(0, 'unstarted', 0, 0));
    expect(engine.inputs).toEqual([]);

    const started = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    started.start(outlets().outlets);
    expect(engine.inputs).toEqual([]);
    started.update(INPUTS);
    expect(engine.inputs).toHaveLength(1);
  });

  it('steps when started with what it was given meanwhile, the last status included', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{}]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    driver.update(INPUTS);
    driver.status(status(0, 'unstarted', 0, 0));
    time.advanceTo(40);
    driver.start(outlets().outlets);
    expect(engine.inputs).toEqual([
      { ...INPUTS, nowMs: T0 + 40, status: status(0, 'unstarted', 0, 0) },
    ]);
  });

  it('hands the engine every status, one by one and in order, at the time it arrives', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{}]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    driver.start(outlets().outlets);
    driver.update(INPUTS);
    // A seek's outcome: `playing`, a short `buffering`, `playing` again, a few ms apart.
    const reports = [
      status(4, 'playing', 61, 1000),
      status(4, 'buffering', 61.02, 1005),
      status(4, 'playing', 61.3, 1010),
    ];
    for (const [i, report] of reports.entries()) {
      time.advanceTo(1000 + 5 * i);
      driver.status(report);
    }
    expect(engine.inputs.slice(1).map((input) => [input.nowMs - T0, input.status])).toEqual([
      [1000, reports[0]],
      [1005, reports[1]],
      [1010, reports[2]],
    ]);
  });

  it('steps on every change of input, with the latest status', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{}]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    driver.start(outlets().outlets);
    driver.update(INPUTS);
    driver.status(status(1, 'playing', 64.3, 0));
    driver.update({ ...INPUTS, onScreen: false });
    expect(engine.inputs.at(-1)).toEqual({
      ...INPUTS,
      onScreen: false,
      nowMs: T0,
      status: status(1, 'playing', 64.3, 0),
    });
  });

  it('posts the command the engine decided, with its number and nothing else', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([
      {
        phase: 'loading',
        command: { seq: 7, command: { type: 'seek', seconds: 12 }, reason: 'drift' },
      },
      {},
    ]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    const out = outlets();
    driver.start(out.outlets);
    driver.update(INPUTS);
    driver.update(INPUTS);
    expect(out.sent).toEqual([{ seq: 7, command: { type: 'seek', seconds: 12 } }]);
  });

  it('wakes the engine when it asked, and only then', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{ wakeAtMs: T0 + 500 }, { wakeAtMs: T0 + 500 }, {}]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    driver.start(outlets().outlets);
    driver.update(INPUTS);
    time.advanceTo(200);
    driver.status(status(1, 'playing', 64, 200)); // asks for the same time: one timer still
    expect(time.armed).toBe(1);
    time.advanceTo(499);
    expect(engine.inputs).toHaveLength(2);
    time.advanceTo(500);
    expect(engine.inputs.map((input) => input.nowMs - T0)).toEqual([0, 200, 500]);
    expect(time.armed).toBe(0);
  });

  it('moves the timer when the engine asks for another time, and drops it for none', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{ wakeAtMs: T0 + 500 }, { wakeAtMs: T0 + 300 }, {}]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    driver.start(outlets().outlets);
    driver.update(INPUTS);
    driver.update(INPUTS);
    expect(time.armed).toBe(1);
    time.advanceTo(300);
    expect(engine.inputs.map((input) => input.nowMs - T0)).toEqual([0, 0, 300]);
    time.advanceTo(1000);
    expect(engine.inputs).toHaveLength(3);
  });

  it('turns the timer off when stopped, and sends nothing until started again', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([
      { wakeAtMs: T0 + 500 },
      { command: { seq: 1, command: { type: 'play' }, reason: 'song-resumed' } },
    ]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    const out = outlets();
    driver.start(out.outlets);
    driver.update(INPUTS);
    driver.stop();
    expect(time.armed).toBe(0);
    time.advanceTo(1000);
    driver.update({ ...INPUTS, onScreen: false });
    driver.status(status(0, 'paused', 64, 1000));
    expect(engine.inputs).toHaveLength(1);
    expect(out.sent).toEqual([]);

    driver.start(out.outlets);
    expect(engine.inputs).toHaveLength(2);
    expect(out.sent).toEqual([{ seq: 1, command: { type: 'play' } }]);
  });

  it('publishes the phase, the drift and the last command, and says when they change', () => {
    const time = new ManualTime();
    const load = { type: 'load', videoId: VIDEO, startSeconds: 64.78 } as const;
    const engine = scriptedEngine([
      { phase: 'loading', command: { seq: 1, command: load, reason: 'load' } },
      { phase: 'settling' },
      { phase: 'settling' },
      { phase: 'locked', driftMs: 12 },
    ]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    let changes = 0;
    driver.subscribe(() => (changes += 1));
    expect(driver.view()).toBe(INITIAL_SYNC_VIEW);
    driver.start(outlets().outlets);
    driver.update(INPUTS);
    const loading = driver.view();
    expect(loading).toEqual({
      phase: 'loading',
      videoId: VIDEO,
      driftMs: null,
      lastCommand: { seq: 1, type: 'load', reason: 'load', seconds: 64.78, at: T0 },
    });
    time.advanceTo(400);
    driver.update(INPUTS);
    const settling = driver.view();
    expect(settling).toEqual({ ...loading, phase: 'settling' });
    driver.update(INPUTS);
    expect(driver.view()).toBe(settling); // nothing changed: the same object, no call
    driver.update(INPUTS);
    expect(driver.view()).toEqual({ ...settling, phase: 'locked', driftMs: 12 });
    expect(changes).toBe(3);
  });

  it('stops calling a listener that stopped listening', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{ phase: 'loading' }]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    let changes = 0;
    const stopListening = driver.subscribe(() => (changes += 1));
    stopListening();
    driver.start(outlets().outlets);
    driver.update(INPUTS);
    expect(changes).toBe(0);
  });

  it('reports every command and every change of phase, and a steady lock once a second', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([
      { phase: 'idle' },
      {
        phase: 'loading',
        command: {
          seq: 1,
          command: { type: 'load', videoId: VIDEO, startSeconds: 64.78 },
          reason: 'load',
        },
      },
      { phase: 'loading' },
      { phase: 'settling' },
      { phase: 'locked', driftMs: 30 },
      { phase: 'locked', driftMs: 25 },
      { phase: 'locked', driftMs: 20 },
      { phase: 'locked', driftMs: 18 },
      {
        phase: 'settling',
        command: { seq: 2, command: { type: 'seek', seconds: 80 }, reason: 'song-seeked' },
      },
      { phase: 'settling' },
    ]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    const out = outlets();
    driver.start(out.outlets);
    for (const atMs of [0, 10, 100, 400, 1200, 1700, 2199, 2200, 2300, 2400]) {
      time.advanceTo(atMs);
      driver.update(INPUTS);
    }
    const common = { offsetMs: 4500, latencyMs: 200 };
    expect(out.reports).toEqual([
      { at: T0, phase: 'idle', driftMs: null, ...common, command: null },
      {
        at: T0 + 10,
        phase: 'loading',
        driftMs: null,
        ...common,
        command: { seq: 1, type: 'load', reason: 'load', seconds: 64.78 },
      },
      { at: T0 + 400, phase: 'settling', driftMs: null, ...common, command: null },
      { at: T0 + 1200, phase: 'locked', driftMs: 30, ...common, command: null },
      { at: T0 + 2200, phase: 'locked', driftMs: 18, ...common, command: null },
      {
        at: T0 + 2300,
        phase: 'settling',
        driftMs: null,
        ...common,
        command: { seq: 2, type: 'seek', reason: 'song-seeked', seconds: 80 },
      },
    ]);
    expect(JSON.stringify(out.reports)).not.toContain(VIDEO);
    expect(SYNC_REPORT_INTERVAL_MS).toBe(1000);
  });

  it('reports no offset when there is no video, and whole milliseconds otherwise', () => {
    const time = new ManualTime();
    const engine = scriptedEngine([{ phase: 'idle' }, { phase: 'loading' }]);
    const driver = createSyncDriver({ now: time.now, timers: time, step: engine.step });
    const out = outlets();
    driver.start(out.outlets);
    driver.update({ ...INPUTS, target: null, outputLatencySeconds: 0 });
    driver.update({
      ...INPUTS,
      target: { ...TARGET, offsetSeconds: -0.0004 },
      outputLatencySeconds: 0.1234,
    });
    expect(out.reports.map(({ offsetMs, latencyMs }) => [offsetMs, latencyMs])).toEqual([
      [null, 0],
      [0, 123],
    ]);
    expect(Object.is(out.reports[1]?.offsetMs, 0)).toBe(true);
  });
});

describe('createSyncDriver with the real engine', () => {
  it('loads the video once, numbered 1, through a StrictMode remount', () => {
    const time = new ManualTime();
    const driver = createSyncDriver({ now: time.now, timers: time });
    const out = outlets();
    // What React's StrictMode does to the hook's effects in development: set up, clean up, and
    // set up again, with the same inputs.
    driver.start(out.outlets);
    driver.update(INPUTS);
    driver.stop();
    driver.start(out.outlets);
    driver.update(INPUTS);
    expect(out.sent).toHaveLength(1);
    expect(out.sent[0]).toMatchObject({ seq: 1, command: { type: 'load', videoId: VIDEO } });
    expect(driver.view().phase).toBe('loading');
  });

  it('numbers its commands 1, 2, 3 without a gap, as the host expects', () => {
    const time = new ManualTime();
    const driver = createSyncDriver({ now: time.now, timers: time });
    const out = outlets();
    driver.start(out.outlets);
    driver.update(INPUTS);
    time.advanceTo(1000);
    driver.update({ ...INPUTS, onScreen: false });
    time.advanceTo(2000);
    driver.update({ ...INPUTS, target: null });
    expect(out.sent.map(({ seq, command }) => [seq, command.type])).toEqual([
      [1, 'load'],
      [2, 'pause'],
      [3, 'stop'],
    ]);
  });

  it('sends nothing while the host or the settings are not ready', () => {
    const time = new ManualTime();
    const driver = createSyncDriver({ now: time.now, timers: time });
    const out = outlets();
    driver.start(out.outlets);
    driver.update({ ...INPUTS, ready: false });
    time.advanceTo(5000);
    expect(out.sent).toEqual([]);
    expect(driver.view().phase).toBe('idle');
  });
});

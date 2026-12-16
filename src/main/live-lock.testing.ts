/**
 * Made-up runs of the live check (scripts/live-check.mjs) for the tests of its sync-lock half
 * (scripts/live-lock.mjs, live-lock.test.ts): the steps as run.json has them, and the trace
 * lines the app would write, from a Spotify that does what each step tells it and a sync lock
 * that follows it. Test support only: nothing in the app imports it, and nothing in it is about
 * a real track. Tracks are numbers, as in the trace.
 *
 * The world is simple on purpose, but its timings are the measured ones, so that the live
 * check's own expectations hold for it too:
 *
 * - Spotify is read every 250 ms while playing and every 500 ms while paused, and 70 ms after a
 *   command (its notification wakes the reader, D-027). After play, a seek or a track change its
 *   position stands still for `stallMs` (D-027).
 * - The app's clock reports an event at the first reading that shows a change, and the lock acts
 *   10 ms later. After a load, a play or a seek the player says `buffering` for 280 ms with its
 *   clock standing still, and is `playing` again after it (D-040).
 * - The player reports every 250 ms and at each change of state; the trace keeps a report when
 *   the state changes and otherwise one a second (status-reports.ts). The lock reports each
 *   command, and once a second while it is locked (sync-driver.ts).
 * - Killing the helper leaves 1.2 s without readings (D-027). Freezing the app leaves none until
 *   the thaw, and what the page reported meanwhile reaches the trace only after it: the main
 *   process writes the trace, and only it and the helper are frozen.
 *
 * The lock here is a stand-in, not the real engine: it does what the real one should, and the
 * options make it do worse.
 */

/** Where the made-up run starts, in epoch milliseconds. Times in options are after this. */
export const T0 = 1_800_000_000_000;

export interface TraceLine {
  trace: string;
  t: number;
  [field: string]: unknown;
}

export interface RunCommand {
  step: string;
  verb: string;
  ok: boolean;
  t0: number;
  t1: number;
  arg: number | null;
  [field: string]: unknown;
}

export interface RunStep {
  id: string;
  title: string;
  start: number;
  end: number;
  commands: RunCommand[];
  marks: Record<string, unknown>;
}

export interface MadeUpRun {
  steps: RunStep[];
  trace: TraceLine[];
}

/**
 * What a step does: a command to Spotify; `ends`, the song ending by itself (the next track
 * starts, and no command is sent); `kill`, the helper killed; `freeze`, the app frozen for `arg`
 * ms.
 */
export type Verb = 'play' | 'pause' | 'seekBy' | 'next' | 'ends' | 'kill' | 'freeze';

export interface StepPlan {
  id: string;
  title: string;
  ms: number;
  verb?: Verb;
  arg?: number;
}

export interface WorldOptions {
  /** How far ahead of where it should be the video is (ms): 0 for a lock that is right. */
  driftMs?: number;
  /** What the lock reports as its drift, less the true drift: the song clock's error. */
  lockErrorMs?: number;
  /** After the play in this step, the lock resumes the video this much later. */
  lateResume?: { step: string; ms: number };
  /** The lock does not pause the video when the song pauses in this step. */
  missingPause?: string;
  /** The window cannot be seen from `from` to `to` (ms after T0); the song is playing then. */
  covered?: { from: number; to: number };
  /** No player and no sync lines at all: the app showed no video. */
  noVideo?: boolean;
  /** How long Spotify's position stands still after play, a seek or a track change. */
  stallMs?: number;
  /** The player reports `ended` once, at this time (ms after T0). */
  endedAt?: number;
}

/** The steps of a short live check, with the ids live-check.mjs gives them. */
export const SHORT_RUN: readonly StepPlan[] = [
  { id: 'A', title: 'Start the app', ms: 4_000 },
  { id: 'B', title: 'Paused baseline', ms: 6_000 },
  { id: 'C', title: 'play', ms: 3_000, verb: 'play' },
  { id: 'D', title: 'Steady play, 27 s', ms: 27_000 },
  { id: 'E', title: 'Seek forward 30 s while playing', ms: 4_000, verb: 'seekBy', arg: 30 },
  { id: 'G', title: 'pause', ms: 4_500, verb: 'pause' },
  { id: 'H1', title: 'Seek forward 10 s while paused', ms: 3_000, verb: 'seekBy', arg: 10 },
  { id: 'I', title: 'play', ms: 3_500, verb: 'play' },
  { id: 'J2', title: 'Natural track change', ms: 4_000, verb: 'ends' },
  { id: 'K', title: 'next track', ms: 3_000, verb: 'next' },
  { id: 'M', title: 'Kill the helper while playing', ms: 10_000, verb: 'kill' },
  {
    id: 'N',
    title: 'Freeze the app and its helper for 10 s',
    ms: 16_000,
    verb: 'freeze',
    arg: 10_000,
  },
];

/** How long the helper's readings stop when it is killed (D-027: they resumed after 1.22 s). */
const HELPER_RESTART_MS = 1_200;

/** The song as Spotify plays it from `at`; its position moves from `movesFrom` on. */
interface Phase {
  at: number;
  playing: boolean;
  position: number;
  track: number;
  movesFrom: number;
}

function positionOf(phase: Phase, t: number): number {
  return phase.playing ? phase.position + Math.max(0, t - phase.movesFrom) / 1000 : phase.position;
}

/** What Spotify does at `t1` for a command; `from` is the position read just before it. */
function phaseAfter(
  verb: Verb,
  now: Phase,
  t1: number,
  from: number,
  arg: number,
  stallMs: number,
): Phase {
  switch (verb) {
    case 'play':
      return { ...now, at: t1, playing: true, position: from, movesFrom: t1 + stallMs };
    case 'pause':
      return { ...now, at: t1, playing: false, position: positionOf(now, t1) };
    case 'seekBy':
      return { ...now, at: t1, position: from + arg, movesFrom: t1 + (now.playing ? stallMs : 0) };
    case 'next':
    case 'ends':
      return { ...now, at: t1, position: 0, track: now.track + 1, movesFrom: t1 + stallMs };
    case 'kill':
    case 'freeze':
      return now;
  }
}

/** A stretch of the player in one state, with its time as a function of the wall clock. */
interface Segment {
  from: number;
  state: string;
  time: (t: number) => number;
  /** Playing where the lock put it, so that the lock reports itself locked. */
  locked: boolean;
}

interface LockCommand {
  at: number;
  type: string;
  reason: string;
  seconds: number | null;
  phase: string;
}

const SONG_SECONDS = 240;
/** The fixed video is about 22 minutes long. */
const VIDEO_SECONDS = 1_300;
const COLD_LOAD_MS = 980;
const BUFFERING_MS = 280;

const round3 = (value: number): number => Math.round(value * 1000) / 1000;

export function madeUpRun(
  plans: readonly StepPlan[] = SHORT_RUN,
  options: WorldOptions = {},
): MadeUpRun {
  const stallMs = options.stallMs ?? 200;
  const driftS = (options.driftMs ?? 0) / 1000;
  const lines: TraceLine[] = [];
  const line = (trace: string, t: number, fields: Record<string, unknown>): void => {
    lines.push({ trace, t: T0 + t, ...fields });
  };

  // The steps, and what Spotify does at each.
  const first: Phase = { at: 0, playing: false, position: 30, track: 1, movesFrom: 0 };
  const phases: Phase[] = [first];
  const phaseAt = (t: number): Phase => phases.filter((p) => p.at <= t).at(-1) ?? first;
  const steps: RunStep[] = [];
  /** No readings in these: the helper killed, the app frozen. */
  const gaps: { from: number; to: number }[] = [];
  /** The app frozen: lines written in these are written at their end. */
  const freezes: { from: number; to: number }[] = [];
  let start = 0;
  for (const plan of plans) {
    const step: RunStep = {
      id: plan.id,
      title: plan.title,
      start: T0 + start,
      end: T0 + start + plan.ms,
      commands: [],
      marks: {},
    };
    if (plan.verb === 'kill') {
      const t1 = start + 5;
      step.commands.push({
        step: plan.id,
        verb: 'kill-helper',
        signal: 'SIGKILL',
        ok: true,
        t0: T0 + t1 - 1,
        t1: T0 + t1,
        arg: null,
      });
      step.marks = { helpers: [4243], killAt: T0 + t1, steadyFrom: T0 + t1 + 6_000 };
      gaps.push({ from: t1, to: t1 + HELPER_RESTART_MS });
      line('source', t1 + 5, { message: 'the helper exited (SIGKILL); starting it again' });
    } else if (plan.verb === 'freeze') {
      const stop = start + 5;
      const cont = stop + (plan.arg ?? 10_000);
      const signal = { processes: 2, ok: true, arg: null };
      step.commands.push(
        {
          step: plan.id,
          verb: 'freeze',
          signal: 'SIGSTOP',
          ...signal,
          t0: T0 + stop - 1,
          t1: T0 + stop,
        },
        {
          step: plan.id,
          verb: 'thaw',
          signal: 'SIGCONT',
          ...signal,
          t0: T0 + cont - 1,
          t1: T0 + cont,
        },
      );
      step.marks = {
        spotifyBefore: 'playing',
        helpers: [4243],
        stopAt: T0 + stop,
        contAt: T0 + cont,
        spotifyAfter: 'playing',
      };
      gaps.push({ from: stop, to: cont + 60 });
      freezes.push({ from: stop, to: cont });
    } else if (plan.verb === 'ends') {
      phases.push(phaseAfter('ends', phaseAt(start + 5), start + 5, 0, 0, stallMs));
    } else if (plan.verb !== undefined) {
      const t0 = start;
      const t1 = start + 5;
      const now = phaseAt(t1);
      const from = positionOf(now, t0);
      const command: RunCommand = {
        step: plan.id,
        verb: plan.verb,
        ok: true,
        t0: T0 + t0,
        t1: T0 + t1,
        arg: plan.arg ?? null,
      };
      // What the controller answers: the position it read first, and where it sent Spotify.
      if (plan.verb === 'seekBy') Object.assign(command, { from, to: from + (plan.arg ?? 0) });
      if (plan.verb === 'next') command.positionBefore = from;
      phases.push(phaseAfter(plan.verb, now, t1, from, plan.arg ?? 0, stallMs));
      step.commands.push(command);
    }
    steps.push(step);
    start += plan.ms;
  }
  const runEnd = start;

  // The app starts, and its window is seen.
  line('app', 100, { event: 'ready', packaged: false, pid: 4242 });
  line('window', 600, { shown: true });
  const covered = options.covered;
  if (covered !== undefined) {
    line('window', covered.from, { shown: false });
    line('window', covered.to, { shown: true });
  }

  // Spotify's readings, and the events the app's clock reports from them.
  for (const [index, phase] of phases.entries()) {
    const until = phases[index + 1]?.at ?? runEnd;
    const read = index === 0 ? 300 : phase.at + 70;
    for (let at = read; at < until; at += phase.playing ? 250 : 500) {
      if (gaps.some((g) => at > g.from && at < g.to)) continue;
      line('sample', at + 2, {
        kind: 'track',
        state: phase.playing ? 'playing' : 'paused',
        position: round3(positionOf(phase, at)),
        at: T0 + at,
        track: phase.track,
      });
    }
    const previous = phases[index - 1];
    const push = (type: string): void => {
      line('push', read + 4, {
        status: 'track',
        track: phase.track,
        anchor: {
          position: round3(positionOf(phase, read)),
          at: T0 + read,
          playing: phase.playing,
        },
        lastEvent: { type, at: T0 + read },
      });
    };
    if (previous === undefined) {
      line('clock', read + 2, { event: 'found', at: T0 + read });
      line('clock', read + 3, {
        event: 'track',
        at: T0 + read,
        track: phase.track,
        previous: null,
        kind: 'track',
        durationSeconds: SONG_SECONDS,
      });
      push('track');
    } else if (phase.track !== previous.track) {
      line('clock', read + 3, {
        event: 'track',
        at: T0 + read,
        track: phase.track,
        previous: previous.track,
        kind: 'track',
        durationSeconds: SONG_SECONDS,
      });
      push('track');
    } else if (phase.playing !== previous.playing) {
      const event = phase.playing ? 'play' : 'pause';
      line('clock', read + 3, {
        event,
        at: T0 + read,
        position: round3(positionOf(phase, read)),
      });
      push(event);
    } else {
      line('clock', read + 3, {
        event: 'seek',
        at: T0 + read,
        from: round3(positionOf(previous, read)),
        to: round3(positionOf(phase, read)),
      });
      push('seek');
    }
  }

  if (options.noVideo === true) return { steps, trace: sorted(thawed(lines, freezes)) };

  // The lock and the player.
  const commands: LockCommand[] = [];
  const segments: Segment[] = [];
  const send = (
    at: number,
    type: string,
    reason: string,
    seconds: number | null,
    phase: string,
  ): void => {
    commands.push({ at, type, reason, seconds, phase });
  };
  const videoAt = (t: number): number => {
    const segment = segments.filter((s) => s.from <= t).at(-1);
    return segment === undefined ? 0 : segment.time(t);
  };
  /** Playing where the song is (and `driftS` ahead), by the phase Spotify is in at `from`. */
  const following = (from: number): Segment => {
    const phase = phaseAt(from);
    return { from, state: 'playing', time: (t) => positionOf(phase, t) + driftS, locked: true };
  };
  const still = (from: number, state: string, at: number): Segment => ({
    from,
    state,
    time: () => at,
    locked: false,
  });
  /** A load, play or seek while playing: buffering with the clock standing, then playing. */
  const move = (at: number): void => {
    segments.push(still(at + 10, 'buffering', videoAt(at + 10)));
    segments.push(following(at + BUFFERING_MS));
  };

  // A paused song when the window is first seen: load, play once, pause (D-040).
  const frame = 30 + driftS;
  send(700, 'load', 'load', frame, 'paused');
  segments.push(still(710, 'unstarted', 0));
  segments.push(still(720, 'buffering', frame));
  const playedAt = 700 + COLD_LOAD_MS;
  segments.push({
    from: playedAt,
    state: 'playing',
    time: (t) => frame + (t - playedAt) / 1000,
    locked: false,
  });
  send(playedAt + 10, 'pause', 'song-paused', null, 'paused');
  segments.push(still(playedAt + 20, 'paused', videoAt(playedAt + 20)));

  // What happens after: the song's events and the window, in order.
  type Happening =
    | { at: number; kind: 'song'; index: number }
    | { at: number; kind: 'cover' }
    | { at: number; kind: 'uncover' };
  const happenings: Happening[] = phases
    .slice(1)
    .map((p, i) => ({ at: p.at + 70, kind: 'song' as const, index: i + 1 }));
  if (covered !== undefined) {
    happenings.push({ at: covered.from, kind: 'cover' }, { at: covered.to, kind: 'uncover' });
  }
  happenings.sort((a, b) => a.at - b.at);
  const stepOf = (t: number): string | undefined =>
    steps.find((s) => T0 + t >= s.start && T0 + t < s.end)?.id;
  let seen = true;
  for (const happening of happenings) {
    const e = happening.at;
    if (happening.kind === 'cover') {
      seen = false;
      send(e + 10, 'pause', 'off-screen', null, 'off-screen');
      segments.push(still(e + 20, 'paused', videoAt(e + 20)));
      continue;
    }
    if (happening.kind === 'uncover') {
      seen = true;
      if (phaseAt(e).playing) {
        send(e + 10, 'play', 'on-screen', null, 'settling');
        send(e + 20, 'seek', 'on-screen', positionOf(phaseAt(e), e + 300) + driftS, 'settling');
        move(e + 20);
      }
      continue;
    }
    const phase = phases[happening.index];
    const previous = phases[happening.index - 1];
    if (!seen || phase === undefined || previous === undefined) continue;
    if (phase.track !== previous.track || (phase.playing && previous.playing)) {
      send(e + 10, 'seek', 'song-seeked', positionOf(phase, e + 300) + driftS, 'settling');
      move(e + 10);
    } else if (phase.playing) {
      const { lateResume } = options;
      const late = lateResume !== undefined && lateResume.step === stepOf(e) ? lateResume.ms : 0;
      send(e + 10 + late, 'play', 'song-resumed', null, 'settling');
      move(e + 10 + late);
    } else if (previous.playing) {
      if (options.missingPause === stepOf(e)) {
        const at = videoAt(e);
        segments.push({
          from: e,
          state: 'playing',
          time: (t) => at + (t - e) / 1000,
          locked: false,
        });
        continue;
      }
      send(e + 10, 'pause', 'song-paused', null, 'paused');
      const pausedAt = videoAt(e + 20);
      segments.push(still(e + 20, 'paused', pausedAt));
      const target = phase.position + driftS;
      if (Math.abs(pausedAt - target) > 0.1) {
        send(e + 300, 'seek', 'song-paused', target, 'paused');
        segments.push(still(e + 310, 'paused', target));
      }
    } else {
      send(e + 10, 'seek', 'song-paused', phase.position + driftS, 'paused');
      segments.push(still(e + 20, 'paused', phase.position + driftS));
    }
  }
  segments.sort((a, b) => a.from - b.from);
  // Numbered in the order sent, as the engine numbers them.
  commands.sort((a, b) => a.at - b.at);
  const seqOf = (c: LockCommand): number => commands.indexOf(c) + 1;

  // The lock's lines: each command, and once a second while it is locked.
  for (const c of commands) {
    line('sync', c.at + 2, {
      at: T0 + c.at,
      phase: c.phase,
      driftMs: null,
      offsetMs: 0,
      latencyMs: 0,
      command: { seq: seqOf(c), type: c.type, reason: c.reason, seconds: c.seconds },
    });
  }
  const lockDriftMs = Math.round(options.driftMs ?? 0) + (options.lockErrorMs ?? 0);
  for (const [index, segment] of segments.entries()) {
    if (!segment.locked) continue;
    const until = segments[index + 1]?.from ?? runEnd;
    for (let at = segment.from + 1_000; at < until; at += 1_000) {
      if (!phaseAt(at).playing) break;
      line('sync', at + 2, {
        at: T0 + at,
        phase: 'locked',
        driftMs: lockDriftMs,
        offsetMs: 0,
        latencyMs: 0,
        command: null,
      });
    }
  }

  // The player's reports, as the trace keeps them.
  const reportTimes = new Set<number>(segments.map((s) => s.from));
  for (let at = 710; at < runEnd; at += 250) reportTimes.add(at);
  let kept: { state: string; at: number } | null = null;
  let endedAt = options.endedAt;
  for (const at of [...reportTimes].sort((a, b) => a - b)) {
    const segment = segments.filter((s) => s.from <= at).at(-1);
    if (segment === undefined) continue;
    const ended = endedAt !== undefined && at >= endedAt;
    if (ended) endedAt = undefined;
    const state = ended ? 'ended' : segment.state;
    if (kept !== null && kept.state === state && at - kept.at < 1_000) continue;
    kept = { state, at };
    const last = commands.filter((c) => c.at < at).at(-1);
    const seq = last === undefined ? 0 : seqOf(last);
    line('player', at + 3, {
      kind: 'status',
      seq,
      state,
      videoTime: round3(Math.max(0, segment.time(at))),
      duration: VIDEO_SECONDS,
      sampledAt: T0 + at,
    });
  }
  return { steps, trace: sorted(thawed(lines, freezes)) };
}

/**
 * Lines that would have been written while the app was frozen are written just after the thaw,
 * in the order they were made.
 */
function thawed(lines: TraceLine[], freezes: readonly { from: number; to: number }[]): TraceLine[] {
  return lines.map((l) => {
    const freeze = freezes.find((f) => l.t > T0 + f.from && l.t < T0 + f.to);
    if (freeze === undefined) return l;
    return { ...l, t: T0 + freeze.to + 2 + Math.floor((l.t - T0 - freeze.from) / 100) };
  });
}

/** In the order written: by `t`, keeping the order of lines written at the same moment. */
function sorted(lines: TraceLine[]): TraceLine[] {
  return lines
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.t - b.l.t || a.i - b.i)
    .map((x) => x.l);
}

/** What run.json holds for a made-up run, `lock` set as a --lock run sets it. */
export function runJson(run: MadeUpRun, outDir: string, lock: boolean): Record<string, unknown> {
  return {
    outDir,
    original: { number: 1, durationSeconds: SONG_SECONDS, kind: 'track' },
    plan: { start: 30, moved: false, steadySeconds: 27 },
    restore: null,
    leftovers: null,
    abortReason: null,
    ...(lock ? { lock: true } : {}),
    steps: run.steps,
  };
}

/** The trace as trace.log holds it: one JSON line per trace line, `trace` first. */
export function traceLog(run: MadeUpRun): string {
  return run.trace.map((l) => JSON.stringify(l)).join('\n') + '\n';
}

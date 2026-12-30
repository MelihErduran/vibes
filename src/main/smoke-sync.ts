/**
 * The smoke check's judgements of the sync lock (src/main/smoke.ts): where the video really is
 * against the made-up song, which of the player's reports say so, and what each step of the
 * check comes to. Pure: every time and value comes in as an argument (smoke-sync.test.ts).
 *
 * The lock judges its own drift (src/renderer/src/sync/), and the check could take its word for
 * it. It does not. The main process plays the made-up song, so it knows where the song really
 * was at any moment, and the player says where the video was (`videoTime` at `sampledAt`). From
 * the two, with the offset and the latency the main process holds, the check works the drift out
 * again,
 *
 *   true drift = video time - (song position + offset - output latency)
 *
 * so that a lock that is wrong about itself is caught. Its own drift is kept next to the true one.
 *
 * Which reports say where the video is follows D-040 (docs/DECISIONS.md), written out here again
 * rather than taken from the lock's code, so that a change to the lock cannot change what the
 * check accepts.
 */
import type { HostStatus, PlayerState } from '@shared/player-protocol';
import {
  videoPositionFor,
  type SyncCommandType,
  type SyncPhase,
  type SyncReason,
  type SyncReport,
} from '@shared/sync';

// ---- In step ---------------------------------------------------------------------------------

/** In step: a drift under the brief's target for a steady lock, about 150 ms (docs/BRIEF.md). */
export const IN_STEP_MS = 150;

export function isInStep(driftMs: number): boolean {
  return Math.abs(driftMs) < IN_STEP_MS;
}

/**
 * How long the video may take to be in step after something it has to follow. A seek is playing
 * again within about 0.4 s (D-040), so on a good connection the first report after it says. A
 * seek that lands off needs three reports (0.75 s) and up to 2 s of patience before the lock
 * corrects it (sync-tuning.ts), and the correction another 0.4 s: one correction fits in this,
 * two do not. That is "in step again within a few seconds".
 */
export const IN_STEP_WITHIN_MS = 5_000;

/**
 * How soon the video pauses after the song. The made-up song is read out at once (it has no
 * notification to wait for, unlike Spotify's 285 ms in D-027), and a pause takes effect in about
 * 10 ms (D-012): what is left is the IPC to the window and the player's report.
 */
export const PAUSE_WITHIN_MS = 1_000;

/** How soon the player stops once the lock says the video is over: as soon as a pause. */
export const STOP_WITHIN_MS = 1_000;

// ---- Which reports say where the video is ------------------------------------------------------

/** For up to about 20 ms after a command the player's reports still show it as it was (D-040). */
export const STALE_REPORT_MS = 50;

/**
 * After a seek, a play or a load the player says `buffering` for about 300 ms, while the time it
 * reports stands still, and then jumps by about 216 ms (D-040). So a `playing` report says where
 * the video is only once the player has been heard in another state since the command and has
 * come back to playing, or this long after the command if that was not heard.
 */
export const EFFECT_FALLBACK_MS = 1_000;

/** What the check knows of the command a status comes after (`HostStatus.seq`). */
export interface CommandContext {
  /** When the lock sent it: its report's `at`, epoch ms. Null if the check has not heard of it. */
  sentAt: number | null;
  /**
   * It only changed the speed (D-064): the player then goes on saying `playing`, and its time is
   * where the video is, also while it plays at another speed.
   */
  speedOnly: boolean;
  /**
   * The player was heard in another state than `playing` after the command (a status with its
   * number), or in the status just before this one. Either way a `playing` status now is the
   * player coming back to it. The main process hears of every change of state, but of only one
   * status a second besides (src/renderer/src/player/status-reports.ts), so after a play and the
   * seek sent straight after it, the `buffering` of the play may be all it hears.
   */
  sawStill: boolean;
}

/**
 * Whether a status says where the video is: a `playing` one as above, or a `paused` one. A paused
 * video does not move, and after a seek while paused its time reads the target exactly (D-040).
 * Neither counts within STALE_REPORT_MS of its command, nor does a status after a command the
 * check has not heard of (the first, the handshake's 0, comes before any).
 */
export function saysWhereVideoIs(status: HostStatus, command: CommandContext): boolean {
  if (command.sentAt === null) return false;
  const age = status.sampledAt - command.sentAt;
  if (age < STALE_REPORT_MS) return false;
  if (status.state === 'paused') return true;
  return (
    status.state === 'playing' &&
    (command.speedOnly || command.sawStill || age >= EFFECT_FALLBACK_MS)
  );
}

// ---- Where the song really was -----------------------------------------------------------------

/** The made-up song as the main process read it (`SongControl.position()`), at one moment. */
export interface SongReading {
  /** Seconds into the song. */
  position: number;
  /** When it was read: epoch ms. */
  at: number;
  playing: boolean;
  /** When the check last played, paused or sought it: epoch ms. Before then this says nothing. */
  since: number;
}

/**
 * Where the song was at `atMs`, in seconds: run back (or on) from the reading while it plays.
 * Null before the song's last command, which may have moved it, and before its start, which on
 * repeat means the reading was taken after it started again (the check keeps clear of that).
 */
export function songPositionAt(song: SongReading, atMs: number): number | null {
  if (atMs < song.since) return null;
  const position = song.playing ? song.position + (atMs - song.at) / 1000 : song.position;
  return position >= 0 ? position : null;
}

/** Video time minus where it should be, in whole ms: positive means the video is ahead. */
export function trueDriftMs(
  videoTime: number,
  songSeconds: number,
  offsetSeconds: number,
  latencySeconds: number,
): number {
  const should = videoPositionFor(songSeconds, offsetSeconds, latencySeconds);
  return Math.round((videoTime - should) * 1000) || 0; // never -0
}

/** Everything the true drift is worked out from, apart from the status. */
export interface Truth {
  /** Null before the song has started. */
  song: SongReading | null;
  /** The offset in force, as the main process holds it; null when the song has no video. */
  offsetSeconds: number | null;
  latencySeconds: number;
}

/** A status from the player, as the check took it in. */
export interface Observation {
  status: HostStatus;
  /** It says where the video is (`saysWhereVideoIs`). */
  telling: boolean;
  /** Its true drift in ms, when it is telling and where the song was then is known. */
  driftMs: number | null;
}

export function observe(status: HostStatus, command: CommandContext, truth: Truth): Observation {
  const telling = saysWhereVideoIs(status, command);
  const { song, offsetSeconds, latencySeconds } = truth;
  const songSeconds = telling && song !== null ? songPositionAt(song, status.sampledAt) : null;
  const driftMs =
    songSeconds === null || offsetSeconds === null
      ? null
      : trueDriftMs(status.videoTime, songSeconds, offsetSeconds, latencySeconds);
  return { status, telling, driftMs };
}

// ---- What a step comes to ----------------------------------------------------------------------

/** Some drifts in ms: the median, and the one furthest from 0 (with its sign). */
export interface Spread {
  count: number;
  median: number;
  worst: number;
}

export function spread(values: readonly number[]): Spread | null {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  const lower = sorted.length % 2 === 1 ? upper : sorted[middle - 1];
  if (upper === undefined || lower === undefined) return null;
  const worst = values.reduce((far, value) => (Math.abs(value) > Math.abs(far) ? value : far), 0);
  return { count: values.length, median: Math.round((lower + upper) / 2) || 0, worst };
}

/** A step of the check, in epoch ms: from what started it until the check moved on. */
export interface Span {
  from: number;
  to: number;
}

/** A command the lock sent: ms from the step's start, what, why, and where in the video. */
export type SentCommand = [
  ms: number,
  type: SyncCommandType,
  reason: SyncReason,
  at: number | null,
];

/** A status that said where the video was: ms from the step's start, its state, its true drift, and the lock's phase then. */
export type Sample = [ms: number, state: PlayerState, driftMs: number, phase: SyncPhase | null];

/** A command that starts or moves the video, and what came of it. */
export interface Move {
  seq: number;
  type: 'load' | 'seek' | 'play';
  /** Sent this long after the step's start. */
  sentMs: number;
  /**
   * From sending it to the first report of the video playing that says where it is, with its
   * number or a later one: how long the player buffered. Null if none came in the step.
   */
  msToPlaying: number | null;
  /**
   * How far behind the time it was sent to the video then was, as D-040 measures lags; from that
   * report, if it has the same number. Null for a play, which names no time.
   */
  lagMs: number | null;
}

export interface StepNumbers {
  /** The step's length. */
  ms: number;
  /** From the start to the first status in step, by when it was sampled. */
  msToInStep: number | null;
  /** From the start to the first `locked` report after the step had disturbed the lock. */
  msToLocked: number | null;
  /** The true drift once the video was in step and the lock said it was locked. */
  drift: Spread | null;
  /** The lock's own drift in its `locked` reports over the same time. */
  lockDrift: Spread | null;
  samples: Sample[];
  commands: SentCommand[];
  /** How many of the commands corrected drift. */
  corrections: number;
  moves: Move[];
  /** The player was waiting for YouTube (`waitedForYouTube`). */
  waited: boolean;
}

export interface StepOptions {
  /**
   * Only statuses after the lock's first command in the step count, as they should for anything
   * the video has to follow: until the lock has done something, the video is where it was
   * before, and a status that happens to be in step proves nothing (after a nudge, one can come
   * before the main process has changed the offset). Not for the first play, whose load came
   * before the step.
   */
  afterCommand: boolean;
}

/** The step's numbers, from everything the check took in and every report of the lock. */
export function stepNumbers(
  observations: readonly Observation[],
  reports: readonly SyncReport[],
  span: Span,
  options: StepOptions = { afterCommand: true },
): StepNumbers {
  const within = (at: number): boolean => at >= span.from && at <= span.to;
  const ms = (at: number): number => at - span.from;
  const lockReports = reports.filter((report) => within(report.at));
  const sent = lockReports.flatMap((report) =>
    report.command === null ? [] : [{ ...report.command, at: report.at }],
  );
  const firstSeq = options.afterCommand ? (sent[0]?.seq ?? Number.POSITIVE_INFINITY) : 0;
  const seen = observations.filter((observation) => within(observation.status.sampledAt));
  const judged = seen.flatMap(({ status, driftMs }) =>
    driftMs === null || status.seq < firstSeq ? [] : [{ status, driftMs }],
  );
  const playing = judged.filter(({ status }) => status.state === 'playing');

  const inStepAt = playing.find(({ driftMs }) => isInStep(driftMs))?.status.sampledAt ?? null;
  const lockedAt = lockedSince(lockReports);
  const steadyFrom = inStepAt === null ? null : Math.max(inStepAt, lockedAt ?? inStepAt);
  const drift =
    steadyFrom === null
      ? null
      : spread(
          playing
            .filter(({ status }) => status.sampledAt >= steadyFrom)
            .map(({ driftMs }) => driftMs),
        );
  const lockDrift =
    steadyFrom === null
      ? null
      : spread(
          lockReports.flatMap((report) =>
            report.at >= steadyFrom && report.phase === 'locked' && report.driftMs !== null
              ? [report.driftMs]
              : [],
          ),
        );

  const tellingPlaying = seen.filter(
    ({ status, telling }) => telling && status.state === 'playing',
  );
  const moves = sent.flatMap((command): Move[] => {
    if (!isMove(command)) return [];
    const report = tellingPlaying.find(({ status }) => status.seq >= command.seq)?.status;
    const lagMs =
      report?.seq !== command.seq || command.seconds === null
        ? null
        : Math.round(
            (command.seconds + (report.sampledAt - command.at) / 1000 - report.videoTime) * 1000,
          ) || 0;
    return [
      {
        seq: command.seq,
        type: command.type,
        sentMs: ms(command.at),
        msToPlaying: report === undefined ? null : report.sampledAt - command.at,
        lagMs,
      },
    ];
  });

  return {
    ms: ms(span.to),
    msToInStep: inStepAt === null ? null : ms(inStepAt),
    msToLocked: lockedAt === null ? null : ms(lockedAt),
    drift,
    lockDrift,
    samples: judged.map(({ status, driftMs }) => [
      ms(status.sampledAt),
      status.state,
      driftMs,
      phaseAt(reports, status.sampledAt),
    ]),
    commands: sent.map((command) => [
      ms(command.at),
      command.type,
      command.reason,
      command.seconds,
    ]),
    corrections: sent.filter((command) => command.reason === 'drift').length,
    moves,
    waited: waitedForYouTube(observations, reports, span, 'playing'),
  };
}

/** A command that starts or moves the video, so that the player may have to wait for it. */
function isMove<T extends { type: SyncCommandType }>(
  command: T,
): command is T & Pick<Move, 'type'> {
  return command.type === 'load' || command.type === 'seek' || command.type === 'play';
}

/**
 * When the lock said it was locked after the step had disturbed it: its first `locked` report
 * after one of another phase, or its first if it never said anything else.
 */
function lockedSince(reports: readonly SyncReport[]): number | null {
  const disturbed = Math.max(
    0,
    reports.findIndex((report) => report.phase !== 'locked'),
  );
  return reports.slice(disturbed).find((report) => report.phase === 'locked')?.at ?? null;
}

/** The lock's phase at `atMs`: the one in its last report before then. */
function phaseAt(reports: readonly SyncReport[], atMs: number): SyncPhase | null {
  return reports.findLast((report) => report.at <= atMs)?.phase ?? null;
}

// ---- Verdicts ----------------------------------------------------------------------------------

/**
 * How long a command may take to play, and how far behind it may land, before the network is
 * the likelier cause than the lock. On the connection D-040 measured on, the player was playing
 * again 262 to 372 ms after a seek, a play or a load, and landed at most 124 ms behind after a
 * seek and 367 ms after a load; D-012 saw seeks up to 246 ms and loads up to 411 ms behind on
 * another. These are well beyond all of that. Where the lock aims a command is the lock's
 * business; how far behind its aim the video lands, and how long it buffers first, is the
 * player's and the network's.
 */
export const SLOW_START_MS = 1_000;
export const SLOW_LAG_MS: Readonly<Record<'load' | 'seek', number>> = { load: 500, seek: 250 };

/**
 * More commands than this that start or move the video, in one step, is the lock stuttering,
 * whatever the network did: one to follow, and a correction every 2 s at most after that.
 */
export const MAX_MOVES_FOR_THE_NETWORK = 4;

export type StepVerdict =
  /** In step within IN_STEP_WITHIN_MS, and still so, by the median, while the step lasted. */
  | 'in-step'
  /** In step in time, but the median drift afterwards was over the target. */
  | 'off-target'
  /** The video played, but never in step in time. */
  | 'not-in-step'
  /** The video never played after the lock's first command. */
  | 'not-playing'
  /** One of the others, while the player waited or a command landed far behind: the network. */
  | 'slow-network';

export function judgeStep(numbers: StepNumbers, withinMs = IN_STEP_WITHIN_MS): StepVerdict {
  const inTime = numbers.msToInStep !== null && numbers.msToInStep <= withinMs;
  const steady = numbers.drift === null || isInStep(numbers.drift.median);
  if (inTime && steady) return 'in-step';
  if (isSlowNetwork(numbers)) return 'slow-network';
  if (inTime) return 'off-target';
  return numbers.samples.some(([, state]) => state === 'playing') ? 'not-in-step' : 'not-playing';
}

/**
 * Whether the player waited for YouTube in the step, or a command was slow to play or landed far
 * behind (see SLOW_START_MS), while the lock was not stuttering.
 */
function isSlowNetwork(numbers: StepNumbers): boolean {
  if (numbers.moves.length > MAX_MOVES_FOR_THE_NETWORK) return false;
  if (numbers.waited) return true;
  return numbers.moves.some((move) => {
    if (move.msToPlaying !== null && move.msToPlaying > SLOW_START_MS) return true;
    return move.type !== 'play' && move.lagMs !== null && move.lagMs > SLOW_LAG_MS[move.type];
  });
}

/** What a step's verdict means for the run: a failure, a reason it proves nothing, or neither. */
export function stepOutcome(
  step: string,
  verdict: StepVerdict,
): { failure: string | null; environment: string | null } {
  switch (verdict) {
    case 'in-step':
      return { failure: null, environment: null };
    case 'slow-network':
      return { failure: null, environment: `slow-network-after-${step}` };
    case 'off-target':
      return { failure: `drift-over-${IN_STEP_MS}ms-after-${step}`, environment: null };
    case 'not-in-step':
    case 'not-playing':
      return { failure: `${verdict}-after-${step}`, environment: null };
  }
}

/** What a step that is not judged by `judgeStep` comes to: at most one of the two has entries. */
export interface Verdict {
  failures: string[];
  environment: string[];
}

/**
 * Three small nudges have to move the video by its speed alone, with no seek (D-064). A lock that
 * cannot tell where the video is has to seek, and it cannot while the player waits. So a wait
 * before the seek excuses it, and one after it does not.
 */
export function judgeSmallNudges(
  observations: readonly Observation[],
  reports: readonly SyncReport[],
  span: Span,
): Verdict {
  const sent = reports.filter(
    ({ at, command }) => command !== null && at >= span.from && at <= span.to,
  );
  const other = sent.find(({ command }) => command?.type !== 'speed');
  if (sent.length > 0 && other === undefined) return { failures: [], environment: [] };
  const before = { from: span.from, to: other?.at ?? span.to };
  return waitedForYouTube(observations, reports, before, 'playing')
    ? { failures: [], environment: ['slow-network-before-small-nudges'] }
    : { failures: ['small-nudges-not-by-speed'], environment: [] };
}

/**
 * What the states other than `playing` come to that the player reported while its size changed in
 * full screen: resizing must not interrupt the video. One that waited for YouTube for longer than
 * SLOW_START_MS proves nothing, not even if it was the resizing that made it wait. A shorter
 * interruption, or a player that stands still, is a failure.
 */
export function judgeInterruptions(states: readonly PlayerState[], waited: boolean): Verdict {
  if (states.length === 0) return { failures: [], environment: [] };
  return waited && states.every(isWaiting)
    ? { failures: [], environment: ['slow-network-while-resizing'] }
    : { failures: ['resizing-interrupted-the-video'], environment: [] };
}

// ---- A player that waits for YouTube -----------------------------------------------------------

/** What the check took in, in the order it happened: the lock's reports and the player's. */
function inOrder(
  observations: readonly Observation[],
  reports: readonly SyncReport[],
): ({ at: number; report: SyncReport } | { at: number; status: HostStatus })[] {
  return [
    ...reports.map((report) => ({ at: report.at, report })),
    ...observations.map(({ status }) => ({ at: status.sampledAt, status })),
  ].sort((a, b) => a.at - b.at);
}

function isWaiting(state: PlayerState | null): boolean {
  return state === 'buffering' || state === 'unstarted';
}

/**
 * Whether the player was waiting for YouTube in a step, for longer than a healthy network ever
 * takes (SLOW_START_MS). A step that failed meanwhile says something about the network and nothing
 * about the app. This is the one rule for that, for every step after the first play. The wait may
 * have begun before the step, in which the lock may have had nothing to send.
 *
 * What it must not excuse is an app that keeps the player waiting, or leaves it somewhere else:
 *
 * - The wait is timed from the lock's last command that starts or moves the video, so a lock that
 *   sends the next before YouTube can answer the last is never excused. Nor is one that sends more
 *   than MAX_MOVES_FOR_THE_NETWORK in the step.
 * - A player that was told to stop, or never told to play, waits for nothing.
 * - By the end of the step it waits still, or is in the state that the step `wanted` of it. In any
 *   other it had its answer, and something else is wrong.
 */
export function waitedForYouTube(
  observations: readonly Observation[],
  reports: readonly SyncReport[],
  span: Span,
  wanted: PlayerState,
): boolean {
  let moves = 0;
  let asked = false;
  let seq = 0;
  let since: number | null = null;
  let last: PlayerState | null = null;
  const waits: Span[] = [];
  const over = (at: number): void => {
    if (since !== null) waits.push({ from: since, to: at });
    since = null;
  };
  for (const moment of inOrder(observations, reports)) {
    const { at } = moment;
    if (at > span.to) break;
    if ('report' in moment) {
      const { command } = moment.report;
      if (command === null || !(isMove(command) || command.type === 'stop')) continue;
      over(at);
      asked = command.type !== 'stop';
      seq = command.seq;
      if (asked && at >= span.from) moves += 1;
      continue;
    }
    // One about an earlier command says nothing about this one.
    if (moment.status.seq < seq) continue;
    last = moment.status.state;
    if (asked && isWaiting(last)) since ??= at;
    else over(at);
  }
  over(span.to);
  const long = waits.some(({ from, to }) => to > span.from && to - from > SLOW_START_MS);
  return long && moves <= MAX_MOVES_FOR_THE_NETWORK && (isWaiting(last) || last === wanted);
}

// ---- A load that YouTube does not answer -------------------------------------------------------

/**
 * How long a load may go without an answer before the lock has to send it again: the first time,
 * the second and the third (D-081). After that it is right to leave it. A slow network explains a
 * player that waits, and never a lock that leaves it waiting for longer than this.
 */
export const SENT_AGAIN_AFTER_MS: readonly number[] = [8_000, 16_000, 32_000];

/** ...and this much more, as the check hears of a waiting player only about once a second. */
export const SENT_AGAIN_MARGIN_MS = 2_000;

/** The lock's phases in which the video is to play, and so has to be loaded again. */
const TO_PLAY: ReadonlySet<SyncPhase> = new Set(['before-start', 'loading', 'settling', 'loose']);

export interface UnansweredLoads {
  /** How many loads the lock sent again for want of an answer. */
  sentAgain: number;
  /** A load was left without an answer for longer than the lock may leave it. */
  leftWaiting: boolean;
  /** The last load is not answered, and may be yet: it is still to be sent again, or just was. */
  pending: boolean;
  /**
   * The last load is not answered, though the lock has sent it again as often as it may, and the
   * last time long enough ago. A network that is gone looks the same as an app that can no longer
   * load a video, as at the first play, so this is not put down to the network.
   */
  neverAnswered: boolean;
  /** A load was sent again that YouTube had answered. */
  sentWithoutNeed: boolean;
}

/**
 * The loads of a run that YouTube did not answer: until it has, the player has no length for the
 * video and does not play. Each is timed from the first report that says so, over again when the
 * window went away or the song was paused.
 */
export function unansweredLoads(
  observations: readonly Observation[],
  reports: readonly SyncReport[],
): UnansweredLoads {
  const found: UnansweredLoads = {
    sentAgain: 0,
    leftWaiting: false,
    pending: false,
    neverAnswered: false,
    sentWithoutNeed: false,
  };
  let loadSeq = Number.POSITIVE_INFINITY;
  let retries = 0;
  let since: number | null = null;
  /** The player has said something since the last load. */
  let heard = true;
  let waitedMs = 0;
  let toPlay = false;
  for (const moment of inOrder(observations, reports)) {
    if ('report' in moment) {
      const { command, phase } = moment.report;
      toPlay = TO_PLAY.has(phase);
      if (!toPlay) since = null;
      if (command?.type !== 'load') continue;
      const again = command.reason === 'stalled';
      if (again && since === null) found.sentWithoutNeed = true;
      loadSeq = command.seq;
      retries = again ? retries + 1 : 0;
      since = null;
      heard = false;
      if (again) found.sentAgain += 1;
      continue;
    }
    const { status, at } = moment;
    if (!toPlay || status.seq < loadSeq) continue;
    heard = true;
    since = status.duration === 0 && status.state !== 'playing' ? (since ?? at) : null;
    waitedMs = since === null ? 0 : at - since;
    const mayWaitMs = SENT_AGAIN_AFTER_MS[retries];
    if (mayWaitMs !== undefined && waitedMs > mayWaitMs + SENT_AGAIN_MARGIN_MS) {
      found.leftWaiting = true;
    }
  }
  if (!toPlay || (heard && since === null)) return found;
  const [firstWaitMs = 0] = SENT_AGAIN_AFTER_MS;
  found.neverAnswered = heard && retries >= SENT_AGAIN_AFTER_MS.length && waitedMs >= firstWaitMs;
  found.pending = !found.neverAnswered;
  return found;
}

// ---- The song paused ---------------------------------------------------------------------------

export interface PauseNumbers {
  /** From the song's pause to the player's first `paused` report. */
  msToPaused: number | null;
  /** The player reported `playing` after it had paused, while the song was paused. */
  playedMeanwhile: boolean;
  /**
   * The true drift of the frame it stands on: from its last `paused` report that says where it
   * is, after the lock's last command in the step (a seek to the song's frame, if it sent one).
   */
  frameDriftMs: number | null;
  commands: SentCommand[];
  /** The player was waiting for YouTube (`waitedForYouTube`), so it had nothing to pause yet. */
  waited: boolean;
}

export function pauseNumbers(
  observations: readonly Observation[],
  reports: readonly SyncReport[],
  span: Span,
): PauseNumbers {
  const within = (at: number): boolean => at >= span.from && at <= span.to;
  const sent = reports.filter((report) => within(report.at) && report.command !== null);
  const lastSeq = sent.at(-1)?.command?.seq ?? 0;
  const seen = observations.filter(({ status }) => within(status.sampledAt));
  const pausedAt = seen.find(({ status }) => status.state === 'paused')?.status.sampledAt ?? null;
  const frame = seen.findLast(
    ({ status, driftMs }) => status.state === 'paused' && driftMs !== null && status.seq >= lastSeq,
  );
  return {
    msToPaused: pausedAt === null ? null : pausedAt - span.from,
    playedMeanwhile:
      pausedAt !== null &&
      seen.some(({ status }) => status.sampledAt > pausedAt && status.state === 'playing'),
    frameDriftMs: frame?.driftMs ?? null,
    commands: commandsOf(sent, span),
    waited: waitedForYouTube(observations, reports, span, 'paused'),
  };
}

/** What a paused song's numbers come to. A video that played again is never the network's doing. */
export function judgePause(numbers: PauseNumbers, withinMs = PAUSE_WITHIN_MS): Verdict {
  const failures: string[] = [];
  if (numbers.msToPaused === null || numbers.msToPaused > withinMs) {
    failures.push('video-did-not-pause-with-the-song');
  }
  if (numbers.playedMeanwhile) failures.push('video-played-while-the-song-was-paused');
  if (numbers.frameDriftMs === null || !isInStep(numbers.frameDriftMs)) {
    failures.push('paused-frame-not-with-the-song');
  }
  return failures.length > 0 && numbers.waited && !numbers.playedMeanwhile
    ? { failures: [], environment: ['slow-network-after-song-paused'] }
    : { failures, environment: [] };
}

// ---- The video's end ---------------------------------------------------------------------------

export interface OverNumbers {
  /** From the change of offset to the lock's first `over` report. */
  msToOver: number | null;
  /** From that report to the player's first report of neither playing nor buffering. */
  msToStopped: number | null;
  /** The player reported `playing` after it had stopped, with the song past the video's end. */
  playedMeanwhile: boolean;
  /**
   * How long before the video's end the lock said it was over: the end as the player last gave
   * it while playing (`durationSeconds`), less where its last report of playing puts the video
   * at that moment. The lock means to stop it a second early (sync-tuning.ts, END_MARGIN_S).
   */
  msBeforeEnd: number | null;
  durationSeconds: number | null;
  commands: SentCommand[];
  /** The player was waiting for YouTube (`waitedForYouTube`), and may not have said how long the video is. */
  waited: boolean;
}

export function overNumbers(
  observations: readonly Observation[],
  reports: readonly SyncReport[],
  span: Span,
): OverNumbers {
  const within = (at: number): boolean => at >= span.from && at <= span.to;
  const overAt = reports.find((report) => within(report.at) && report.phase === 'over')?.at ?? null;
  const after = observations.filter(
    ({ status }) => overAt !== null && status.sampledAt >= overAt && within(status.sampledAt),
  );
  const stoppedAt =
    after.find(({ status }) => status.state !== 'playing' && status.state !== 'buffering')?.status
      .sampledAt ?? null;
  const lastPlaying =
    overAt === null
      ? undefined
      : observations.findLast(
          ({ status, telling }) =>
            telling && status.state === 'playing' && status.sampledAt <= overAt,
        )?.status;
  const msBeforeEnd =
    overAt === null || lastPlaying === undefined
      ? null
      : Math.round(
          (lastPlaying.duration - lastPlaying.videoTime - (overAt - lastPlaying.sampledAt) / 1000) *
            1000,
        );
  return {
    msToOver: overAt === null ? null : overAt - span.from,
    msToStopped: overAt === null || stoppedAt === null ? null : stoppedAt - overAt,
    playedMeanwhile:
      stoppedAt !== null &&
      after.some(({ status }) => status.sampledAt > stoppedAt && status.state === 'playing'),
    msBeforeEnd,
    durationSeconds: lastPlaying?.duration ?? null,
    commands: commandsOf(
      reports.filter((report) => within(report.at) && report.command !== null),
      span,
    ),
    waited: waitedForYouTube(observations, reports, span, 'cued'),
  };
}

/**
 * What the numbers of a song gone past its video's end come to. A lock that waits for the video's
 * length cannot say that it is over. Once it has said so, stopping takes nothing from YouTube.
 */
export function judgeOver(numbers: OverNumbers, withinMs = STOP_WITHIN_MS): Verdict {
  if (numbers.msToOver === null) {
    return numbers.waited
      ? { failures: [], environment: ['slow-network-after-video-over'] }
      : { failures: ['not-over-past-the-video-end'], environment: [] };
  }
  const stopped = numbers.msToStopped !== null && numbers.msToStopped <= withinMs;
  const failures = stopped && !numbers.playedMeanwhile ? [] : ['kept-playing-past-the-video-end'];
  return { failures, environment: [] };
}

function commandsOf(reports: readonly SyncReport[], span: Span): SentCommand[] {
  return reports.flatMap(({ at, command }) =>
    command === null ? [] : [[at - span.from, command.type, command.reason, command.seconds]],
  );
}

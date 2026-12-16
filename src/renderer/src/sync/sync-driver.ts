/**
 * Feeds the sync lock (sync-engine.ts) and carries out what it decides: the part between the
 * pure engine and the window, kept out of React so that it can be tested with fakes
 * (sync-driver.test.ts). `useSyncLock` is a thin shell around it.
 *
 * It holds the engine's state and the latest of everything the engine reads, and calls
 * `stepSync` with the wall clock's time:
 *
 * - on every status from the player host, one by one and in the order they came. The engine
 *   learns that a seek has taken effect from a short `buffering` report between two `playing`
 *   ones, so none may be merged or skipped (which React state could do to two that come close
 *   together);
 * - whenever anything else it reads changes (`update`): the target, the offset, the latency,
 *   the song, whether the player is on screen, ready or failed;
 * - when the engine asked to be woken (`wakeAtMs`), with a timer;
 * - when it is started, with what it was last given.
 *
 * The command a step returns is posted at once, with the engine's own number. Then what the lock
 * is doing is published for the window (`SyncView`), and reported to the main process
 * (`SyncReport`) whenever a command was sent or the phase changed, and otherwise at most once a
 * second while it is locked, so that a steady lock can be watched from the trace.
 *
 * It steps only while started. Stopped (the window is going away, or React's StrictMode is
 * unmounting and mounting every effect once, as it does in development), it still takes in
 * inputs and statuses, but decides nothing and its timer is off: a command the engine decided
 * would be one that could not be posted, and the engine would count it as sent. Started again,
 * it steps once with what it has; the engine never sends the same command twice for the same
 * input, so nothing is sent twice either.
 */
import type { Match } from '@shared/match';
import type { HostStatus, NumberedCommand } from '@shared/player-protocol';
import type { SyncCommandReport, SyncPhase, SyncReport } from '@shared/sync';
import type { PlayerFault } from '../player/stage-plan';
import {
  initialSyncState,
  stepSync,
  type SyncInput,
  type SyncReason,
  type SyncState,
  type SyncStep,
  type SyncTarget,
} from './sync-engine';

/** The longest a steady lock goes unreported. */
export const SYNC_REPORT_INTERVAL_MS = 1_000;

/** Everything the engine reads but the time and the player's statuses. */
export type SyncInputs = Omit<SyncInput, 'nowMs' | 'status'>;

/** A command the lock sent, without the video's id, and when. */
export interface SentCommand extends SyncCommandReport {
  /** Epoch milliseconds. */
  at: number;
}

/** What the lock is doing, for the window. */
export interface SyncView {
  phase: SyncPhase;
  /** The video the phase is about; null with no target. */
  videoId: string | null;
  /** The lock's own drift in ms, when it can judge it (SyncStep.driftMs). */
  driftMs: number | null;
  /** The last command sent; null before the first. */
  lastCommand: SentCommand | null;
}

export const INITIAL_SYNC_VIEW: SyncView = {
  phase: 'idle',
  videoId: null,
  driftMs: null,
  lastCommand: null,
};

/** Where the commands and reports go while the driver is started. */
export interface SyncOutlets {
  /** Posts a command to the player host, with the number it was given. */
  send: (command: NumberedCommand) => void;
  /** Tells the main process what the lock is doing. */
  report: (report: SyncReport) => void;
}

/** A timer, as far as the driver needs one. The tests pass their own. */
export interface SyncTimers {
  set(run: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

export interface SyncDriverOptions {
  /** Epoch milliseconds, by the wall clock: the clock the song's anchors and statuses use. */
  now: () => number;
  timers: SyncTimers;
  /** The engine. Tests may pass a fake. */
  step?: (state: SyncState, input: SyncInput) => SyncStep;
}

/** Functions rather than methods: they are handed around on their own (`onStatus`, React). */
export interface SyncDriver {
  /** Starts sending, to `outlets`, and steps once with what it has. */
  start: (outlets: SyncOutlets) => void;
  /** Stops sending and stepping until the next `start`, and turns the timer off. */
  stop: () => void;
  /** Everything the engine reads changed, or some of it did. */
  update: (inputs: SyncInputs) => void;
  /** A status from the player host, as it arrived. */
  status: (status: HostStatus) => void;
  /** What the lock is doing. The same object until something in it changes. */
  view: () => SyncView;
  /** Calls `listener` whenever `view()` changes. Returns a function that stops listening. */
  subscribe: (listener: () => void) => () => void;
}

/** The video to show and its offset, for a match. Only a matched track has one. */
export function syncTargetOf(match: Match): SyncTarget | null {
  if (match.status !== 'matched') return null;
  return {
    trackUri: match.trackUri,
    videoId: match.video.videoId,
    offsetSeconds: match.offset.seconds,
    loose: match.offset.origin === 'loose',
    durationSeconds: match.video.durationSeconds,
  };
}

/**
 * Whether the player's error is about the video to show: `usePlayerHost` pins each error on the
 * video it had last been told to load. Any error counts, Error 153 too: whatever the cause, the
 * player is not playing that video.
 */
export function isTargetFailed(error: PlayerFault | null, target: SyncTarget | null): boolean {
  return error !== null && target !== null && error.videoId === target.videoId;
}

/** A command as the lock reports it: its time in the video, never the video's id. */
export function reportCommand(
  sent: NumberedCommand & { reason: SyncReason },
): SyncCommandReport | null {
  const { seq, command, reason } = sent;
  switch (command.type) {
    case 'load':
      return { seq, type: 'load', reason, seconds: command.startSeconds };
    case 'seek':
      return { seq, type: 'seek', reason, seconds: command.seconds };
    case 'play':
    case 'pause':
    case 'stop':
    case 'speed':
      return { seq, type: command.type, reason, seconds: null };
    case 'hello':
      return null; // a handshake, which the engine never sends
  }
}

/** Seconds as whole milliseconds, never -0. */
function wholeMs(seconds: number): number {
  return Math.round(seconds * 1000) || 0;
}

export function createSyncDriver({ now, timers, step = stepSync }: SyncDriverOptions): SyncDriver {
  let state = initialSyncState;
  let inputs: SyncInputs | null = null;
  let status: HostStatus | null = null;
  let outlets: SyncOutlets | null = null;
  let timer: { handle: unknown; at: number } | null = null;
  let view = INITIAL_SYNC_VIEW;
  const listeners = new Set<() => void>();
  /** The phase and time of the last report; no report yet at first. */
  let reported: { phase: SyncPhase; at: number } | null = null;

  const disarm = (): void => {
    if (timer !== null) timers.clear(timer.handle);
    timer = null;
  };

  /** The timer for `wakeAtMs`: kept if it is already set for that time. */
  const arm = (wakeAtMs: number | null, nowMs: number): void => {
    if (timer?.at === wakeAtMs) return;
    disarm();
    if (wakeAtMs === null) return;
    const handle = timers.set(
      () => {
        timer = null;
        run();
      },
      Math.max(0, wakeAtMs - nowMs),
    );
    timer = { handle, at: wakeAtMs };
  };

  const publish = (next: SyncView): void => {
    const { lastCommand } = view;
    if (
      next.phase === view.phase &&
      next.videoId === view.videoId &&
      next.driftMs === view.driftMs &&
      next.lastCommand === lastCommand
    ) {
      return;
    }
    view = next;
    for (const listener of listeners) listener();
  };

  /** One step of the engine, with everything it reads as it is now. */
  const run = (): void => {
    if (outlets === null || inputs === null) return;
    const nowMs = now();
    const result = step(state, { nowMs, ...inputs, status });
    state = result.state;
    const sent = result.command;
    if (sent !== null) outlets.send({ seq: sent.seq, command: sent.command });
    arm(result.wakeAtMs, nowMs);

    const command = sent === null ? null : reportCommand(sent);
    publish({
      phase: result.phase,
      videoId: inputs.target?.videoId ?? null,
      driftMs: result.driftMs,
      lastCommand: command === null ? view.lastCommand : { ...command, at: nowMs },
    });

    const due =
      command !== null ||
      reported?.phase !== result.phase ||
      (result.phase === 'locked' && nowMs - reported.at >= SYNC_REPORT_INTERVAL_MS);
    if (!due) return;
    reported = { phase: result.phase, at: nowMs };
    const { target, outputLatencySeconds } = inputs;
    outlets.report({
      at: nowMs,
      phase: result.phase,
      driftMs: result.driftMs,
      offsetMs: target === null ? null : wholeMs(target.offsetSeconds),
      latencyMs: wholeMs(outputLatencySeconds),
      command,
    });
  };

  return {
    start: (next) => {
      outlets = next;
      run();
    },
    stop: () => {
      outlets = null;
      disarm();
    },
    update: (next) => {
      inputs = next;
      run();
    },
    status: (next) => {
      status = next;
      run();
    },
    view: () => view,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

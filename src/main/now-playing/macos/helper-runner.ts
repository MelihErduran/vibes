/**
 * Keeps the now-playing helper running and turns its lines into samples.
 *
 * - A helper that exits, or prints nothing for too long, is restarted, with a backoff so one
 *   that cannot start does not spin. `source-failed` is reported each time one is lost. "Too
 *   long" ends with a short second chance, because after the app has been frozen the watchdog
 *   fires before the helper's waiting output has been read.
 * - The very first Apple event to Spotify can block for as long as the user takes to answer
 *   macOS's "control Spotify" prompt. The helper says "connecting" before it, and only a much
 *   longer silence counts as stuck then.
 * - A refused permission (error -1743) is reported as `not-authorized`, not as a failure: the
 *   helper keeps running and asks again slowly. Errors that explain nothing are tolerated
 *   briefly, then reported as `source-failed`.
 * - So are readings the decoder drops. One now and then is normal and changes nothing (the song
 *   clock carries on), but a run of them would leave a song on screen, its clock running, that
 *   nothing has confirmed. The helper is not restarted for them: it is alive and talking.
 * - After `stop()` nothing is called and nothing is left running.
 *
 * The process comes in through `HelperChild`, so all of this is tested with a fake one.
 * docs/DECISIONS.md, D-011 has the measurements behind the helper.
 */
import type { NowPlayingSample, NowPlayingSource } from '../source';
import {
  lineSplitter,
  parseHelperMessage,
  sampleDecoder,
  unavailableReasonFor,
  type DecodeNote,
  type HelperMessage,
} from './helper-protocol';

/** The few things the runner needs from a child process. */
export interface HelperChild {
  /** Text from the helper's stdout, in chunks of any size. */
  onStdout(listener: (text: string) => void): void;
  onStderr(listener: (text: string) => void): void;
  /** Called once, when the process has gone for whatever reason (including failing to start). */
  onExit(listener: (description: string) => void): void;
  /** Writes to the helper's stdin. Never throws; does nothing once the helper has gone. */
  write(text: string): void;
  /** Ends the process. Never throws. */
  kill(): void;
}

export interface HelperRunnerOptions {
  /** Starts a helper process. May throw. */
  spawn: () => HelperChild;
  /** Where problems are reported. A message that repeats the one before it is left out. */
  log: (message: string) => void;
}

export const RUNNER_LIMITS = {
  /** Silence after which the helper may be stuck. Its longest sleep is 5 s (HELPER_CONFIG). */
  silenceMs: 20_000,
  /**
   * The same after "connecting", while macOS may be showing its permission prompt. Longer than
   * the 2 minutes after which an unanswered Apple event times out, so that the helper reports
   * the timeout itself.
   */
  connectingMs: 180_000,
  /**
   * When either silence runs out, the helper is given this much longer before it counts as
   * stuck. After the app has been frozen (stopped in a debugger, say, or with SIGSTOP), the
   * watchdog is long overdue when the app wakes and fires before the helper's waiting output
   * has been read: measured, 1 to 5 ms after the thaw, killing a healthy helper every time. A
   * helper that is fine prints within milliseconds of being read, or within one reading if it
   * was frozen too; two seconds covers that with room to spare, and delays the restart of a
   * helper that really is stuck by no more than that.
   */
  secondChanceMs: 2_000,
  /**
   * Errors that explain nothing, and dropped readings, are reported as `source-failed` once
   * they have lasted this long with no sample in between.
   */
  errorGraceMs: 3_000,
  /** The first restart waits this long, each one after that twice as long as the last... */
  firstRestartMs: 1_000,
  /** ...up to this. */
  maxRestartMs: 30_000,
  /** A helper that ran this long before it was lost was healthy: the backoff starts over. */
  healthyMs: 30_000,
} as const;

/** What the helper writes to stdin to ask for a reading now. */
export const WAKE = '\n';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The same words for every reading of a track, so the log has them once per track. */
function describeNote(note: DecodeNote): string {
  const given =
    note.duration === null ? 'gave no duration' : `gave its duration as ${note.duration}`;
  return `reported ${note.id} as unsupported (${note.reason}): Spotify ${given}`;
}

export function createHelperRunner(options: HelperRunnerOptions): NowPlayingSource {
  let onSample: ((sample: NowPlayingSample) => void) | null = null;
  let child: HelperChild | null = null;
  let startedAt = 0;
  let failures = 0;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  /**
   * When the current run of trouble began: unexplained errors and dropped readings, with no
   * sample in between and nothing that explains them (Spotify not running, or not allowed).
   * One run for both, not one each, because to the user they are the same thing: the last
   * sample stays on screen, unconfirmed, whichever of the two keeps it so. Two seconds of
   * errors followed by two seconds of dropped readings is four seconds of that, and with a run
   * each neither would reach the grace period.
   */
  let troubleSince: number | null = null;
  let decode = sampleDecoder();
  let lastLogged: string | null = null;

  const note = (message: string): void => {
    if (message === lastLogged) return;
    lastLogged = message;
    options.log(`now-playing: ${message}`);
  };

  const emit = (sample: NowPlayingSample): void => {
    onSample?.(sample);
  };

  /** Counts one more unexplained error or dropped reading; past the grace period, says so. */
  const trouble = (at: number): void => {
    troubleSince ??= at;
    if (at - troubleSince >= RUNNER_LIMITS.errorGraceMs) {
      emit({ kind: 'unavailable', reason: 'source-failed', at });
    }
  };
  /** A function, not a variable read, because a listener may call `stop()` from inside `emit`. */
  const running = (): boolean => onSample !== null;

  const clearWatchdog = (): void => {
    if (watchdog !== null) clearTimeout(watchdog);
    watchdog = null;
  };

  /**
   * Starts the silence watchdog over. When `ms` runs out it gives the helper a second chance
   * (`secondChanceMs`) before giving up; any line in that time re-arms it as usual. One timer
   * variable for both, so whatever clears the watchdog clears the second chance as well.
   */
  const arm = (ms: number): void => {
    clearWatchdog();
    watchdog = setTimeout(() => {
      watchdog = setTimeout(() => {
        watchdog = null;
        lose(`the helper printed nothing for ${(ms + RUNNER_LIMITS.secondChanceMs) / 1000} s`);
      }, RUNNER_LIMITS.secondChanceMs);
    }, ms);
  };

  /** The current helper is gone or given up on: report it and schedule the next one. */
  function lose(reason: string): void {
    const lost = child;
    child = null;
    clearWatchdog();
    lost?.kill();
    note(reason);
    if (!running()) return;
    emit({ kind: 'unavailable', reason: 'source-failed', at: Date.now() });
    if (!running()) return;
    if (lost !== null && Date.now() - startedAt >= RUNNER_LIMITS.healthyMs) failures = 0;
    failures += 1;
    const delay = Math.min(
      RUNNER_LIMITS.firstRestartMs * 2 ** (failures - 1),
      RUNNER_LIMITS.maxRestartMs,
    );
    restartTimer = setTimeout(launch, delay);
  }

  function launch(): void {
    restartTimer = null;
    let started: HelperChild;
    try {
      started = options.spawn();
    } catch (error) {
      lose(`could not start the helper: ${describe(error)}`);
      return;
    }
    child = started;
    startedAt = Date.now();
    troubleSince = null;
    decode = sampleDecoder();
    const split = lineSplitter();

    started.onStdout((text) => {
      for (const line of split(text)) {
        if (child !== started) return;
        handleLine(line);
      }
    });
    started.onStderr((text) => {
      if (child === started && text.trim() !== '') note(`helper: ${text.trim().slice(0, 500)}`);
    });
    started.onExit((description) => {
      if (child === started) lose(`the helper exited (${description})`);
    });
    arm(RUNNER_LIMITS.silenceMs);
  }

  function handleLine(line: string): void {
    const message = parseHelperMessage(line);
    if (message === null) {
      // Not a sign of life: a helper printing only garbage is restarted by the watchdog.
      note(`unreadable line from the helper: ${line.slice(0, 200)}`);
      return;
    }
    arm(message.type === 'connecting' ? RUNNER_LIMITS.connectingMs : RUNNER_LIMITS.silenceMs);
    handleMessage(message);
  }

  function handleMessage(message: HelperMessage): void {
    // The decoder sees every line, not only samples: any other line ends a run of no-track
    // readings, so the next one starts its confirmation time over (DropReason 'unconfirmed').
    if (message.type !== 'sample') decode(message);
    switch (message.type) {
      case 'hello':
      case 'connecting':
        return;
      case 'not-running':
        troubleSince = null;
        emit({ kind: 'unavailable', reason: 'not-running', at: message.at });
        return;
      case 'error': {
        const reason = unavailableReasonFor(message.number);
        note(`Spotify answered error ${message.number ?? '(none)'}: ${message.message}`);
        if (reason !== null) {
          troubleSince = null;
          emit({ kind: 'unavailable', reason, at: message.at });
          return;
        }
        trouble(message.at);
        return;
      }
      case 'sample': {
        const decoded = decode(message);
        if ('dropped' in decoded) {
          // Happens at every quit and launch of Spotify, and nothing is wrong: no log line, and
          // it neither starts nor ends a run of trouble.
          if (decoded.dropped === 'unconfirmed') return;
          note(`dropped a reading: ${decoded.dropped}`);
          trouble(message.at);
          return;
        }
        troubleSince = null;
        if (decoded.note !== undefined) note(describeNote(decoded.note));
        emit(decoded.sample);
        return;
      }
    }
  }

  return {
    start(listener) {
      if (onSample !== null) throw new Error('The now-playing source is already started');
      onSample = listener;
      failures = 0;
      lastLogged = null;
      launch();
    },
    stop() {
      onSample = null;
      if (restartTimer !== null) clearTimeout(restartTimer);
      restartTimer = null;
      clearWatchdog();
      const running = child;
      child = null;
      running?.kill();
    },
    pollNow() {
      child?.write(WAKE);
    },
  };
}

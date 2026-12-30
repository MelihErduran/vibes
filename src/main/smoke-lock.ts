/**
 * The sync lock's part of the smoke check (src/main/smoke.ts). It takes in every status of the
 * player and every report of the lock as they come, works out the true drift of each status
 * (smoke-sync.ts, which also holds every judgement), and runs the steps that move the song or
 * the offset and watch the video follow:
 *
 * - `start`: after the first play the lock reaches `locked`, and the video stays in step;
 * - `follow`: after anything the video has to follow, it is in step again within a few seconds
 *   and stays so. smoke.ts calls it too, after its own steps (back on screen, the video given
 *   back);
 * - `followTheSong`: the song pauses and plays on, is sought far forward and back, nudges and
 *   "Reset" are pressed in the window, and the video ends before the song. The small nudges must
 *   move the video without a seek (D-064).
 *
 * A step in which the player waited for YouTube proves nothing (`waitedForYouTube`). But a load
 * that is never answered has to be sent again (D-081), and the end of the run waits for that and
 * fails without it, and if the last is not answered after every retry (`judgeLoads`).
 *
 * Each step's numbers go into `result`, which smoke.ts writes with the rest as `lock`.
 */
import type { BrowserWindow } from 'electron';
import type { HostStatus, PlayerState } from '@shared/player-protocol';
import { roundToMs, type SyncReport } from '@shared/sync';
import { SIMULATED_TRACK, type SongControl } from './now-playing/simulated';
import { FIXED_TRACK_URI, SMOKE_VIDEO_ID, type FixedMatchController } from './resolver/fixed';
import { pressSyncButton, stageNow, SYNC_BUTTON, type StageNow } from './smoke-probes';
import {
  IN_STEP_WITHIN_MS,
  judgeOver,
  judgePause,
  judgeSmallNudges,
  judgeStep,
  observe,
  overNumbers,
  pauseNumbers,
  SENT_AGAIN_AFTER_MS,
  SENT_AGAIN_MARGIN_MS,
  STOP_WITHIN_MS,
  stepNumbers,
  stepOutcome,
  unansweredLoads,
  waitedForYouTube,
  type CommandContext,
  type Observation,
  type OverNumbers,
  type PauseNumbers,
  type StepNumbers,
  type StepVerdict,
  type Truth,
  type UnansweredLoads,
  type Verdict,
} from './smoke-sync';

/**
 * How long the drift is watched once the video is in step and the lock says it is locked. The
 * main process hears of the player once a second or a little less often while its state stays
 * the same (src/renderer/src/player/status-reports.ts), so this is two reports at least.
 */
const STEADY_MS = 2_500;
/** ...and after the first play, "a few seconds" of steady state. */
const START_STEADY_MS = 4_000;
/** How long the song stays paused: two of the player's reports, after the lock's seek if any. */
const SONG_PAUSED_MS = 2_500;
/**
 * The song's seeks: far forward, into video the player has surely not buffered, then back past
 * where it was. The song plays on repeat (simulated.ts), so it is kept well before its end, where
 * it would start again by itself.
 */
const SEEK_FORWARD_S = 120;
const SEEK_BACK_S = 130;
const SONG_LATEST_S = SIMULATED_TRACK.durationSeconds - 60;
/**
 * The video's end is put this far ahead of the song. The lock stops the video a second before
 * its end (sync-tuning.ts, END_MARGIN_S), and the seek there takes about half a second, so the
 * video plays for a few seconds first.
 */
const VIDEO_END_LEAD_S = 6;
/** How long the player has to stay stopped while the song goes on past the video's end. */
const STAY_STOPPED_MS = 2_000;
/** Then the song is sought back this far, into the video again. */
const BACK_INTO_VIDEO_S = 20;
/**
 * How soon the lock's report must carry a new offset after a button is pressed: the IPC both
 * ways, and a report the moment its phase changes, which a nudge does at once.
 */
const OFFSET_REPORTED_MS = 2_000;
/** Between two presses of a burst: less than the lock waits for another (NUDGE_DEBOUNCE_MS). */
const BETWEEN_PRESSES_MS = 100;
/**
 * How long the end of the run waits, at most, for a load without an answer: until it has been sent
 * again as often as the lock may, and the last has had as long as the first (`neverAnswered`).
 */
const LOADS_JUDGED_WITHIN_MS =
  [...SENT_AGAIN_AFTER_MS, ...SENT_AGAIN_AFTER_MS.slice(0, 1)].reduce((sum, ms) => sum + ms, 0) +
  SENT_AGAIN_MARGIN_MS;
/** How often the stage is read while the video's end is near, for player and message together. */
const STAGE_READ_MS = 100;

/** What the smoke check can do to the run's match (src/main/resolver/fixed.ts). */
export type SmokeMatch = Pick<
  FixedMatchController,
  'current' | 'setHasVideo' | 'setOffset' | 'resetOffset'
>;

/** What happened when the song went past the end of its video, and back into it. */
interface VideoOverStep extends OverNumbers {
  /** The offset set to get there, in seconds, and how far ahead of the song the end then was. */
  offsetSeconds: number;
  leadSeconds: number;
  stageMeanwhile: StageNow;
  stageAfterwards: StageNow | null;
  /** How often the stage was read meanwhile, and how often it showed player and message both. */
  stageReads: { reads: number; together: number };
}

/** The lock's part of the result: numbers for each step, by name. */
export interface LockResult {
  /** The output latency in force, which the true drift allows for. */
  latencyMs: number | null;
  steps: Record<string, StepNumbers & { verdict: StepVerdict }>;
  songPaused: PauseNumbers | null;
  videoOver: VideoOverStep | null;
  /** The loads that YouTube did not answer; null if the run ended before they were judged. */
  unanswered: UnansweredLoads | null;
}

/** What the lock's steps need from the rest of the check. */
export interface LockCheckContext {
  /** Notes in the run's timeline what the check does. */
  note: (what: string) => void;
  /** Where the steps put failed checks, and reasons the run could prove nothing. */
  failures: string[];
  environment: string[];
  /** macOS and the page both say the window can be seen now. */
  onScreenNow(window: BrowserWindow): Promise<boolean>;
  /** macOS has said since `from` (epoch ms) that the window could not be seen. */
  hiddenSince(from: number): boolean;
  /** What the app handed the check, once it has. */
  song(): SongControl | undefined;
  match(): SmokeMatch | undefined;
  /** The output latency in force, in seconds. */
  latencySeconds(): number;
}

export interface LockCheck {
  /** Takes in a status of the player, as it came. */
  observe(status: HostStatus): void;
  /** Takes in a report of the lock, as it came. */
  report(report: SyncReport): void;
  /** From the first play (whose load came before it), the lock reaches `locked`, in step. */
  start(window: BrowserWindow): Promise<void>;
  /**
   * After something the video has to follow, from `from` (epoch ms): waits until it is in step
   * and the lock says it is locked (or IN_STEP_WITHIN_MS has gone by), watches it STEADY_MS
   * more, and judges the step.
   */
  follow(window: BrowserWindow, step: string, from: number): Promise<void>;
  /** The song paused and played, sought, nudged in the window, and taken past the video's end. */
  followTheSong(window: BrowserWindow): Promise<void>;
  /**
   * Whether the player was waiting for YouTube since `from` (epoch ms), in a step that wanted it in
   * the state `wanted`: then the step proves nothing.
   */
  waited(from: number, wanted: PlayerState): boolean;
  /**
   * The end of the lock's part: waits for a load that is still without an answer to be sent again
   * and answered. Fails a run in which one was not sent again in time, or was never answered.
   */
  judgeLoads(window: BrowserWindow): Promise<void>;
  readonly result: LockResult;
  /** YouTube's `ended` was reported: the lock is meant to stop every video before its end. */
  everEnded(): boolean;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function createLockCheck(context: LockCheckContext): LockCheck {
  const { note, failures, environment } = context;
  /** Every status, with its true drift where it has one, and every report of the lock. */
  const observations: Observation[] = [];
  const lockReports: SyncReport[] = [];
  /** When the lock sent each command, by its number, and whether it was one of speed. */
  const sent = new Map<number, Pick<CommandContext, 'sentAt' | 'speedOnly'>>();
  /** The numbers of the commands after which the player reported a state other than playing. */
  const stillAfter = new Set<number>();
  /** Hear that something came: a status or a report. */
  const changeListeners = new Set<() => void>();
  /** Whether the song plays, as the check last told it (it starts playing), and since when. */
  let songPlaying = true;
  let songSince = Number.NEGATIVE_INFINITY;
  let ended = false;
  const result: LockResult = {
    latencyMs: null,
    steps: {},
    songPaused: null,
    videoOver: null,
    unanswered: null,
  };

  const changed = (): void => {
    for (const listener of changeListeners) listener();
  };

  /**
   * Where the song and the video should be, as the main process knows it: the song read now,
   * the match's offset in force, and the latency setting.
   */
  function truth(): Truth {
    const song = context.song();
    const match = context.match()?.current().match;
    return {
      song:
        song === undefined
          ? null
          : { position: song.position(), at: Date.now(), playing: songPlaying, since: songSince },
      offsetSeconds: match?.status === 'matched' ? match.offset.seconds : null,
      latencySeconds: context.latencySeconds(),
    };
  }

  /**
   * Plays, pauses or seeks the made-up song, noting when (where the song was before then no
   * longer follows from where it is) and whether it plays afterwards.
   */
  function songCommand(
    what: string,
    playing: boolean,
    command: (song: SongControl) => void,
  ): number {
    const at = Date.now();
    note(`smoke: ${what}`);
    songSince = at;
    songPlaying = playing;
    const song = context.song();
    if (song !== undefined) command(song);
    return at;
  }

  /**
   * Waits until `condition` holds, asked again whenever a status or a report comes. Resolves
   * with whether it held in time.
   */
  function waitUntil(condition: () => boolean, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (condition()) {
        resolve(true);
        return;
      }
      const settle = (met: boolean): void => {
        clearTimeout(timer);
        changeListeners.delete(check);
        resolve(met);
      };
      const check = (): void => {
        if (condition()) settle(true);
      };
      const timer = setTimeout(
        () => {
          settle(condition());
        },
        Math.max(0, timeoutMs),
      );
      changeListeners.add(check);
    });
  }

  /**
   * A step of the lock's proves something only if the window starts it on screen. After one
   * that did not (already reported), the rest would prove nothing either.
   */
  async function readyFor(window: BrowserWindow, step: string): Promise<boolean> {
    if (await context.onScreenNow(window)) return true;
    environment.push(`window-not-on-screen-before-${step}`);
    return false;
  }

  /**
   * Reports a step's failures, unless macOS said meanwhile that the window could not be seen:
   * then the app was right to keep the video paused, and the step proves nothing.
   */
  async function failUnlessOffScreen(
    window: BrowserWindow,
    step: string,
    from: number,
    names: readonly string[],
  ): Promise<void> {
    if (names.length === 0) return;
    if (!context.hiddenSince(from) && (await context.onScreenNow(window))) failures.push(...names);
    else environment.push(`window-not-on-screen-during-${step}`);
  }

  /** Reports what a step comes to. */
  async function settle(
    window: BrowserWindow,
    step: string,
    from: number,
    verdict: Verdict,
  ): Promise<void> {
    environment.push(...verdict.environment);
    await failUnlessOffScreen(window, step, from, verdict.failures);
  }

  async function follow(
    window: BrowserWindow,
    step: string,
    from: number,
    { steadyMs = STEADY_MS, afterCommand = true } = {},
  ): Promise<void> {
    const numbersNow = (): StepNumbers =>
      stepNumbers(observations, lockReports, { from, to: Date.now() }, { afterCommand });
    await waitUntil(
      () => {
        const numbers = numbersNow();
        return numbers.msToInStep !== null && numbers.msToLocked !== null;
      },
      from + IN_STEP_WITHIN_MS - Date.now(),
    );
    await delay(steadyMs);
    const numbers = numbersNow();
    const verdict = judgeStep(numbers);
    result.steps[step] = { verdict, ...numbers };
    note(`smoke: ${step}: ${verdict}, in step after ${numbers.msToInStep ?? 'never'} ms`);
    const outcome = stepOutcome(step, verdict);
    if (outcome.environment !== null) environment.push(outcome.environment);
    if (outcome.failure !== null) await failUnlessOffScreen(window, step, from, [outcome.failure]);
  }

  /**
   * Reads the stage every STAGE_READ_MS until stopped, counting the reads that found the player
   * and the message on screen together.
   */
  function watchStage(window: BrowserWindow): { stop(): Promise<VideoOverStep['stageReads']> } {
    const seen = { reads: 0, together: 0 };
    // An object, so that the loop sees `stop` change it while it awaits.
    const watch = { on: true };
    const reading = (async () => {
      while (watch.on) {
        try {
          const stage = await stageNow(window);
          seen.reads += 1;
          if (stage.playerHidden === false && stage.message) seen.together += 1;
        } catch {
          // The page is going away; the result says how many reads there were.
        }
        await delay(STAGE_READ_MS);
      }
    })();
    return {
      async stop() {
        watch.on = false;
        await reading;
        return seen;
      },
    };
  }

  async function followTheSong(window: BrowserWindow): Promise<void> {
    const song = context.song();
    const match = context.match();
    if (song === undefined || match === undefined) {
      failures.push('smoke-has-no-song-or-match');
      return;
    }
    // Each part needs the window on screen as it starts; the first that has not ends it.

    // The song pauses: so does the video, on the song's frame. It plays on: so does the video.
    if (!(await readyFor(window, 'song-paused'))) return;
    const pausedAt = songCommand('pause the song', false, (it) => {
      it.pause();
    });
    await delay(SONG_PAUSED_MS);
    const paused = pauseNumbers(observations, lockReports, { from: pausedAt, to: Date.now() });
    result.songPaused = paused;
    await settle(window, 'song-paused', pausedAt, judgePause(paused));
    const playedAt = songCommand('play the song', true, (it) => {
      it.play();
    });
    await follow(window, 'song-resumed', playedAt);

    // The song is sought far forward, and back past where it was.
    const seeks = [
      { step: 'seek-forward', to: () => Math.min(song.position() + SEEK_FORWARD_S, SONG_LATEST_S) },
      { step: 'seek-back', to: () => Math.max(song.position() - SEEK_BACK_S, 0) },
    ];
    for (const { step, to } of seeks) {
      if (!(await readyFor(window, step))) return;
      const seconds = to();
      const soughtAt = songCommand(
        `seek the song to ${seconds.toFixed(1)} s`,
        songPlaying,
        (it) => {
          it.seek(seconds);
        },
      );
      await follow(window, step, soughtAt);
    }

    // Through the window: a nudge of a second, three small ones in a burst, and "Reset", which
    // goes back to the fixed match's first guess of 0 s (resolver/fixed.ts).
    const before = truth().offsetSeconds ?? 0;
    const presses = [
      {
        step: 'nudge',
        label: SYNC_BUTTON.nudgeAheadOneSecond,
        times: 1,
        offsetMs: Math.round((before + 1) * 1000),
      },
      {
        step: 'small-nudges',
        label: SYNC_BUTTON.nudgeAheadOneTenth,
        times: 3,
        offsetMs: Math.round((before + 1.3) * 1000),
      },
      { step: 'reset', label: SYNC_BUTTON.reset, times: 1, offsetMs: 0 },
    ];
    for (const { step, label, times, offsetMs } of presses) {
      if (!(await readyFor(window, step))) return;
      const pressedAt = Date.now();
      for (let i = 0; i < times; i++) {
        const pressed = await pressSyncButton(window, label);
        note(`smoke: press "${label}": ${pressed}`);
        if (pressed !== 'pressed') {
          failures.push(`${step}-button-${pressed}`);
          return;
        }
        await delay(BETWEEN_PRESSES_MS);
      }
      // It reports a nudge as soon as it carries it out, also while the player waits.
      const reported = await waitUntil(
        () => lockReports.some((report) => report.at >= pressedAt && report.offsetMs === offsetMs),
        OFFSET_REPORTED_MS,
      );
      if (!reported) await failUnlessOffScreen(window, step, pressedAt, [`${step}-not-applied`]);
      await follow(window, step, pressedAt);
      if (step !== 'small-nudges') continue;
      const span = { from: pressedAt, to: Date.now() };
      await settle(window, step, pressedAt, judgeSmallNudges(observations, lockReports, span));
    }

    await videoOver(window, song, match);
  }

  /**
   * The video ends before the song: the offset is set so that its end comes VIDEO_END_LEAD_S
   * ahead of the song, the lock must stop it before YouTube's end and the message take the
   * player's place, and a seek back in the song must bring it again. The offset is put back.
   */
  async function videoOver(
    window: BrowserWindow,
    song: SongControl,
    match: SmokeMatch,
  ): Promise<void> {
    if (!(await readyFor(window, 'video-over'))) return;
    // The video's length as the player gives it while playing: good to about a second (D-040).
    const duration = observations.findLast(
      ({ status, telling }) => telling && status.state === 'playing' && status.duration > 0,
    )?.status.duration;
    if (duration === undefined) {
      failures.push('video-length-unknown');
      return;
    }
    const offsetSeconds = roundToMs(duration - song.position() - VIDEO_END_LEAD_S);
    const setAt = Date.now();
    note(`smoke: offset ${offsetSeconds.toFixed(3)} s: the video ends ${VIDEO_END_LEAD_S} s on`);
    match.setOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID, offsetSeconds);
    const stage = watchStage(window);

    const sinceSet = (): OverNumbers =>
      overNumbers(observations, lockReports, { from: setAt, to: Date.now() });
    const over = await waitUntil(() => sinceSet().msToOver !== null, (VIDEO_END_LEAD_S + 3) * 1000);
    if (over) await waitUntil(() => sinceSet().msToStopped !== null, STOP_WITHIN_MS);
    await delay(STAY_STOPPED_MS);
    const stageMeanwhile = await stageNow(window);
    const numbers = sinceSet();
    const step: VideoOverStep = {
      ...numbers,
      offsetSeconds,
      leadSeconds: VIDEO_END_LEAD_S,
      stageMeanwhile,
      stageAfterwards: null,
      stageReads: { reads: 0, together: 0 },
    };
    result.videoOver = step;
    const verdict = judgeOver(numbers);
    if (numbers.msToOver !== null) {
      if (stageMeanwhile.playerHidden !== true) {
        verdict.failures.push('player-shown-past-the-video-end');
      }
      if (!stageMeanwhile.message) verdict.failures.push('no-message-past-the-video-end');
    }
    await settle(window, 'video-over', setAt, verdict);

    // Back into the video: it is loaded again, in step.
    if (await readyFor(window, 'back-into-video')) {
      const back = Math.max(song.position() - BACK_INTO_VIDEO_S, 0);
      const backAt = songCommand(`seek the song to ${back.toFixed(1)} s`, songPlaying, (it) => {
        it.seek(back);
      });
      await follow(window, 'back-into-video', backAt);
      const stageAfterwards = await stageNow(window);
      step.stageAfterwards = stageAfterwards;
      if (stageAfterwards.playerHidden !== false) failures.push('player-hidden-back-in-the-video');
      if (stageAfterwards.message) failures.push('message-shown-back-in-the-video');
    }
    step.stageReads = await stage.stop();
    if (step.stageReads.together > 0) failures.push('player-and-message-shown-together');

    // The offset is put back, and the video follows it.
    if (!(await readyFor(window, 'offset-put-back'))) return;
    const resetAt = Date.now();
    note('smoke: put the offset back');
    match.resetOffset(FIXED_TRACK_URI, SMOKE_VIDEO_ID);
    await follow(window, 'offset-put-back', resetAt);
  }

  return {
    observe(status) {
      const previous = observations.at(-1)?.status;
      const command = {
        ...(sent.get(status.seq) ?? { sentAt: null, speedOnly: false }),
        sawStill:
          stillAfter.has(status.seq) || (previous !== undefined && previous.state !== 'playing'),
      };
      if (status.state !== 'playing') stillAfter.add(status.seq);
      if (status.state === 'ended') ended = true;
      observations.push(observe(status, command, truth()));
      changed();
    },
    report(report) {
      lockReports.push(report);
      if (report.command !== null) {
        const { seq, type } = report.command;
        sent.set(seq, { sentAt: report.at, speedOnly: type === 'speed' });
      }
      changed();
    },
    async start(window) {
      result.latencyMs = Math.round(context.latencySeconds() * 1000);
      const first = observations.find(({ status }) => status.state === 'playing')?.status;
      if (first === undefined) return;
      await follow(window, 'start', first.sampledAt, {
        steadyMs: START_STEADY_MS,
        afterCommand: false,
      });
      const start = result.steps.start;
      if (start?.msToLocked !== null) return;
      if (start.waited) environment.push('slow-network-before-locked');
      else await failUnlessOffScreen(window, 'start', first.sampledAt, ['never-locked']);
    },
    follow: (window, step, from) => follow(window, step, from),
    followTheSong,
    waited: (from, wanted) =>
      waitedForYouTube(observations, lockReports, { from, to: Date.now() }, wanted),
    async judgeLoads(window) {
      const now = (): UnansweredLoads => unansweredLoads(observations, lockReports);
      const from = Date.now();
      if (now().pending) note('smoke: wait for the load to be sent again, or answered');
      await waitUntil(() => !now().pending || now().leftWaiting, LOADS_JUDGED_WITHIN_MS);
      const loads = now();
      result.unanswered = loads;
      const names: string[] = [];
      if (loads.leftWaiting) names.push('unanswered-load-not-sent-again');
      if (loads.neverAnswered) names.push('load-never-answered');
      if (loads.sentWithoutNeed) names.push('answered-load-sent-again');
      await failUnlessOffScreen(window, 'unanswered-load', from, names);
    },
    result,
    everEnded: () => ended,
  };
}

/**
 * The sync lock: what the player is told, and when, so that the video stays with the song.
 *
 * A pure reducer, like the song clock (src/main/now-playing/song-clock.ts): `stepSync(state,
 * input)` is called whenever anything it depends on changes and whenever it asked to be woken,
 * and returns at most one command for the player. No I/O, no clock and no timers of its own:
 * time comes in as an argument. It is the only thing in the app that commands the player.
 *
 * A step has three parts. `observe` (sync-observe.ts) takes in what has happened: a player
 * report, a song event, a new target or offset. The drift is read from the reports believed
 * since the last command took effect, and what the last command achieved is learnt from
 * (sync-judge.ts). Then `decide`, below, works out the one command the player needs now, from
 * the most pressing rule down:
 *
 * A clip that is not time-locked (`SyncTarget.loose`) keeps rules 1, 3 and 4 and has one of its
 * own in place of the others: it plays from its start, and round again (`whileLoose`).
 *
 * 1. Nothing plays without a song and a video for it, or with a video for another song: the
 *    player is stopped (after a second's grace for the second case: the two arrive separately).
 * 2. Past the video's end the player is stopped, before YouTube's end screen can show.
 * 3. Off screen it is paused, and nothing is loaded, played or sought.
 * 4. With the song paused it is paused, and put at the right frame with one seek.
 * 5. Before the video's start it is held, paused at its first frame, and started on time.
 * 6. Otherwise it plays where the song is: loaded, resumed, sent after a seek or a nudge at
 *    once, and corrected for drift when that has lasted. Where it has only a little to go, for a
 *    small nudge or drift, it plays at another speed for a moment instead of a seek, because
 *    YouTube shows the title for 4 s after every seek (D-062, D-064).
 *
 * A load that YouTube never answers leaves the player buffering for good. It is sent again, a few
 * times and further and further apart, and rules 5 and 6 say from where (ANSWER_WAIT_MS, D-081).
 *
 * Every command is remembered with its number, and a report is judged only once it is known to
 * come after the command (see sync-observe.ts), so the same input twice never sends a command
 * twice. Pauses and stops the player does not obey are sent again once a second (RESEND_MS).
 * The numbers are in sync-tuning.ts.
 */
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type {
  HostCommand,
  HostStatus,
  NumberedCommand,
  PlayerState,
} from '@shared/player-protocol';
import type { SyncPhase, SyncReason } from '@shared/sync';
import {
  afterCorrection,
  afterReading,
  correctionDue,
  ignoredSpeed,
  learnLag,
  loadLagMs,
  median,
  readDrift,
  seekLagMs,
  speedChangeFor,
  type DriftReading,
} from './sync-judge';
import { observe } from './sync-observe';
import {
  clampToVideo,
  videoClockOf,
  videoEnd,
  viewOf,
  type Loaded,
  type Subject,
  type SyncState,
  type Told,
  type View,
} from './sync-state';
import {
  ANSWER_WAIT_MS,
  DRIFT_TOLERANCE_MS,
  DRIFT_WINDOW,
  END_MARGIN_S,
  FOLLOW_UP_MS,
  PLAY_AFTER_SEEK_LAG_MS,
  PLAY_LAG_MS,
  HOLD_FRAME_TOLERANCE_S,
  HOLD_MIN_S,
  MAX_ANCHOR_LEAD_MS,
  MAX_LEARNABLE_RESIDUAL_MS,
  MAX_LOAD_RETRIES,
  MAX_SPEED_SHIFT_MS,
  MISMATCH_GRACE_MS,
  NUDGE_DEBOUNCE_MS,
  NUDGE_MAX_WAIT_MS,
  PLAY_RESEND_MS,
  RESEND_MS,
  RESYNC_TOLERANCE_MS,
  SAMPLE_MAX_AGE_MS,
  STALE_REPORT_MS,
  STATUS_SKEW_MS,
} from './sync-tuning';

export { initialSyncState, type SyncState } from './sync-state';
// What the lock is doing and why it sent a command: shared, because the UI reports both to the
// main process (`SyncReport`).
export type { SyncPhase, SyncReason } from '@shared/sync';

/** The video to show and how it lies against the song. */
export interface SyncTarget {
  trackUri: string;
  videoId: string;
  offsetSeconds: number;
  /** From the resolver, until the player has said; null when it does not know. */
  durationSeconds: number | null;
  /** Another performance of the song: it plays loosely, not time-locked. */
  loose: boolean;
}

export interface SyncInput {
  /** Epoch milliseconds, by the wall clock. */
  nowMs: number;
  /** The host page is running and listening. */
  ready: boolean;
  /** `usePlayerVisibility().onScreen`: the only state in which the player may play. */
  onScreen: boolean;
  /** Null when there is no video to show. */
  target: SyncTarget | null;
  nowPlaying: NowPlayingSnapshot;
  outputLatencySeconds: number;
  /** The player's last report, whichever command it comes after. */
  status: HostStatus | null;
  /**
   * The player said it cannot play the loaded video (`PlayerHost.error`). It is about the
   * video last loaded: a target that names another video is loaded all the same.
   */
  failed: boolean;
}

export interface SyncStep {
  state: SyncState;
  phase: SyncPhase;
  /**
   * At most one command; when more are due, the next call brings them (`wakeAtMs`). The engine
   * numbers them 1, 2, 3 and so on, and knows by `HostStatus.seq` which a report comes after.
   */
  command: (NumberedCommand & { reason: SyncReason }) | null;
  /** Call again at this time even if nothing has changed; null when nothing is due. */
  wakeAtMs: number | null;
  /**
   * Video time minus where it should be, in milliseconds, when it can be judged: positive means
   * the video is ahead. Null while loading, settling, off screen, before the start or over.
   * While paused, how far the paused frame is from the song's.
   */
  driftMs: number | null;
}

/** A command the engine has decided on, with what it needs to remember about it. */
interface Order {
  command: HostCommand;
  reason: SyncReason;
  /** The lag a seek or load aimed for, if its outcome may teach the lag. */
  learnMs: number | null;
  /** The drift a correction corrects. */
  corrected: number | null;
  /** For another speed, how far off the video is; null for the other commands. */
  offMs: number | null;
  /** A play to be followed at once by a seek. */
  resync: boolean;
}

interface Plan {
  phase: SyncPhase;
  order: Order | null;
  driftMs: number | null;
  /** When something falls due if nothing else happens first. */
  wakeAtMs: number | null;
}

export function stepSync(state: SyncState, input: SyncInput): SyncStep {
  const view = viewOf(input);
  const observed = observe(state, input, view);
  const reading = readDriftOf(observed, view);
  const known = learn(observed, reading, view.now);
  const plan = decide(known, input, view, reading);
  const wakeAtMs = plan.wakeAtMs !== null && plan.wakeAtMs > view.now ? plan.wakeAtMs : null;
  const { order } = plan;
  if (order === null) {
    return { state: known, phase: plan.phase, command: null, wakeAtMs, driftMs: plan.driftMs };
  }
  const next = record(known, order, view);
  // A command that has to follow this one at once (a seek after a play) is due now.
  const followUp = decide(next, input, view, null).order !== null;
  return {
    state: next,
    phase: plan.phase,
    command: { seq: next.seq, command: order.command, reason: order.reason },
    wakeAtMs: followUp ? view.now + FOLLOW_UP_MS : wakeAtMs,
    driftMs: plan.driftMs,
  };
}

// ---- Reading and learning ------------------------------------------------------------------

/**
 * The drift by the reports believed so far, while the song plays and the video belongs to it.
 * None while a nudge waits to be carried out: the video is still where the old offset put it,
 * so against the new one its drift is the nudge itself, and says nothing about the last seek.
 * None either until the song's anchor has settled. Each report is judged by the anchor as it is
 * now, so from then on those taken while it was settling count too.
 */
function readDriftOf(s: SyncState, view: View): DriftReading | null {
  if (s.nudge !== null || view.now < s.settleUntil) return null;
  const clock = videoClockOf(view);
  if (clock === null || view.song?.anchor.playing !== true) return null;
  return readDrift(usableSamples(s, view), clock, view.now);
}

function usableSamples(s: SyncState, view: View): SyncState['samples'] {
  return s.samples.filter(
    (sample) => sample.at >= s.songEventAt && sample.at >= view.now - SAMPLE_MAX_AGE_MS,
  );
}

/**
 * How far a nudge has to move the video, in ms and negative for forwards: where the last reports
 * put it, against where the new offset wants it. One report will do, as they are exact (D-012).
 * Null when none can say, and then only a seek will do.
 */
function offForNudge(s: SyncState, view: View): number | null {
  const clock = videoClockOf(view);
  if (clock === null || view.now < s.settleUntil) return null;
  const off = usableSamples(s, view).map(({ at, videoTime }) => (videoTime - clock(at)) * 1000);
  return off.length === 0 ? null : median(off.slice(-DRIFT_WINDOW));
}

/**
 * The first reading after a seek or load says where it took the video: so how far ahead the
 * next one should aim, and, for a drift correction, whether corrections are helping.
 */
function learn(s: SyncState, reading: DriftReading | null, now: number): SyncState {
  let next = s;
  const { move } = s;
  if (move?.effectAt != null && !move.judged && reading !== null) {
    const left = reading.driftMs;
    if (move.speed !== null && ignoredSpeed(move.speed.offMs, left)) {
      // Seeks from here on, and at once for a nudge, which must move the video.
      const nudge = move.reason === 'offset-changed' ? { since: 0, last: 0, byMs: left } : s.nudge;
      return { ...s, move: { ...move, judged: true }, oneSpeed: true, nudge };
    }
    const taught = move.learnMs !== null && Math.abs(left) <= MAX_LEARNABLE_RESIDUAL_MS;
    next = {
      ...s,
      move: { ...move, judged: true },
      lags: taught
        ? learnLag(s.lags, move.kind === 'load' ? 'load' : 'seek', move.learnMs - left)
        : s.lags,
      backoff:
        move.corrected === null ? s.backoff : afterCorrection(s.backoff, move.corrected, left),
    };
  }
  if (s.startUnjudged && reading !== null && Math.abs(reading.driftMs) <= DRIFT_TOLERANCE_MS) {
    next = { ...next, startUnjudged: false };
  }
  const backoff = afterReading(next.backoff, reading, now);
  return backoff === next.backoff ? next : { ...next, backoff };
}

// ---- Deciding ------------------------------------------------------------------------------

function decide(s: SyncState, input: SyncInput, view: View, reading: DriftReading | null): Plan {
  const { song, target, now } = view;
  if (!input.ready) return still('idle');
  if (song === null || target === null) {
    return halt(s, input.status, now, 'stop', 'no-video', 'idle');
  }
  if (target.trackUri !== song.uri) return mismatched(s, input, now);
  const subject = s.subject;
  if (subject === null) return still('idle'); // cannot happen: observe follows the target
  if (input.failed && s.lastVideoId === target.videoId) {
    return input.onScreen
      ? still('failed')
      : halt(s, input.status, now, 'pause', 'off-screen', 'failed');
  }
  if (subject.over && !target.loose) return halt(s, input.status, now, 'stop', 'over', 'over');
  if (!input.onScreen) return halt(s, input.status, now, 'pause', 'off-screen', 'off-screen');

  const retryAt = retryDueAt(s);
  const retry = retryAt !== null && now >= retryAt;
  const loaded = !retry && s.loaded?.videoId === target.videoId ? s.loaded : null;
  const quiet = now < s.quietUntil;
  const context: Context = { s, input, view, target, subject, loaded, retry, quiet };
  const { playing } = song.anchor;
  const plan = target.loose
    ? whileLoose(context, playing)
    : playing
      ? whilePlaying(context, reading)
      : whilePaused(context);
  return retry ? plan : { ...plan, wakeAtMs: earliest(plan.wakeAtMs, retryAt) };
}

/** When the last load is to be sent again if it is still not answered; null when it is not to be. */
function retryDueAt({ unanswered }: SyncState): number | null {
  if (unanswered === null || unanswered.retries >= MAX_LOAD_RETRIES) return null;
  return unanswered.since + ANSWER_WAIT_MS * 2 ** unanswered.retries;
}

/** What the rules for a song that has a video, on screen, work from. */
interface Context {
  s: SyncState;
  input: SyncInput;
  view: View;
  target: SyncTarget;
  subject: Subject;
  /** The video the player has, if it is the target's, and not one to be loaded again. */
  loaded: Loaded | null;
  /** YouTube never answered the last load: it is as good as none, and sent again (D-081). */
  retry: boolean;
  /** The Mac has just woken: nothing moves the video yet (WAKE_GRACE_MS). */
  quiet: boolean;
}

/** The target names another track than Spotify's: wait a moment for the other to catch up. */
function mismatched(s: SyncState, input: SyncInput, now: number): Plan {
  const since = s.mismatchSince ?? now;
  if (now - since >= MISMATCH_GRACE_MS) {
    return halt(s, input.status, now, 'stop', 'no-video', 'idle');
  }
  const order = input.onScreen ? null : haltOrder(s, input.status, now, 'pause', 'off-screen');
  return { phase: 'idle', order, driftMs: null, wakeAtMs: since + MISMATCH_GRACE_MS };
}

function whilePaused(c: Context): Plan {
  const { s, input, view, target, subject, loaded } = c;
  const now = view.now;
  const frame = clampToVideo(videoTimeNow(view), videoEnd(subject, target));
  if (c.quiet) {
    return { ...still('paused'), order: haltOrder(s, input.status, now, 'pause', 'song-paused') };
  }
  if (loaded === null) return act('paused', order(load(target.videoId, frame), 'load'));
  // A pause straight after a load leaves the player black (M3): it has to play once first.
  if (!loaded.seenPlaying) {
    return s.told?.kind === 'play'
      ? still('paused')
      : act('paused', order({ type: 'play' }, 'load'));
  }
  const halting = haltOrder(s, input.status, now, 'pause', 'song-paused');
  if (halting !== null) return act('paused', halting);

  const report = pausedReport(s, input.status, now);
  if (report === null) return { ...still('paused'), wakeAtMs: nudgeDueAt(s) };
  const driftMs = wholeMs(report.videoTime - frame);
  // Spotify's pause is noticed about 285 ms late, so the video has run on: one seek puts it
  // right. One per paused position, however well it lands; a nudge always moves it.
  const nudged = isNudgeDue(s, now);
  const off = Math.abs(driftMs) > DRIFT_TOLERANCE_MS;
  const moved =
    subject.pausedFrame === null ||
    Math.abs(subject.pausedFrame - frame) * 1000 > DRIFT_TOLERANCE_MS;
  if (nudged || (off && moved)) {
    return {
      ...act('paused', order(seek(frame), nudged ? 'offset-changed' : 'song-paused')),
      driftMs,
    };
  }
  return { phase: 'paused', order: null, driftMs, wakeAtMs: nudgeDueAt(s) };
}

function whilePlaying(c: Context, reading: DriftReading | null): Plan {
  const { s, input, view, target, subject, loaded } = c;
  const now = view.now;
  const videoTime = videoTimeNow(view);
  const end = videoEnd(subject, target);
  if (c.quiet) return { ...still('settling'), wakeAtMs: s.quietUntil };
  const held = heldFrame(c);
  if (isBeforeStart(s, loaded, videoTime, held)) return hold(c, videoTime, held);

  if (loaded === null) {
    const lagMs = loadLagMs(s.lags, !s.warm);
    const learnMs = s.warm && now >= s.settleUntil ? lagMs : null;
    const start = clampToVideo(videoTime + lagMs / 1000, end);
    return act('loading', order(load(target.videoId, start), loadReason(c), { learnMs }));
  }
  if (s.told?.kind !== 'play') return resume(c, videoTime);

  const seekTo = (reason: SyncReason, extra: Partial<Order> = {}): Plan => {
    const lagMs = seekLagMs(s.lags);
    const learnMs = now >= s.settleUntil ? lagMs : null;
    const aim = clampToVideo(videoTime + lagMs / 1000, end);
    return act('settling', order(seek(aim), reason, { learnMs, ...extra }));
  };
  /** Moves a video that is `offMs` off: unseen by its speed if that will do, or with a seek. */
  const putRight = (offMs: number | null, reason: SyncReason, corrected: number | null): Plan => {
    const change = offMs === null || s.oneSpeed ? null : speedChangeFor(offMs);
    if (change === null) return seekTo(reason, { corrected });
    return act('settling', order({ type: 'speed', ...change }, reason, { corrected, offMs }));
  };
  if (s.move?.kind === 'play' && s.move.resync) return seekTo(s.move.reason);
  if (isUnobeyedPlay(s, loaded, input.status, now)) {
    return act('settling', order({ type: 'play' }, 'unexpected-state', { resync: true }));
  }
  if (s.jumpPending) return seekTo('song-seeked');

  const overAt = end === null ? null : stillToCome(now, end - END_MARGIN_S - videoTime);
  const wakeAtMs = earliest(overAt, nudgeDueAt(s), s.settleUntil > now ? s.settleUntil : null);
  if (s.nudge !== null && loaded.switched && isNudgeDue(s, now)) {
    // A small one waits for the end of the last, when the reports say again where the video is.
    const small = Math.abs(s.nudge.byMs) <= MAX_SPEED_SHIFT_MS;
    if (small && s.move?.kind === 'speed' && s.move.effectAt === null) {
      return { ...still('settling'), wakeAtMs: overAt };
    }
    return putRight(offForNudge(s, view), 'offset-changed', null);
  }
  if (s.move?.kind === 'load' && s.move.effectAt === null) {
    return { phase: 'loading', order: null, driftMs: null, wakeAtMs };
  }
  if (reading === null) {
    return { phase: 'settling', order: null, driftMs: null, wakeAtMs };
  }
  if (correctionDue(reading, s.backoff, now, s.startUnjudged)) {
    return putRight(reading.driftMs, 'drift', reading.driftMs);
  }
  return { phase: 'locked', order: null, driftMs: wholeMs(reading.driftMs / 1000), wakeAtMs };
}

/**
 * A clip with nothing to be in step with: it plays from its start, goes round again before
 * YouTube's end screen can show, and pauses with the song, wherever it is. Seeks in the song
 * mean nothing to it, and it never has a drift.
 */
function whileLoose(c: Context, songPlaying: boolean): Plan {
  const { s, input, view, target, subject, loaded } = c;
  const now = view.now;
  if (!songPlaying && loaded?.seenPlaying === true) {
    return { ...still('paused'), order: haltOrder(s, input.status, now, 'pause', 'song-paused') };
  }
  if (c.quiet) return { ...still('settling'), wakeAtMs: s.quietUntil };
  // A clip that ended after all (its length was not known) is loaded again: a fresh start.
  if (loaded === null) return act('loading', order(load(target.videoId, 0), loadReason(c)));
  if (subject.over) return act('loading', order(load(target.videoId, 0), 'loop'));
  if (s.told?.kind !== 'play') return act('loose', order({ type: 'play' }, resumeReason(s.told)));
  if (isUnobeyedPlay(s, loaded, input.status, now)) {
    return act('loose', order({ type: 'play' }, 'unexpected-state'));
  }
  if (s.move?.kind === 'load' && s.move.effectAt === null) return still('loading');
  const end = videoEnd(subject, target);
  const at = s.lastPlaying;
  if (end === null || at === null) return still('loose');
  const left = end - END_MARGIN_S - (at.videoTime + (now - at.at) / 1000);
  if (left <= 0) return act('loose', order(seek(0), 'loop'));
  return { ...still('loose'), wakeAtMs: stillToCome(now, left) };
}

/** Where a video waiting for its start is held, and how early to start it from there. */
interface Held {
  frame: number;
  leadS: number;
}

/**
 * Where the paused video stands, as far as it matters for its start: the frame from its
 * paused report (0 until there is one, and never more than HOLD_FRAME_TOLERANCE_S, beyond
 * which it is sought back to 0), and the lag of a play from there.
 */
function heldFrame(c: Context): Held {
  const report = pausedReport(c.s, c.input.status, c.view.now);
  const frame = Math.min(report?.videoTime ?? 0, HOLD_FRAME_TOLERANCE_S);
  const lagMs = c.subject.pausedFrame === null ? PLAY_LAG_MS : PLAY_AFTER_SEEK_LAG_MS;
  return { frame, leadS: lagMs / 1000 };
}

/**
 * Whether the video's time has not come yet. A video that is not playing waits for the song
 * to reach the frame it is held at; one that would have to start less than HOLD_MIN_S early
 * is started (or left playing) instead.
 */
function isBeforeStart(
  s: SyncState,
  loaded: Loaded | null,
  videoTime: number,
  held: Held,
): boolean {
  if (loaded !== null && s.told?.kind !== 'play') return videoTime < held.frame - held.leadS;
  if (videoTime >= 0) return false;
  if (loaded === null) return videoTime + loadLagMs(s.lags, !s.warm) / 1000 < -HOLD_MIN_S;
  return videoTime + seekLagMs(s.lags) / 1000 < -HOLD_MIN_S;
}

/**
 * Holds the video at its first frame until the song reaches it. With only load, pause, seek
 * and play to do it with: load it, let it play once (a pause any sooner leaves the player
 * black, M3), pause it, seek it back to 0 if it got further than HOLD_FRAME_TOLERANCE_S (a
 * seek while paused stays paused), and play it when the song reaches the frame it is at.
 */
function hold(c: Context, videoTime: number, held: Held): Plan {
  const { s, input, view, target, subject, loaded } = c;
  const now = view.now;
  const startAt = stillToCome(now, held.frame - held.leadS - videoTime);
  const waiting: Plan = { phase: 'before-start', order: null, driftMs: null, wakeAtMs: startAt };
  if (loaded === null) {
    return { ...waiting, order: order(load(target.videoId, 0), loadReason(c, 'before-start')) };
  }
  if (!loaded.seenPlaying) {
    if (s.told?.kind === 'play') return waiting;
    return { ...waiting, order: order({ type: 'play' }, 'before-start') };
  }
  const halting = haltOrder(s, input.status, now, 'pause', 'before-start');
  if (halting !== null) return { ...waiting, order: halting };
  const report = pausedReport(s, input.status, now);
  if (report !== null && report.videoTime > HOLD_FRAME_TOLERANCE_S && subject.pausedFrame !== 0) {
    return { ...waiting, order: order(seek(0), 'before-start') };
  }
  return waiting;
}

/**
 * Plays a paused video. If it is in the wrong place (it was paused off screen while the song
 * went on), a seek follows at once: play then seek in one go never shows the old position
 * playing (M3), and the seek's lag is the one the engine knows.
 */
function resume(c: Context, videoTime: number): Plan {
  const { s, input, view } = c;
  const report = pausedReport(s, input.status, view.now);
  const anchorLeadMs =
    view.now < s.settleUntil
      ? Math.min(Math.max(0, view.now - s.songEventAt), MAX_ANCHOR_LEAD_MS)
      : 0;
  const tolerance = RESYNC_TOLERANCE_MS + anchorLeadMs;
  const resync = report === null || Math.abs(report.videoTime - videoTime) * 1000 > tolerance;
  return act('settling', order({ type: 'play' }, resumeReason(s.told), { resync }));
}

function loadReason({ retry }: Context, otherwise: SyncReason = 'load'): SyncReason {
  return retry ? 'stalled' : otherwise;
}

function resumeReason(told: Told | null): SyncReason {
  switch (told?.reason) {
    case 'song-paused':
      return 'song-resumed';
    case 'off-screen':
      return 'on-screen';
    case 'before-start':
      return 'before-start';
    default:
      return 'unexpected-state';
  }
}

/**
 * Pauses or stops the player when it may be playing, and again once a second while it is
 * seen playing after all. A stopped player is never merely paused: the stop stands.
 */
function haltOrder(
  s: SyncState,
  status: HostStatus | null,
  now: number,
  kind: 'pause' | 'stop',
  reason: SyncReason,
): Order | null {
  const moving = isMoving(status?.state);
  const told = s.told?.kind ?? null;
  if (kind === 'stop' && s.loaded !== null) return order({ type: 'stop' }, reason);
  const obeyed = told === 'stop' || told === kind;
  if (!obeyed) return moving || told === 'play' ? order({ type: kind }, reason) : null;
  if (!moving || now - s.lastCommandAt < RESEND_MS) return null;
  return order({ type: told === 'stop' ? 'stop' : kind }, reason);
}

function halt(
  s: SyncState,
  status: HostStatus | null,
  now: number,
  kind: 'pause' | 'stop',
  reason: SyncReason,
  phase: SyncPhase,
): Plan {
  return { phase, order: haltOrder(s, status, now, kind, reason), driftMs: null, wakeAtMs: null };
}

function isMoving(state: PlayerState | undefined): boolean {
  return state === 'playing' || state === 'buffering';
}

/**
 * The player's report of itself paused, after the last command, and late enough not to show
 * it as it was before: its time is exact, since a paused video does not move.
 */
function pausedReport(s: SyncState, status: HostStatus | null, now: number): HostStatus | null {
  if (status?.state !== 'paused' || status.seq < s.seq) return null;
  if (Math.abs(status.sampledAt - now) > STATUS_SKEW_MS) return null;
  return status.sampledAt >= s.lastCommandAt + STALE_REPORT_MS ? status : null;
}

/** A player told to play, seen paused or cued well after it was told: tell it again. */
function isUnobeyedPlay(
  s: SyncState,
  loaded: Loaded,
  status: HostStatus | null,
  now: number,
): boolean {
  if (status === null || !loaded.switched || status.seq < s.seq) return false;
  if (status.state !== 'paused' && status.state !== 'cued') return false;
  if (Math.abs(status.sampledAt - now) > STATUS_SKEW_MS) return false;
  return status.sampledAt >= s.lastCommandAt + PLAY_RESEND_MS;
}

function nudgeDueAt(s: SyncState): number | null {
  const { nudge } = s;
  return nudge === null
    ? null
    : Math.min(nudge.last + NUDGE_DEBOUNCE_MS, nudge.since + NUDGE_MAX_WAIT_MS);
}

function isNudgeDue(s: SyncState, now: number): boolean {
  const dueAt = nudgeDueAt(s);
  return dueAt !== null && now >= dueAt;
}

function videoTimeNow(view: View): number {
  const clock = videoClockOf(view);
  return clock === null ? 0 : clock(view.now);
}

/** Seconds as whole milliseconds, never -0. */
function wholeMs(seconds: number): number {
  return Math.round(seconds * 1000) || 0;
}

/**
 * When something `seconds` away is due, and at least a millisecond from now. What is still to
 * come can be less than the clock can tell apart (1e-13 s, by rounding), which would make it due
 * now: too late for a timer and too early for the rule that waits for it, so that only the
 * player's next report, up to 250 ms later, would bring it about.
 */
function stillToCome(now: number, seconds: number): number {
  return Math.max(now + 1, now + seconds * 1000);
}

function earliest(...times: (number | null)[]): number | null {
  const known = times.filter((time): time is number => time !== null);
  return known.length === 0 ? null : Math.min(...known);
}

function still(phase: SyncPhase): Plan {
  return { phase, order: null, driftMs: null, wakeAtMs: null };
}

function act(phase: SyncPhase, chosen: Order): Plan {
  return { phase, order: chosen, driftMs: null, wakeAtMs: null };
}

function order(command: HostCommand, reason: SyncReason, extra: Partial<Order> = {}): Order {
  return {
    command,
    reason,
    learnMs: null,
    corrected: null,
    offMs: null,
    resync: false,
    ...extra,
  };
}

function load(videoId: string, startSeconds: number): HostCommand {
  return { type: 'load', videoId, startSeconds };
}

function seek(seconds: number): HostCommand {
  return { type: 'seek', seconds };
}

// ---- Remembering ---------------------------------------------------------------------------

/** The state after sending `chosen`: what the player was told, and what to expect of it. */
function record(s: SyncState, chosen: Order, view: View): SyncState {
  const seq = s.seq + 1;
  const now = view.now;
  const sent: SyncState = { ...s, seq, lastCommandAt: now, samples: [], lastPlaying: null };
  const { command, reason } = chosen;
  const told = (kind: Told['kind']): Told => ({ kind, seq, reason });
  const move = (kind: 'load' | 'play' | 'seek' | 'speed'): SyncState['move'] => ({
    kind,
    seq,
    at: now,
    reason,
    learnMs: chosen.learnMs,
    corrected: chosen.corrected,
    speed:
      command.type === 'speed'
        ? { durationMs: command.durationMs, offMs: chosen.offMs ?? 0 }
        : null,
    resync: chosen.resync,
    sawStill: false,
    effectAt: null,
    judged: false,
  });
  const atFrame = (pausedFrame: number | null): Subject | null =>
    s.subject && { ...s.subject, pausedFrame };
  // A load starts the video afresh, so it is not over. (A locked one is never loaded while it is.)
  const afresh: Subject | null = s.subject && { ...s.subject, pausedFrame: null, over: false };

  switch (command.type) {
    case 'load':
      return {
        ...sent,
        told: told('play'),
        loaded: { videoId: command.videoId, seq, at: now, switched: false, seenPlaying: false },
        lastVideoId: command.videoId,
        unanswered:
          reason === 'stalled' ? { since: now, retries: (s.unanswered?.retries ?? 0) + 1 } : null,
        move: move('load'),
        warm: true,
        oneSpeed: false,
        nudge: null,
        jumpPending: false,
        subject: afresh,
      };
    case 'play':
      return { ...sent, told: told('play'), move: move('play'), subject: atFrame(null) };
    case 'seek':
    case 'speed':
      if (command.type === 'seek' && s.told?.kind !== 'play') {
        // A seek while paused stays paused (M3), and its time is exact at once.
        return { ...sent, move: null, nudge: null, subject: atFrame(command.seconds) };
      }
      return {
        ...sent,
        move: move(command.type),
        nudge: null,
        jumpPending: false,
        backoff: chosen.corrected === null ? s.backoff : { ...s.backoff, lastAt: now },
        startUnjudged: s.startUnjudged && chosen.corrected === null,
      };
    case 'pause':
      // Where a paused video belongs is the paused song's business (one seek, whilePaused).
      return { ...sent, told: told('pause'), move: null, jumpPending: false };
    case 'stop':
      return { ...sent, told: told('stop'), loaded: null, lastVideoId: null, move: null };
    case 'hello':
      return sent;
  }
}

/**
 * The first half of a step of the sync lock (sync-engine.ts): taking in what has happened since
 * the last call, before anything is decided. A new player report, a song event, a new target,
 * a nudge, the song passing the video's end, a Mac that slept. Nothing here sends a command.
 *
 * Which reports to believe is decided here, and it is the delicate part (M3 measurements, in
 * sync-tuning.ts): after a command the player keeps reporting its old state for up to about
 * 20 ms, and after a seek, a play or a load it says `buffering`, with the time frozen, until it
 * is playing again some 300 ms later. So a report says where the video is only if it is a
 * `playing` one that came after a report of another state with the same command number (or,
 * failing that, a second after the command). A report with an older number is about an earlier
 * state, and one sampled far from now is from before a sleep: neither is judged at all.
 *
 * A change of speed is the exception (D-064): the player says `playing` throughout, and is believed
 * again once the speed has been back to normal for a moment (SPEED_SETTLE_MS).
 */
import type { HostStatus, PlayerState } from '@shared/player-protocol';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import type { Sample } from './sync-judge';
import {
  videoClockOf,
  videoEnd,
  type Loaded,
  type Move,
  type Subject,
  type SyncState,
  type View,
} from './sync-state';
import type { SyncInput, SyncTarget } from './sync-engine';
import {
  EFFECT_FALLBACK_MS,
  END_MARGIN_S,
  ENDED_IGNORE_MS,
  EVENT_FRESH_MS,
  FROZEN_RATE,
  REENTRY_MARGIN_S,
  SAMPLE_MAX_AGE_MS,
  SLEEP_GAP_MS,
  SONG_SETTLE_MS,
  SPEED_SETTLE_MS,
  STALE_REPORT_MS,
  STATUS_SKEW_MS,
  WAKE_GRACE_MS,
} from './sync-tuning';

export function observe(state: SyncState, input: SyncInput, view: View): SyncState {
  // Only calls made on screen count towards noticing a sleep: off screen the page's timers
  // are throttled, and long gaps between reports are normal.
  const lastStepAt = input.onScreen ? view.now : Number.NEGATIVE_INFINITY;
  if (!input.ready) return { ...state, hostReady: false, lastStepAt };
  let s = state.hostReady ? state : hostStarted(state);
  if (input.onScreen) s = noteSleep(s, view.now);
  s = noteTarget(s, view);
  s = noteSongEvent(s, input.nowPlaying, view);
  s = noteStatus(s, input.status, view.now);
  s = noteAnswer(s, input, view);
  s = noteEnd(s, view);
  return { ...s, lastStepAt };
}

/**
 * The host page has started, or started again: whatever it had is gone, and its player has to
 * be built again. Only the command numbers and what was learnt about lags carry on.
 */
function hostStarted(s: SyncState): SyncState {
  return {
    ...s,
    hostReady: true,
    told: null,
    loaded: null,
    move: null,
    samples: [],
    lastPlaying: null,
    warm: false,
  };
}

/**
 * A long silence while a video was loaded and on screen means the Mac slept (SLEEP_GAP_MS).
 */
function noteSleep(s: SyncState, now: number): SyncState {
  const gap = now - s.lastStepAt;
  if (s.loaded === null || !Number.isFinite(gap) || gap <= SLEEP_GAP_MS) return s;
  const quietUntil = now + WAKE_GRACE_MS;
  return {
    ...s,
    quietUntil,
    settleUntil: Math.max(s.settleUntil, quietUntil),
    samples: [],
    lastPlaying: null,
    // Nothing could be answered meanwhile.
    unanswered: s.unanswered && { ...s.unanswered, since: now },
  };
}

/**
 * A new target, or a new offset or latency for the same one. A change of offset or latency is
 * a nudge, which must move the video however small it is; a new track or video starts afresh.
 */
function noteTarget(s: SyncState, view: View): SyncState {
  const { target, song, now } = view;
  const mismatched = target !== null && song !== null && target.trackUri !== song.uri;
  const mismatchSince = mismatched ? (s.mismatchSince ?? now) : null;
  const latencyChanged = view.latency !== s.latencySeconds;
  const next: SyncState = { ...s, mismatchSince, latencySeconds: view.latency };

  if (target === null) return { ...next, subject: null, nudge: null };
  const subject = s.subject;
  if (subject?.trackUri !== target.trackUri || subject.videoId !== target.videoId) {
    // Another track for the video already loaded (rare) is a jump within it.
    const sameVideo = subject !== null && s.loaded?.videoId === target.videoId;
    return {
      ...next,
      subject: freshSubject(target),
      nudge: null,
      samples: [],
      unanswered: null,
      jumpPending: s.jumpPending || sameVideo,
    };
  }
  const { offsetSeconds, loose } = target;
  // A loose clip is nowhere in particular, so there is nothing to move. The user's first offset
  // for it locks it, and is carried out like any nudge.
  if (loose) return { ...next, subject: { ...subject, offsetSeconds, loose }, nudge: null };
  if (subject.offsetSeconds === offsetSeconds && !subject.loose && !latencyChanged) return next;
  // A loose clip was nowhere in particular: it has any distance to go.
  const byMs = subject.loose
    ? Number.POSITIVE_INFINITY
    : (offsetSeconds - subject.offsetSeconds - (view.latency - s.latencySeconds)) * 1000;
  return {
    ...next,
    subject: { ...subject, offsetSeconds, loose },
    nudge: { since: s.nudge?.since ?? now, last: now, byMs: (s.nudge?.byMs ?? 0) + byMs },
  };
}

function freshSubject(target: SyncTarget): Subject {
  return {
    trackUri: target.trackUri,
    videoId: target.videoId,
    offsetSeconds: target.offsetSeconds,
    loose: target.loose,
    playerDuration: null,
    over: false,
    pausedFrame: null,
  };
}

/**
 * Spotify's play, seek and track events are followed by half a second in which its anchor runs
 * ahead (SONG_SETTLE_MS). A seek while playing is also a jump the video has to follow at once.
 */
function noteSongEvent(s: SyncState, snapshot: NowPlayingSnapshot, view: View): SyncState {
  const event = snapshot.lastEvent;
  if (event === null) return s;
  const key = `${event.type}@${event.at}`;
  if (key === s.handledEvent) return s;
  const handled: SyncState = { ...s, handledEvent: key };
  if (view.now - event.at > EVENT_FRESH_MS) return handled;
  if (event.type !== 'play' && event.type !== 'seek' && event.type !== 'track') return handled;
  const jumped = event.type === 'seek' && view.song?.anchor.playing === true;
  return {
    ...handled,
    settleUntil: Math.max(s.settleUntil, event.at + SONG_SETTLE_MS),
    songEventAt: event.at,
    startUnjudged: true,
    jumpPending: s.jumpPending || jumped,
  };
}

function noteStatus(s: SyncState, status: HostStatus | null, now: number): SyncState {
  if (status === null) return s;
  const key = `${status.seq}:${status.sampledAt}:${status.state}:${status.videoTime}`;
  if (key === s.statusKey) return s;
  const taken: SyncState = { ...s, statusKey: key };
  if (status.seq < s.seq || Math.abs(status.sampledAt - now) > STATUS_SKEW_MS) return taken;

  if (s.loaded === null) return taken;
  const loaded = followLoad(s.loaded, status);
  if (!loaded.switched) return { ...taken, loaded };
  const move = s.move === null ? null : followMove(s.move, status);
  const believed = status.state === 'playing' && !isAwaited(move);

  const next: SyncState = {
    ...taken,
    loaded: believed && !loaded.seenPlaying ? { ...loaded, seenPlaying: true } : loaded,
    move,
    subject: noteDuration(s, loaded, status, believed),
  };
  if (status.state !== 'playing') return { ...next, samples: [], lastPlaying: null };
  if (!believed) return next;
  return takeSample(next, { at: status.sampledAt, videoTime: status.videoTime });
}

/**
 * Whether YouTube has answered the last load: until it has, the player gives no length for the
 * video (ANSWER_WAIT_MS). That is waited for only while the video should be playing. With the
 * window away or the song paused nothing may be loaded, and afterwards the wait starts over, its
 * retries too: somebody was there, and may be trying whether it helps.
 */
function noteAnswer(s: SyncState, input: SyncInput, view: View): SyncState {
  const { loaded, told } = s;
  const { status } = input;
  const wanted = input.onScreen && view.song?.anchor.playing === true && !input.failed;
  if (loaded === null || told?.kind !== 'play' || !wanted) return { ...s, unanswered: null };
  // What the player said before the load, or before a sleep, says nothing about it.
  if (status === null || status.seq < loaded.seq) return s;
  if (Math.abs(status.sampledAt - view.now) > STATUS_SKEW_MS) return s;
  if (status.duration > 0 || status.state === 'playing') return { ...s, unanswered: null };
  return s.unanswered === null ? { ...s, unanswered: { since: view.now, retries: 0 } } : s;
}

/** Whether a report shows the player on the video it was last told to load. */
function followLoad(loaded: Loaded, status: HostStatus): Loaded {
  if (loaded.switched || status.seq < loaded.seq) return loaded;
  const switched =
    isLoadingState(status.state) ||
    (status.state === 'playing' && status.sampledAt >= loaded.at + EFFECT_FALLBACK_MS);
  return switched ? { ...loaded, switched } : loaded;
}

/**
 * The states the player passes through while it loads. Not `paused`: a spurious one fires 8 to
 * 16 ms after every load (M3).
 */
function isLoadingState(state: PlayerState): boolean {
  return state === 'unstarted' || state === 'buffering' || state === 'cued';
}

/** Whether the last move's outcome is still to show: reports until then are not believed. */
function isAwaited(move: Move | null): boolean {
  return move !== null && move.effectAt === null;
}

/** Whether a report shows the outcome of the last move: see the header comment. */
function followMove(move: Move, status: HostStatus): Move {
  if (move.effectAt !== null || status.seq < move.seq) return move;
  if (status.state !== 'playing') return move.sawStill ? move : { ...move, sawStill: true };
  const age = status.sampledAt - move.at;
  if (move.speed !== null) {
    const settled = age >= move.speed.durationMs + SPEED_SETTLE_MS;
    return settled ? { ...move, effectAt: status.sampledAt } : move;
  }
  const effect = age >= STALE_REPORT_MS && (move.sawStill || age >= EFFECT_FALLBACK_MS);
  return effect ? { ...move, effectAt: status.sampledAt } : move;
}

/**
 * The video's duration, from a believed `playing` report only (until the video plays, the
 * player gives whole seconds, M3), and its end. An `ended` counts only for a video seen playing
 * since it was loaded, and not just after a command: a seek or load close to the end can bring
 * a passing one (M3). Once ended, the video is over, whatever the durations said.
 */
function noteDuration(
  s: SyncState,
  loaded: Loaded,
  status: HostStatus,
  believed: boolean,
): Subject | null {
  const subject = s.subject;
  if (subject?.videoId !== loaded.videoId) return subject;
  if (believed && status.duration > 0 && status.duration !== subject.playerDuration) {
    return { ...subject, playerDuration: status.duration };
  }
  const ended =
    status.state === 'ended' &&
    loaded.seenPlaying &&
    status.sampledAt >= s.lastCommandAt + ENDED_IGNORE_MS;
  if (!ended) return subject;
  const endedAt = status.videoTime > 0 ? status.videoTime : subject.playerDuration;
  const playerDuration =
    endedAt === null ? null : Math.min(endedAt, subject.playerDuration ?? endedAt);
  return { ...subject, over: true, playerDuration };
}

/** Keeps a believed report, unless the video is frozen: then none so far say anything. */
function takeSample(s: SyncState, sample: Sample): SyncState {
  const previous = s.lastPlaying;
  const frozen =
    previous !== null &&
    sample.videoTime - previous.videoTime < (FROZEN_RATE * (sample.at - previous.at)) / 1000;
  if (frozen) return { ...s, samples: [], lastPlaying: sample };
  const samples = [...s.samples, sample].filter((kept) => kept.at > sample.at - SAMPLE_MAX_AGE_MS);
  return { ...s, samples, lastPlaying: sample };
}

/**
 * The song passing the video's end: the video is over from END_MARGIN_S before it, and not
 * again in range until REENTRY_MARGIN_S before that, so that the boundary never flaps.
 */
function noteEnd(s: SyncState, view: View): SyncState {
  const { subject } = s;
  const clock = videoClockOf(view);
  if (subject === null || view.target === null || clock === null || view.now < s.quietUntil) {
    return s;
  }
  const end = videoEnd(subject, view.target);
  if (end === null) return s;
  const stopAt = end - END_MARGIN_S;
  const videoTime = clock(view.now);
  const over = subject.over ? videoTime >= stopAt - REENTRY_MARGIN_S : videoTime >= stopAt;
  return over === subject.over ? s : { ...s, subject: { ...subject, over } };
}

// The sync lock's half of the live check: what `npm run live -- --lock` judges, and how
// (scripts/live-check.mjs runs the steps). Pure functions of a finished run, its steps (run.json)
// and its trace lines (trace.log), so that a run can be judged again with `--analyse`, and the
// judging can be tested on made-up runs without Spotify (src/main/live-lock.test.ts).
//
// With --lock the app runs with VIBES_RESOLVER=fixed: every track gets one known public video
// (src/main/resolver/fixed.ts), and nothing about the track is asked of anyone. With one video for
// all tracks, a track change is a seek within the video already loaded, not a load, and that
// seek is what is judged at a track change.
//
// The true drift: how far the video is from where it should be, worked out from the trace alone,
// independently of the lock and of the app's song clock.
//
//   true drift = the video's time - (Spotify's position + offset - output latency)
//
// - The video's time is a `player` line's `videoTime`, read at its `sampledAt` (wall-clock epoch
//   ms, like Spotify's readings). The trace has one a second, and one at every change of state.
// - Spotify's position at that moment is interpolated between its own readings (`sample` lines,
//   VIBES_TRACE=2) just before and just after it, never taken from the app's anchor.
// - The offset and the latency are the ones the lock last reported (`sync` lines) before it.
//
// Positive means the video is ahead, as with the lock's own `driftMs`, which is reported next to
// it. The lock judges against the app's song clock, so the difference between the two is the
// error the song clock adds.
//
// Which of the player's reports to believe (D-040): after a load, a play or a seek the player
// says `buffering` for about 300 ms, and its clock stands still meanwhile, then jumps by about
// 216 ms. So a `playing` report counts only if a report of another state with the same command
// number came before it (or a second has passed since the command, if none did), and only from
// 50 ms after the command: until then a report may still show the player as it was.
//
// What one of Spotify's readings is worth, and when (D-011, D-027):
// - In steady play its position follows the wall clock to about 2 ms, so between two readings
//   that agree with each other (the position moved as far as the clock did, within
//   MEASURE.readingAgreementMs) the song is where a straight line between them says. That holds
//   across a gap with no readings too (the helper being restarted, the app frozen): Spotify's
//   clock runs within 0.006% of the wall clock, 1.5 ms over 25 s.
// - A reading's `at` is taken just after the Apple event that read the position, which takes
//   about 8 ms (D-011): every reading is late by up to that much, the same for all of them.
// - After a play, a seek or a track change Spotify says "playing" at the new position at once,
//   but the position stands still for 75 to 350 ms before it moves, and the first readings of a
//   track are 25 to 73 ms off the line the rest settle on. Meanwhile the video, which the lock
//   moves at once, looks ahead of the song only because Spotify's clock starts late. So nothing
//   is judged for MEASURE.spotifySettleMs after such an event, nor between two readings that
//   disagree.
// - At the end of a song with crossfade on, the position can stick at the duration for about
//   4.5 s while Spotify still says "playing". Readings stuck at one position disagree with the
//   clock, so that time is not judged either.
// - A paused song's position is exact. A seek while paused is applied up to 0.6 s late; readings
//   on either side of it disagree.
//
// Steady play: believed reports of a playing video, on screen, whose song could be read, more
// than MEASURE.afterEventMs after anything that changed the song or the window (a command sent
// to Spotify, an event of the app's clock, the window coming on screen or leaving it). Killing
// the helper and freezing the app are not such events: the song does not change, and the video
// should not notice.
//
// On screen: the video plays only while the window can be seen (D-015, D-026). The `window` lines
// say when macOS said it could be; the lock's `off-screen` phase says when the page said it could
// not. Play that could not be judged because the window could not be seen is n/a, never a pass
// and never a failure of the lock, and it leaves the run inconclusive.
//
// Privacy: nothing here reads or writes anything about a track but the trace's per-run number,
// and the output never names one.

// ---- Limits and measurements --------------------------------------------------------------------

/**
 * What the lock is held to, each with the reason for its number. The lock's own numbers are in
 * src/renderer/src/sync/sync-tuning.ts; these are the check's, kept apart on purpose, so that
 * retuning the lock cannot move the bar it is judged by.
 */
export const LOCK_LIMITS = Object.freeze({
  /**
   * The 95th percentile of |true drift| over all steady play. docs/BRIEF.md, acceptance:
   * "steady-state drift under ~150 ms on locked videos". The 95th rather than the worst: a report
   * read while the connection stalls is out of step until the lock corrects it, as it should.
   * The worst is reported.
   */
  steadyP95Ms: 150,
  /** A report within this of where the video should be is in step: the same target. */
  inStepMs: 150,
  /**
   * From a play, a seek or a track change to the video in step again. The app notices a seek up
   * to 0.25 s late (the poll, D-027). The lock moves the video at once, by an anchor that runs up
   * to 0.35 s ahead (D-027), so the move can land that far off. It then judges nothing for 0.75 s
   * (SONG_SETTLE_MS) and corrects a drift just over its 100 ms tolerance after 2 s
   * (DRIFT_PATIENCE_MS), and a correction shows about 0.3 s later (D-040). About 3.3 s at worst;
   * 4 s with room.
   */
  inStepWithinMs: 4_000,
  /**
   * From Spotify's pause to the video paused. The app notices a pause about 285 ms after it
   * (D-027), and the player pauses within about 10 ms of being told (D-012): about 0.3 s.
   */
  pausedWithinMs: 1_000,
  /**
   * A paused video's frame from the song's, once the lock is done. It seeks a paused video that
   * is more than 100 ms off (DRIFT_TOLERANCE_MS), and a seek while paused lands exactly (D-040),
   * so it ends within 100 ms. 150 ms, the target for steady play, leaves room.
   */
  pausedFrameMs: 150,
  /**
   * Forbidden: the video playing this long while the song is paused. A video for a paused song
   * is played for a moment on purpose after a load (a pause straight after a load leaves the
   * player black, D-040), which takes about 0.3 s.
   */
  playingWhilePausedMs: 1_000,
  /**
   * Forbidden: the video playing this long without a song. The lock stops it on the snapshot
   * that says the song is gone, so only the IPC and the player's next report come in between.
   */
  playingWithoutSongMs: 500,
  /**
   * Forbidden: the video playing this long while the window cannot be seen (no background
   * playback, CLAUDE.md). The player pauses within about 10 ms of the page going hidden even
   * untold (D-015), and within 55 ms of the window being covered in the smoke check (D-026).
   */
  playingOffScreenMs: 1_000,
  /** From the app losing Spotify (it quit) to the lock stopping the player: as just above. */
  stopAfterLostMs: 1_000,
  /**
   * Corrections for drift in steady play, over the whole run. In steady play both clocks follow
   * the wall clock (Spotify's to 0.006%, D-011; the player's within 1.5 ms, D-012), so nothing
   * should build up, and each correction is a jump in the picture with no event to explain it.
   * One is allowed for a stall of the connection, which the lock is right to correct.
   */
  steadyCorrections: 1,
  /**
   * Fewer steady reports than this over the whole run say too little, and leave it
   * inconclusive: at one a second, 20 s of steady play. Step D alone gives about 35.
   */
  minSteadyReports: 20,
});

/** How the trace is read: measurements and conventions, not limits. */
export const MEASURE = Object.freeze({
  /**
   * No reading of Spotify is believed for this long after a play, seek or track event: after
   * one, the position is right only from the third reading, about half a second on (D-027). The
   * lock waits as long (SONG_SETTLE_MS).
   */
  spotifySettleMs: 750,
  /**
   * Two readings whose positions moved by more or less than the wall clock did, by more than
   * this, have a seek, a stall or a stuck position between them. Readings in steady play agree
   * to about 2 ms (D-011).
   */
  readingAgreementMs: 20,
  /** No straight line between readings further apart than this. The freeze step is 25 s. */
  maxReadingGapMs: 30_000,
  /**
   * The player's own timing around commands (D-040; the lock reads it the same way,
   * STALE_REPORT_MS and EFFECT_FALLBACK_MS in sync-tuning.ts, but these are the check's).
   */
  staleReportMs: 50,
  effectFallbackMs: 1_000,
  /** How long after an event play is not yet steady: as long as it may take to be in step, +1 s. */
  afterEventMs: LOCK_LIMITS.inStepWithinMs + 1_000,
  /** The video is in step again at a report that is, if the next this many (if any) are too. */
  confirmReports: 2,
  /** A report with none after it is taken to hold this long: the trace has one a second. */
  reportHoldMs: 1_500,
  /** A reading with none after it, likewise: the slowest poll is 2 s (Spotify not running). */
  readingHoldMs: 2_500,
  /**
   * The lock's drift is the median of its last five reports, 1.25 s (DRIFT_WINDOW): it is
   * compared with the median of the true drifts read over the same stretch.
   */
  lockWindowMs: 1_300,
});

/**
 * What each step of the live check asks of the lock, by step id (the steps are in
 * scripts/live-check.mjs). Steps not listed are reported, not judged.
 */
export const LOCK_STEPS = Object.freeze({
  A: 'start',
  B0: 'paused',
  B: 'paused',
  C: 'play',
  D: 'steady',
  E: 'seek',
  F: 'seek',
  G: 'pause',
  H1: 'paused',
  H2: 'paused',
  I: 'play',
  J1: 'seek',
  J2: 'track',
  K: 'track',
  L: 'track',
  M: 'carry-on',
  N: 'carry-on',
  O: 'quit',
  P: 'paused',
  Q: 'info',
});

/** The clock's events after which Spotify's position cannot be believed for a moment. */
const SONG_EVENTS = new Set(['play', 'seek', 'track', 'found']);

/** Commands to Spotify that change what it plays, and `open`, which brings it back. */
const SONG_VERBS = new Set(['play', 'pause', 'seek', 'seekBy', 'next', 'previous', 'quit', 'open']);

/** The player's commands after which its clock stands still for a moment (D-040). */
const MOVES = new Set(['load', 'play', 'seek']);

// ---- Small helpers ------------------------------------------------------------------------------

const byAt = (a, b) => a.at - b.at;
const numeric = (a, b) => a - b;

/** The index of the last item at or before `t`, in items sorted by `at`; -1 if none. */
function lastAtOrBefore(items, t) {
  let low = 0;
  let high = items.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (items[middle].at <= t) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
}

/** The last of `times` (sorted) at or before `t`; null if none was. */
function lastTimeAtOrBefore(times, t) {
  let last = null;
  for (const time of times) {
    if (time > t) break;
    last = time;
  }
  return last;
}

/** How long before `t` the last of `times` (sorted) was; Infinity if none was. */
function sinceLast(times, t) {
  const last = lastTimeAtOrBefore(times, t);
  return last === null ? Number.POSITIVE_INFINITY : t - last;
}

function median(values) {
  const sorted = [...values].sort(numeric);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

/**
 * Median (signed), 95th percentile of the absolute values, and the worst (signed), in whole ms.
 * The percentile is taken as live-check.mjs takes it. Null for no values.
 */
export function driftStats(values) {
  if (values.length === 0) return null;
  const abs = values.map(Math.abs).sort(numeric);
  const p95 = abs[Math.min(abs.length - 1, Math.floor(0.95 * abs.length))];
  const worst = values.reduce((w, v) => (Math.abs(v) > Math.abs(w) ? v : w));
  return {
    n: values.length,
    medianMs: whole(median(values)),
    p95Ms: whole(p95),
    worstMs: whole(worst),
  };
}

/** Whole milliseconds, never -0. */
function whole(ms) {
  return Math.round(ms) || 0;
}

function signed(ms) {
  const value = whole(ms);
  return `${value > 0 ? '+' : ''}${value} ms`;
}

/** A time after something: milliseconds under a second, seconds above. */
function after(ms) {
  return ms < 1_000 ? `${whole(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
}

/** 'never', 'once', '2 times'. */
function howOften(n) {
  return n === 0 ? 'never' : n === 1 ? 'once' : `${n} times`;
}

export function describeStats(stats) {
  if (stats === null) return 'none';
  return (
    `median ${signed(stats.medianMs)}, p95 ${stats.p95Ms} ms, worst ${signed(stats.worstMs)} ` +
    `(n=${stats.n})`
  );
}

/** The parts of the [from, to) stretches in `a` also in `b`; both sorted, neither overlapping. */
function intersect(a, b) {
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const from = Math.max(a[i].from, b[j].from);
    const to = Math.min(a[i].to, b[j].to);
    if (from < to) out.push({ from, to });
    if (a[i].to < b[j].to) i += 1;
    else j += 1;
  }
  return out;
}

/** Joins intervals that touch: one stretch of time, however many reports it took to show. */
function joinTouching(intervals) {
  const out = [];
  for (const interval of intervals) {
    const last = out.at(-1);
    if (last !== undefined && interval.from <= last.to) last.to = Math.max(last.to, interval.to);
    else out.push({ ...interval });
  }
  return out;
}

/**
 * Each item's stretch of time, [its `at`, the next item's `at`), kept where `keep(item)` holds,
 * and joined where they touch. The last item holds for `holdMs`, and no item for longer.
 */
function stretches(items, keep, holdMs) {
  const out = [];
  for (const [index, item] of items.entries()) {
    if (!keep(item)) continue;
    const next = items[index + 1];
    const to = Math.min(next === undefined ? Number.POSITIVE_INFINITY : next.at, item.at + holdMs);
    if (to > item.at) out.push({ from: item.at, to });
  }
  return joinTouching(out);
}

// ---- Reading the trace --------------------------------------------------------------------------

/**
 * Spotify as its own readings tell it: where the song was at a moment (`at`), and, coarser,
 * whether it was playing, paused or gone (`stateAt`). See the header for what a reading is worth.
 */
export function readSpotify(trace) {
  const readings = trace.filter((l) => l.trace === 'sample').sort(byAt);
  const events = trace
    .filter((l) => l.trace === 'clock' && SONG_EVENTS.has(l.event))
    .map((l) => l.at)
    .sort(numeric);
  const unknown = (why) => ({ state: 'unknown', why });

  /**
   * `{ state: 'playing' | 'paused', position, track }` where the song could be read at `t`;
   * `{ state: 'none' }` with no song; `{ state: 'unknown', why }` when it cannot be told.
   */
  const at = (t) => {
    const index = lastAtOrBefore(readings, t);
    if (index < 0) return unknown('no reading yet');
    const before = readings[index];
    if (before.kind !== 'track') return { state: 'none' };
    const next = readings[index + 1];
    if (next === undefined) return unknown('no reading after');
    if (next.kind !== 'track' || next.track !== before.track) return unknown('the song changed');
    if (before.state !== 'playing' && next.state !== 'playing') {
      if (Math.abs(next.position - before.position) > 0.001) return unknown('moved while paused');
      return { state: 'paused', position: before.position, track: before.track };
    }
    if (before.state !== 'playing' || next.state !== 'playing') {
      return unknown('started or stopped');
    }
    const gap = next.at - before.at;
    if (gap > MEASURE.maxReadingGapMs) return unknown('no readings');
    // The last event that the reading after `t` already shows, so that a pair of readings with
    // an event between them is never judged sooner than the readings after the event would be.
    const event = lastTimeAtOrBefore(events, next.at);
    if (event !== null && t < event + MEASURE.spotifySettleMs) return unknown('Spotify settling');
    const moved = next.position - before.position;
    if (gap <= 0 || Math.abs(moved * 1000 - gap) > MEASURE.readingAgreementMs) {
      return unknown('readings disagree');
    }
    return {
      state: 'playing',
      position: before.position + (moved * (t - before.at)) / gap,
      track: before.track,
    };
  };

  /** 'playing', 'paused' (or stopped) or 'none', by the last reading at or before `t`; or null. */
  const stateAt = (t) => {
    const reading = readings[lastAtOrBefore(readings, t)];
    if (reading === undefined) return null;
    if (reading.kind !== 'track') return 'none';
    return reading.state === 'playing' ? 'playing' : 'paused';
  };

  /** The last paused reading at or before `t` (its position is exact), or null. */
  const pausedAt = (t) => {
    const reading = readings[lastAtOrBefore(readings, t)];
    return reading?.kind === 'track' && reading.state !== 'playing' ? reading : null;
  };

  return { readings, at, stateAt, pausedAt };
}

/**
 * The lock's reports (`sync` lines) in order, its commands by number, and the offset and latency
 * in force at a moment: the last report's.
 */
export function readLock(trace) {
  const reports = trace.filter((l) => l.trace === 'sync').sort(byAt);
  const commands = reports
    .filter((r) => r.command !== null && r.command !== undefined)
    .map((r) => ({ ...r.command, at: r.at }));
  const bySeq = new Map(commands.map((c) => [c.seq, c]));
  const offsetAt = (t) => {
    const report = reports[lastAtOrBefore(reports, t)];
    if (report === undefined || report.offsetMs === null) return null;
    return { offsetMs: report.offsetMs, latencyMs: report.latencyMs };
  };
  return { reports, commands, bySeq, offsetAt };
}

/**
 * The player's reports (`player` lines of kind `status`), each with whether its time can be
 * believed (see the header), and its errors.
 */
export function readPlayer(trace, bySeq) {
  /** Command numbers a report of a state other than `playing` has been seen with. */
  const still = new Set();
  const reports = [];
  const errors = [];
  /**
   * Whether the report before was of another state. The trace keeps every change of state, so a
   * `playing` report after one has come back to playing since, even when the report of the
   * other state carries the number of the command before (a play followed at once by a seek).
   */
  let cameBack = false;
  for (const line of trace) {
    if (line.trace !== 'player') continue;
    if (line.kind === 'error') {
      errors.push({ at: line.t, code: line.code });
      continue;
    }
    if (line.kind !== 'status') continue;
    const report = {
      at: line.sampledAt,
      seq: line.seq,
      state: line.state,
      videoTime: line.videoTime,
      believed: false,
      why: null,
    };
    const command = bySeq.get(line.seq);
    if (line.state !== 'playing') {
      still.add(line.seq);
      report.why = `the player was ${line.state}`;
    } else if (command === undefined) {
      report.why = 'after a command the trace does not have';
    } else if (!MOVES.has(command.type)) {
      report.believed = true;
    } else {
      const age = report.at - command.at;
      const settled = still.has(line.seq) || cameBack;
      report.believed =
        age >= MEASURE.staleReportMs && (settled || age >= MEASURE.effectFallbackMs);
      if (!report.believed) report.why = 'its clock still stood after a command';
    }
    cameBack = line.state !== 'playing';
    reports.push(report);
  }
  return { reports, errors };
}

/**
 * Whether the video could be seen at a moment: macOS said the window could be (the last `window`
 * line, `shown: true`), and the page did not say it could not (the lock's phase was not
 * `off-screen`). Before the first `window` line it could not: the window had not been seen yet
 * (D-026). Also the moments this changed, and how long it could not be seen within a stretch.
 */
export function readScreen(trace) {
  const windows = trace
    .filter((l) => l.trace === 'window')
    .map((l) => ({ at: l.t, shown: l.shown === true }))
    .sort(byAt);
  const phases = trace
    .filter((l) => l.trace === 'sync')
    .map((l) => ({ at: l.at, off: l.phase === 'off-screen' }))
    .sort(byAt);
  const onAt = (t) => {
    const window = windows[lastAtOrBefore(windows, t)];
    if (window === undefined || !window.shown) return false;
    const phase = phases[lastAtOrBefore(phases, t)];
    return phase === undefined || !phase.off;
  };
  const changes = [];
  let on = false;
  for (const at of [...windows, ...phases].map((p) => p.at).sort(numeric)) {
    const now = onAt(at);
    if (now !== on) changes.push({ at, on: now });
    on = now;
  }
  /** Milliseconds within [from, to) in which the video could not be seen. */
  const offWithin = (from, to) => {
    let total = 0;
    let since = onAt(from) ? null : from;
    for (const change of changes) {
      if (change.at <= from) continue;
      if (change.at >= to) break;
      if (change.on && since !== null) {
        total += change.at - since;
        since = null;
      } else if (!change.on && since === null) {
        since = change.at;
      }
    }
    return since === null ? total : total + (to - since);
  };
  /** The stretches within [from, to) in which it could not be seen. */
  const offStretches = (from, to) => {
    const out = [];
    let since = onAt(from) ? null : from;
    for (const change of changes) {
      if (change.at <= from) continue;
      if (change.at >= to) break;
      if (change.on && since !== null) {
        out.push({ from: since, to: change.at });
        since = null;
      } else if (!change.on && since === null) {
        since = change.at;
      }
    }
    if (since !== null) out.push({ from: since, to });
    return out;
  };
  return { onAt, changes, offWithin, offStretches };
}

/**
 * The moments after which play is not steady (see the header): the app's clock events, the
 * commands sent to Spotify that change what it plays, and the window coming into view or going.
 */
function eventTimes(steps, trace, screen) {
  const times = trace.filter((l) => l.trace === 'clock').map((l) => l.at);
  for (const step of steps) {
    for (const command of step.commands ?? []) {
      if (SONG_VERBS.has(command.verb) && command.ok === true && typeof command.t1 === 'number') {
        times.push(command.t1);
      }
    }
  }
  for (const change of screen.changes) times.push(change.at);
  return times.sort(numeric);
}

/**
 * Each of the player's reports, judged: the true drift of a believed one whose song could be read
 * (`driftMs`, null otherwise, with `why`), whether the video could be seen, and whether it was in
 * steady play.
 */
function judgeReports(player, spotify, lock, screen, events) {
  return player.reports.map((report) => {
    const judged = { ...report, driftMs: null, onScreen: screen.onAt(report.at), steady: false };
    if (!report.believed) return judged;
    const offset = lock.offsetAt(report.at);
    if (offset === null) return { ...judged, why: 'no video to steer' };
    const song = spotify.at(report.at);
    if (song.state === 'unknown') return { ...judged, why: song.why };
    if (song.state !== 'playing') {
      return { ...judged, why: song.state === 'none' ? 'no song' : 'the song was paused' };
    }
    const shouldBe = song.position + (offset.offsetMs - offset.latencyMs) / 1000;
    if (shouldBe < 0) return { ...judged, why: 'the video had not begun' };
    const driftMs = (report.videoTime - shouldBe) * 1000;
    if (!judged.onScreen) return { ...judged, driftMs, why: 'off screen' };
    const steady = sinceLast(events, report.at) >= MEASURE.afterEventMs;
    return { ...judged, driftMs, steady, why: null };
  });
}

/** A report that says how far the video was from the song, and could be seen. */
const isJudged = (report) => report.driftMs !== null && report.onScreen;

// ---- The steps ----------------------------------------------------------------------------------

/**
 * The moments in a step that changed the song: its commands to Spotify that do, and for the
 * natural track change (J2), the clock's track events.
 */
function triggersOf(step, trace) {
  if (step.id === 'J2') {
    return trace
      .filter(
        (l) => l.trace === 'clock' && l.event === 'track' && l.t >= step.start && l.t < step.end,
      )
      .map((l) => ({ at: l.at, what: 'track change' }));
  }
  return (step.commands ?? [])
    .filter((c) => SONG_VERBS.has(c.verb) && c.ok === true && typeof c.t1 === 'number')
    .map((c) => ({ at: c.t1, what: c.verb }));
}

function describeCommand(command, from) {
  const where = command.seconds === null ? '' : ` ${command.seconds.toFixed(2)} s`;
  return `+${after(command.at - from)} ${command.type}${where} (${command.reason})`;
}

/** What the lock sent within [from, to), described from `from`. */
function commandsIn(ctx, from, to) {
  return ctx.lock.commands.filter((c) => c.at >= from && c.at < to);
}

function describeCommands(commands, from) {
  return commands.length === 0 ? 'none' : commands.map((c) => describeCommand(c, from)).join(', ');
}

/** The player's states within [from, to), starting from the one it was in at `from`. */
function videoStates(ctx, from, to) {
  const reports = ctx.reports;
  const states = [];
  const before = reports.filter((r) => r.at < from).at(-1);
  if (before !== undefined) states.push(before.state);
  for (const report of reports) {
    if (report.at < from || report.at >= to) continue;
    if (states.at(-1) !== report.state) states.push(report.state);
  }
  return states.length === 0 ? 'no report' : states.join(' → ');
}

/** The corrections for drift within [from, to): what the lock and the trace said just before. */
function correctionsIn(ctx, from, to) {
  return ctx.lock.commands
    .filter((c) => c.reason === 'drift' && c.at >= from && c.at < to)
    .map((c) => {
      const lockSaid = ctx.lock.reports.filter((r) => r.at < c.at && r.driftMs !== null).at(-1);
      const trueBefore = ctx.reports.filter((r) => r.at < c.at && isJudged(r)).at(-1);
      return {
        at: c.at,
        afterMs: c.at - from,
        lockDriftMs: lockSaid?.driftMs ?? null,
        trueDriftMs: trueBefore === undefined ? null : whole(trueBefore.driftMs),
      };
    });
}

function describeCorrections(corrections) {
  if (corrections.length === 0) return 'none';
  const drift = (ms) => (ms === null ? '—' : signed(ms));
  return corrections
    .map(
      (c) =>
        `+${after(c.afterMs)} (the lock said ${drift(c.lockDriftMs)}, ` +
        `true ${drift(c.trueDriftMs)})`,
    )
    .join(', ');
}

/**
 * The first report after `from` and before `to` that is in step, with the next
 * MEASURE.confirmReports judged ones (those there are) in step too; null if none is.
 */
function inStepAfter(ctx, from, to) {
  const judged = ctx.reports.filter((r) => r.at > from && r.at < to && isJudged(r));
  const inStep = (r) => Math.abs(r.driftMs) <= LOCK_LIMITS.inStepMs;
  for (const [index, report] of judged.entries()) {
    if (!inStep(report)) continue;
    if (judged.slice(index + 1, index + 1 + MEASURE.confirmReports).every(inStep)) return report;
  }
  return null;
}

function judgedWithin(ctx, from, to) {
  return ctx.reports.filter((r) => r.at >= from && r.at < to && isJudged(r));
}

/** The lock's own drift, as it reported it while locked, within [from, to). */
function lockDriftWithin(ctx, from, to) {
  return driftStats(
    ctx.lock.reports
      .filter((r) => r.at >= from && r.at < to && r.phase === 'locked' && r.driftMs !== null)
      .map((r) => r.driftMs),
  );
}

/**
 * How a step's judgement is put together: what was expected, what was seen, what failed and what
 * could not be judged. A failure that may come of the window not being seen (the lock pauses an
 * unseen video and moves it nowhere) is excused by `unseen`; one that `stands` is not, because
 * it was judged on reports made while the window could be seen.
 */
function makeResult() {
  const result = { expected: [], seen: [], failures: [], na: [], notes: [], details: {} };
  return {
    result,
    expect: (text) => result.expected.push(text),
    /** An expectation that turned out not to be judgeable at all: it is not listed as one. */
    withdraw: (text) => {
      result.expected = result.expected.filter((e) => e !== text);
    },
    saw: (text) => result.seen.push(text),
    fail: (text) => result.failures.push({ text, stands: false }),
    failStands: (text) => result.failures.push({ text, stands: true }),
    notJudged: (text) => result.na.push(text),
    note: (text) => result.notes.push(text),
    detail: (key, value) => {
      result.details[key] = value;
    },
    /** The window could not be seen for part of what was judged (`reason`, or null if it could). */
    unseen: (reason) => {
      if (reason === null) return;
      for (const failure of result.failures.filter((f) => !f.stands)) {
        result.notes.push(`not counted, as the window could not be seen: ${failure.text}`);
      }
      result.failures = result.failures.filter((f) => f.stands);
      result.na.push(reason);
    },
  };
}

const isReady = (ctx, t) => ctx.readyAt !== null && ctx.readyAt <= t;

function notReadyText(ctx) {
  return ctx.readyAt === null
    ? 'the player never played the video'
    : 'the player had not started yet (the first load is cold)';
}

/** Whether the window could not be seen at any time in [from, to), as a reason not to judge. */
function offScreenReason(ctx, from, to) {
  const offMs = ctx.screen.offWithin(from, to);
  return offMs > 0 ? `the window could not be seen for ${after(offMs)} of it` : null;
}

/** The next trigger after `t`, from any step, or the end of the run. */
function nextTriggerAfter(ctx, t) {
  return ctx.triggers.find((x) => x.at > t)?.at ?? ctx.runEnd;
}

/**
 * The video back in step after a trigger, within LOCK_LIMITS.inStepWithinMs. Not judged when the
 * window could not be seen before it was in step, or the player had not started. When the next
 * command came sooner than that and the video had not been seen in step by then, nothing could
 * be judged either way: the expectation is withdrawn and the drift seen meanwhile is noted. Some
 * steps of the live check are that short (I, J2 and K: 3 s, 3.5 s and 2 s), and are not made
 * longer, since that would change what is done to Spotify.
 */
function judgeInStep(ctx, r, trigger, end, label) {
  const expectation =
    `in step (|drift| ≤ ${LOCK_LIMITS.inStepMs} ms) within ` +
    `${after(LOCK_LIMITS.inStepWithinMs)} of the ${label}`;
  r.expect(expectation);
  if (!isReady(ctx, trigger.at)) {
    r.notJudged(notReadyText(ctx));
    return null;
  }
  const found = inStepAfter(ctx, trigger.at, end);
  const tookMs = found === null ? null : found.at - trigger.at;
  r.detail('inStepMs', tookMs);
  const judgedUntil = found?.at ?? Math.min(end, trigger.at + LOCK_LIMITS.inStepWithinMs);
  const off = offScreenReason(ctx, trigger.at, judgedUntil);
  if (found !== null) r.saw(`in step after ${after(tookMs)}`);
  if (found !== null && tookMs <= LOCK_LIMITS.inStepWithinMs) return found;
  if (off !== null) {
    r.notJudged(`${off}, before the video was in step`);
  } else if (found !== null) {
    r.fail(`in step only after ${after(tookMs)}`);
  } else if (end - trigger.at < LOCK_LIMITS.inStepWithinMs) {
    const judged = judgedWithin(ctx, trigger.at, end);
    r.withdraw(expectation);
    r.saw(
      `not seen in step before the next command, ${after(end - trigger.at)} later` +
        (judged.length === 0 ? '' : ` (drift: ${judged.map((j) => signed(j.driftMs)).join(', ')})`),
    );
    r.note(
      `in step not judged: the next command came ${after(end - trigger.at)} after the ${label}, ` +
        `sooner than the ${after(LOCK_LIMITS.inStepWithinMs)} allowed`,
    );
  } else {
    const judged = judgedWithin(ctx, trigger.at, trigger.at + LOCK_LIMITS.inStepWithinMs);
    r.fail(
      judged.length === 0
        ? `nothing said where the video was in the ${after(LOCK_LIMITS.inStepWithinMs)} after ` +
            `the ${label}`
        : `not in step within ${after(LOCK_LIMITS.inStepWithinMs)} (drift then: ` +
            `${judged.map((j) => signed(j.driftMs)).join(', ')})`,
    );
  }
  return found;
}

/** The drift from `from` to `to`, and the lock's own over the same time, for the step's text. */
function sawDriftAfter(ctx, r, from, to, label) {
  const stats = driftStats(judgedWithin(ctx, from, to).map((j) => j.driftMs));
  const lockStats = lockDriftWithin(ctx, from, to);
  r.detail('drift', stats);
  r.detail('lockDrift', lockStats);
  r.saw(
    `${label}: ${describeStats(stats)}` +
      (lockStats === null ? '' : `; the lock said median ${signed(lockStats.medianMs)}`),
  );
  return stats;
}

/**
 * A paused video's frame against the song's, at a report: the song's paused position (exact)
 * plus the offset, less the latency. Null when the song was not paused or there was no target.
 */
function frameDistance(ctx, report) {
  const reading = ctx.spotify.pausedAt(report.at);
  const offset = ctx.lock.offsetAt(report.at);
  if (reading === null || offset === null) return null;
  const shouldBe = reading.position + (offset.offsetMs - offset.latencyMs) / 1000;
  return (report.videoTime - shouldBe) * 1000;
}

/** The video paused at the song's frame by `end`: its last report before then. */
function judgeFrameAtEnd(ctx, r, from, end, label) {
  r.expect(`paused within ${LOCK_LIMITS.pausedFrameMs} ms of the song's frame ${label}`);
  const last = ctx.reports.filter((x) => x.at >= from && x.at < end).at(-1);
  if (!isReady(ctx, end)) {
    r.notJudged(notReadyText(ctx));
    return;
  }
  if (last === undefined) {
    r.fail(`no report of the player ${label}`);
    return;
  }
  if (last.state !== 'paused') {
    r.saw(`${label} the video was ${last.state}`);
    if (ctx.spotify.stateAt(last.at) !== 'paused') r.notJudged('the song was not paused');
    else r.fail(`the video was ${last.state}, not paused, ${label}`);
    return;
  }
  const distance = frameDistance(ctx, last);
  if (distance === null) {
    r.notJudged('the song was not paused');
    return;
  }
  r.detail('frameMs', whole(distance));
  r.saw(`${label} its frame was ${signed(distance)} from the song's`);
  if (Math.abs(distance) > LOCK_LIMITS.pausedFrameMs) r.fail(`frame ${signed(distance)} ${label}`);
}

/**
 * The lock moved the video with a seek after `trigger`, before `end`. Any seek: at a track change
 * with an output latency set, the lock holds the video at its first frame (`before-start`).
 */
function judgeFollowed(ctx, r, trigger, end, what) {
  if (!isReady(ctx, trigger.at)) return;
  const seeks = commandsIn(ctx, trigger.at, end).filter((c) => c.type === 'seek');
  if (seeks.length > 0) return;
  const off = offScreenReason(ctx, trigger.at, end);
  if (off !== null) r.notJudged(`${off}, after the ${what}`);
  else r.fail(`the lock sent no seek after the ${what}`);
}

/** The video paused soon after Spotify's pause, and at the song's frame before `end`. */
function judgePaused(ctx, r, trigger, end) {
  r.expect(`paused within ${after(LOCK_LIMITS.pausedWithinMs)} of the pause`);
  if (!isReady(ctx, trigger.at)) {
    r.notJudged(notReadyText(ctx));
    return;
  }
  const before = ctx.reports.filter((x) => x.at <= trigger.at).at(-1);
  if (before?.state !== 'playing' && before?.state !== 'buffering') {
    r.saw(`the video was ${before?.state ?? 'not reporting'} when the song paused`);
    r.notJudged('the video was not playing when the song paused');
    return;
  }
  const paused = ctx.reports.find((x) => x.at > trigger.at && x.at < end && x.state === 'paused');
  const tookMs = paused === undefined ? null : paused.at - trigger.at;
  r.detail('pausedMs', tookMs);
  if (paused !== undefined) {
    const first = frameDistance(ctx, paused);
    r.detail('firstFrameMs', first === null ? null : whole(first));
    r.saw(
      `paused after ${after(tookMs)}` +
        (first === null ? '' : `, its frame then ${signed(first)} from the song's`),
    );
  }
  if (tookMs === null) r.fail('the video never paused');
  else if (tookMs > LOCK_LIMITS.pausedWithinMs) r.fail(`paused only after ${after(tookMs)}`);
  judgeFrameAtEnd(ctx, r, trigger.at, end, 'before the next command');
}

const JUDGES = {
  start(step, ctx, r) {
    const ready = ctx.trace.find((l) => l.trace === 'app' && l.event === 'ready');
    const from = ready?.t ?? step.start;
    const first = ctx.reports[0];
    r.saw(`lock: ${describeCommands(commandsIn(ctx, from, step.end), from)}`);
    r.saw(
      `first report of the player ${first === undefined ? 'never' : `+${after(first.at - from)}`}`,
    );
    r.saw(
      `first played ${ctx.readyAt === null ? 'never' : `+${after(ctx.readyAt - from)}`} ` +
        '(the first load is cold)',
    );
    r.detail('readyAfterMs', ctx.readyAt === null ? null : ctx.readyAt - from);
  },

  paused(step, ctx, r) {
    const from = triggersOf(step, ctx.trace)[0]?.at ?? step.start;
    r.saw(`video ${videoStates(ctx, from, step.end)}`);
    r.saw(`lock: ${describeCommands(commandsIn(ctx, from, step.end), from)}`);
    judgeFrameAtEnd(ctx, r, step.start, step.end, 'at the end of the step');
    r.unseen(offScreenReason(ctx, step.start, step.end));
  },

  play(step, ctx, r) {
    const trigger = triggersOf(step, ctx.trace).find((t) => t.what === 'play');
    if (trigger === undefined) {
      r.notJudged('no play was sent');
      return;
    }
    const end = nextTriggerAfter(ctx, trigger.at);
    r.saw(`video ${videoStates(ctx, trigger.at, end)}`);
    r.saw(`lock: ${describeCommands(commandsIn(ctx, trigger.at, end), trigger.at)}`);
    const found = judgeInStep(ctx, r, trigger, end, 'play');
    r.saw(`corrections for drift: ${describeCorrections(correctionsIn(ctx, trigger.at, end))}`);
    if (found !== null) sawDriftAfter(ctx, r, found.at, end, 'drift afterwards');
  },

  seek(step, ctx, r) {
    const trigger = triggersOf(step, ctx.trace)[0];
    r.expect('the lock follows with a seek');
    if (trigger === undefined) {
      r.notJudged('no seek was sent');
      return;
    }
    const end = nextTriggerAfter(ctx, trigger.at);
    r.saw(`video ${videoStates(ctx, trigger.at, end)}`);
    r.saw(`lock: ${describeCommands(commandsIn(ctx, trigger.at, end), trigger.at)}`);
    judgeFollowed(ctx, r, trigger, end, 'seek');
    const found = judgeInStep(ctx, r, trigger, end, 'seek');
    r.saw(`corrections for drift: ${describeCorrections(correctionsIn(ctx, trigger.at, end))}`);
    if (found !== null) sawDriftAfter(ctx, r, found.at, end, 'drift afterwards');
  },

  track(step, ctx, r) {
    const triggers = triggersOf(step, ctx.trace).filter((t) =>
      ['track change', 'next', 'previous'].includes(t.what),
    );
    r.expect('one video for every track: a track change is a seek within it, never a load');
    if (triggers.length === 0) {
      r.notJudged(step.id === 'J2' ? 'the track did not change' : 'no command changed the track');
      return;
    }
    const first = triggers[0];
    const last = triggers.at(-1);
    const end = nextTriggerAfter(ctx, last.at);
    const commands = commandsIn(ctx, first.at, end);
    r.saw(`video ${videoStates(ctx, first.at, end)}`);
    r.saw(`lock: ${describeCommands(commands, first.at)}`);
    // A load or a stop would mean the lock lost the video at the change (the one video was
    // already loaded): judged whether or not the window could be seen, since neither is what
    // the lock does for an unseen window.
    const reloads = commands.filter((c) => c.type === 'load' || c.type === 'stop');
    if (reloads.length > 0) {
      r.failStands(`the lock sent ${reloads.map((c) => `${c.type} (${c.reason})`).join(', ')}`);
    }
    for (const trigger of triggers) {
      judgeFollowed(ctx, r, trigger, nextTriggerAfter(ctx, trigger.at), trigger.what);
    }
    const label = triggers.length > 1 ? `last ${last.what}` : last.what;
    const found = judgeInStep(ctx, r, last, end, label);
    r.saw(`corrections for drift: ${describeCorrections(correctionsIn(ctx, first.at, end))}`);
    if (found !== null) sawDriftAfter(ctx, r, found.at, end, 'drift afterwards');
  },

  pause(step, ctx, r) {
    const trigger = triggersOf(step, ctx.trace).find((t) => t.what === 'pause');
    if (trigger === undefined) {
      r.notJudged('no pause was sent');
      return;
    }
    const end = nextTriggerAfter(ctx, trigger.at);
    r.saw(`video ${videoStates(ctx, trigger.at, end)}`);
    r.saw(`lock: ${describeCommands(commandsIn(ctx, trigger.at, end), trigger.at)}`);
    judgePaused(ctx, r, trigger, end);
    r.unseen(offScreenReason(ctx, trigger.at, end));
  },

  steady(step, ctx, r) {
    r.expect(`steady drift p95 ≤ ${LOCK_LIMITS.steadyP95Ms} ms`);
    if (!isReady(ctx, step.start)) {
      r.notJudged(notReadyText(ctx));
      return;
    }
    const steady = ctx.reports.filter(
      (x) => x.at >= step.start && x.at < step.end && x.steady && x.driftMs !== null,
    );
    const stats = driftStats(steady.map((x) => x.driftMs));
    const lockStats = lockDriftWithin(ctx, step.start, step.end);
    r.detail('steady', stats);
    r.detail('lockDrift', lockStats);
    r.saw(`video ${videoStates(ctx, step.start, step.end)}`);
    r.saw(`lock: ${describeCommands(commandsIn(ctx, step.start, step.end), step.start)}`);
    r.saw(`steady drift: ${describeStats(stats)}`);
    r.saw(`the lock's own: ${describeStats(lockStats)}`);
    r.saw(
      `corrections for drift: ${describeCorrections(correctionsIn(ctx, step.start, step.end))}`,
    );
    // Judged on reports made while the window could be seen, so the failure stands.
    if (stats !== null && stats.p95Ms > LOCK_LIMITS.steadyP95Ms) {
      r.failStands(`steady drift p95 ${stats.p95Ms} ms`);
    }
    r.unseen(offScreenReason(ctx, step.start, step.end));
    if (stats === null) r.notJudged('no steady report in the step');
  },

  'carry-on'(step, ctx, r) {
    const action = (step.commands ?? []).find(
      (c) => (c.verb === 'kill-helper' || c.verb === 'freeze') && c.ok === true,
    );
    r.expect(
      'the video plays on: no command from the lock but corrections for drift, ' +
        `drift p95 ≤ ${LOCK_LIMITS.steadyP95Ms} ms`,
    );
    if (action === undefined) {
      r.notJudged('the step did nothing to the app');
      return;
    }
    const from = action.t1;
    const commands = commandsIn(ctx, from, step.end);
    r.saw(`video ${videoStates(ctx, from, step.end)}`);
    r.saw(`lock: ${describeCommands(commands, from)}`);
    const stats = sawDriftAfter(ctx, r, from, step.end, 'drift over the step');
    const thaw = (step.commands ?? []).find((c) => c.verb === 'thaw');
    if (thaw !== undefined) {
      // Only the main process and the helper are frozen: the page and its player run on, by the
      // anchor they had, and their reports reach the trace after the thaw.
      const during = driftStats(judgedWithin(ctx, from, thaw.t1).map((j) => j.driftMs));
      const later = driftStats(judgedWithin(ctx, thaw.t1, step.end).map((j) => j.driftMs));
      r.detail('whileFrozen', during);
      r.detail('afterThaw', later);
      r.saw(`while frozen: ${describeStats(during)}; after the thaw: ${describeStats(later)}`);
    }
    r.saw(`corrections for drift: ${describeCorrections(correctionsIn(ctx, from, step.end))}`);
    // Spotify paused by itself during the freeze (live-check.mjs judges that step n/a too): the
    // lock was right to pause the video, and the carrying on cannot be judged.
    const { spotifyBefore, spotifyAfter } = step.marks ?? {};
    if (spotifyBefore === 'playing' && spotifyAfter === 'paused') {
      r.notJudged('Spotify paused by itself during the step');
      return;
    }
    if (!isReady(ctx, from)) {
      r.notJudged(notReadyText(ctx));
      return;
    }
    const moved = commands.filter((c) => c.reason !== 'drift');
    if (moved.length > 0) r.fail(`the lock sent ${describeCommands(moved, from)}`);
    if (stats !== null && stats.p95Ms > LOCK_LIMITS.steadyP95Ms) {
      r.failStands(`drift p95 ${stats.p95Ms} ms over the step`);
    }
    r.unseen(offScreenReason(ctx, from, step.end));
    if (stats === null) r.notJudged('nothing said where the video was');
  },

  quit(step, ctx, r) {
    const triggers = triggersOf(step, ctx.trace);
    const pauseTrigger = triggers.find((t) => t.what === 'pause');
    const quit = triggers.find((t) => t.what === 'quit');
    const from = pauseTrigger?.at ?? step.start;
    r.saw(`video ${videoStates(ctx, from, step.end)}`);
    r.saw(`lock: ${describeCommands(commandsIn(ctx, from, step.end), from)}`);
    if (pauseTrigger !== undefined && step.marks?.spotifyBefore === 'playing') {
      const end = quit?.at ?? step.end;
      judgePaused(ctx, r, pauseTrigger, end);
      r.unseen(offScreenReason(ctx, pauseTrigger.at, end));
    }
    // Whatever the window: with no song the lock stops the player, seen or not.
    r.expect(
      `the player stopped within ${after(LOCK_LIMITS.stopAfterLostMs)} of the app losing Spotify`,
    );
    const lost = ctx.trace.find(
      (l) =>
        l.trace === 'clock' &&
        l.event === 'lost' &&
        l.t >= (quit?.at ?? step.start) &&
        l.t < step.end,
    );
    if (lost === undefined) {
      r.notJudged('the app never lost Spotify');
      return;
    }
    if (!isReady(ctx, lost.at)) {
      r.notJudged(notReadyText(ctx));
      return;
    }
    const lastBefore = ctx.lock.commands.filter((c) => c.at < lost.at).at(-1);
    if (lastBefore?.type === 'stop') {
      r.saw('the player was already stopped when the app lost Spotify');
      return;
    }
    const stop = ctx.lock.commands.find((c) => c.type === 'stop' && c.at >= lost.at);
    const tookMs = stop === undefined ? null : stop.at - lost.at;
    r.detail('stopAfterLostMs', tookMs);
    r.saw(`stopped ${tookMs === null ? 'never' : `${after(tookMs)} after the app lost Spotify`}`);
    if (tookMs === null) r.failStands('the lock never stopped the player');
    else if (tookMs > LOCK_LIMITS.stopAfterLostMs)
      r.failStands(`stopped only after ${after(tookMs)}`);
  },

  info(step, ctx, r) {
    r.saw(`video ${videoStates(ctx, step.start, step.end)}`);
    r.saw(`lock: ${describeCommands(commandsIn(ctx, step.start, step.end), step.start)}`);
  },
};

// ---- The whole run ------------------------------------------------------------------------------

/**
 * The player's forbidden states over the run: playing while the song is paused, without a song,
 * or off screen, for longer than the limits allow, and `ended` reported at all (the video is
 * stopped a second before its end, and the one video is far longer than any song).
 */
function forbiddenStates(ctx) {
  const playing = stretches(ctx.reports, (r) => r.state === 'playing', MEASURE.reportHoldMs);
  const readings = ctx.spotify.readings;
  const songPaused = stretches(
    readings,
    (r) => r.kind === 'track' && r.state !== 'playing',
    MEASURE.readingHoldMs,
  );
  const songGone = stretches(readings, (r) => r.kind !== 'track', MEASURE.readingHoldMs);
  const offScreen = ctx.screen.offStretches(ctx.runStart, ctx.runEnd);
  const longer = (stretchList, limit) =>
    joinTouching(intersect(playing, stretchList))
      .filter((s) => s.to - s.from > limit)
      .map((s) => ({ at: s.from, ms: s.to - s.from, step: ctx.stepAt(s.from) }));
  return {
    playingWhilePaused: longer(songPaused, LOCK_LIMITS.playingWhilePausedMs),
    playingWithoutSong: longer(songGone, LOCK_LIMITS.playingWithoutSongMs),
    playingOffScreen: longer(offScreen, LOCK_LIMITS.playingOffScreenMs),
    ended: ctx.reports
      .filter((r) => r.state === 'ended')
      .map((r) => ({ at: r.at, step: ctx.stepAt(r.at) })),
  };
}

/** Whether `t` is in steady play by everything but a report: see the header. */
function isSteadyAt(ctx, t) {
  return (
    ctx.screen.onAt(t) &&
    ctx.spotify.stateAt(t) === 'playing' &&
    sinceLast(ctx.events, t) >= MEASURE.afterEventMs
  );
}

/**
 * The sync lock's verdict on a run: per step, and over the whole run. `steps` as run.json has
 * them (id, title, start, end, commands, marks), `trace` the trace lines in the order written.
 */
export function analyseLock({ steps, trace }) {
  const times = trace.map((l) => l.t).filter((t) => typeof t === 'number');
  const runStart = Math.min(...times, ...steps.map((s) => s.start));
  const runEnd = Math.max(...times, ...steps.map((s) => s.end ?? s.start));
  const spotify = readSpotify(trace);
  const lock = readLock(trace);
  const player = readPlayer(trace, lock.bySeq);
  const screen = readScreen(trace);
  const events = eventTimes(steps, trace, screen);
  const reports = judgeReports(player, spotify, lock, screen, events);
  const ready = reports.find((r) => r.state === 'playing' && r.believed);
  const ctx = {
    trace,
    spotify,
    lock,
    screen,
    events,
    reports,
    runStart,
    runEnd,
    readyAt: ready?.at ?? null,
    triggers: steps.flatMap((step) => triggersOf(step, trace)).sort(byAt),
    stepAt: (t) => steps.find((s) => t >= s.start && t < (s.end ?? Infinity))?.id ?? null,
  };

  const stepResults = steps.map((step) => {
    const kind = LOCK_STEPS[step.id] ?? 'info';
    const r = makeResult();
    JUDGES[kind](step, ctx, r);
    const { result } = r;
    return {
      id: step.id,
      kind,
      // A step with nothing left to judge (reported only, or its one expectation withdrawn) is
      // neither a pass nor n/a: it says what happened.
      verdict:
        result.failures.length > 0
          ? 'fail'
          : result.na.length > 0
            ? 'n/a'
            : result.expected.length > 0
              ? 'pass'
              : 'info',
      expected: result.expected,
      seen: result.seen.join('; '),
      failures: result.failures.map((f) => f.text),
      na: result.na.length === 0 ? null : result.na.join('; '),
      notes: result.notes,
      details: result.details,
    };
  });

  // Over the whole run.
  const steadyReports = reports.filter((r) => r.steady && r.driftMs !== null);
  const steady = driftStats(steadyReports.map((r) => r.driftMs));
  const lockSteady = lock.reports.filter(
    (r) => r.phase === 'locked' && r.driftMs !== null && isSteadyAt(ctx, r.at),
  );
  const lockMinusTrue = lockSteady
    .map((r) => {
      const near = steadyReports.filter((s) => s.at > r.at - MEASURE.lockWindowMs && s.at <= r.at);
      return near.length === 0 ? null : r.driftMs - median(near.map((s) => s.driftMs));
    })
    .filter((d) => d !== null);
  const corrections = lock.commands.filter((c) => c.reason === 'drift');
  const steadyCorrections = corrections
    .filter((c) => sinceLast(events, c.at) >= MEASURE.afterEventMs)
    .map((c) => ({ at: c.at, step: ctx.stepAt(c.at) }));
  const forbidden = forbiddenStates(ctx);
  const songPlaying = stretches(
    spotify.readings,
    (r) => r.kind === 'track' && r.state === 'playing',
    MEASURE.readingHoldMs,
  );
  const unseen = intersect(songPlaying, screen.offStretches(runStart, runEnd));
  const notJudged = {};
  for (const r of reports) {
    const why = r.driftMs === null ? r.why : r.onScreen ? null : 'off screen';
    if (why !== null && why !== undefined) notJudged[why] = (notJudged[why] ?? 0) + 1;
  }

  const failures = [];
  const na = [];
  if (player.reports.length === 0) {
    na.push(
      'no player lines in the trace: the app showed no video (was it run with ' +
        'VIBES_RESOLVER=fixed?), or the window was never seen, so it never loaded one',
    );
  }
  if (steady !== null && steady.n >= LOCK_LIMITS.minSteadyReports) {
    if (steady.p95Ms > LOCK_LIMITS.steadyP95Ms) {
      failures.push(`steady drift p95 ${steady.p95Ms} ms (at most ${LOCK_LIMITS.steadyP95Ms})`);
    }
  } else if (player.reports.length > 0) {
    na.push(
      `only ${steady?.n ?? 0} steady reports (at least ${LOCK_LIMITS.minSteadyReports} needed)`,
    );
  }
  if (steadyCorrections.length > LOCK_LIMITS.steadyCorrections) {
    failures.push(
      `${steadyCorrections.length} corrections for drift in steady play (at most ` +
        `${LOCK_LIMITS.steadyCorrections})`,
    );
  }
  if (forbidden.playingWhilePaused.length > 0) {
    failures.push(`playing while the song was paused: ${byStep(forbidden.playingWhilePaused)}`);
  }
  if (forbidden.playingWithoutSong.length > 0) {
    failures.push(`playing without a song: ${byStep(forbidden.playingWithoutSong)}`);
  }
  if (forbidden.playingOffScreen.length > 0) {
    failures.push(
      `playing while the window could not be seen: ${byStep(forbidden.playingOffScreen)}`,
    );
  }
  if (forbidden.ended.length > 0) {
    failures.push(
      `ended reported ${howOften(forbidden.ended.length)}, first in ` +
        `[${forbidden.ended[0].step ?? '?'}]`,
    );
  }
  if (player.errors.length > 0) {
    na.push(
      `the player reported error ${[...new Set(player.errors.map((e) => e.code))].join(', ')}: ` +
        'what the lock did after it may be the error’s doing',
    );
  }
  const stepFailed = stepResults.filter((s) => s.verdict === 'fail').map((s) => s.id);
  const stepNa = stepResults.filter((s) => s.verdict === 'n/a').map((s) => s.id);
  if (stepNa.length > 0) na.push(`steps not judged: ${stepNa.join(', ')}`);
  if (stepFailed.length > 0) failures.push(`steps failed: ${stepFailed.join(', ')}`);

  return {
    outcome: failures.length > 0 ? 'fail' : na.length > 0 ? 'inconclusive' : 'pass',
    failures,
    na,
    limits: LOCK_LIMITS,
    steps: stepResults,
    steady: {
      drift: steady,
      lockDrift: driftStats(lockSteady.map((r) => r.driftMs)),
      lockMinusTrue: driftStats(lockMinusTrue),
    },
    corrections: { all: corrections.length, steady: steadyCorrections },
    forbidden,
    screen: {
      changes: screen.changes.length,
      unseenPlayMs: unseen.reduce((sum, s) => sum + s.to - s.from, 0),
      unseen: unseen.map((s) => ({ step: ctx.stepAt(s.from), ms: s.to - s.from })),
    },
    player: {
      reports: player.reports.length,
      believedPlaying: reports.filter((r) => r.believed).length,
      judged: reports.filter(isJudged).length,
      steady: steadyReports.length,
      notJudged,
      errors: player.errors,
      readyAt: ctx.readyAt,
    },
  };
}

// ---- Text ---------------------------------------------------------------------------------------

/** The lines a step's lock verdict adds to the summary, without indentation. */
export function lockStepLines(step) {
  const word = { pass: 'pass', fail: 'FAIL', 'n/a': 'n/a', info: '—' }[step.verdict];
  const lines = [];
  if (step.expected.length > 0) lines.push(`lock ${word}: ${step.expected.join('; ')}`);
  else lines.push(`lock ${word}: (reported, not judged)`);
  if (step.seen !== '') lines.push(`lock seen: ${step.seen}`);
  for (const failure of step.failures) lines.push(`! lock: ${failure}`);
  if (step.na !== null) lines.push(`? lock: ${step.na}`);
  for (const note of step.notes) lines.push(`. lock: ${note}`);
  return lines;
}

/** `[D] 4.52 s, [G] 1.20 s`: stretches of time by the step they began in. */
function byStep(list) {
  return list.length === 0
    ? 'none'
    : list.map((e) => `[${e.step ?? '?'}] ${after(e.ms)}`).join(', ');
}

/** The lock's section at the end of the summary. */
export function lockSummaryLines(lock) {
  const verdict = { pass: 'pass', fail: 'FAIL', inconclusive: 'n/a' }[lock.outcome];
  const { steady, corrections, forbidden, screen, player } = lock;
  const limit = (ms) => `> ${after(ms)}`;
  const correctionSteps = corrections.steady.map((c) => `[${c.step ?? '?'}]`).join(', ');
  const notJudged = Object.entries(player.notJudged)
    .sort((a, b) => b[1] - a[1])
    .map(([why, n]) => `${why} ${n}`)
    .join(', ');
  const lines = [
    `Sync lock: ${verdict}`,
    '  One video for every track (VIBES_RESOLVER=fixed): a track change is a seek within the ' +
      'loaded video, not a load.',
    `  Steady drift over all steady play: ${describeStats(steady.drift)}; expected p95 ≤ ` +
      `${LOCK_LIMITS.steadyP95Ms} ms (docs/BRIEF.md), from at least ` +
      `${LOCK_LIMITS.minSteadyReports} reports`,
    `  The lock's own drift then: ${describeStats(steady.lockDrift)}`,
    "  The lock's minus the true (the error the song clock adds): " +
      describeStats(steady.lockMinusTrue),
    `  Corrections for drift: ${corrections.all} in all, ${corrections.steady.length} in steady ` +
      `play${correctionSteps === '' ? '' : ` (${correctionSteps})`}; at most ` +
      `${LOCK_LIMITS.steadyCorrections} expected`,
    `  Playing while the song was paused (${limit(LOCK_LIMITS.playingWhilePausedMs)}): ` +
      `${byStep(forbidden.playingWhilePaused)}; without a song ` +
      `(${limit(LOCK_LIMITS.playingWithoutSongMs)}): ${byStep(forbidden.playingWithoutSong)}; ` +
      `off screen (${limit(LOCK_LIMITS.playingOffScreenMs)}): ` +
      `${byStep(forbidden.playingOffScreen)}; ended: ${howOften(forbidden.ended.length)}`,
    '  Song playing while the window could not be seen: ' +
      (screen.unseenPlayMs === 0
        ? 'never'
        : `${after(screen.unseenPlayMs)} (${byStep(screen.unseen)}), not judged`),
    `  Player: ${player.reports} reports, ${player.believedPlaying} believed playing, ` +
      `${player.judged} judged, ${player.steady} in steady play; ` +
      `not judged: ${notJudged || 'none'}`,
    '  Player errors: ' +
      (player.errors.length === 0 ? 'none' : player.errors.map((e) => e.code).join(', ')),
  ];
  for (const failure of lock.failures) lines.push(`  ! ${failure}`);
  for (const reason of lock.na) lines.push(`  ? ${reason}`);
  return lines;
}

#!/usr/bin/env node
// Turns a lock.json written by `run.mjs lock` into the numbers the M3 sync engine relies on.
//
//   node spikes/youtube/analyse-lock.mjs spikes/youtube/results/<run>/lock.json [--timelines]
//
// All times are ms after the (first) command of a trial. Statistics are [median, min, max] (n).
// "Picture" numbers exist only for trials the main process filmed: a capture counts as a new
// frame when its sampled pixels differ from the capture before, and a "run" is a stretch of new
// frames less than 100 ms apart. "--timelines" also prints every trial's states and jumps.

import { readFileSync } from 'node:fs';

const [file, ...flags] = process.argv.slice(2);
if (!file) {
  console.error('usage: analyse-lock.mjs <lock.json> [--timelines]');
  process.exit(64);
}
const timelines = flags.includes('--timelines');
const result = JSON.parse(readFileSync(file, 'utf8'));
const trials = result.events.filter((e) => e.type === 'trial');
const probes = new Map((result.probes ?? []).map((p) => [p.id, p]));

const T = 0; // a change row: [ms, getCurrentTime, getPlayerState, getDuration, video id]
const CT = 1;
const ST = 2;
const DUR = 3;
const VID = 4;
const STATE = {
  '-1': 'unstarted',
  0: 'ended',
  1: 'playing',
  2: 'paused',
  3: 'buffering',
  5: 'cued',
};

const num = (x) => typeof x === 'number' && !Number.isNaN(x);
const round = (x, d = 1) => (num(x) ? Math.round(x * 10 ** d) / 10 ** d : null);
function stats(values) {
  const s = values.filter(num).sort((a, b) => a - b);
  if (!s.length) return '-';
  const median = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return `${round(median)} [${round(s[0])}, ${round(s[s.length - 1])}] (${s.length})`;
}
const groupBy = (xs, key) => {
  const out = new Map();
  for (const x of xs) {
    const k = key(x);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(x);
  }
  return out;
};

/** The rows after the command (the first row is the last sample before it). */
const rowsOf = (trial) => trial.changes.slice(1);

/** "3@11 1@327": each state the getters went through, with when it started. */
function stateSeq(rows) {
  const out = [];
  for (const r of rows)
    if (!out.length || out[out.length - 1][1] !== r[ST]) out.push([r[T], r[ST]]);
  return out;
}
const seqText = (seq) => seq.map(([t, s]) => `${s}@${round(t, 0)}`).join(' ');

/** Rows where getCurrentTime() moved by more than 30 ms against what playing (or not) predicts. */
function jumps(rows, first) {
  const out = [];
  let prev = first;
  for (const r of rows) {
    if (num(prev[CT]) && num(r[CT])) {
      const expected = prev[ST] === 1 ? (r[T] - prev[T]) / 1000 : 0;
      const off = r[CT] - prev[CT] - expected;
      if (Math.abs(off) > 0.03) out.push({ t: r[T], from: prev[CT], to: r[CT], st: r[ST] });
    } else if (prev[CT] !== r[CT]) {
      out.push({ t: r[T], from: prev[CT], to: r[CT], st: r[ST] });
    }
    prev = r;
  }
  return out;
}

/** First row with state playing after the state was something else; null if it never left. */
function backToPlaying(rows) {
  const left = rows.findIndex((r) => r[ST] !== 1);
  if (left < 0) return null;
  return rows.slice(left).find((r) => r[ST] === 1) ?? null;
}

function picture(trial) {
  const probe = probes.get(trial.id);
  if (!probe?.captures?.length) return null;
  // Only the trial's own span: a film can outlast it and catch the next trial's commands.
  const endMs = trial.changes[trial.changes.length - 1][T];
  const caps = probe.captures
    .map(([before, after, mad]) => ({ t: (before + after) / 2 - trial.wallCall, mad }))
    .filter((c) => c.t <= endMs);
  if (caps.length < 2) return null;
  // Identical captures differ by exactly 0, so any difference is a new frame (or an overlay
  // changing, which the sampled grid mostly avoids).
  const frames = caps.filter((c) => c.mad !== null && c.mad > 0);
  const runs = [];
  for (const c of frames) {
    const last = runs[runs.length - 1];
    if (last && c.t - last.end < 100) {
      last.end = c.t;
      last.n++;
      last.maxMad = Math.max(last.maxMad, c.mad);
    } else {
      runs.push({ start: c.t, end: c.t, n: 1, maxMad: c.mad });
    }
  }
  const gaps = frames
    .slice(1)
    .map((c, i) => ({ from: frames[i].t, to: c.t, ms: c.t - frames[i].t }));
  // The video's frame interval as filmed: the typical gap between new frames.
  const all = gaps.map((g) => g.ms).sort((a, b) => a - b);
  const frameMs = all.length ? all[all.length >> 1] : null;
  // The longest stretch without a new frame that overlaps the first 1.5 s after the command.
  const longest = gaps
    .filter((g) => g.to > 0 && g.from < 1500)
    .reduce((a, g) => (a && a.ms >= g.ms ? a : g), null);
  const froze = longest && frameMs && longest.ms > Math.max(100, 2.5 * frameMs);
  const intervals = caps
    .slice(1)
    .map((c, i) => c.t - caps[i].t)
    .sort((a, b) => a - b);
  return {
    from: caps[0].t,
    to: caps[caps.length - 1].t,
    captureEveryMs: intervals.length ? intervals[intervals.length >> 1] : null,
    frameMs,
    firstFrameAfter: frames.find((c) => c.t > 0)?.t ?? null,
    longestGapMs: longest ? longest.ms : null,
    stillFrom: froze ? longest.from : null,
    movingAt: froze ? longest.to : longest ? 0 : null,
    // New frames that differ a lot from the one before: cuts, or the jump to a seek's target.
    bigChanges: frames.filter((c) => c.t > -50 && c.mad > 40).map((c) => [round(c.t, 0), c.mad]),
    runs: runs.map((r) => [round(r.start, 0), round(r.end, 0), r.n]),
  };
}

/** What every trial has in common. */
function derive(trial) {
  const rows = rowsOf(trial);
  const playing = backToPlaying(rows);
  const playingIdx = playing ? trial.changes.indexOf(playing) : -1;
  const pic = picture(trial);
  const undef = rows.filter((r) => r[CT] === 'undefined');
  return {
    trial,
    rows,
    seq: stateSeq(rows),
    jumps: jumps(rows, trial.changes[0]),
    leftPlayingAt: rows.find((r) => r[ST] !== 1)?.[T] ?? null,
    toPlaying: playing ? playing[T] : null,
    // How far getCurrentTime() leapt when the state came back to playing.
    leapAtPlayingMs:
      playing && num(playing[CT]) && num(trial.changes[playingIdx - 1]?.[CT])
        ? (playing[CT] - trial.changes[playingIdx - 1][CT]) * 1000
        : null,
    undefinedFrom: undef.length ? undef[0][T] : null,
    undefinedTo: undef.length ? rows[rows.indexOf(undef[undef.length - 1]) + 1]?.[T] : null,
    pic,
    // Positive: the picture moved this long before the state said playing.
    pictureAheadOfStateMs: pic?.stillFrom != null && playing ? playing[T] - pic.movingAt : null,
  };
}

const D = trials.map(derive);
const kinds = groupBy(D, (d) => d.trial.kind);
const of = (kind) => kinds.get(kind) ?? [];
const line = (label, value) => console.log(`  ${label.padEnd(44)} ${value}`);
const heading = (text) => console.log(`\n== ${text}`);

function common(list) {
  line('lag at settle, ms', stats(list.map((d) => d.trial.lagMs)));
  line(
    '  filmed / not filmed',
    `${stats(list.filter((d) => d.trial.probed).map((d) => d.trial.lagMs))} / ${stats(list.filter((d) => !d.trial.probed).map((d) => d.trial.lagMs))}`,
  );
  line('state left playing at', stats(list.map((d) => d.leftPlayingAt)));
  line('state back to playing at', stats(list.map((d) => d.toPlaying)));
  line('getCurrentTime() leap at that moment, ms', stats(list.map((d) => d.leapAtPlayingMs)));
  line('picture: normal frame interval, ms', stats(list.map((d) => d.pic?.frameMs)));
  line('picture: first new frame at', stats(list.map((d) => d.pic?.firstFrameAfter)));
  line('picture: longest gap without a new frame', stats(list.map((d) => d.pic?.longestGapMs)));
  line(
    'picture: froze (gap > 2.5 frames) x of y',
    `${list.filter((d) => d.pic?.stillFrom != null).length} of ${list.filter((d) => d.pic).length}`,
  );
  line('picture: moving again at (0: never froze)', stats(list.map((d) => d.pic?.movingAt)));
  line('picture moving before state said playing', stats(list.map((d) => d.pictureAheadOfStateMs)));
  line('not settled (timeouts)', list.filter((d) => d.trial.settled === false).length);
  const seqs = groupBy(list, (d) => d.seq.map(([, s]) => s).join('>'));
  line('state sequences', [...seqs].map(([k, v]) => `${k} x${v.length}`).join(', '));
}

function printTimelines(list) {
  if (!timelines) return;
  for (const d of list) {
    const { changes: _c, states: _s, ...rest } = d.trial;
    void _c;
    void _s;
    console.log(`    #${rest.id} ${JSON.stringify(rest)}`);
    console.log(`      states ${seqText(d.seq)}`);
    console.log(`      events ${JSON.stringify(d.trial.states)}`);
    console.log(
      `      jumps ${d.jumps.map((j) => `${round(j.t, 0)}:${j.from}->${j.to}(${j.st})`).join(' ')}`,
    );
    if (d.pic)
      console.log(
        `      picture: longest gap ${round(d.pic.longestGapMs, 0)} from ${round(d.pic.stillFrom, 0)}, big changes ${JSON.stringify(d.pic.bigChanges)}, runs ${JSON.stringify(d.pic.runs)}`,
      );
  }
}

// ---- Q9 and the basics -------------------------------------------------------------------------
heading('run');
console.log(`  ${file}`);
line('outcome', `${result.outcome} (${result.events.find((e) => e.type === 'done')?.reason})`);
line('versions', JSON.stringify(result.versions));
line('trials, filmed', `${trials.length}, ${trials.filter((t) => t.probed).length}`);
const audible = result.events.filter((e) => e.type === 'audible-check');
line(
  'muted / audible checks',
  audible.map((e) => `${e.playerMuted}/${e.audible}`).join(' ') || '-',
);
line(
  'getCurrentTime() source',
  result.events.find((e) => e.type === 'api-source')?.getCurrentTime ?? '-',
);
const filmed = [...probes.values()].filter((p) => p.captures);
line(
  'film: capture every, ms',
  stats(
    filmed.map((p) => {
      const c = p.captures;
      const iv = c
        .slice(1)
        .map((x, i) => x[0] - c[i][0])
        .sort((a, b) => a - b);
      return iv[iv.length >> 1];
    }),
  ),
);
const mads = filmed.flatMap((p) => p.captures.map((c) => c[2])).filter((m) => m > 0);
line(
  'film: smallest frame differences',
  mads
    .sort((a, b) => a - b)
    .slice(0, 8)
    .join(' '),
);
heading('Q9 clocks: timeOrigin + now() - Date.now(), ms (median of 51)');
for (const e of result.events.filter((x) => x.type === 'clock'))
  line(
    e.label,
    `page ${e.pageDiffMs.p50} [${e.pageDiffMs.min}, ${e.pageDiffMs.max}]  main ${round(e.mainDiffMs?.p50, 3)}`,
  );

// ---- Q1 ------------------------------------------------------------------------------------------
heading('Q1 loadVideoById of the other video while one plays');
const loadsOther = of('load-other');
common(loadsOther);
for (const d of loadsOther) {
  const t = d.trial;
  const rows = d.rows;
  const oldLast = [...rows].reverse().find((r) => r[VID] === t.from);
  const newFirst = rows.find((r) => r[VID] === t.to);
  const durs = [];
  for (const r of rows)
    if (!durs.length || durs[durs.length - 1][1] !== r[DUR]) durs.push([round(r[T], 0), r[DUR]]);
  const playingRows = rows.filter((r) => r[ST] === 1 && r[VID] === t.to);
  d.q1 = {
    undefinedMs:
      d.undefinedFrom === null ? '-' : `${round(d.undefinedFrom, 0)}..${round(d.undefinedTo, 0)}`,
    oldVideoUntil: oldLast ? round(oldLast[T], 0) : null,
    newVideoFrom: newFirst ? round(newFirst[T], 0) : null,
    durations: durs.map(([a, b]) => `${b}@${a}`).join(' '),
    firstPlaying: playingRows[0]
      ? `${round(playingRows[0][T], 0)} ms at start+${round((playingRows[0][CT] - t.start) * 1000, 0)} ms`
      : '-',
    oddWhilePlaying: playingRows.filter(
      (r) =>
        r[DUR] === 0 || r[DUR] === t.oldDuration || !num(r[CT]) || Math.abs(r[CT] - t.start) > 5,
    ).length,
  };
}
line('getters undefined, ms', loadsOther.map((d) => d.q1.undefinedMs).join(', '));
line('old video id last seen at', stats(loadsOther.map((d) => d.q1.oldVideoUntil)));
line('new video id first seen at', stats(loadsOther.map((d) => d.q1.newVideoFrom)));
line('first "playing" of the new video', loadsOther.map((d) => d.q1.firstPlaying).join('; '));
line(
  'rows "playing" with odd duration/time',
  loadsOther.map((d) => d.q1.oddWhilePlaying).join(' '),
);
for (const d of loadsOther.slice(0, 4))
  line(`  #${d.trial.id} ${d.trial.from}->${d.trial.to} durations`, d.q1.durations);
for (const d of loadsOther.slice(0, 4))
  line(
    `  #${d.trial.id} state events`,
    JSON.stringify(d.trial.states.map(([t, s, ct, dur]) => [round(t, 0), s, ct, dur])),
  );
printTimelines(loadsOther);

// ---- Q2 ------------------------------------------------------------------------------------------
heading('Q2 seekTo(t, true) while playing');
const seeks = of('seek');
for (const [size, list] of groupBy(seeks, (d) => d.trial.size)) {
  console.log(` size ${size} s`);
  for (const d of list) {
    const r = d.rows.find((x) => num(x[CT]) && Math.abs(x[CT] - d.trial.target) < 0.005);
    d.atTarget = r ? r[T] : null;
  }
  line('getCurrentTime() reads the target at', stats(list.map((d) => d.atTarget)));
  line('buffered ahead of the start point, s', stats(list.map((d) => d.trial.bufferedAhead)));
  line(
    'lag, forward / back',
    `${stats(list.filter((d) => d.trial.delta > 0).map((d) => d.trial.lagMs))} / ${stats(list.filter((d) => d.trial.delta < 0).map((d) => d.trial.lagMs))}`,
  );
  line(
    'picture: big changes (cut or jump)',
    list
      .filter((d) => d.pic)
      .map((d) => JSON.stringify(d.pic.bigChanges))
      .join(' '),
  );
  common(list);
  printTimelines(list);
}

// ---- Q3 ------------------------------------------------------------------------------------------
heading('Q3a seekTo while paused, then playVideo');
const pausedSeeks = of('paused-seek');
for (const d of pausedSeeks) {
  const t = d.trial;
  const seekRows = d.rows.filter((r) => r[T] < t.playAtMs);
  const exact = seekRows.find((r) => num(r[CT]) && Math.abs(r[CT] - t.target) < 0.0005);
  d.q3 = {
    statesWhilePaused: [...new Set(seekRows.map((r) => r[ST]))].join(','),
    readsTargetAt: exact ? exact[T] : null,
    offMs: num(t.afterCt) ? (t.afterCt - t.target) * 1000 : null,
    playRows: d.rows.filter((r) => r[T] >= t.playAtMs),
  };
  const pb = backToPlaying(d.q3.playRows);
  d.q3.toPlayingFromPlay = pb ? pb[T] - t.playAtMs : null;
  if (d.pic) {
    const runsAfterPlay = d.pic.runs.filter((r) => r[0] > t.playAtMs && r[2] >= 3);
    const runsWhilePaused = d.pic.runs.filter((r) => r[0] > 0 && r[0] < t.playAtMs);
    d.q3.pictureMovingFromPlay = runsAfterPlay.length ? runsAfterPlay[0][0] - t.playAtMs : null;
    d.q3.pictureWhilePaused = JSON.stringify(runsWhilePaused);
  }
}
line(
  'states seen while the paused seek lands',
  [...new Set(pausedSeeks.map((d) => d.q3.statesWhilePaused))].join(' | '),
);
line('getCurrentTime() reads the target at', stats(pausedSeeks.map((d) => d.q3.readsTargetAt)));
line('reading after 1.2 s minus target, ms', stats(pausedSeeks.map((d) => d.q3.offMs)));
line('state after 1.2 s', [...new Set(pausedSeeks.map((d) => d.trial.afterState))].join(','));
line('playVideo -> state playing, ms', stats(pausedSeeks.map((d) => d.q3.toPlayingFromPlay)));
line('playVideo -> picture moving, ms', stats(pausedSeeks.map((d) => d.q3.pictureMovingFromPlay)));
line(
  'picture runs while paused (filmed)',
  pausedSeeks
    .filter((d) => d.pic)
    .map((d) => d.q3.pictureWhilePaused)
    .join(' '),
);
for (const [far, list] of groupBy(pausedSeeks, (d) => Math.abs(d.trial.delta) > 10))
  line(
    `lag after playVideo, ${far ? 'far (40 s)' : 'near (0.5-2 s)'}`,
    stats(list.map((d) => d.trial.lagMs)),
  );
printTimelines(pausedSeeks);

heading('Q3b playVideo after a longer pause, no seek');
for (const [pauseMs, list] of groupBy(of('long-pause'), (d) => d.trial.pauseMs)) {
  console.log(` paused ${pauseMs} ms`);
  line('overshoot after pauseVideo(), ms', stats(list.map((d) => d.trial.overshootMs)));
  line(
    'first reading after playVideo minus frozen, ms',
    stats(
      list.map((d) => {
        const r = d.rows.find((x) => num(x[CT]));
        return r ? (r[CT] - d.trial.frozen) * 1000 : null;
      }),
    ),
  );
  common(list);
  printTimelines(list);
}

// ---- Q4 ------------------------------------------------------------------------------------------
heading('Q4 from paused: playVideo+seekTo against seekTo+playVideo');
for (const kind of ['play-then-seek', 'seek-then-play']) {
  for (const [size, list] of groupBy(of(kind), (d) => Math.abs(d.trial.delta))) {
    console.log(` ${kind}, ${size} s`);
    for (const d of list) {
      // Old position reported as playing: state 1 with a time near where it was paused.
      d.oldPlaying = d.rows.filter(
        (r) =>
          r[ST] === 1 &&
          num(r[CT]) &&
          Math.abs(r[CT] - d.trial.frozen) < Math.min(0.5, size / 2) &&
          r[T] < 1000,
      );
    }
    line(
      'rows reporting the old position as playing',
      list.map((d) => d.oldPlaying.length).join(' '),
    );
    line(
      'picture: big changes (cut or jump)',
      list
        .filter((d) => d.pic)
        .map((d) => JSON.stringify(d.pic.bigChanges))
        .join(' '),
    );
    common(list);
    printTimelines(list);
  }
}

// ---- Q5 ------------------------------------------------------------------------------------------
for (const kind of ['cue-while-playing', 'cue-from-stopped']) {
  heading(`Q5a ${kind}`);
  const list = of(kind);
  for (const d of list) {
    const t = d.trial;
    const cueRows = d.rows.filter((r) => r[T] < t.playAtMs);
    const cued = cueRows.find((r) => r[ST] === 5);
    const oldLast = [...cueRows].reverse().find((r) => r[VID] === t.from);
    d.q5 = {
      cuedAt: cued ? cued[T] : null,
      oldUntil: oldLast ? oldLast[T] : null,
      playRows: d.rows.filter((r) => r[T] >= t.playAtMs),
    };
    const pb = d.q5.playRows.find((r) => r[ST] === 1 && r[VID] === t.to);
    d.q5.toPlayingFromPlay = pb ? pb[T] - t.playAtMs : null;
    d.q5.zeroWhileBuffering = d.q5.playRows.filter((r) => r[CT] === 0).length > 0;
  }
  line('state after stopVideo()', [...new Set(list.map((d) => d.trial.stoppedState))].join(','));
  line('cued state at, ms', stats(list.map((d) => d.q5.cuedAt)));
  line('old video still reported until, ms', stats(list.map((d) => d.q5.oldUntil)));
  line(
    'while cued: state, time, duration, loaded',
    [
      ...new Set(
        list.map(
          (d) =>
            `${d.trial.whileCued.state}/${d.trial.whileCued.ct === d.trial.start ? 'start' : d.trial.whileCued.ct}/${d.trial.whileCued.dur}/${d.trial.whileCued.fraction}`,
        ),
      ),
    ].join(' | '),
  );
  line('playVideo -> playing, ms', stats(list.map((d) => d.q5.toPlayingFromPlay)));
  line(
    'getCurrentTime() 0 while it starts',
    list.map((d) => (d.q5.zeroWhileBuffering ? 'y' : 'n')).join(''),
  );
  line('lag after playVideo, ms', stats(list.map((d) => d.trial.lagMs)));
  line(
    'state sequences (cue+play)',
    [...groupBy(list, (d) => d.seq.map(([, s]) => s).join('>'))]
      .map(([k, v]) => `${k} x${v.length}`)
      .join(', '),
  );
  printTimelines(list);
}

heading('Q5b loadVideoById immediately followed by pauseVideo');
const loadPauses = of('load-then-pause');
line(
  'after 1.5 s: state/time/duration',
  loadPauses
    .map((d) => `${STATE[d.trial.end.state]}/${d.trial.end.ct}/${d.trial.end.dur}`)
    .join(' '),
);
line(
  'state sequences',
  [
    ...groupBy(loadPauses, (d) =>
      d.seq
        .filter(([t]) => t < d.trial.playAtMs)
        .map(([, s]) => s)
        .join('>'),
    ),
  ]
    .map(([k, v]) => `${k} x${v.length}`)
    .join(', '),
);
for (const d of loadPauses) {
  const playRows = d.rows.filter((r) => r[T] >= d.trial.playAtMs);
  const pb = playRows.find((r) => r[ST] === 1);
  d.toPlayingFromPlay = pb ? pb[T] - d.trial.playAtMs : null;
  if (d.pic) d.picBeforePlay = d.pic.runs.filter((r) => r[0] > 0 && r[0] < d.trial.playAtMs);
}
line('playVideo -> playing, ms', stats(loadPauses.map((d) => d.toPlayingFromPlay)));
line('lag after playVideo (vs startSeconds), ms', stats(loadPauses.map((d) => d.trial.lagMs)));
line(
  'picture runs before playVideo (filmed)',
  loadPauses
    .filter((d) => d.pic)
    .map((d) => JSON.stringify(d.picBeforePlay))
    .join(' '),
);
printTimelines(loadPauses);

// ---- Q6 ------------------------------------------------------------------------------------------
heading('Q6 several seeks within 100 ms (same final target)');
for (const kind of ['seek-x1', 'seek-x2', 'seek-x3']) {
  const list = of(kind);
  console.log(` ${kind}`);
  for (const d of list) {
    const targets = d.trial.calls.slice(0, -1).map((c) => c[1]);
    d.shownEarlier = targets.filter((tg) =>
      d.rows.some((r) => num(r[CT]) && Math.abs(r[CT] - tg) < 0.05),
    ).length;
    d.lastCallAt = d.trial.calls[d.trial.calls.length - 1][0];
  }
  line('earlier targets shown by getCurrentTime()', list.map((d) => d.shownEarlier).join(' '));
  line('last call at, ms', stats(list.map((d) => d.lastCallAt)));
  line(
    'picture: big changes (cut or jump)',
    list
      .filter((d) => d.pic)
      .map((d) => JSON.stringify(d.pic.bigChanges))
      .join(' '),
  );
  common(list);
  printTimelines(list);
}

// ---- Q7 ------------------------------------------------------------------------------------------
heading('Q7 the same video again: plain load, stop then load');
for (const kind of ['load-same', 'stop-load-same', 'stop-wait-load-same']) {
  const list = of(kind);
  console.log(` ${kind}`);
  for (const d of list) {
    const pb = d.rows.find(
      (r) =>
        r[T] > d.trial.loadAtMs && r[ST] === 1 && num(r[CT]) && Math.abs(r[CT] - d.trial.start) < 2,
    );
    d.toPlayingFromLoad = pb ? pb[T] - d.trial.loadAtMs : null;
  }
  line('loadVideoById -> playing, ms', stats(list.map((d) => d.toPlayingFromLoad)));
  line('lag (from the load call), ms', stats(list.map((d) => d.trial.lagMs)));
  line(
    'state sequences',
    [...groupBy(list, (d) => d.seq.map(([, s]) => s).join('>'))]
      .map(([k, v]) => `${k} x${v.length}`)
      .join(', '),
  );
  printTimelines(list);
}
heading('Q7 (for comparison) loads of the other video, ms to playing');
line(
  'load-other -> playing',
  stats(loadsOther.map((d) => d.rows.find((r) => r[ST] === 1 && r[VID] === d.trial.to)?.[T])),
);

// ---- Q8 ------------------------------------------------------------------------------------------
heading('Q8 the end of the video');
for (const d of of('play-to-end')) {
  const endRow = d.rows.find((r) => r[ST] === 0);
  const lastMotion = d.pic ? d.pic.runs.filter((r) => r[2] >= 3).pop() : null;
  line(
    `play-to-end #${d.trial.id}`,
    `ended at ${endRow ? round(endRow[T], 0) : '-'} ms, getCurrentTime ${endRow?.[CT]}, getDuration ${endRow?.[DUR]} (at start ${d.trial.durationAtStart}); last picture motion run ${lastMotion ? JSON.stringify(lastMotion) : '-'}; film ${d.pic ? `${round(d.pic.from, 0)}..${round(d.pic.to, 0)}` : '-'}`,
  );
  if (d.pic && endRow)
    line(
      '  picture runs relative to ended',
      JSON.stringify(
        d.pic.runs.map(([a, b, n]) => [round(a - endRow[T], 0), round(b - endRow[T], 0), n]),
      ),
    );
}
line('snaps', (result.snaps ?? []).map((s) => s.label).join(', '));
for (const kind of ['seek-near-end', 'load-near-end']) {
  for (const [offset, list] of groupBy(of(kind), (d) => d.trial.offset)) {
    line(
      `${kind} ${offset >= 0 ? '+' : ''}${offset} s`,
      list
        .map((d) => `[${seqText(d.seq)}] final ${STATE[d.trial.finalState]} at ${d.trial.finalCt}`)
        .join(' | '),
    );
    for (const d of list) {
      const endRows = d.rows.filter((r) => r[ST] === 0);
      if (endRows.length)
        line(
          '    ended rows: time/getCurrentTime/getDuration',
          endRows.map((r) => `${round(r[T], 0)}/${r[CT]}/${r[DUR]}`).join(' '),
        );
    }
    printTimelines(list);
  }
}
heading('Q8 (recovery) seekTo(60) from ended');
const fromEnded = of('seek-from-ended');
common(fromEnded);
printTimelines(fromEnded);

'use strict';
// M0 spike page: hosts one official YouTube IFrame API player and reports what happens.
// Results leave the page as console lines starting with "SPIKE " (the Electron main process
// collects them), so the page needs no preload script and runs unchanged in every variant.
//
// Only documented IFrame API methods and parameters are used. Note that `mute` is not a documented
// player parameter, so the player is muted with player.mute() before it is ever told to play.
(() => {
  const params = new URLSearchParams(location.search);
  const videoId = params.get('video') || 'M7lc1UVf-VE';
  const altVideoId = params.get('alt') || 'dQw4w9WgXcQ';
  const test = params.get('test') || 'basic';
  const lock = test === 'lock';
  const reps = Math.max(1, Number(params.get('reps')) || 10);
  const only = (params.get('only') || '').split(',').filter(Boolean);
  const STATE = {
    '-1': 'unstarted',
    0: 'ended',
    1: 'playing',
    2: 'paused',
    3: 'buffering',
    5: 'cued',
  };

  const started = performance.now();
  const r1 = (x) => Math.round(x * 10) / 10;
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const emit = (type, data) =>
    console.log('SPIKE ' + JSON.stringify({ type, t: r1(performance.now() - started), ...data }));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const statusEl = document.getElementById('status');
  const show = (text) => {
    statusEl.textContent = text;
  };
  const median = (xs) => {
    const s = [...xs].sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)] : null;
  };

  let player = null;
  let finished = false;
  let firstPlayingAt = null;
  let readyAt = null;
  const errors = [];

  // Can this page reach the page that frames it? In the nested variant the answer must be no.
  let parentReach = 'top-level page';
  if (window.parent !== window) {
    try {
      parentReach =
        window.parent.secretOnlyTheAppPageHas === undefined
          ? 'readable but empty'
          : 'READABLE (not isolated)';
    } catch (error) {
      parentReach = 'blocked: ' + error.name;
    }
  }

  emit('page', {
    href: location.href.replace(/^file:\/\/.*\/spikes\//, 'file://…/spikes/'),
    origin: location.origin,
    visibility: document.visibilityState,
    parentReach,
  });

  function finish(reason) {
    if (finished) return;
    finished = true;
    let info;
    try {
      const frame = player.getIframe();
      const rect = frame.getBoundingClientRect();
      info = {
        muted: player.isMuted(),
        volume: player.getVolume(),
        duration: player.getDuration(),
        videoUrl: player.getVideoUrl(),
        state: STATE[player.getPlayerState()],
        playbackRate: player.getPlaybackRate(),
        availablePlaybackRates: player.getAvailablePlaybackRates(),
        quality: player.getPlaybackQuality(),
        iframeSrc: frame.src,
        iframeAllow: frame.getAttribute('allow'),
        iframeRect: { width: rect.width, height: rect.height },
      };
    } catch (error) {
      info = { infoError: String(error) };
    }
    emit('done', {
      reason,
      readyAt,
      firstPlayingAt,
      errors,
      visibility: document.visibilityState,
      info,
    });
  }

  // ---- change-event sampler -------------------------------------------------------------------
  // getCurrentTime() returns the last value the player frame reported, so it moves in steps.
  // Polling it every few ms and keeping only the moments it changes gives (wall time, video time)
  // pairs that are accurate to the polling interval.
  // The lock test also follows getDuration() and which video getVideoUrl() names, to see when
  // each getter lets go of the previous video.
  const changes = [];
  let lastCt = null;
  let lastSt = null;
  let lastDur = null;
  let lastVid = null;
  let lastUrl = null;
  let lastPoll = null;
  const videoIdIn = (url) => {
    try {
      return new URL(url).searchParams.get('v');
    } catch {
      return url === undefined ? null : String(url);
    }
  };
  function poll() {
    const tw = performance.now();
    let ct;
    let st;
    let dur = null;
    let vid = null;
    try {
      ct = player.getCurrentTime();
      st = player.getPlayerState();
      if (lock) {
        dur = player.getDuration();
        const url = player.getVideoUrl();
        if (url !== lastUrl) {
          lastUrl = url;
          vid = videoIdIn(url);
        } else {
          vid = lastVid;
        }
      }
    } catch {
      return;
    }
    if (
      !Object.is(ct, lastCt) ||
      !Object.is(st, lastSt) ||
      !Object.is(dur, lastDur) ||
      vid !== lastVid
    ) {
      changes.push({ tw, ct, st, dur, vid, gap: lastPoll === null ? 0 : tw - lastPoll });
      lastCt = ct;
      lastSt = st;
      lastDur = dur;
      lastVid = vid;
    }
    lastPoll = tw;
  }
  /** Best estimate of the video's time at wall time `tw`. */
  function estimate(tw) {
    const c = changes[changes.length - 1];
    if (!c) return null;
    return c.st === 1 ? c.ct + (tw - c.tw) / 1000 : c.ct;
  }
  const pack = (from, tRef) =>
    changes.slice(from).map((c) => [r1(c.tw - tRef), r3(c.ct), c.st, r1(c.gap)]);

  async function waitFor(predicate, timeoutMs) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      if (predicate()) return true;
      await sleep(20);
    }
    return false;
  }

  /** Resolves true once the video has been playing at about 1x for the last `windowMs`. */
  function steady(timeoutMs = 20000, windowMs = 1200) {
    return waitFor(() => {
      const nowTw = performance.now();
      const recent = changes.filter((c) => c.tw > nowTw - windowMs);
      if (recent.length < 3 || !recent.every((c) => c.st === 1)) return false;
      const a = recent[0];
      const b = recent[recent.length - 1];
      if (b.tw - a.tw < windowMs * 0.4) return false;
      const rate = (b.ct - a.ct) / ((b.tw - a.tw) / 1000);
      return rate > 0.9 && rate < 1.1;
    }, timeoutMs);
  }

  // ---- tests ----------------------------------------------------------------------------------

  async function basicTest() {
    const times = [];
    for (let i = 0; i < 24; i++) {
      times.push(r3(player.getCurrentTime()));
      show(`variant test: playing, t=${times[times.length - 1]} s, muted=${player.isMuted()}`);
      if (i === 8) emit('audible-check', { playerMuted: player.isMuted() });
      await sleep(250);
    }
    emit('progress', {
      times,
      advancedSeconds: r3(times[times.length - 1] - times[0]),
      overSeconds: 5.75,
    });
    finish('ok');
  }

  async function seekOnce(delta, leadSeconds, label) {
    const wasSteady = await steady();
    const duration = player.getDuration();
    const from = estimate(performance.now());
    let target = from + delta;
    if (target < 5 || target > duration - 20) target = from - delta; // stay inside the video
    const i0 = changes.length;
    const tCall = performance.now();
    player.seekTo(target + leadSeconds, true);
    await sleep(5000);
    const tEnd = performance.now();
    const want = target + (tEnd - tCall) / 1000; // where an instant, exact seek would be by now
    const lagMs = (want - estimate(tEnd)) * 1000; // positive: the video ended up behind
    show(
      `${label}: seek ${delta > 0 ? '+' : ''}${delta} s, lead ${r1(leadSeconds * 1000)} ms -> lag ${r1(lagMs)} ms`,
    );
    emit('seek', {
      label,
      delta: target - from,
      from: r3(from),
      target: r3(target),
      leadMs: r1(leadSeconds * 1000),
      lagMs: r1(lagMs),
      wasSteady,
      stateAtEnd: STATE[lastSt],
      changes: pack(i0, tCall),
    });
    return lastSt === 1 ? lagMs : null;
  }

  async function loadOnce(id, startSeconds, label) {
    const i0 = changes.length;
    const tCall = performance.now();
    player.loadVideoById({ videoId: id, startSeconds });
    // The old video can still report "playing" for a moment: wait for the player to leave that
    // state, then for the new video to be playing and advancing.
    const playing = await waitFor(() => {
      const after = changes.slice(i0);
      const left = after.findIndex((c) => c.st !== 1);
      if (left < 0) return false;
      return after.slice(left).filter((c) => c.st === 1).length >= 3;
    }, 25000);
    await sleep(2500);
    const after = changes.slice(i0);
    const left = after.findIndex((c) => c.st !== 1);
    const firstPlaying = left < 0 ? undefined : after.slice(left).find((c) => c.st === 1);
    const tEnd = performance.now();
    emit('load', {
      label,
      videoId: id,
      startSeconds,
      playing,
      msToPlaying: firstPlaying ? r1(firstPlaying.tw - tCall) : null,
      landedAt: firstPlaying ? r3(firstPlaying.ct) : null,
      // Positive: by the end the video is this far behind "started exactly at startSeconds when asked".
      lagMs: firstPlaying
        ? r1((startSeconds + (tEnd - tCall) / 1000 - estimate(tEnd)) * 1000)
        : null,
      muted: player.isMuted(),
      duration: player.getDuration(),
      changes: pack(i0, tCall),
    });
  }

  async function cueThenPlay(id, startSeconds) {
    let i0 = changes.length;
    const tCue = performance.now();
    player.cueVideoById({ videoId: id, startSeconds });
    const cued = await waitFor(() => changes.slice(i0).some((c) => c.st === 5), 15000);
    const cuedChange = changes.slice(i0).find((c) => c.st === 5);
    await sleep(3000); // the "next song is known a few seconds ahead" case
    i0 = changes.length;
    const tPlay = performance.now();
    player.playVideo();
    const playing = await waitFor(
      () => changes.slice(i0).filter((c) => c.st === 1).length >= 3,
      25000,
    );
    const firstPlaying = changes.slice(i0).find((c) => c.st === 1);
    await sleep(2500);
    const tEnd = performance.now();
    emit('cue', {
      videoId: id,
      startSeconds,
      cued,
      msToCued: cuedChange ? r1(cuedChange.tw - tCue) : null,
      playing,
      msFromPlayToPlaying: firstPlaying ? r1(firstPlaying.tw - tPlay) : null,
      landedAt: firstPlaying ? r3(firstPlaying.ct) : null,
      lagMs: firstPlaying
        ? r1((startSeconds + (tEnd - tPlay) / 1000 - estimate(tEnd)) * 1000)
        : null,
      muted: player.isMuted(),
      changes: pack(i0, tPlay),
    });
  }

  async function pauseThenPlay() {
    await steady();
    let i0 = changes.length;
    const tPause = performance.now();
    const atPause = estimate(tPause);
    player.pauseVideo();
    await waitFor(() => changes.slice(i0).some((c) => c.st === 2), 5000);
    const pausedChange = changes.slice(i0).find((c) => c.st === 2);
    await sleep(2000);
    const frozenAt = player.getCurrentTime();
    i0 = changes.length;
    const tPlay = performance.now();
    player.playVideo();
    await waitFor(() => changes.slice(i0).filter((c) => c.st === 1).length >= 3, 10000);
    const firstPlaying = changes.slice(i0).find((c) => c.st === 1);
    await sleep(2500);
    const tEnd = performance.now();
    emit('pause-play', {
      msToPaused: pausedChange ? r1(pausedChange.tw - tPause) : null,
      overshootMs: r1((frozenAt - atPause) * 1000), // how far the video ran on after pause was requested
      msToPlaying: firstPlaying ? r1(firstPlaying.tw - tPlay) : null,
      resumeLagMs: r1((frozenAt + (tEnd - tPlay) / 1000 - estimate(tEnd)) * 1000),
      changes: pack(i0, tPlay),
    });
  }

  async function syncTest() {
    setInterval(poll, 4);
    show('sync test: measuring how getCurrentTime() advances…');
    await steady();
    const mainDuration = player.getDuration();

    // 1. How often does the reported time change, and how well does it track the wall clock?
    let i0 = changes.length;
    let tRef = performance.now();
    await sleep(12000);
    emit('cadence', { changes: pack(i0, tRef) });
    emit('audible-check', { playerMuted: player.isMuted() });

    // 2. Plain seeks of different sizes, relative to where the video is.
    const lags = [];
    for (const delta of [30, 60, -40, 10, 2, -2, 0.5, -0.5, 0.25, -0.25]) {
      const lag = await seekOnce(delta, 0, 'plain');
      if (lag !== null) lags.push(lag);
    }
    const typicalLagMs = median(lags) ?? 0;
    emit('typical-lag', { typicalLagMs: r1(typicalLagMs), lags: lags.map(r1) });

    // 3. The same seeks again, this time aiming ahead by the typical lag. What is left is the
    //    error a sync engine would see right after one corrective seek.
    for (const delta of [45, -30, 15, 3, -3, 0.5, -0.5, 0.3, -0.3, 20]) {
      await seekOnce(delta, typicalLagMs / 1000, 'predictive');
    }

    // 4. Switching videos, as on a track change.
    show('sync test: loading other videos…');
    await loadOnce(altVideoId, 42, 'cold');
    await loadOnce(videoId, 100, 'back to first');
    await loadOnce(altVideoId, 90, 'again');
    await cueThenPlay(videoId, Math.max(10, Math.min(200, Math.floor(mainDuration - 75))));
    await pauseThenPlay();

    // 5. A long quiet stretch: does the video clock drift against the wall clock?
    await steady();
    i0 = changes.length;
    tRef = performance.now();
    show('sync test: 45 s drift check…');
    await sleep(45000);
    emit('drift', { changes: pack(i0, tRef) });
    emit('audible-check', { playerMuted: player.isMuted() });
    finish('ok');
  }

  // ---- lock test (M3): what the sync engine relies on -----------------------------------------
  // Each trial gives one command, or a short burst of them, to a player in a known state, and
  // keeps the sampler's log and the state events around it. A trial can also ask the main process
  // to film the player (a "probe": back-to-back screen captures of the player's rectangle,
  // compared with each other), because this page cannot see YouTube's frame and the question is
  // often whether the picture moves when the reported time does. analyse-lock.mjs makes the
  // numbers. Setup between trials (getting a video playing at a suitable place) is not measured.

  const stateLog = [];
  const PROBE_LEAD_MS = 200;
  const LONG_PAUSE_MS = 2500;
  let trialCount = 0;

  /** Numbers as they are (3 decimals); anything else (undefined, NaN, null) as a string. */
  const enc = (x) =>
    typeof x === 'number' && !Number.isNaN(x) ? r3(x) : x === null ? 'null' : String(x);

  /** Positive: at `tw` the video is behind a clock that read `target` at `tRef`. */
  const lagMs = (target, tRef, tw = performance.now()) =>
    r1((target + (tw - tRef) / 1000 - estimate(tw)) * 1000);

  function clockSample(label) {
    const diffs = [];
    for (let i = 0; i < 51; i++)
      diffs.push(performance.timeOrigin + performance.now() - Date.now());
    diffs.sort((a, b) => a - b);
    emit('clock', {
      label,
      timeOrigin: performance.timeOrigin,
      pageDiffMs: { min: r3(diffs[0]), p50: r3(diffs[25]), max: r3(diffs[50]) },
    });
  }

  /** A new trial. With `probeMs`, the main process films the player from now for that long. */
  async function prepare(probeMs = 0) {
    const trial = { id: ++trialCount, probed: probeMs > 0 };
    if (probeMs > 0) {
      emit('probe', { id: trial.id, ms: probeMs + PROBE_LEAD_MS });
      await sleep(PROBE_LEAD_MS); // a stretch of film from before the command, for comparison
    }
    return trial;
  }

  /** The moment of the (first) command: call it right before giving it. */
  function mark(trial) {
    trial.i0 = changes.length;
    trial.s0 = stateLog.length;
    trial.wallCall = Date.now();
    trial.tCall = performance.now();
    return trial.tCall;
  }

  function record(kind, trial, data) {
    const t0 = trial.tCall;
    emit('trial', {
      kind,
      id: trial.id,
      probed: trial.probed,
      wallCall: trial.wallCall,
      ...data,
      states: stateLog.slice(trial.s0).map((s) => [r1(s.tw - t0), s.data, enc(s.ct), enc(s.dur)]),
      // From the last sample before the command, so the starting state is known:
      // [ms since the command, getCurrentTime, getPlayerState, getDuration, video id]
      changes: changes
        .slice(Math.max(0, trial.i0 - 1))
        .map((c) => [r1(c.tw - t0), enc(c.ct), enc(c.st), enc(c.dur), c.vid]),
    });
  }

  /**
   * Resolves with the time at which the player had been playing (video `vid`, if given) without a
   * break for `holdMs`, and at least `minMs` after `tRef`; null on timeout. "Playing" right after a
   * command can be the old state, hence the minimum.
   */
  async function settle(
    i0,
    tRef,
    { vid = null, holdMs = 700, minMs = 1000, timeoutMs = 12000 } = {},
  ) {
    const ok = (c) => c.st === 1 && (vid === null || c.vid === vid);
    let at = null;
    await waitFor(() => {
      const now = performance.now();
      if (now - tRef < minMs) return false;
      let k = changes.length - 1;
      if (k < 0 || !ok(changes[k])) return false;
      while (k > i0 && ok(changes[k - 1])) k--;
      const since = k > i0 ? changes[k].tw : tRef;
      if (now - since < holdMs) return false;
      at = now;
      return true;
    }, timeoutMs);
    return at;
  }

  /**
   * Setup, not measured: video `id` playing steadily somewhere in [lo, hi] (clamped to the video).
   */
  async function ensure(id, lo = 10, hi = Infinity) {
    if (lastVid !== id || lastSt !== 1) {
      player.loadVideoById({ videoId: id, startSeconds: Number.isFinite(hi) ? (lo + hi) / 2 : lo });
      await waitFor(() => lastVid === id && lastSt === 1, 10000);
      await sleep(300);
    }
    const top = Math.min(hi, player.getDuration() - 15);
    const p = estimate(performance.now());
    if (p < lo || p > top) {
      player.seekTo((lo + top) / 2, true);
      await sleep(300);
    }
    return steady(10000, 700);
  }

  /** The other test video. */
  const other = (id) => (id === videoId ? altVideoId : videoId);
  /** Somewhere new to start video `id`, different on every repetition. */
  const startFor = (id, rep) => (id === videoId ? 30 + ((rep * 13) % 120) : 100 + rep * 17);

  async function pauseNow() {
    player.pauseVideo();
    await waitFor(() => lastSt === 2, 3000);
  }

  // Q2: seekTo(t, true) while playing, near (inside the buffer) and far.
  async function seeks() {
    const perSign = Math.max(1, Math.ceil(reps / 2)); // so 10 of each size at 10 reps
    for (let rep = 0; rep < perSign; rep++) {
      for (const size of [60, 0.1, 1, 5]) {
        for (const sign of [1, -1]) {
          await ensure(videoId, 70, 135);
          const trial = await prepare(rep % 2 === 0 ? 1600 : 0);
          const D = player.getDuration();
          const fraction = player.getVideoLoadedFraction();
          const from = estimate(performance.now());
          let target = from + sign * size;
          if (target < 10 || target > D - 15) target = from - sign * size;
          const tCall = mark(trial);
          player.seekTo(target, true);
          const settled = await settle(trial.i0, tCall);
          record('seek', trial, {
            size,
            delta: r3(target - from),
            from: r3(from),
            target: r3(target),
            bufferedAhead: r3(fraction * D - from), // from getVideoLoadedFraction()
            settled: settled !== null,
            lagMs: lagMs(target, tCall),
          });
          show(`seek ${r3(target - from)} s: lag ${lagMs(target, tCall)} ms`);
        }
      }
    }
  }

  // Q6: two or three seeks within 100 ms, against one, all aiming at the same final point.
  async function multiSeeks() {
    // [ms after the first call, seconds from where the video was at the first call]
    const plans = {
      'seek-x1': [[0, 5]],
      'seek-x2': [
        [0, 30],
        [50, 5],
      ],
      'seek-x3': [
        [0, 30],
        [40, -10],
        [80, 5],
      ],
    };
    for (let rep = 0; rep < reps; rep++) {
      for (const [kind, plan] of Object.entries(plans)) {
        await ensure(videoId, 45, 150);
        const trial = await prepare(rep % 2 === 0 ? 1600 : 0);
        const D = player.getDuration();
        const from = estimate(performance.now());
        const sign = from + 30 <= D - 15 ? 1 : -1;
        const calls = [];
        const t0 = mark(trial);
        for (const [at, rel] of plan) {
          const wait = t0 + at - performance.now();
          if (wait > 0) await sleep(wait);
          const tw = performance.now();
          // Aim where a song clock would be by now, as a sync engine would.
          const target = from + sign * rel + (tw - t0) / 1000;
          player.seekTo(target, true);
          calls.push([r1(tw - t0), r3(target)]);
        }
        const settled = await settle(trial.i0, t0);
        const final = from + sign * plan[plan.length - 1][1];
        record(kind, trial, {
          from: r3(from),
          sign,
          calls,
          finalTarget: r3(final),
          settled: settled !== null,
          lagMs: lagMs(final, t0),
        });
        show(`${kind}: lag ${lagMs(final, t0)} ms`);
      }
    }
  }

  // Q3a: seekTo while paused, then playVideo once it has settled.
  async function pausedSeeks() {
    const deltas = [2, -2, 40, -40, 0.5];
    for (let rep = 0; rep < reps; rep++) {
      const delta = deltas[rep % deltas.length];
      await ensure(videoId, 50, 150);
      await pauseNow();
      await sleep(300);
      const trial = await prepare(rep % 2 === 0 ? 2600 : 0);
      const frozen = player.getCurrentTime();
      const D = player.getDuration();
      let target = frozen + delta;
      if (target < 10 || target > D - 15) target = frozen - delta;
      const tCall = mark(trial);
      player.seekTo(target, true);
      await sleep(1200);
      const after = { ct: player.getCurrentTime(), state: player.getPlayerState() };
      const i1 = changes.length;
      const tPlay = performance.now();
      player.playVideo();
      const settled = await settle(i1, tPlay);
      record('paused-seek', trial, {
        delta: r3(target - frozen),
        frozen: r3(frozen),
        target: r3(target),
        afterCt: enc(after.ct),
        afterState: after.state,
        playAtMs: r1(tPlay - tCall),
        settled: settled !== null,
        lagMs: lagMs(target, tPlay),
        lagVsShownMs: lagMs(after.ct, tPlay),
      });
      show(`paused seek ${r3(target - frozen)} s, then play: lag ${lagMs(target, tPlay)} ms`);
    }
  }

  // Q3b: playVideo after a longer pause, no seek.
  async function longPauses() {
    const runs = [...Array(reps).fill(LONG_PAUSE_MS), ...(reps >= 5 ? [15000] : [])];
    for (const [rep, pauseMs] of runs.entries()) {
      await ensure(videoId, 20, 180);
      const tPause = performance.now();
      const expected = estimate(tPause);
      await pauseNow();
      await sleep(pauseMs);
      const trial = await prepare(rep % 2 === 0 ? 1400 : 0);
      const frozen = player.getCurrentTime();
      const tPlay = mark(trial);
      player.playVideo();
      const settled = await settle(trial.i0, tPlay);
      record('long-pause', trial, {
        pauseMs,
        frozen: r3(frozen),
        overshootMs: r1((frozen - expected) * 1000), // how far it ran on after pauseVideo()
        settled: settled !== null,
        lagMs: lagMs(frozen, tPlay),
      });
      show(`play after ${pauseMs} ms paused: lag ${lagMs(frozen, tPlay)} ms`);
    }
  }

  // Q4: from paused, playVideo+seekTo against seekTo+playVideo, back to back.
  async function resumes() {
    for (let rep = 0; rep < reps; rep++) {
      for (const kind of ['play-then-seek', 'seek-then-play']) {
        const size = rep % 2 === 0 ? 2 : 40;
        await ensure(videoId, 50, 150);
        await pauseNow();
        await sleep(300);
        const trial = await prepare(Math.floor(rep / 2) % 2 === 0 ? 1600 : 0);
        const frozen = player.getCurrentTime();
        const D = player.getDuration();
        const target = frozen + (frozen + size <= D - 15 ? size : -size);
        const tCall = mark(trial);
        if (kind === 'play-then-seek') {
          player.playVideo();
          player.seekTo(target, true);
        } else {
          player.seekTo(target, true);
          player.playVideo();
        }
        const settled = await settle(trial.i0, tCall);
        record(kind, trial, {
          delta: r3(target - frozen),
          frozen: r3(frozen),
          target: r3(target),
          settled: settled !== null,
          lagMs: lagMs(target, tCall),
        });
        show(`${kind} ${r3(target - frozen)} s: lag ${lagMs(target, tCall)} ms`);
      }
    }
  }

  // Q1: loadVideoById of the other video while one plays.
  async function loads() {
    for (let rep = 0; rep < reps; rep++) {
      const from = lastVid === altVideoId ? altVideoId : videoId;
      const to = other(from);
      await ensure(from, 20, 150);
      const start = startFor(to, rep);
      const oldDuration = player.getDuration();
      const trial = await prepare(rep % 4 < 2 ? 1800 : 0);
      const tCall = mark(trial);
      player.loadVideoById({ videoId: to, startSeconds: start });
      const settled = await settle(trial.i0, tCall, { vid: to });
      record('load-other', trial, {
        from,
        to,
        start,
        oldDuration: enc(oldDuration),
        settled: settled !== null,
        lagMs: lagMs(start, tCall),
      });
      show(`load other video: lag ${lagMs(start, tCall)} ms`);
    }
  }

  // Q7: loadVideoById of the same video, plain or after stopVideo().
  async function reloads() {
    const kinds = ['load-same', 'stop-load-same', 'stop-wait-load-same'];
    for (let rep = 0; rep < reps; rep++) {
      for (const [k, kind] of kinds.entries()) {
        if (kind === 'stop-wait-load-same' && rep % 2 === 1) continue; // half as many: a side case
        await ensure(videoId, 10, 190);
        const start = 20 + (((rep * 3 + k) * 37) % 160);
        const trial = await prepare(0);
        const t0 = mark(trial);
        if (kind !== 'load-same') player.stopVideo();
        if (kind === 'stop-wait-load-same') await sleep(500);
        const tLoad = performance.now();
        player.loadVideoById({ videoId, startSeconds: start });
        const settled = await settle(trial.i0, tLoad, { vid: videoId });
        record(kind, trial, {
          start,
          loadAtMs: r1(tLoad - t0),
          settled: settled !== null,
          lagMs: lagMs(start, tLoad),
        });
        show(`${kind}: lag ${lagMs(start, tLoad)} ms`);
      }
    }
  }

  // Q5a: cueVideoById while another video plays, and from stopped; then playVideo.
  async function cues() {
    for (let rep = 0; rep < reps; rep++) {
      for (const kind of ['cue-while-playing', 'cue-from-stopped']) {
        const from = lastVid === altVideoId ? altVideoId : videoId;
        const to = other(from);
        await ensure(from, 20, 150);
        let stoppedState = null;
        if (kind === 'cue-from-stopped') {
          player.stopVideo();
          await sleep(600);
          stoppedState = player.getPlayerState();
        }
        const start = startFor(to, rep);
        const trial = await prepare(rep % 2 === 0 ? 1800 : 0);
        const tCue = mark(trial);
        player.cueVideoById({ videoId: to, startSeconds: start });
        const cued = await waitFor(() => lastSt === 5, 4000);
        await sleep(600); // the "next song is known a moment ahead" case
        if (rep === 0) emit('snap', { label: kind });
        const whileCued = {
          ct: enc(player.getCurrentTime()),
          dur: enc(player.getDuration()),
          state: player.getPlayerState(),
          vid: lastVid,
          fraction: player.getVideoLoadedFraction(),
        };
        const i1 = changes.length;
        const tPlay = performance.now();
        player.playVideo();
        const settled = await settle(i1, tPlay, { vid: to });
        record(kind, trial, {
          from,
          to,
          start,
          stoppedState,
          cued,
          whileCued,
          playAtMs: r1(tPlay - tCue),
          settled: settled !== null,
          lagMs: lagMs(start, tPlay),
        });
        show(`${kind}, then play: lag ${lagMs(start, tPlay)} ms`);
      }
    }
  }

  // Q5b: loadVideoById immediately followed by pauseVideo.
  async function loadPauses() {
    for (let rep = 0; rep < reps; rep++) {
      const from = lastVid === altVideoId ? altVideoId : videoId;
      const to = other(from);
      await ensure(from, 20, 150);
      const start = startFor(to, rep);
      const trial = await prepare(rep % 2 === 0 ? 2200 : 0);
      const tCall = mark(trial);
      player.loadVideoById({ videoId: to, startSeconds: start });
      player.pauseVideo();
      await sleep(1500);
      if (rep === 0) emit('snap', { label: 'load-then-pause' });
      const end = {
        ct: enc(player.getCurrentTime()),
        dur: enc(player.getDuration()),
        state: player.getPlayerState(),
        vid: lastVid,
      };
      const i1 = changes.length;
      const tPlay = performance.now();
      player.playVideo();
      const settled = await settle(i1, tPlay, { vid: to });
      record('load-then-pause', trial, {
        from,
        to,
        start,
        end,
        playAtMs: r1(tPlay - tCall),
        settled: settled !== null,
        lagMs: lagMs(start, tPlay),
        lagVsShownMs: end.state === 2 ? lagMs(end.ct, tPlay) : null,
      });
      show(`load then pause: ended ${STATE[end.state]} at ${end.ct}`);
    }
  }

  /** After a trial that may have ended the video: seekTo from there, measured. */
  async function fromEnded(cause) {
    if (lastSt !== 0) return;
    const trial = await prepare(0);
    const tCall = mark(trial);
    player.seekTo(60, true);
    const settled = await settle(trial.i0, tCall);
    record('seek-from-ended', trial, {
      cause,
      target: 60,
      settled: settled !== null,
      lagMs: lagMs(60, tCall),
    });
  }

  // Q8: the end of the video.
  async function ends() {
    const endReps = Math.min(reps, 2); // two of each, to keep the time on screen down
    await ensure(videoId, 20, 180);
    const duration = player.getDuration();
    // Played to the end; the first time from further back, with screenshots of the window.
    for (let rep = 0; rep < endReps; rep++) {
      await ensure(videoId, 20, 180);
      const D = player.getDuration();
      player.seekTo(D - (rep === 0 ? 21 : 5), true);
      await sleep(300);
      await steady(8000, 700);
      const snaps = rep === 0 ? [20, 15, 10, 3, 0.5] : [];
      const trial = await prepare(0);
      mark(trial);
      const ended = await waitFor(() => {
        const left = D - estimate(performance.now());
        if (snaps.length && left <= snaps[0])
          emit('snap', { label: `end-minus-${snaps.shift()}s` });
        if (!trial.probed && left <= 3.2) {
          trial.probed = true;
          emit('probe', { id: trial.id, ms: 5500 });
        }
        return lastSt === 0;
      }, 25000);
      if (rep === 0) emit('snap', { label: 'ended' });
      await sleep(1500);
      if (rep === 0) emit('snap', { label: 'ended-plus-1.5s' });
      await sleep(1000);
      record('play-to-end', trial, {
        durationAtStart: r3(D),
        ended,
        lastDuration: enc(player.getDuration()),
      });
      show(`played to the end: ${ended ? 'ended' : 'did not end'}`);
      await fromEnded('play-to-end');
    }
    // seekTo near, at and past the end while playing.
    for (let rep = 0; rep < endReps; rep++) {
      for (const offset of [-0.8, 0, 5]) {
        await ensure(videoId, 60, 150);
        const D = player.getDuration();
        const trial = await prepare(rep === 0 ? 3000 : 0);
        mark(trial);
        player.seekTo(D + offset, true);
        const ended = await waitFor(() => lastSt === 0, 4000);
        await sleep(1000);
        record('seek-near-end', trial, {
          offset,
          duration: r3(D),
          target: r3(D + offset),
          ended,
          finalState: lastSt,
          finalCt: enc(player.getCurrentTime()),
        });
        show(`seek to end ${offset >= 0 ? '+' : ''}${offset} s: ${STATE[lastSt]}`);
        await fromEnded('seek-near-end');
      }
    }
    // loadVideoById near, at and past the end, coming from the other video.
    for (let rep = 0; rep < endReps; rep++) {
      for (const offset of [-0.8, 0, 5]) {
        await ensure(altVideoId, 60, 150);
        const D = duration; // what getDuration() said while this video played
        const trial = await prepare(rep === 0 ? 3000 : 0);
        mark(trial);
        player.loadVideoById({ videoId, startSeconds: D + offset });
        const ended = await waitFor(() => lastSt === 0, 5000);
        await sleep(1000);
        record('load-near-end', trial, {
          offset,
          duration: r3(D),
          start: r3(D + offset),
          ended,
          finalState: lastSt,
          finalCt: enc(player.getCurrentTime()),
          finalDuration: enc(player.getDuration()),
        });
        show(`load at end ${offset >= 0 ? '+' : ''}${offset} s: ${STATE[lastSt]}`);
        await fromEnded('load-near-end');
      }
    }
  }

  const SECTIONS = {
    seeks,
    'multi-seeks': multiSeeks,
    'paused-seeks': pausedSeeks,
    'long-pauses': longPauses,
    resumes,
    loads,
    reloads,
    cues,
    'load-pauses': loadPauses,
    ends,
  };

  async function lockTest() {
    setInterval(poll, 4);
    clockSample('start');
    const rect = document.getElementById('stage').getBoundingClientRect();
    emit('layout', { x: rect.x, y: rect.y, width: rect.width, height: rect.height });
    // getCurrentTime() is answered by YouTube's script in this page; how it gets the number
    // matters for reading the results (does it extrapolate, and from which clock?).
    emit('api-source', { getCurrentTime: String(player.getCurrentTime).slice(0, 600) });
    await steady();
    for (const [name, section] of Object.entries(SECTIONS)) {
      if (only.length && !only.includes(name)) continue;
      show(`lock test: ${name}…`);
      emit('section', { name });
      await section();
      clockSample(name);
    }
    emit('audible-check', { playerMuted: player.isMuted() });
    finish('ok');
  }

  // ---- player ---------------------------------------------------------------------------------

  window.onYouTubeIframeAPIReady = () => {
    emit('api-ready');
    const playerVars = {
      playsinline: 1,
      controls: 0,
      disablekb: 1,
      fs: 0,
      iv_load_policy: 3,
      rel: 0,
    };
    // The docs say to always pass your own origin. A file:// page has none worth passing.
    if (location.protocol !== 'file:') playerVars.origin = location.origin;
    player = new YT.Player('player', {
      width: 640,
      height: 360,
      videoId,
      playerVars,
      events: {
        onReady: () => {
          readyAt = r1(performance.now() - started);
          player.mute();
          emit('ready', { state: STATE[player.getPlayerState()] });
          player.playVideo();
        },
        onStateChange: (event) => {
          if (lock) {
            // Hundreds of these: kept per trial instead of being reported one by one.
            stateLog.push({
              tw: performance.now(),
              data: event.data,
              ct: player.getCurrentTime(),
              dur: player.getDuration(),
            });
          } else {
            emit('state', {
              state: STATE[event.data] ?? event.data,
              ct: r3(player.getCurrentTime()),
              muted: player.isMuted(),
            });
          }
          if (event.data === 1 && firstPlayingAt === null) {
            firstPlayingAt = r1(performance.now() - started);
            const run = { sync: syncTest, lock: lockTest }[test] ?? basicTest;
            run().catch((error) => {
              emit('test-error', { message: String(error && error.stack ? error.stack : error) });
              finish('test-error');
            });
          }
        },
        onError: (event) => {
          errors.push(event.data);
          emit('error', { code: event.data });
          show(`player error ${event.data}`);
          setTimeout(() => finish('player-error'), 1500);
        },
        onAutoplayBlocked: () => emit('autoplay-blocked'),
        onPlaybackRateChange: (event) => emit('rate-change', { rate: event.data }),
      },
    });
  };

  const tag = document.createElement('script');
  tag.src = 'https://www.youtube.com/iframe_api';
  tag.onerror = () => {
    emit('api-load-error');
    finish('api-load-error');
  };
  document.head.appendChild(tag);

  // If nothing has played after 30 s, report what we have (the basic test only).
  if (test === 'basic') setTimeout(() => finish('no-playback'), 30000);

  // The lock test plays for minutes. If the window stops being visible (covered, screen locked),
  // stop and say so rather than measure a player that is not allowed to play.
  if (lock) {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') return;
      emit('hidden', { visibility: document.visibilityState });
      try {
        player.pauseVideo();
      } catch {
        // no player yet
      }
      finish('hidden');
    });
  }
})();

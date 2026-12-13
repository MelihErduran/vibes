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
    let info = {};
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
  const changes = [];
  let lastCt = null;
  let lastSt = null;
  let lastPoll = null;
  function poll() {
    const tw = performance.now();
    let ct;
    let st;
    try {
      ct = player.getCurrentTime();
      st = player.getPlayerState();
    } catch {
      return;
    }
    if (ct !== lastCt || st !== lastSt) {
      changes.push({ tw, ct, st, gap: lastPoll === null ? 0 : tw - lastPoll });
      lastCt = ct;
      lastSt = st;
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

  /** Resolves true once the video has been playing at about 1x for the last second. */
  function steady(timeoutMs = 20000) {
    return waitFor(() => {
      const nowTw = performance.now();
      const recent = changes.filter((c) => c.tw > nowTw - 1200);
      if (recent.length < 3 || !recent.every((c) => c.st === 1)) return false;
      const a = recent[0];
      const b = recent[recent.length - 1];
      if (b.tw - a.tw < 500) return false;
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
          emit('state', {
            state: STATE[event.data] ?? event.data,
            ct: r3(player.getCurrentTime()),
            muted: player.isMuted(),
          });
          if (event.data === 1 && firstPlayingAt === null) {
            firstPlayingAt = r1(performance.now() - started);
            (test === 'sync' ? syncTest() : basicTest()).catch((error) => {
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
  if (test !== 'sync') setTimeout(() => finish('no-playback'), 30000);
})();

/**
 * Script of the player host page (vibes://player).
 *
 * This is the only place in the app where YouTube's code runs, so it is kept deliberately
 * small and dumb: it owns one muted YT.Player, carries out the UI's commands, and reports
 * what the player is doing. All decisions (what to play, when to seek) are made elsewhere,
 * in code that can be unit tested. The page has no IPC bridge and a different origin from the
 * UI, so nothing here can reach the rest of the app.
 *
 * Nothing is requested from YouTube until the UI asks for a first video.
 */
import {
  envelope,
  parseHostCommand,
  playerStateFromCode,
  type HostCommand,
  type HostEvent,
} from '@shared/player-protocol';

type LoadCommand = Extract<HostCommand, { type: 'load' }>;

const STATUS_INTERVAL_MS = 250;

/** Origin of the page framing us. The response's CSP (frame-ancestors) guarantees it is the UI. */
const uiOrigin = location.ancestorOrigins[0];

/** Whether the player gets YouTube's own controls: as the UI's first message says. */
let controls = false;
let apiRequested = false;
let player: YT.Player | undefined;
let playerReady = false;
/** The number of the last command carried out, or taken note of while the player starts. */
let lastSeq = 0;
/**
 * The most recent video asked for while the player was not ready yet, and whether it is to
 * play once the player is ready: a `pause` that arrives in the meantime (the window went off
 * screen) means cue it and wait. A `stop` drops it.
 */
let pendingLoad: (LoadCommand & { play: boolean }) | undefined;
/** The speed the video is to play at: normal but for the moments of a `speed` command. */
let speed = 1;
let speedTimer: ReturnType<typeof setTimeout> | undefined;

function post(event: HostEvent): void {
  if (uiOrigin === undefined) return;
  window.parent.postMessage(envelope(event), uiOrigin);
}

function postStatus(): void {
  if (!player || !playerReady) return;
  // "Always muted" is enforced here as well as at the window level: if anything ever unmutes
  // the player, put it back.
  if (!player.isMuted()) player.mute();
  post({
    type: 'status',
    status: {
      seq: lastSeq,
      state: playerStateFromCode(player.getPlayerState()),
      videoTime: player.getCurrentTime(),
      duration: player.getDuration(),
      muted: player.isMuted(),
      sampledAt: Date.now(),
    },
  });
}

function startPending(): void {
  if (!player || !playerReady || !pendingLoad) return;
  const { videoId, startSeconds, play } = pendingLoad;
  pendingLoad = undefined;
  player.mute();
  if (play) player.loadVideoById({ videoId, startSeconds });
  else player.cueVideoById({ videoId, startSeconds });
}

function createPlayer(videoId: string): void {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    videoId,
    playerVars: {
      // The song's audio and transport live in Spotify, so the player shows no controls of
      // its own unless the user wants them, for captions and quality (D-063). Every parameter
      // here is a documented one. There is no `autoplay`: playback starts from onReady, after
      // the player has been muted.
      controls: controls ? 1 : 0,
      disablekb: 1,
      fs: 0,
      iv_load_policy: 3,
      playsinline: 1,
      rel: 0,
      origin: location.origin,
    },
    events: {
      onReady: () => {
        player?.mute();
        playerReady = true;
        startPending();
      },
      onStateChange: postStatus,
      onPlaybackQualityChange: (event) => {
        post({ type: 'quality', quality: event.data });
      },
      // YouTube's settings menu offers other speeds, but the song has one.
      onPlaybackRateChange: (event) => {
        if (event.data !== speed) event.target.setPlaybackRate(speed);
      },
      onError: (event) => {
        post({ type: 'error', code: event.data });
      },
    },
  });
}

function load(command: LoadCommand): void {
  pendingLoad = { ...command, play: true };
  if (playerReady) {
    startPending();
    return;
  }
  if (apiRequested) return; // the player is on its way; onReady starts the latest request
  apiRequested = true;
  window.onYouTubeIframeAPIReady = () => {
    createPlayer((pendingLoad ?? command).videoId);
  };
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  document.head.append(script);
}

function setSpeed(rate: number): void {
  speed = rate;
  player?.setPlaybackRate(rate);
}

/** Ends a `speed` command, if one is being carried out. */
function endSpeed(): void {
  if (speedTimer === undefined) return;
  clearTimeout(speedTimer);
  speedTimer = undefined;
  setSpeed(1);
}

function handle(command: HostCommand): void {
  if (command.type !== 'hello') endSpeed();
  switch (command.type) {
    case 'hello':
      controls = command.controls;
      post({ type: 'ready' });
      postStatus();
      break;
    case 'load':
      load(command);
      break;
    case 'play':
      if (playerReady) player?.playVideo();
      else if (pendingLoad) pendingLoad.play = true;
      break;
    case 'pause':
      if (playerReady) player?.pauseVideo();
      else if (pendingLoad) pendingLoad.play = false;
      break;
    case 'stop':
      // The reference reserves stopVideo() for when no more video will be watched in this
      // player for now, which is the case here: the song has no video. Unlike a pause, it also
      // stops the video loading.
      pendingLoad = undefined;
      if (playerReady) player?.stopVideo();
      break;
    case 'seek':
      if (playerReady) player?.seekTo(command.seconds, true);
      else if (pendingLoad) pendingLoad.startSeconds = command.seconds;
      break;
    case 'speed':
      if (!playerReady) break;
      setSpeed(command.rate);
      speedTimer = setTimeout(endSpeed, command.durationMs);
      break;
  }
}

function start(): void {
  // Run only inside the UI's frame. Opened any other way, the page stays inert.
  if (window.parent === window || uiOrigin === undefined) return;

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== uiOrigin) return;
    const message = parseHostCommand(event.data);
    if (!message) return;
    if (message.command.type !== 'hello') lastSeq = message.seq;
    handle(message.command);
  });

  setInterval(postStatus, STATUS_INTERVAL_MS);
}

start();

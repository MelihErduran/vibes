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

let apiRequested = false;
let player: YT.Player | undefined;
let playerReady = false;
/** The most recent video asked for while the player was not ready yet. */
let pendingLoad: LoadCommand | undefined;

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
      state: playerStateFromCode(player.getPlayerState()),
      videoTime: player.getCurrentTime(),
      duration: player.getDuration(),
      muted: player.isMuted(),
      sampledAt: performance.timeOrigin + performance.now(),
    },
  });
}

function playPending(): void {
  if (!player || !playerReady || !pendingLoad) return;
  const { videoId, startSeconds } = pendingLoad;
  pendingLoad = undefined;
  player.mute();
  player.loadVideoById({ videoId, startSeconds });
}

function createPlayer(videoId: string): void {
  player = new YT.Player('player', {
    width: '100%',
    height: '100%',
    videoId,
    playerVars: {
      // The song's audio and transport live in Spotify, so the player shows no controls of
      // its own. Every parameter here is a documented one. There is no `autoplay`: playback
      // starts from onReady, after the player has been muted.
      controls: 0,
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
        playPending();
      },
      onStateChange: postStatus,
      onError: (event) => {
        post({ type: 'error', code: event.data });
      },
    },
  });
}

function load(command: LoadCommand): void {
  pendingLoad = command;
  if (playerReady) {
    playPending();
    return;
  }
  if (apiRequested) return; // the player is on its way; onReady plays the latest request
  apiRequested = true;
  window.onYouTubeIframeAPIReady = () => {
    createPlayer((pendingLoad ?? command).videoId);
  };
  const script = document.createElement('script');
  script.src = 'https://www.youtube.com/iframe_api';
  document.head.append(script);
}

function handle(command: HostCommand): void {
  switch (command.type) {
    case 'hello':
      post({ type: 'ready' });
      postStatus();
      break;
    case 'load':
      load(command);
      break;
    case 'play':
      if (playerReady) player?.playVideo();
      break;
    case 'pause':
      if (playerReady) player?.pauseVideo();
      break;
    case 'seek':
      if (playerReady) player?.seekTo(command.seconds, true);
      break;
  }
}

function start(): void {
  // Run only inside the UI's frame. Opened any other way, the page stays inert.
  if (window.parent === window || uiOrigin === undefined) return;

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== uiOrigin) return;
    const command = parseHostCommand(event.data);
    if (command) handle(command);
  });

  setInterval(postStatus, STATUS_INTERVAL_MS);
  post({ type: 'ready' });
}

start();

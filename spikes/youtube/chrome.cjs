// What YouTube's player draws over its own video, and for how long: the title at the top, the
// controls at the foot, captions. With `controls` 0, as the app has it, and 1.
//
//   npx electron spikes/youtube/chrome.cjs [--controls=0|1] [--videos=ID,ID,ID] [--captions] [--rates] [--dom]
//       [--profile=DIR]
//
// Laid out as in the app: our page frames a page of another origin, which alone runs YouTube's
// script with the app's parameters. A small muted window stays on top in the corner for about a
// minute; the player only plays while that can be seen. Results go to results/<time>-chrome/:
// `chrome.json`, and a picture of the player every 250 ms after each command.
//
// How visible the title is comes from its computed style in YouTube's own frame, which only a
// test tool may look into: the app never does. The pictures are there to check that reading.
//
// --rates measures how far a short change of speed moves the video; --dom lists what YouTube's frame
// shows 2.5 s after a load (YouTube renames these things: see LOOK).
//
// --captions also presses the player's own captions button, as a person would, and says whether
// the choice lasts to the next video; with --profile twice, whether it lasts to the next start.

const { app, BrowserWindow, protocol, screen, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const flag = (name, fallback) => {
  const hit = process.argv.find((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
};
const controls = Number(flag('controls', '0'));
const videos = flag('videos', 'M7lc1UVf-VE,dQw4w9WgXcQ').split(',');
const tryCaptions = flag('captions', false) === true;
const profile = flag('profile', null);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = path.join(__dirname, 'results', `${stamp}-chrome-controls${controls}`);

const PLAYER_PAGE = `<!doctype html><style>html,body{margin:0;height:100%;background:#000}iframe{display:block;width:100%;height:100%;border:0}</style>
<div id="player"></div><script src="host.js"></script>`;
const HOST = `
let player;
const say = (message) => parent.postMessage(message, '*');
window.onYouTubeIframeAPIReady = () => {
  player = new YT.Player('player', {
    width: '100%', height: '100%', videoId: ${JSON.stringify(videos[0])},
    playerVars: { controls: ${controls}, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0, origin: location.origin },
    events: {
      onReady: () => { player.mute(); say({ type: 'ready' }); },
      onStateChange: (event) => say({ type: 'state', state: event.data }),
      onError: (event) => say({ type: 'error', code: event.data }),
      onPlaybackQualityChange: (event) => say({ type: 'quality', quality: event.data }),
    },
  });
};
addEventListener('message', ({ data }) => {
  player.mute();
  if (data.type === 'load') player.loadVideoById({ videoId: data.videoId, startSeconds: data.seconds });
  if (data.type === 'seek') player.seekTo(player.getCurrentTime() + data.seconds, true);
  if (data.type === 'pause') player.pauseVideo();
  if (data.type === 'play') player.playVideo();
  if (data.type === 'rate') { player.setPlaybackRate(data.rate); }
  if (data.type === 'slip') {
    const samples = [];
    const from = performance.now() + 400;
    const timer = setInterval(() => {
      samples.push({ at: performance.now() - from, time: player.getCurrentTime(), state: player.getPlayerState() });
    }, 20);
    setTimeout(() => {
      player.setPlaybackRate(data.rate);
      setTimeout(() => player.setPlaybackRate(1), data.ms);
      setTimeout(() => {
        clearInterval(timer);
        say({ ...data, samples });
      }, data.ms + 1200);
    }, 400);
  }
});
const script = document.createElement('script');
script.src = 'https://www.youtube.com/iframe_api';
document.head.append(script);`;
const APP_PAGE = `<!doctype html><title>vibes: measuring YouTube's player, closes by itself</title>
<style>html,body{margin:0;height:100%;background:#101014}iframe{display:block;width:100%;height:100%;border:0}</style>
<iframe id="host" src="vibes-spike://player/" allow="autoplay; encrypted-media; picture-in-picture"></iframe>
<script>window.events = []; addEventListener('message', ({ data }) => events.push([Date.now(), data]));
window.tell = (message) => document.getElementById('host').contentWindow.postMessage(message, '*');</script>`;

protocol.registerSchemesAsPrivileged([
  { scheme: 'vibes-spike', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
app.setPath('userData', path.join(os.tmpdir(), 'vibes-chrome-spike'));

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** In YouTube's frame: how visible its title and controls are (0 to 1), and the captions. */
const LOOK = `(() => {
  const seen = (selector) => {
    let node = document.querySelector(selector);
    if (node === null) return null;
    let opacity = 1;
    for (; node instanceof Element; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return 0;
      opacity *= Number(style.opacity);
    }
    return Math.round(opacity * 100) / 100;
  };
  const button = document.querySelector('.ytmClosedCaptioningButtonButton');
  return {
    title: seen('.ytmVideoInfoVideoTitle'),
    controls: seen('.ytPlayerProgressBarHost'),
    pauseButton: seen('.player-control-play-pause-icon'),
    captions: document.querySelector('.caption-window') !== null,
    captionsButton: button === null ? null : (button.getAttribute('aria-pressed') + ' ' + button.getAttribute('aria-label')),
    settings: seen('.player-settings-icon'),
    muted: document.querySelector('video')?.muted ?? null,
    rate: document.querySelector('video')?.playbackRate ?? null,
  };
})()`;

async function main() {
  await app.whenReady();
  fs.mkdirSync(outDir, { recursive: true });
  const ses =
    profile === null
      ? session.fromPartition('chrome-spike')
      : session.fromPath(path.resolve(String(profile)));
  ses.protocol.handle('vibes-spike', (request) => {
    const url = new URL(request.url);
    const [body, type] =
      url.host !== 'player'
        ? [APP_PAGE, 'text/html']
        : url.pathname === '/host.js'
          ? [HOST, 'text/javascript']
          : [PLAYER_PAGE, 'text/html'];
    return new Response(body, { headers: { 'content-type': type } });
  });
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['https://www.youtube.com/embed*'] },
    (details, done) => {
      done({
        requestHeaders: {
          ...details.requestHeaders,
          Referer: 'https://io.github.meliherduran.vibes/',
        },
      });
    },
  );

  const work = screen.getPrimaryDisplay().workArea;
  const size = { width: 640, height: 360 };
  const win = new BrowserWindow({
    ...size,
    useContentSize: true,
    x: work.x + work.width - size.width - 16,
    y: work.y + work.height - size.height - 48,
    show: false,
    alwaysOnTop: true,
    webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.webContents.setAudioMuted(true);
  win.showInactive();
  await win.loadURL('vibes-spike://app/');

  const result = { controls, videos, versions: process.versions.chrome, steps: [] };
  const events = () => win.webContents.executeJavaScript('window.events');
  const youtube = () =>
    win.webContents.mainFrame.framesInSubtree.find((frame) =>
      frame.url.startsWith('https://www.youtube.com/embed'),
    );
  const look = async () => {
    try {
      return (await youtube()?.executeJavaScript(LOOK)) ?? null;
    } catch {
      return null;
    }
  };
  let hiddenMeanwhile = false;
  win.on('hide', () => (hiddenMeanwhile = true));
  win.on('minimize', () => (hiddenMeanwhile = true));

  async function step(name, message, ms) {
    const from = Date.now();
    await win.webContents.executeJavaScript(`window.tell(${JSON.stringify(message)})`);
    const samples = [];
    for (let n = 0; Date.now() - from < ms; n += 1) {
      const at = Date.now() - from;
      const [now, image] = await Promise.all([look(), win.webContents.capturePage()]);
      samples.push({ at, ...now });
      const file = `${String(result.steps.length).padStart(2, '0')}-${name}-${String(at).padStart(5, '0')}.jpg`;
      fs.writeFileSync(path.join(outDir, file), image.resize({ width: 320 }).toJPEG(80));
      await wait(Math.max(0, from + (n + 1) * 250 - Date.now()));
    }
    const heard = (await events())
      .filter(([at]) => at >= from)
      .map(([at, data]) => [at - from, data]);
    result.steps.push({ name, message, samples, events: heard });
  }

  for (let i = 0; i < 80; i += 1) {
    if ((await events()).some(([, data]) => data.type === 'ready')) break;
    await wait(250);
  }
  const [first, second = first, third = first] = videos;
  await step('first-load', { type: 'load', videoId: first, seconds: 30 }, 8_000);
  await step('next-song', { type: 'load', videoId: second, seconds: 20 }, 8_000);
  await step('seek', { type: 'seek', seconds: 45 }, 6_000);
  await step('small-seek', { type: 'seek', seconds: 0.3 }, 5_000);
  await step('faster', { type: 'rate', rate: 1.25 }, 1_000);
  await step('normal-speed', { type: 'rate', rate: 1 }, 4_000);

  // How a short change of speed moves the video, timed by the page as the app would: the reported
  // time against a clock at normal speed, every 20 ms, from before the change until after it.
  if (flag('rates', false) === true) {
    result.slips = [];
    for (const ms of [200, 400, 800, 1_600, 200, 400, 800, 1_600]) {
      for (const rate of [1.25, 0.75]) {
        const told = (await events()).length;
        await win.webContents.executeJavaScript(
          `window.tell(${JSON.stringify({ type: 'slip', rate, ms })})`,
        );
        await wait(ms + 1_800);
        const heard = (await events()).slice(told).map(([, data]) => data);
        result.slips.push(heard.find((data) => data.type === 'slip'));
      }
    }
    for (const { rate, ms, samples } of result.slips) {
      const ahead = samples.map(({ at, time }) => ({ at, ms: time * 1000 - at }));
      const mean = (list) => list.reduce((sum, { ms: value }) => sum + value, 0) / list.length;
      const before = mean(ahead.filter(({ at }) => at < 0));
      const end = mean(ahead.filter(({ at }) => at > ms + 900));
      // The last report that is more than 5 ms from where it ended up, after the speed was back.
      const unsettled = ahead.filter((x) => x.at > ms && Math.abs(x.ms - end) > 5).at(-1);
      const round = Math.round;
      console.log(
        JSON.stringify({
          rate,
          ms,
          asked: round(ms * (rate - 1)),
          moved: round(end - before),
          settledAfter: unsettled === undefined ? 0 : round(unsettled.at - ms),
          states: samples.filter(({ state }) => state !== 1).length,
        }),
      );
    }
  }
  await step('pause', { type: 'pause' }, 3_000);
  await step('play', { type: 'play' }, 6_000);

  if (flag('dom', false) === true) {
    await win.webContents.executeJavaScript(
      `window.tell({ type: 'load', videoId: '${second}', seconds: 60 })`,
    );
    await wait(2_500);
    const list = `(() => {
      const out = [];
      const walk = (root, depth) => {
        for (const n of root.querySelectorAll('*')) {
          const r = n.getBoundingClientRect();
          if (r.width > 0 && r.height > 0 && n.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
            out.push('  '.repeat(depth) + n.tagName.toLowerCase() + '.' + [...n.classList].join('.') + ' ' + [r.x, r.y, r.width, r.height].map(Math.round).join(',') + ' ' + (n.children.length === 0 ? n.textContent.slice(0, 40) : '') + (n.getAttribute('aria-label') ?? ''));
          if (n.shadowRoot) { out.push('shadow of ' + n.tagName); walk(n.shadowRoot, depth + 1); }
        }
      };
      walk(document, 0);
      return out;
    })()`;
    fs.writeFileSync(
      path.join(outDir, 'dom.txt'),
      (await youtube()?.executeJavaScript(list))?.join('\n') ?? '',
    );
  }

  if (tryCaptions) {
    const press = `(() => { const b = document.querySelector('.ytmClosedCaptioningButtonButton'); if (b === null) return 'missing'; b.click(); return b.getAttribute('aria-pressed'); })()`;
    result.captions = [{ when: 'before', ...(await look()) }];
    result.captions.push({ when: 'pressed', now: await youtube()?.executeJavaScript(press) });
    await wait(1_500);
    result.captions.push({ when: 'after the press', ...(await look()) });
    await step('next-song-after-captions', { type: 'load', videoId: third, seconds: 30 }, 6_000);
    result.captions.push({ when: 'in the next video', ...(await look()) });
  }
  result.hiddenMeanwhile = hiddenMeanwhile;
  result.audible = win.webContents.isCurrentlyAudible();
  fs.writeFileSync(path.join(outDir, 'chrome.json'), JSON.stringify(result, null, 1));
  if (profile !== null) await ses.flushStorageData();

  // How long each thing was to be seen after each command.
  for (const { name, samples, events: heard } of result.steps) {
    const last = (field) => samples.filter((sample) => sample[field] > 0.05).at(-1)?.at ?? null;
    const playing =
      heard.find(([, data]) => data.type === 'state' && data.state === 1)?.[0] ?? null;
    const quality = heard
      .filter(([, data]) => data.type === 'quality')
      .map(([, data]) => data.quality);
    console.log(
      JSON.stringify({
        step: name,
        playingAt: playing,
        titleFrom: samples.find((sample) => sample.title > 0.05)?.at ?? null,
        titleUntil: last('title'),
        controlsUntil: last('controls'),
        captions: samples.some((sample) => sample.captions),
        captionsButton: samples.at(-1)?.captionsButton,
        quality,
        errors: heard.filter(([, data]) => data.type === 'error').map(([, data]) => data.code),
      }),
    );
  }
  if (result.captions) console.log(JSON.stringify(result.captions));
  if (hiddenMeanwhile) console.log('The window was hidden meanwhile: these numbers prove nothing.');
  console.log(outDir);
  app.exit(0);
}

setTimeout(() => app.exit(3), 120_000);
main().catch((error) => {
  console.error(error);
  app.exit(1);
});

// M0 spike (b) and (c): does the official YouTube IFrame player work inside Electron, and how
// precisely can it be steered? Plain CommonJS, no build step, so the same files run unpackaged
// ("dev") and inside a packaged .app.
//
// Driven by environment variables (see run.mjs, which sets them):
//   SPIKE_VARIANT  how the page is served and whether we set the Referer (see VARIANTS below)
//   SPIKE_TEST     basic | sync | lock
//   SPIKE_VIDEO    YouTube video id to play
//   SPIKE_ALT      second video id, used by the load tests
//   SPIKE_OUT      path of the JSON result (a .png screenshot is written next to it)
//   SPIKE_REPS     lock test: repetitions per case (default 10)
//   SPIKE_ONLY     lock test: comma-separated sections to run (default all)
//   SPIKE_BUDGET_MS  lock test: give up after this long (default 9 minutes)
//
// The window's audio is muted at the Chromium level before anything loads, in addition to the
// player's own mute(), so a test run can never make sound.

const { app, BrowserWindow, protocol, session, screen } = require('electron');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const APP_ID = 'dev.placeholder.klip';
const APP_REFERER = `https://${APP_ID}/`;
const SCHEME = 'klipspike';
const WEB_DIR = path.join(__dirname, 'web');

const variantName = process.env.SPIKE_VARIANT || 'custom+referer';
const test = process.env.SPIKE_TEST || 'basic';
const videoId = process.env.SPIKE_VIDEO || 'M7lc1UVf-VE';
const altVideoId = process.env.SPIKE_ALT || 'dQw4w9WgXcQ';
const outFile = process.env.SPIKE_OUT || path.join(os.tmpdir(), `klip-spike-${Date.now()}.json`);
const query = new URLSearchParams({
  video: videoId,
  alt: altVideoId,
  test,
  reps: process.env.SPIKE_REPS || '10',
  only: process.env.SPIKE_ONLY || '',
}).toString();

// name -> { page(port): url to load, referer: inject the app-ID Referer on the embed request? }
const VARIANTS = {
  file: {
    page: () => `${pathToFileURL(path.join(WEB_DIR, 'player.html'))}?${query}`,
    referer: false,
  },
  'file+referer': {
    page: () => `${pathToFileURL(path.join(WEB_DIR, 'player.html'))}?${query}`,
    referer: true,
  },
  custom: { page: () => `${SCHEME}://app/player.html?${query}`, referer: false },
  'custom+referer': { page: () => `${SCHEME}://app/player.html?${query}`, referer: true },
  http: { page: (port) => `http://127.0.0.1:${port}/player.html?${query}`, referer: false },
  'http+referer': {
    page: (port) => `http://127.0.0.1:${port}/player.html?${query}`,
    referer: true,
  },
  // The app page (klipspike://app) embeds a second, cross-origin page of ours (klipspike://player)
  // and only that inner page loads YouTube's script. This is the "remote code never runs in the
  // frame that has the IPC bridge" layout.
  'nested+referer': { page: () => `${SCHEME}://app/shell.html?${query}`, referer: true },
};
const variant = VARIANTS[variantName];

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
app.setPath('userData', path.join(os.tmpdir(), 'klip-embed-spike-userdata'));

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};
function readWebFile(urlPath) {
  const name = path.basename(urlPath) || 'player.html';
  const file = path.join(WEB_DIR, name);
  if (!fs.existsSync(file)) return null;
  return {
    body: fs.readFileSync(file),
    type: CONTENT_TYPES[path.extname(name)] || 'application/octet-stream',
  };
}

function startLoopbackServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const found = readWebFile(new URL(req.url, 'http://127.0.0.1').pathname);
      if (!found) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { 'content-type': found.type }).end(found.body);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

const result = {
  variant: variantName,
  test,
  videoId,
  altVideoId,
  packaged: app.isPackaged,
  appReferer: APP_REFERER,
  versions: {
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
  },
  startedAt: new Date().toISOString(),
  requests: [],
  events: [],
  console: [],
  probes: [],
  snaps: [],
  outcome: null,
};

// ---- lock test: filming the player --------------------------------------------------------------
// The page cannot look into YouTube's frame, so when a trial asks whether the picture is moving,
// this process captures the player's rectangle back to back and compares each capture with the
// one before. Only the difference is kept (over a grid of sampled pixels that leaves out the
// centre, where YouTube draws its spinner, and the top and bottom bands, where its title and
// captions go), never the image. A few whole-window screenshots ("snaps") are saved next to the
// result for the end-of-video questions.

let playerLayout = null; // the player's rectangle inside its page, reported by the page
let hostOffset = null; // where that page sits in the window (the nested variant frames it)

function sampleGrid(image) {
  const { width, height } = image.getSize();
  const bitmap = image.toBitmap(); // BGRA, at the display's scale
  const scale = Math.sqrt(bitmap.length / 4 / (width * height));
  const pw = Math.round(width * scale);
  const ph = Math.round(height * scale);
  const out = [];
  for (let gy = 0; gy < 24; gy++) {
    const fy = 0.2 + (0.6 * (gy + 0.5)) / 24;
    for (let gx = 0; gx < 40; gx++) {
      const fx = 0.05 + (0.9 * (gx + 0.5)) / 40;
      if (fx > 0.33 && fx < 0.67 && fy > 0.3 && fy < 0.7) continue;
      const i = (Math.min(ph - 1, Math.floor(fy * ph)) * pw + Math.floor(fx * pw)) * 4;
      out.push(bitmap[i] + bitmap[i + 1] + bitmap[i + 2]);
    }
  }
  return out;
}

/** [mean absolute difference per sample (0 to 765), share of samples that changed visibly] */
function compare(a, b) {
  let sum = 0;
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    sum += d;
    if (d > 12) changed++;
  }
  return [Math.round((sum / a.length) * 100) / 100, Math.round((changed / a.length) * 1000) / 1000];
}

async function playerRect(win) {
  if (!playerLayout) return null;
  if (!hostOffset) {
    hostOffset = await win.webContents.executeJavaScript(
      `(() => { const f = document.getElementById('host'); if (!f) return { x: 0, y: 0 }; const r = f.getBoundingClientRect(); return { x: r.x, y: r.y }; })()`,
    );
  }
  return {
    x: Math.round(hostOffset.x + playerLayout.x),
    y: Math.round(hostOffset.y + playerLayout.y),
    width: Math.round(playerLayout.width),
    height: Math.round(playerLayout.height),
  };
}

/** Captures the player for `ms`: [wall ms before, wall ms after, difference, share changed]. */
async function film(win, id, ms) {
  const rect = await playerRect(win);
  if (!rect) return;
  const captures = [];
  let previous = null;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const before = Date.now();
    const image = await win.webContents.capturePage(rect);
    const after = Date.now();
    const samples = sampleGrid(image);
    captures.push([before, after, ...(previous ? compare(previous, samples) : [null, null])]);
    previous = samples;
  }
  result.probes.push({ id, rect, captures });
}

async function snap(win, label) {
  const at = Date.now();
  const image = await win.webContents.capturePage();
  const file = outFile.replace(/\.json$/, `-${label.replace(/[^\w.-]/g, '_')}.png`);
  fs.writeFileSync(file, image.toPNG());
  result.snaps.push({ label, at, file: path.basename(file) });
}

/** Question 9, on this side: does timeOrigin + now() agree with Date.now()? */
function mainClock() {
  const diffs = [];
  for (let i = 0; i < 51; i++) diffs.push(performance.timeOrigin + performance.now() - Date.now());
  diffs.sort((a, b) => a - b);
  return { min: diffs[0], p50: diffs[25], max: diffs[50] };
}

async function main() {
  if (!variant) {
    console.error(
      `unknown SPIKE_VARIANT "${variantName}". Known: ${Object.keys(VARIANTS).join(', ')}`,
    );
    app.exit(64);
    return;
  }
  await app.whenReady();

  const ses = session.fromPartition('spike'); // in-memory: every run starts with no cookies
  ses.protocol.handle(SCHEME, (request) => {
    const found = readWebFile(new URL(request.url).pathname);
    if (!found) return new Response('not found', { status: 404 });
    return new Response(found.body, { headers: { 'content-type': found.type } });
  });

  // Log what the embed request carries, and (per variant) add the Referer YouTube asks desktop
  // apps to send. Only the embed document itself is touched: requests made from inside YouTube's
  // own frame keep the Referer the browser gave them.
  ses.webRequest.onBeforeSendHeaders(
    { urls: ['https://*.youtube.com/*', 'https://*.youtube-nocookie.com/*'] },
    (details, callback) => {
      const headers = details.requestHeaders;
      const url = new URL(details.url);
      const isEmbedDocument =
        details.resourceType === 'subFrame' && url.pathname.startsWith('/embed');
      const refererKey = Object.keys(headers).find((k) => k.toLowerCase() === 'referer');
      const before = refererKey ? headers[refererKey] : null;
      if (variant.referer && isEmbedDocument) {
        if (refererKey) delete headers[refererKey];
        headers.Referer = APP_REFERER;
      }
      if (isEmbedDocument || url.pathname === '/iframe_api') {
        result.requests.push({
          resourceType: details.resourceType,
          url: details.url,
          refererNatural: before,
          refererSent: headers.Referer ?? before,
        });
      }
      callback({ requestHeaders: headers });
    },
  );
  ses.webRequest.onCompleted(
    { urls: ['https://*.youtube.com/embed*', 'https://*.youtube-nocookie.com/embed*'] },
    (details) => {
      if (details.resourceType === 'subFrame')
        result.requests.push({
          completed: details.url.slice(0, 60),
          statusCode: details.statusCode,
        });
    },
  );

  const { server, port } = await startLoopbackServer();

  const work = screen.getPrimaryDisplay().workArea;
  const width = 700;
  const height = 500;
  const win = new BrowserWindow({
    width,
    height,
    x: work.x + work.width - width - 16,
    y: work.y + 16,
    show: false,
    alwaysOnTop: true, // keeps the test window visible, so Chromium does not throttle it as occluded
    title: `Klip embed spike: ${variantName} / ${test}`,
    backgroundColor: '#0b0b0d',
    webPreferences: {
      session: ses,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setAudioMuted(true);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  let finishing = false;
  const finish = async (outcome) => {
    if (finishing) return;
    finishing = true;
    result.outcome = outcome;
    result.finishedAt = new Date().toISOString();
    result.audible = win.webContents.isCurrentlyAudible();
    result.audioMutedAtWindowLevel = win.webContents.isAudioMuted();
    try {
      const image = await win.webContents.capturePage();
      fs.writeFileSync(outFile.replace(/\.json$/, '.png'), image.toPNG());
    } catch (error) {
      result.screenshotError = String(error);
    }
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(result));
    server.close();
    app.exit(outcome === 'done' ? 0 : 2);
  };

  win.webContents.on('console-message', (event, legacyLevel, legacyMessage) => {
    const message = typeof legacyMessage === 'string' ? legacyMessage : event.message;
    const level = typeof legacyMessage === 'string' ? legacyLevel : event.level;
    if (typeof message !== 'string') return;
    if (message.startsWith('SPIKE ')) {
      const entry = JSON.parse(message.slice(6));
      result.events.push(entry);
      if (entry.type === 'audible-check') entry.audible = win.webContents.isCurrentlyAudible();
      if (entry.type === 'layout') playerLayout = entry;
      if (entry.type === 'clock') entry.mainDiffMs = mainClock();
      if (entry.type === 'probe') {
        film(win, entry.id, entry.ms).catch((error) =>
          result.probes.push({ id: entry.id, error: String(error) }),
        );
      }
      if (entry.type === 'snap') {
        snap(win, entry.label).catch((error) =>
          result.snaps.push({ label: entry.label, error: String(error) }),
        );
      }
      if (entry.type === 'done') void finish('done');
    } else if (result.console.length < 60) {
      result.console.push({ level, message: message.slice(0, 300) });
    }
  });
  win.webContents.on('did-fail-load', (_e, code, description, url) => {
    result.events.push({ type: 'did-fail-load', code, description, url });
  });

  const budgetMs =
    test === 'lock'
      ? Number(process.env.SPIKE_BUDGET_MS) || 540_000
      : test === 'sync'
        ? 330_000
        : 45_000;
  setTimeout(() => void finish('timeout'), budgetMs);

  const pageUrl = variant.page(port);
  result.pageUrl = pageUrl.replace(os.homedir(), '~');
  win.showInactive();
  await win.loadURL(pageUrl);
}

main().catch((error) => {
  console.error(error);
  app.exit(1);
});

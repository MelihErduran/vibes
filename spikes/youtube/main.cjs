// M0 spike (b) and (c): does the official YouTube IFrame player work inside Electron, and how
// precisely can it be steered? Plain CommonJS, no build step, so the same files run unpackaged
// ("dev") and inside a packaged .app.
//
// Driven by environment variables (see run.mjs, which sets them):
//   SPIKE_VARIANT  how the page is served and whether we set the Referer (see VARIANTS below)
//   SPIKE_TEST     basic | sync
//   SPIKE_VIDEO    YouTube video id to play
//   SPIKE_ALT      second video id, used by the load tests
//   SPIKE_OUT      path of the JSON result (a .png screenshot is written next to it)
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
const query = `video=${encodeURIComponent(videoId)}&alt=${encodeURIComponent(altVideoId)}&test=${encodeURIComponent(test)}`;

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
  outcome: null,
};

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
      if (entry.type === 'done') void finish('done');
    } else if (result.console.length < 60) {
      result.console.push({ level, message: message.slice(0, 300) });
    }
  });
  win.webContents.on('did-fail-load', (_e, code, description, url) => {
    result.events.push({ type: 'did-fail-load', code, description, url });
  });

  const budgetMs = test === 'sync' ? 330_000 : 45_000;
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

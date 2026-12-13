/**
 * Smoke check: start the app and prove, against the real YouTube player, the things most
 * likely to break without anyone noticing:
 *
 *   1. the embed plays (no error 153), muted, with time advancing
 *   2. both pages run under a Content-Security-Policy
 *   3. playback pauses while the window is hidden or minimized, and resumes when it is back
 *
 *   KLIP_SMOKE_OUT=/tmp/klip-smoke.json  <the app>
 *
 * The result is written as JSON with a screenshot next to it. Exit code 0: every check
 * passed. 2: a check failed. 3: inconclusive, because the window was not really on screen
 * (another Space, a full-screen app in front, a locked screen), which this check needs.
 * `scripts/smoke.mjs` runs it against the dev server, the built bundles, and the packaged .app.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { app, screen, type BrowserWindow, type WebFrameMain } from 'electron';
import { PLAYER_HOST_ORIGIN } from '@shared/app-identity';
import type { PlayerReport } from '@shared/ipc';
import type { HostStatus } from '@shared/player-protocol';
import { getAppInfo } from './ipc';

/** Seconds of video that must go by while playing before playback counts as working. */
const REQUIRED_PROGRESS_SECONDS = 3;
const START_TIMEOUT_MS = 45_000;
const PAUSE_TIMEOUT_MS = 5_000;
/** How long playback has to stay paused while the window is off screen. */
const STAY_PAUSED_MS = 2_500;
const RESUME_TIMEOUT_MS = 6_000;
/** Safety net in case a step never settles. */
const HARD_TIMEOUT_MS = 120_000;
/** The smoke window: small, but with room for a player larger than YouTube's 480x270. */
const WINDOW_SIZE = { width: 640, height: 440 };
const SCREEN_MARGIN = 16;

const EXIT_CODE = { pass: 0, fail: 2, inconclusive: 3 } as const;

type Wait = 'met' | 'timeout' | 'player-error';

/**
 * Runs inside a page: tries to load an image from a host no policy of ours allows and reports
 * which CSP directive stopped it. `null` means nothing stopped it, i.e. the page has no policy.
 * (A blocked load never reaches the network.)
 */
const CSP_PROBE = `new Promise((resolve) => {
  document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective), { once: true });
  new Image().src = 'https://csp-probe.invalid/x.png';
  setTimeout(() => resolve(null), 1500);
})`;

async function probeCsp(frame: WebFrameMain | undefined): Promise<string | null> {
  if (!frame) return null;
  try {
    const directive: unknown = await frame.executeJavaScript(CSP_PROBE);
    return typeof directive === 'string' ? directive : null;
  } catch {
    return null;
  }
}

async function pageVisibility(window: BrowserWindow): Promise<string> {
  try {
    const state: unknown = await window.webContents.mainFrame.executeJavaScript(
      'document.visibilityState',
    );
    return typeof state === 'string' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

function windowState(window: BrowserWindow): string {
  if (window.isMinimized()) return 'minimized';
  return window.isVisible() ? 'shown' : 'hidden';
}

/** A condition that is met once `seconds` of video time have gone by while playing. */
function playedFor(seconds: number): (status: HostStatus) => boolean {
  let from: number | undefined;
  return (status) => {
    if (status.state !== 'playing') return false;
    from ??= status.videoTime;
    return status.videoTime - from >= seconds;
  };
}

export interface Smoke {
  onPlayerReport(report: PlayerReport): void;
  attach(window: BrowserWindow): void;
}

export function smokeOutputPath(): string | undefined {
  const path = process.env.KLIP_SMOKE_OUT;
  return path !== undefined && path !== '' ? path : undefined;
}

export function createSmoke(outFile: string): Smoke {
  const startedAt = Date.now();
  const listeners = new Set<(report: PlayerReport) => void>();
  let attached = false;
  /** macOS has reported the window as actually visible on screen at least once. */
  let seenOnScreen = false;
  let firstPlayingAtMs: number | undefined;
  let lastReport: PlayerReport | undefined;
  let everUnmuted = false;
  let reports = 0;
  let done = false;
  /** What happened when, in ms since start: the first thing to read when a run fails. */
  const timeline: [number, string][] = [];
  let lastState = '';
  const note = (what: string): void => {
    timeline.push([Date.now() - startedAt, what]);
  };

  /**
   * `failures` are checks that failed. `environment` lists reasons the run could not prove
   * anything; they only matter when nothing failed.
   */
  function finish(failures: string[], environment: string[], details: object): void {
    if (done) return;
    done = true;
    const outcome = failures.length > 0 ? 'fail' : environment.length > 0 ? 'inconclusive' : 'pass';
    const result = {
      outcome,
      failures,
      environment,
      app: getAppInfo(),
      msToFirstPlaying: firstPlayingAtMs === undefined ? null : firstPlayingAtMs - startedAt,
      ...details,
      everUnmuted,
      reports,
      lastReport: lastReport ?? null,
      timeline,
    };
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify(result, null, 2));
    app.exit(EXIT_CODE[outcome]);
  }

  /** Waits for a status that satisfies `condition`. A player error ends the wait early. */
  function until(condition: (status: HostStatus) => boolean, timeoutMs: number): Promise<Wait> {
    return new Promise((resolve) => {
      const settle = (result: Wait): void => {
        clearTimeout(timer);
        listeners.delete(listener);
        resolve(result);
      };
      const listener = (report: PlayerReport): void => {
        if (report.kind === 'error') settle('player-error');
        else if (condition(report.status)) settle('met');
      };
      const timer = setTimeout(() => {
        settle('timeout');
      }, timeoutMs);
      listeners.add(listener);
    });
  }

  async function run(window: BrowserWindow): Promise<void> {
    const failures: string[] = [];
    const environment: string[] = [];

    // 1. The embed plays, and silently.
    const started = await until(playedFor(REQUIRED_PROGRESS_SECONDS), START_TIMEOUT_MS);
    const visibility = await pageVisibility(window);
    if (started === 'player-error') failures.push('player-error');
    else if (started === 'timeout') {
      // An off-screen player is supposed to stay paused. That is not a failure of the app.
      if (visibility === 'visible' && seenOnScreen) failures.push('never-played');
      else environment.push('window-not-on-screen');
    }
    // The page calls itself visible even when the window was shown somewhere it cannot be
    // seen, so the operating system's word is needed before the rest means anything.
    if (!seenOnScreen && environment.length === 0) environment.push('window-never-on-screen');
    const audible = window.webContents.isCurrentlyAudible();
    if (audible) failures.push('window-is-audible');

    mkdirSync(dirname(outFile), { recursive: true });
    try {
      const image = await window.webContents.capturePage();
      writeFileSync(outFile.replace(/\.json$/, '.png'), image.toPNG());
    } catch {
      // A missing screenshot is not a failure.
    }

    // 2. Both pages run under a policy.
    const mainFrame = window.webContents.mainFrame;
    const hostFrame = mainFrame.frames.find((frame) => frame.url.startsWith(PLAYER_HOST_ORIGIN));
    const csp = { ui: await probeCsp(mainFrame), playerHost: await probeCsp(hostFrame) };
    if (csp.ui === null) failures.push('ui-page-has-no-csp');
    if (csp.playerHost === null) failures.push('player-host-has-no-csp');

    // 3. No background playback: off screen means paused.
    const offScreen: Record<
      string,
      { paused: Wait; playedMeanwhile: boolean; resumed: Wait; pageAfterwards: string }
    > = {};
    if (started === 'met') {
      const ways = [
        {
          name: 'hidden',
          leave: () => {
            window.hide();
          },
          comeBack: () => {
            window.showInactive();
          },
        },
        {
          name: 'minimized',
          leave: () => {
            window.minimize();
          },
          comeBack: () => {
            window.restore();
          },
        },
      ];
      for (const { name, leave, comeBack } of ways) {
        note(`smoke: make the window ${name}`);
        leave();
        const paused = await until((status) => status.state === 'paused', PAUSE_TIMEOUT_MS);
        const playedMeanwhile =
          (await until((status) => status.state === 'playing', STAY_PAUSED_MS)) === 'met';
        const pageMeanwhile = await pageVisibility(window);
        note(`smoke: bring it back (window ${windowState(window)}, page ${pageMeanwhile})`);
        comeBack();
        const resumed = await until(playedFor(1), RESUME_TIMEOUT_MS);
        const pageAfterwards = await pageVisibility(window);
        offScreen[name] = { paused, playedMeanwhile, resumed, pageAfterwards };
        if (paused !== 'met' || playedMeanwhile) failures.push(`kept-playing-while-${name}`);
        if (resumed !== 'met') {
          // Shown again, yet the page is hidden: macOS says the window cannot be seen.
          if (pageAfterwards === 'visible') failures.push(`did-not-resume-after-${name}`);
          else environment.push(`window-not-on-screen-after-${name}`);
        }
      }
    }

    if (everUnmuted) failures.push('player-was-unmuted');
    finish(failures, environment, {
      pageUrl: window.webContents.getURL(),
      visibility,
      seenOnScreen,
      audible,
      csp,
      offScreen,
    });
  }

  setTimeout(() => {
    finish(['hard-timeout'], [], {});
  }, HARD_TIMEOUT_MS);

  return {
    attach(window) {
      if (attached) return;
      attached = true;
      // Top-right corner, above other windows: a window that gets covered pauses by design,
      // and the person running this is probably using the rest of the screen.
      const { x, y, width } = screen.getPrimaryDisplay().workArea;
      window.setBounds({
        ...WINDOW_SIZE,
        x: x + width - WINDOW_SIZE.width - SCREEN_MARGIN,
        y: y + SCREEN_MARGIN,
      });
      window.setAlwaysOnTop(true);

      // On macOS these events follow what the window server says about the window, so the
      // first "show" is the operating system confirming that it can actually be seen.
      window.on('show', () => {
        seenOnScreen = true;
        note('window: show');
      });
      window.on('hide', () => {
        note('window: hide');
      });
      window.on('minimize', () => {
        note('window: minimize');
      });
      window.on('restore', () => {
        note('window: restore');
      });

      void run(window).catch((error: unknown) => {
        finish([`smoke-check-crashed: ${String(error)}`], [], {});
      });
    },
    onPlayerReport(report) {
      reports += 1;
      lastReport = report;
      if (report.kind === 'status') {
        if (!report.status.muted) everUnmuted = true;
        if (report.status.state === 'playing') firstPlayingAtMs ??= Date.now();
        if (report.status.state !== lastState) {
          lastState = report.status.state;
          note(`player: ${lastState} at ${report.status.videoTime.toFixed(2)} s`);
        }
      } else {
        note(`player: error ${report.code}`);
      }
      for (const listener of listeners) listener(report);
    },
  };
}

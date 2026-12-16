/**
 * Smoke check: start the app and prove, against the real YouTube player, the things most
 * likely to break without anyone noticing:
 *
 *   1. the embed plays (no error 153), muted, with time advancing
 *   2. both pages run under a Content-Security-Policy
 *   3. playback pauses while the window is hidden, minimized, or covered by another window,
 *      and resumes when it is back. Covered is the case the app knows only from macOS's
 *      `show`/`hide` events (docs/DECISIONS.md, D-015): nothing happens to the window itself,
 *      so this step is what proves that a `show` arrives when it can be seen again.
 *   4. a song with no video: the player stops and leaves the stage, a message takes its place,
 *      and the video plays again when there is one. The run's match controller
 *      (src/main/resolver/fixed.ts) is switched to "no video" and back for this.
 *   5. the store works in this build: better-sqlite3's native module loads (in a packaged app,
 *      from outside the asar, D-016) and a row written to the database file reads back
 *      (`src/main/store/probe.ts`). The app opens the store as it starts and hands the probe's
 *      result over with `onStore`; a probe that never arrives fails too.
 *
 * Nothing is read from Spotify in a smoke run: an ad-hoc signed build would ask for the "control
 * Spotify" permission after every rebuild (docs/DECISIONS.md, D-013). The app plays a made-up
 * song instead (src/main/now-playing/simulated.ts), the track the run's fixed match names, and
 * hands the check its controls with `onSong`, to play, pause and seek it as Spotify would be.
 *
 *   VIBES_SMOKE_OUT=/tmp/vibes-smoke.json  <the app>
 *
 * The sync lock's reports (src/shared/sync.ts) are kept in the result as `sync`, and each command
 * and change of phase is noted in the timeline; no check depends on them yet.
 *
 * The result is written as JSON with a screenshot next to it. Exit code 0: every check
 * passed. 2: a check failed. 3: inconclusive, because the window was not really on screen
 * (another Space, a full-screen app in front, a locked screen), which this check needs.
 * `scripts/smoke.mjs` runs it against the dev server, the built bundles, and the packaged .app.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  app,
  BaseWindow,
  screen,
  type BrowserWindow,
  type Rectangle,
  type WebFrameMain,
} from 'electron';
import { PLAYER_HOST_ORIGIN } from '@shared/app-identity';
import type { PlayerEventReport, PlayerReport } from '@shared/ipc';
import type { HostStatus } from '@shared/player-protocol';
import type { SyncPhase, SyncReport } from '@shared/sync';
import { getAppInfo } from './ipc';
import type { SongControl } from './now-playing/simulated';
import type { StoreProbe } from './store/probe';

/** Seconds of video that must go by while playing before playback counts as working. */
const REQUIRED_PROGRESS_SECONDS = 3;
const START_TIMEOUT_MS = 45_000;
const PAUSE_TIMEOUT_MS = 5_000;
/** How long playback has to stay paused while the window is off screen. */
const STAY_PAUSED_MS = 2_500;
const RESUME_TIMEOUT_MS = 6_000;
/** A video loaded again from nothing takes longer than one resumed. */
const RELOAD_TIMEOUT_MS = 15_000;
/** Safety net in case a step never settles. */
const HARD_TIMEOUT_MS = 120_000;
/**
 * The smoke window: small, but with room for a player larger than YouTube's recommended 480x270.
 * Of 480 px, 32 go to the title bar and 171 to the rows under the stage (src/renderer/src/
 * styles.css), which leaves a 277 px stage and a 492x277 player.
 */
const WINDOW_SIZE = { width: 640, height: 480 };
const SCREEN_MARGIN = 16;
/**
 * How far the cover reaches past the smoke window on every side (as far as the screen allows),
 * so that neither window's rounded corners can leave a gap.
 */
const COVER_MARGIN = 24;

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

function contains(outer: Rectangle, inner: Rectangle): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

/** `target` grown by COVER_MARGIN on every side, but kept on its display. */
function coverBounds(target: Rectangle): Rectangle {
  const display = screen.getDisplayMatching(target).bounds;
  const x = Math.max(display.x, target.x - COVER_MARGIN);
  const y = Math.max(display.y, target.y - COVER_MARGIN);
  const right = Math.min(display.x + display.width, target.x + target.width + COVER_MARGIN);
  const bottom = Math.min(display.y + display.height, target.y + target.height + COVER_MARGIN);
  return { x, y, width: right - x, height: bottom - y };
}

type ShowHide = 'show' | 'hide' | undefined;

/** One way of taking the window off screen, and what happened. */
interface OffScreenStep {
  paused: Wait;
  msToPaused: number | null;
  playedMeanwhile: boolean;
  /** Read just before bringing the window back. */
  meanwhile: { window: string; lastShowHide: ShowHide; page: string };
  resumed: Wait;
  /** From bringing it back to the first `playing` report. */
  msToPlaying: number | null;
  pageAfterwards: string;
  /** The smoke window's own events: ms since leaving, and since coming back. */
  windowEvents: { leave: [number, string][]; comeBack: [number, string][] };
}

/** What the UI page shows in the stage: the player, the message that stands in for it, or both. */
interface StageNow {
  /** Is the player's box out of the layout (`display: none`)? Null if the page has none. */
  playerHidden: boolean | null;
  message: boolean;
}

/** Runs inside the UI page (src/renderer/src/player/PlayerStage.tsx names the classes). */
const STAGE_PROBE = `(() => {
  const player = document.querySelector('.stage .player');
  return {
    playerHidden: player === null ? null : getComputedStyle(player).display === 'none',
    message: document.querySelector('.stage .stage-message') !== null,
  };
})()`;

async function stageNow(window: BrowserWindow): Promise<StageNow> {
  return (await window.webContents.executeJavaScript(STAGE_PROBE)) as StageNow;
}

/** What happened when the song's video was taken away and given back. */
interface NoVideoStep {
  stopped: Wait;
  msToStopped: number | null;
  playedMeanwhile: boolean;
  stateMeanwhile: string | null;
  stageMeanwhile: StageNow;
  resumed: Wait;
  stageAfterwards: StageNow;
}

export interface Smoke {
  onPlayerReport(report: PlayerReport): void;
  /** The switch on the smoke run's match: "this song has no video", and back. */
  onMatch(control: { setHasVideo(hasVideo: boolean): void }): void;
  /** The made-up song the run plays instead of Spotify's: play, pause, seek, where it is. */
  onSong(control: SongControl): void;
  attach(window: BrowserWindow): void;
  /** What the store probe found when the app opened its store. */
  onStore(probe: StoreProbe): void;
}

export function smokeOutputPath(): string | undefined {
  const path = process.env.VIBES_SMOKE_OUT;
  return path !== undefined && path !== '' ? path : undefined;
}

export function createSmoke(outFile: string): Smoke {
  const startedAt = Date.now();
  /** Hear every report about the player (statuses and errors), not the sync lock's. */
  const listeners = new Set<(report: PlayerEventReport) => void>();
  let attached = false;
  /** macOS has reported the window as actually visible on screen at least once. */
  let seenOnScreen = false;
  /**
   * The last of the window's `show` and `hide` events, which is what the app goes by: it plays
   * only while this is `show` (src/main/window-shown.ts; docs/DECISIONS.md, D-015).
   */
  let lastShowHide: ShowHide;
  /** Reads it fresh: event listeners change it while `run` awaits, which narrowing cannot see. */
  const showHideNow = (): ShowHide => lastShowHide;
  /** The smoke window's show/hide/minimize/restore events, with Date.now() at each. */
  const windowEvents: [number, string][] = [];
  /**
   * The window that covers the smoke window in the "covered" step. A BaseWindow, so it has no
   * web contents: it loads nothing, and `BrowserWindow.getAllWindows()` (second-instance,
   * now-playing pushes) never returns it. It must be gone before the app exits.
   */
  let cover: BaseWindow | undefined;
  let firstPlayingAtMs: number | undefined;
  /** The last status or error: the sync lock's reports are kept apart, in `sync`. */
  let lastReport: PlayerEventReport | undefined;
  let everUnmuted = false;
  let reports = 0;
  /**
   * What the sync lock reported (src/shared/sync.ts): how many reports, the last, and the drift
   * of each that was sent while it was locked. Recorded for whoever reads the result; no check
   * depends on it.
   */
  const sync = { reports: 0, last: null as SyncReport | null, lockedDriftMs: [] as number[] };
  let lastSyncPhase: SyncPhase | undefined;
  let storeProbe: StoreProbe | undefined;
  let matchControl: { setHasVideo(hasVideo: boolean): void } | undefined;
  let songControl: SongControl | undefined;
  let done = false;
  /** What happened when, in ms since start: the first thing to read when a run fails. */
  const timeline: [number, string][] = [];
  let lastState = '';
  const note = (what: string): void => {
    timeline.push([Date.now() - startedAt, what]);
  };

  /**
   * Puts an opaque window over the smoke window: larger on every side, on a higher level than
   * the smoke window's always-on-top one, without taking focus or activating the app.
   */
  function openCover(window: BrowserWindow): { window: Rectangle; cover: Rectangle } {
    const target = window.getBounds();
    const opened = new BaseWindow({
      ...coverBounds(target),
      show: false,
      frame: false,
      roundedCorners: false,
      hasShadow: false,
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      backgroundColor: '#000000',
      title: 'vibes smoke cover',
    });
    cover = opened;
    opened.setAlwaysOnTop(true, 'screen-saver');
    opened.on('show', () => {
      note('cover: show');
    });
    opened.on('hide', () => {
      note('cover: hide');
    });
    opened.on('closed', () => {
      note('cover: closed');
    });
    opened.showInactive();
    const bounds = { window: target, cover: opened.getBounds() };
    note(`smoke: cover ${JSON.stringify(bounds.cover)} over ${JSON.stringify(bounds.window)}`);
    return bounds;
  }

  function closeCover(): void {
    if (cover !== undefined && !cover.isDestroyed()) cover.destroy();
    cover = undefined;
  }

  /** Keeps what the sync lock reports, and notes each command and change of phase. */
  function onSyncReport(report: SyncReport): void {
    sync.reports += 1;
    sync.last = report;
    if (report.phase === 'locked' && report.driftMs !== null) {
      sync.lockedDriftMs.push(report.driftMs);
    }
    const { command } = report;
    if (command !== null) {
      const where = command.seconds === null ? '' : ` ${command.seconds.toFixed(2)} s`;
      note(`sync: ${command.type}${where} (${command.reason})`);
    }
    if (report.phase !== lastSyncPhase) {
      lastSyncPhase = report.phase;
      note(`sync: ${report.phase}`);
    }
  }

  /**
   * `failures` are checks that failed. `environment` lists reasons the run could not prove
   * anything; they only matter when nothing failed.
   */
  function finish(failures: string[], environment: string[], details: object): void {
    if (done) return;
    done = true;
    closeCover();
    const outcome = failures.length > 0 ? 'fail' : environment.length > 0 ? 'inconclusive' : 'pass';
    const result = {
      outcome,
      failures,
      environment,
      app: getAppInfo(),
      store: storeProbe ?? null,
      msToFirstPlaying: firstPlayingAtMs === undefined ? null : firstPlayingAtMs - startedAt,
      // Where the made-up song was as the result was written, to set beside `lastReport`.
      songPosition: songControl?.position() ?? null,
      ...details,
      everUnmuted,
      reports,
      lastReport: lastReport ?? null,
      sync,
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
      const listener = (report: PlayerEventReport): void => {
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
    // seen, so the operating system's word is needed before the rest means anything. Since
    // D-015 the app itself waits for that word: it may play only after macOS has sent the
    // window a `show` event. So a player that started without one played while it was not
    // allowed to, which is a failure; otherwise a window never seen on screen proves nothing.
    if (!seenOnScreen) {
      if (started === 'met') failures.push('played-while-never-on-screen');
      else if (environment.length === 0) environment.push('window-never-on-screen');
    }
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
    const offScreen: Record<string, OffScreenStep> = {};
    const covering: { window: Rectangle; cover: Rectangle; coversIt: boolean }[] = [];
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
        {
          // Nothing happens to the smoke window itself: another window goes over it and away.
          name: 'covered',
          leave: () => {
            const bounds = openCover(window);
            const coversIt = contains(bounds.cover, bounds.window);
            covering.push({ ...bounds, coversIt });
            if (!coversIt) environment.push('cover-did-not-cover-the-window');
          },
          comeBack: closeCover,
        },
      ];
      const eventsSince = (from: number, to = Infinity): [number, string][] =>
        windowEvents
          .filter(([at]) => at >= from && at < to)
          .map(([at, event]) => [at - from, event]);

      for (const { name, leave, comeBack } of ways) {
        // A step proves something only if the window starts it on screen. After an earlier
        // step left it off screen (already reported), the rest would prove nothing.
        if (showHideNow() !== 'show' || (await pageVisibility(window)) !== 'visible') {
          environment.push(`window-not-on-screen-before-${name}`);
          break;
        }

        note(`smoke: make the window ${name}`);
        const leftAt = Date.now();
        leave();
        const paused = await until((status) => status.state === 'paused', PAUSE_TIMEOUT_MS);
        const msToPaused = paused === 'met' ? Date.now() - leftAt : null;
        const playedMeanwhile =
          (await until((status) => status.state === 'playing', STAY_PAUSED_MS)) === 'met';
        const meanwhile = {
          window: windowState(window),
          lastShowHide: showHideNow(),
          page: await pageVisibility(window),
        };
        note(
          `smoke: bring it back (window ${meanwhile.window}, last show/hide ` +
            `${meanwhile.lastShowHide ?? 'none'}, page ${meanwhile.page})`,
        );

        const cameBackAt = Date.now();
        comeBack();
        const firstPlaying = until((status) => status.state === 'playing', RESUME_TIMEOUT_MS).then(
          (wait) => (wait === 'met' ? Date.now() - cameBackAt : null),
        );
        const resumed = await until(playedFor(1), RESUME_TIMEOUT_MS);
        const msToPlaying = await firstPlaying;
        const pageAfterwards = await pageVisibility(window);
        offScreen[name] = {
          paused,
          msToPaused,
          playedMeanwhile,
          meanwhile,
          resumed,
          msToPlaying,
          pageAfterwards,
          windowEvents: {
            leave: eventsSince(leftAt, cameBackAt),
            comeBack: eventsSince(cameBackAt),
          },
        };

        if (paused !== 'met' || playedMeanwhile) {
          // A cover that neither macOS nor the page noticed leaves the app nothing to go by:
          // the test's cover did not work, which says nothing about the app.
          const noticed =
            meanwhile.lastShowHide !== 'show' ||
            meanwhile.page !== 'visible' ||
            meanwhile.window !== 'shown';
          if (name === 'covered' && !noticed) environment.push('cover-not-noticed-by-macos');
          else failures.push(`kept-playing-while-${name}`);
        }
        if (resumed !== 'met') {
          // Shown again, yet the page is hidden, or the window's last show/hide event is not
          // `show`: macOS says the window cannot be seen, and the app is right not to play
          // (D-015). Only when both say it can be seen is not playing a failure.
          if (pageAfterwards === 'visible' && showHideNow() === 'show') {
            failures.push(`did-not-resume-after-${name}`);
          } else if (name === 'covered' && pageAfterwards === 'visible') {
            // Uncovering changed nothing about the window, it was on screen before, and the
            // page says it is on screen again: macOS sent no `show`. That is the way the app's
            // rule can leave the video stopped for good (D-015), so it is a failure.
            failures.push('no-show-after-covered');
          } else {
            environment.push(`window-not-on-screen-after-${name}`);
          }
        }
      }
    }

    // 4. A song with no video: the player stops and leaves the stage, a message takes its place
    // (the two are never on screen together), and the video plays again when there is one.
    let noVideo: NoVideoStep | null = null;
    if (started === 'met' && matchControl !== undefined) {
      const playing = await until((status) => status.state === 'playing', RESUME_TIMEOUT_MS);
      if (playing === 'met') {
        note('smoke: the song has no video');
        const takenAt = Date.now();
        matchControl.setHasVideo(false);
        const stopped = await until((status) => status.state !== 'playing', PAUSE_TIMEOUT_MS);
        const msToStopped = stopped === 'met' ? Date.now() - takenAt : null;
        const playedMeanwhile =
          (await until((status) => status.state === 'playing', STAY_PAUSED_MS)) === 'met';
        const stateMeanwhile = lastReport?.kind === 'status' ? lastReport.status.state : null;
        const stageMeanwhile = await stageNow(window);

        note('smoke: the song has its video again');
        matchControl.setHasVideo(true);
        const resumed = await until(playedFor(1), RELOAD_TIMEOUT_MS);
        const stageAfterwards = await stageNow(window);
        noVideo = {
          stopped,
          msToStopped,
          playedMeanwhile,
          stateMeanwhile,
          stageMeanwhile,
          resumed,
          stageAfterwards,
        };

        if (stopped !== 'met' || playedMeanwhile) failures.push('kept-playing-with-no-video');
        if (stageMeanwhile.playerHidden !== true) failures.push('player-shown-with-no-video');
        if (!stageMeanwhile.message) failures.push('no-message-with-no-video');
        if (resumed !== 'met') {
          // The same reasoning as after the off-screen steps: only a window macOS says can be
          // seen has to play.
          if ((await pageVisibility(window)) === 'visible' && showHideNow() === 'show') {
            failures.push('did-not-play-when-the-video-came-back');
          } else {
            environment.push('window-not-on-screen-after-no-video');
          }
        }
        if (stageAfterwards.playerHidden !== false) failures.push('player-hidden-with-a-video');
        if (stageAfterwards.message) failures.push('message-shown-over-a-video');
      } else {
        environment.push('not-playing-before-no-video');
      }
    }

    // 5. The store works in this build. Whatever the window did, this proves or fails alone.
    if (storeProbe === undefined) failures.push('store-not-opened');
    else if (!storeProbe.ok) failures.push('store-failed');

    if (everUnmuted) failures.push('player-was-unmuted');
    finish(failures, environment, {
      pageUrl: window.webContents.getURL(),
      visibility,
      seenOnScreen,
      audible,
      csp,
      offScreen,
      cover: covering.at(0) ?? null,
      noVideo,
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
      const record = (event: string): void => {
        windowEvents.push([Date.now(), event]);
        note(`window: ${event}`);
      };
      window.on('show', () => {
        seenOnScreen = true;
        lastShowHide = 'show';
        record('show');
      });
      window.on('hide', () => {
        lastShowHide = 'hide';
        record('hide');
      });
      window.on('minimize', () => {
        record('minimize');
      });
      window.on('restore', () => {
        record('restore');
      });

      void run(window).catch((error: unknown) => {
        finish([`smoke-check-crashed: ${String(error)}`], [], {});
      });
    },
    onPlayerReport(report) {
      if (report.kind === 'sync') {
        onSyncReport(report.report);
        return;
      }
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
    onMatch(control) {
      matchControl = control;
    },
    onSong(control) {
      songControl = control;
    },
    onStore(probe) {
      storeProbe = probe;
      note(`store: ${probe.ok ? 'ok' : `failed (${probe.problem ?? 'unknown'})`}`);
    },
  };
}

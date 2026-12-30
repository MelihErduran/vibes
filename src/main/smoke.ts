/**
 * Smoke check: start the app and prove, against the real YouTube player, the things most
 * likely to break without anyone noticing:
 *
 *   1. the embed plays (no error 153), muted, with time advancing
 *   2. both pages run under a Content-Security-Policy
 *   3. the sync lock (src/renderer/src/sync/) holds the video to the song: after the first play
 *      it reaches `locked`, and the drift stays under the brief's 150 ms
 *   4. playback pauses while the window is hidden, minimized, or covered by another window,
 *      and resumes, in step with the song again, when it is back. Covered is the case the app
 *      knows only from macOS's `show`/`hide` events (docs/DECISIONS.md, D-015): nothing happens
 *      to the window itself, so this step is what proves that a `show` arrives when it can be
 *      seen again.
 *   5. a song with no video: the player stops and leaves the stage, a message takes its place,
 *      and the video plays again, in step, when there is one. The run's match controller
 *      (src/main/resolver/fixed.ts) is switched to "no video" and back for this.
 *   6. the lock follows the song: a pause (the video pauses on the song's frame, and plays on
 *      with it), a seek far forward and one back, a nudge of +1 s, three of +0.1 s (which must
 *      not take a seek) and "Reset" pressed in the window as a person would, and a video that ends before the song (it is stopped before
 *      YouTube's end, the message takes its place, and a seek back brings it again). The end is
 *      reached by setting the match's offset so that the 22-minute video ends a few seconds
 *      ahead of the four-minute song; the offset is put back afterwards.
 *   7. the mini player and back (src/main/view.ts): the video plays on in the same player,
 *      whole and no smaller than YouTube allows. Full screen only with `VIBES_SMOKE_FULL=1`
 *      (`npm run smoke -- dev --full`), because it takes the display from whoever runs this for
 *      about 20 seconds. The page is laid out as on a 16:9 display, whatever the display: the
 *      strip goes by itself and is back when the mouse moves, over the foot of the player, which
 *      stays exactly where it is (D-074). The player never takes the mouse there, or YouTube's
 *      title and logo would come with it; in the normal window it does. A strip that always shows
 *      has room of its own, and the video plays on while the player gives way for it and grows
 *      back. As on a 16:10 display, the strip lies under the player, until the player is to fill
 *      the display (D-075): then it covers it, still 16:9 and in the middle, and stays where it is
 *      as the strip goes.
 *   8. the store works in this build: better-sqlite3's native module loads (in a packaged app,
 *      from outside the asar, D-016) and a row written to the database file reads back
 *      (`src/main/store/probe.ts`). The app opens the store as it starts and hands the probe's
 *      result over with `onStore`; a probe that never arrives fails too.
 *
 * Nothing is read from Spotify in a smoke run: an ad-hoc signed build would ask for the "control
 * Spotify" permission after every rebuild (docs/DECISIONS.md, D-013). The app plays a made-up
 * song instead (src/main/now-playing/simulated.ts), the track the run's fixed match names, and
 * hands the check its controls with `onSong`, to play, pause and seek it as Spotify would be.
 * Because the check plays the song, it knows where the song really is, and it works out where
 * the video is against it without taking the lock's word (smoke-sync.ts). The lock's steps are
 * run from smoke-lock.ts, and what the check reads from the pages is in smoke-probes.ts.
 *
 *   VIBES_SMOKE_OUT=/tmp/vibes-smoke.json  <the app>
 *
 * The result is written as JSON with a screenshot next to it. The lock's numbers for each step
 * (time to in step and to `locked`, the true drift and the lock's own, its commands) are in
 * `lock`, and every report it sent is counted in `sync`. Exit code 0: every check passed. 2: a
 * check failed. 3: inconclusive, because the window was not really on screen (another Space, a
 * full-screen app in front, a locked screen), which this check needs, or because the network
 * was too slow to tell the lock's doing from its own (smoke-sync.ts says how that is decided).
 *
 * A step after the first play in which the player waited for YouTube is inconclusive, whichever
 * it is (`waitedForYouTube`). Three things about a waiting player still fail the run (D-081): the
 * lock does not send a load again in time that YouTube never answered, the last load is still not
 * answered after every retry, and the video never plays in the first place. The last two could be
 * the network, but an app that can no longer play a video looks just the same.
 *
 * `scripts/smoke.mjs` runs it against the dev server, the built bundles, and the packaged .app.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { app, BaseWindow, screen, type BrowserWindow, type Rectangle } from 'electron';
import { PLAYER_HOST_ORIGIN } from '@shared/app-identity';
import type { PlayerEventReport, PlayerReport } from '@shared/ipc';
import type { HostStatus, PlayerState } from '@shared/player-protocol';
import type { SyncPhase, SyncReport } from '@shared/sync';
import type { ViewMode } from '@shared/view';
import { getAppInfo } from './ipc';
import type { SongControl } from './now-playing/simulated';
import { createLockCheck, type SmokeMatch } from './smoke-lock';
import type { ViewController } from './view';
import {
  contains,
  coverBounds,
  pageVisibility,
  playerBox,
  type PlayerBox,
  probeCsp,
  sameBox,
  shapePage,
  stageNow,
  stripNow,
  type StripNow,
  windowState,
  type StageNow,
} from './smoke-probes';
import { judgeInterruptions } from './smoke-sync';
import type { StoreProbe } from './store/probe';
import type { SyncSettingsOwner } from './sync-settings';

export type { SmokeMatch } from './smoke-lock';

/** Seconds of video that must go by while playing before playback counts as working. */
const REQUIRED_PROGRESS_SECONDS = 3;
const START_TIMEOUT_MS = 45_000;
const PAUSE_TIMEOUT_MS = 5_000;
/** How long playback has to stay paused while the window is off screen. */
const STAY_PAUSED_MS = 2_500;
const RESUME_TIMEOUT_MS = 6_000;
/** A video loaded again from nothing takes longer than one resumed. */
const RELOAD_TIMEOUT_MS = 15_000;
/**
 * Safety net in case a step never settles. A run that passes takes about 80 s; this leaves room
 * for one whose waits run out on a slow network, which still ends by its own verdicts: about 135 s
 * without a video from the fifth step on, half a minute if the first came late, and the wait for
 * a load at the end (`judgeLoads`).
 */
const HARD_TIMEOUT_MS = 210_000;
const FULL_SCREEN_EXTRA_MS = 45_000;
/** The strip's longest stay in full screen, and time for macOS to get there. */
const STRIP_GONE_TIMEOUT_MS = 12_000;
/** For the page to lay itself out again, and the strip's fade (250 ms). */
const RELAYOUT_MS = 400;
/**
 * The smoke window: small, but with room for a player larger than YouTube's recommended 480x270.
 * Of 500 px, 164 go to the rows around the player and 53 to the debug panel, if it shows
 * (src/renderer/src/styles.css): the player is at least 503x283.
 */
const WINDOW_SIZE = { width: 640, height: 500 };
const SCREEN_MARGIN = 16;

const EXIT_CODE = { pass: 0, fail: 2, inconclusive: 3 } as const;

type Wait = 'met' | 'timeout' | 'player-error';

/** A condition that is met once `seconds` of video time have gone by while playing. */
function playedFor(seconds: number): (status: HostStatus) => boolean {
  let from: number | undefined;
  return (status) => {
    if (status.state !== 'playing') return false;
    from ??= status.videoTime;
    return status.videoTime - from >= seconds;
  };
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

/** Full screen: the strip's comings and goings, and what the player makes of them. */
interface FullStep extends ViewStep {
  /** As on a 16:9 display: where the player is with the strip shown, and with it gone. */
  playerWithStrip: Rectangle | null;
  playerWithoutStrip: Rectangle | null;
  /** The player was somewhere else, or another size, at any look in between. */
  playerMoved: boolean;
  /** In the normal window, just before; and at any look in full screen. */
  playerTakesMouseBefore: boolean;
  playerTakesMouse: boolean;
  /** The strip that comes and goes lay over the foot of the player each time it was seen. */
  stripOverPlayer: boolean;
  stripWent: boolean;
  stripCameBack: boolean;
  /** The strip that always shows: the player beside it, whole, and never under it. */
  playerWithStripThatStays: PlayerBox | null;
  roomForStripThatStays: boolean;
  /** As on a 16:10 display: the strip is in the bar under the player. */
  stripUnderPlayer: boolean;
  /** The same with the player filling the display. */
  playerThatFills: PlayerBox | null;
  filled: boolean;
  /** States other than `playing` while the player changed its size, with the video's time. */
  interruptions: [PlayerState, number][];
}

/** The window in another view, with the video playing. */
interface ViewStep {
  mode: ViewMode;
  played: Wait;
  player: PlayerBox | null;
  window: Rectangle;
}

export interface Smoke {
  onPlayerReport(report: PlayerReport): void;
  /**
   * The run's match: the switch for "this song has no video", and back, and its offset, which
   * the check sets to reach the video's end and reads to know where the video should be.
   */
  onMatch(control: SmokeMatch): void;
  /** The made-up song the run plays instead of Spotify's: play, pause, seek, where it is. */
  onSong(control: SongControl): void;
  /** The app's sync settings, for the output latency in force. */
  onSyncSettings(settings: Pick<SyncSettingsOwner, 'current'>): void;
  /** Normal window or mini player. */
  onView(view: ViewController): void;
  attach(window: BrowserWindow): void;
  /** What the store probe found when the app opened its store. */
  onStore(probe: StoreProbe): void;
}

export function smokeOutputPath(): string | undefined {
  const path = process.env.VIBES_SMOKE_OUT;
  return path !== undefined && path !== '' ? path : undefined;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function createSmoke(outFile: string): Smoke {
  const tryFullScreen = process.env.VIBES_SMOKE_FULL === '1';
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
   * of each that was sent while it was locked. The checks go by `lock`, where the check's own
   * drift is set beside the lock's for each step.
   */
  const sync = { reports: 0, last: null as SyncReport | null, lockedDriftMs: [] as number[] };
  /** Videos loaded into the player so far, each once however often it was sent. */
  let loads = 0;
  /** Moves of the mouse made by the check. */
  let mouseMoves = 0;
  let lastSyncPhase: SyncPhase | undefined;
  let storeProbe: StoreProbe | undefined;
  let matchControl: SmokeMatch | undefined;
  let songControl: SongControl | undefined;
  let syncSettings: Pick<SyncSettingsOwner, 'current'> | undefined;
  let view: ViewController | undefined;
  let done = false;
  /** What happened when, in ms since start: the first thing to read when a run fails. */
  const timeline: [number, string][] = [];
  let lastState = '';
  const note = (what: string): void => {
    timeline.push([Date.now() - startedAt, what]);
  };
  /**
   * `failures` are checks that failed. `environment` lists reasons the run could not prove
   * anything; they only matter when nothing failed. `details` is what the steps found, kept as
   * they go, so that a run cut short by the hard timeout still says how far it got.
   */
  const failures: string[] = [];
  const environment: string[] = [];
  const details: Record<string, unknown> = { offScreen: {}, cover: null, noVideo: null };

  async function onScreenNow(window: BrowserWindow): Promise<boolean> {
    return showHideNow() === 'show' && (await pageVisibility(window)) === 'visible';
  }

  const lock = createLockCheck({
    note,
    failures,
    environment,
    onScreenNow,
    hiddenSince: (from) => windowEvents.some(([at, event]) => at >= from && event === 'hide'),
    song: () => songControl,
    match: () => matchControl,
    latencySeconds: () => syncSettings?.current().outputLatencySeconds ?? 0,
  });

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
      // One sent again for want of an answer (D-081) is the network's doing, not the view's.
      if (command.type === 'load' && command.reason !== 'stalled') loads += 1;
      const where = command.seconds === null ? '' : ` ${command.seconds.toFixed(2)} s`;
      note(`sync: ${command.type}${where} (${command.reason})`);
    }
    if (report.phase !== lastSyncPhase) {
      lastSyncPhase = report.phase;
      note(`sync: ${report.phase}`);
    }
    lock.report(report);
  }

  /**
   * Whether a video that did not play in a step since `from` was waiting for YouTube. The run then
   * proves nothing about the step, as in the lock's own (smoke-sync.ts), and says so. What the app
   * has to do about it, sending the load again, is judged at the end (`lock.judgeLoads`).
   */
  function blamedOnTheNetwork(wait: Wait, from: number, step: string): boolean {
    if (wait !== 'timeout' || !lock.waited(from, 'playing')) return false;
    environment.push(`slow-network-${step}`);
    return true;
  }

  /** Writes the result, with whatever the steps found so far, and ends the app. */
  function finish(): void {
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
      everEnded: lock.everEnded(),
      reports,
      lastReport: lastReport ?? null,
      lock: lock.result,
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

  /** Next to the result, under its name with another ending. A missing one is not a failure. */
  async function takePicture(window: BrowserWindow, ending: string): Promise<void> {
    mkdirSync(dirname(outFile), { recursive: true });
    try {
      const image = await window.webContents.capturePage();
      writeFileSync(outFile.replace(/\.json$/, ending), image.toPNG());
    } catch {
      // The run goes on without it.
    }
  }

  /** Looks at the strip until it is shown, or not, as `wanted`, and hands on what it sees. */
  async function untilStrip(
    window: BrowserWindow,
    wanted: boolean,
    timeoutMs: number,
    seen: (strip: StripNow | null) => void,
  ): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const strip = await stripNow(window);
      seen(strip);
      if (strip?.shown === wanted) return true;
      await delay(100);
    }
    return false;
  }

  /**
   * Moves the mouse near the middle of the page, to another place each time: the page ignores a
   * move to where the mouse was on the screen, which has to be given for that.
   */
  function moveMouse(window: BrowserWindow): void {
    const { x, y, width, height } = window.getContentBounds();
    mouseMoves += 1;
    const at = { x: Math.round(width / 2) + 10 * mouseMoves, y: Math.round(height / 2) };
    window.webContents.sendInputEvent({
      type: 'mouseMove',
      ...at,
      globalX: x + at.x,
      globalY: y + at.y,
    });
  }

  async function fullScreen(window: BrowserWindow, controller: ViewController): Promise<void> {
    note('smoke: full screen');
    const startedStepAt = Date.now();
    const loadsBefore = loads;
    const before = await stripNow(window);
    // A run that was cut short may have left them on.
    controller.setStripStays(false);
    controller.setFullVideo('fit');
    // With more displays than one, the controller may ask which: a menu, and nobody to answer it.
    // The window then goes full screen where it is, as with the green button.
    if (controller.current().manyDisplays) window.setFullScreen(true);
    else controller.setMode('full');
    const played = await until(playedFor(2), RESUME_TIMEOUT_MS);
    // macOS hides the window for about half a second while it moves it to a Space of its own, so
    // only what happens once the video plays there says that somebody left it.
    const settledAt = played === 'met' ? Date.now() : startedStepAt;
    const waitedToPlay = blamedOnTheNetwork(played, startedStepAt, 'in-full-window');
    const step: FullStep = {
      mode: controller.current().mode,
      played,
      player: await playerBox(window),
      window: window.getBounds(),
      playerWithStrip: null,
      playerWithoutStrip: null,
      playerMoved: false,
      playerTakesMouseBefore: before?.playerTakesMouse === true,
      playerTakesMouse: false,
      stripOverPlayer: true,
      stripWent: false,
      stripCameBack: false,
      playerWithStripThatStays: null,
      roomForStripThatStays: true,
      stripUnderPlayer: false,
      playerThatFills: null,
      filled: false,
      interruptions: [],
    };
    details.fullScreen = step;
    if (step.mode !== 'full') {
      // Another app's full screen, or a display macOS will not give: nothing is proved.
      environment.push('no-full-screen');
      return;
    }

    await shapePage(window, 16 / 9);
    await delay(RELAYOUT_MS);
    moveMouse(window);
    /** Where the player was first seen, which is where it has to stay. */
    let player: Rectangle | null = null;
    const look = (strip: StripNow | null): void => {
      if (strip === null) return;
      if (strip.playerTakesMouse) step.playerTakesMouse = true;
      player ??= strip.player;
      if (!sameBox(player, strip.player)) step.playerMoved = true;
      if (strip.shown) {
        step.playerWithStrip = strip.player;
        if (!strip.overPlayer) step.stripOverPlayer = false;
      } else step.playerWithoutStrip = strip.player;
    };
    const shownFirst = await untilStrip(window, true, 1_000, look);
    step.stripWent = await untilStrip(window, false, STRIP_GONE_TIMEOUT_MS, look);
    moveMouse(window);
    step.stripCameBack = await untilStrip(window, true, 1_000, look);

    const listener = (report: PlayerEventReport): void => {
      if (report.kind !== 'status' || report.status.state === 'playing') return;
      step.interruptions.push([report.status.state, report.status.videoTime]);
    };
    const resizedAt = Date.now();
    listeners.add(listener);
    for (const stays of [true, false, true, false]) {
      controller.setStripStays(stays);
      await delay(1_200);
      const strip = await stripNow(window);
      if (!stays) look(strip);
      else {
        const box = await playerBox(window);
        step.playerWithStripThatStays = box;
        if (strip?.shown !== true || strip.overPlayer || box?.whole !== true) {
          step.roomForStripThatStays = false;
        }
      }
    }

    await shapePage(window, 16 / 10);
    await delay(RELAYOUT_MS);
    moveMouse(window);
    const overWithBar: StripNow[] = [];
    step.stripUnderPlayer = await untilStrip(window, true, 1_000, (strip) => {
      if (strip?.overPlayer === true) overWithBar.push(strip);
    });

    controller.setFullVideo('fill');
    await delay(1_200);
    moveMouse(window);
    const whileFilled: StripNow[] = [];
    const lookFilled = (strip: StripNow | null): void => {
      if (strip === null) return;
      if (strip.playerTakesMouse) step.playerTakesMouse = true;
      whileFilled.push(strip);
    };
    const shownFilled = await untilStrip(window, true, 1_000, lookFilled);
    const filling = await playerBox(window);
    step.playerThatFills = filling;
    await takePicture(window, '-full.png');
    const wentFilled = await untilStrip(window, false, STRIP_GONE_TIMEOUT_MS, lookFilled);
    const [firstFilled] = whileFilled;
    step.filled =
      shownFilled &&
      wentFilled &&
      filling?.covers === true &&
      Math.abs(filling.width / filling.height - 16 / 9) < 0.01 &&
      whileFilled.every(
        ({ shown, overPlayer, player: now }) =>
          shown === overPlayer && firstFilled !== undefined && sameBox(now, firstFilled.player),
      );
    controller.setFullVideo('fit');
    await delay(1_200);
    listeners.delete(listener);
    const waitedWhileResized = lock.waited(resizedAt, 'playing');
    await shapePage(window, null);

    // Someone switched to another Space or minimized the window: the player paused, as it must.
    const left = windowEvents.some(([at, event]) => at >= settledAt && event === 'hide');
    if (left || !(await onScreenNow(window))) {
      environment.push('window-not-on-screen-in-full-window');
    } else {
      if (played !== 'met' && !waitedToPlay) failures.push('did-not-play-in-full-window');
      const verdict = judgeInterruptions(
        step.interruptions.map(([state]) => state),
        waitedWhileResized,
      );
      failures.push(...verdict.failures);
      environment.push(...verdict.environment);
      // These go by what the strip did, and that waits while macOS has the window hidden.
      if (!shownFirst || !step.stripUnderPlayer) failures.push('strip-did-not-show');
      if (!step.stripWent) failures.push('strip-stayed-in-full-screen');
      if (!step.stripCameBack) failures.push('strip-did-not-come-back');
      if (overWithBar.length > 0) failures.push('strip-over-player-with-a-bar-under-it');
      if (!step.filled) failures.push('player-did-not-fill-the-display');
    }
    if (step.player?.whole !== true) failures.push('player-not-whole-in-full-window');
    if (step.playerMoved) failures.push('player-moved-for-the-strip');
    if (!step.playerTakesMouseBefore) failures.push('player-does-not-take-the-mouse');
    if (step.playerTakesMouse) failures.push('player-takes-the-mouse-in-full-screen');
    if (!step.stripOverPlayer) failures.push('strip-not-over-the-foot-of-the-player');
    if (!step.roomForStripThatStays) failures.push('no-room-for-a-strip-that-stays');
    if (loads !== loadsBefore) failures.push('player-reloaded-for-full-window');

    note('smoke: out of full screen');
    await new Promise<void>((resolve) => {
      controller.leaveFullThen(resolve);
    });
  }

  async function run(window: BrowserWindow): Promise<void> {
    // 1. The embed plays, and silently.
    const started = await until(playedFor(REQUIRED_PROGRESS_SECONDS), START_TIMEOUT_MS);
    const visibility = await pageVisibility(window);
    if (started === 'player-error') failures.push('player-error');
    else if (started === 'timeout') {
      // An off-screen player is supposed to stay paused. That is not a failure of the app. A
      // player that waited for YouTube all along is one, unlike in every later step: nothing has
      // shown yet that this build can play at all. One that cannot, because its policy keeps out
      // a host of YouTube's for example, waits in just the same way, on every try.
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
    Object.assign(details, {
      pageUrl: window.webContents.getURL(),
      visibility,
      seenOnScreen,
      audible,
    });

    await takePicture(window, '.png');

    // 2. Both pages run under a policy.
    const mainFrame = window.webContents.mainFrame;
    const hostFrame = mainFrame.frames.find((frame) => frame.url.startsWith(PLAYER_HOST_ORIGIN));
    const csp = { ui: await probeCsp(mainFrame), playerHost: await probeCsp(hostFrame) };
    details.csp = csp;
    if (csp.ui === null) failures.push('ui-page-has-no-csp');
    if (csp.playerHost === null) failures.push('player-host-has-no-csp');

    // 3. The lock: from the first play (whose load came before), it reaches `locked`, and the
    // video stays in step with the song for a few seconds.
    if (started === 'met') await lock.start(window);

    // 4. No background playback: off screen means paused. Back on screen, in step again.
    const offScreen: Record<string, OffScreenStep> = {};
    details.offScreen = offScreen;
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
            details.cover = { ...bounds, coversIt };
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
        // A player that waits for YouTube has nothing to pause, and does not always say `paused`.
        // It must not play off screen all the same.
        const nothingToPause =
          paused === 'timeout' && !playedMeanwhile && lock.waited(leftAt, 'paused');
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
          else if (nothingToPause) environment.push(`slow-network-while-${name}`);
          else failures.push(`kept-playing-while-${name}`);
        }
        if (resumed !== 'met') {
          // Shown again, yet the page is hidden, or the window's last show/hide event is not
          // `show`: macOS says the window cannot be seen, and the app is right not to play
          // (D-015). Only when both say it can be seen is not playing a failure.
          if (pageAfterwards === 'visible' && showHideNow() === 'show') {
            if (!blamedOnTheNetwork(resumed, cameBackAt, `after-${name}`)) {
              failures.push(`did-not-resume-after-${name}`);
            }
          } else if (name === 'covered' && pageAfterwards === 'visible') {
            // Uncovering changed nothing about the window, it was on screen before, and the
            // page says it is on screen again: macOS sent no `show`. That is the way the app's
            // rule can leave the video stopped for good (D-015), so it is a failure.
            failures.push('no-show-after-covered');
          } else {
            environment.push(`window-not-on-screen-after-${name}`);
          }
        } else {
          // Playing again: and in step with the song, which went on meanwhile.
          await lock.follow(window, name, cameBackAt);
        }
      }
    }

    // 5. A song with no video: the player stops and leaves the stage, a message takes its place
    // (the two are never on screen together), and the video plays again, in step, when there is
    // one.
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
        const givenBackAt = Date.now();
        matchControl.setHasVideo(true);
        const resumed = await until(playedFor(1), RELOAD_TIMEOUT_MS);
        const stageAfterwards = await stageNow(window);
        details.noVideo = {
          stopped,
          msToStopped,
          playedMeanwhile,
          stateMeanwhile,
          stageMeanwhile,
          resumed,
          stageAfterwards,
        } satisfies NoVideoStep;

        if (stopped !== 'met' || playedMeanwhile) failures.push('kept-playing-with-no-video');
        if (stageMeanwhile.playerHidden !== true) failures.push('player-shown-with-no-video');
        if (!stageMeanwhile.message) failures.push('no-message-with-no-video');
        if (resumed !== 'met') {
          // The same reasoning as after the off-screen steps: only a window macOS says can be
          // seen has to play.
          if ((await pageVisibility(window)) === 'visible' && showHideNow() === 'show') {
            if (!blamedOnTheNetwork(resumed, givenBackAt, 'when-the-video-came-back')) {
              failures.push('did-not-play-when-the-video-came-back');
            }
          } else {
            environment.push('window-not-on-screen-after-no-video');
          }
        } else {
          await lock.follow(window, 'video-given-back', givenBackAt);
        }
        if (stageAfterwards.playerHidden !== false) failures.push('player-hidden-with-a-video');
        if (stageAfterwards.message) failures.push('message-shown-over-a-video');
      } else {
        environment.push('not-playing-before-no-video');
      }
    }

    // 6. The lock follows the song: a pause, seeks, a nudge, and the video's end.
    if (started === 'met') await lock.followTheSong(window);

    // 7. The mini player and back: the video goes on in the same player, whole, and never smaller
    // than YouTube allows.
    if (started === 'met' && view !== undefined) {
      const steps: Record<string, ViewStep> = {};
      for (const mode of ['mini', 'normal'] as const) {
        note(`smoke: ${mode} window`);
        const loadsBefore = loads;
        const changedAt = Date.now();
        view.setMode(mode);
        const played = await until(playedFor(2), RESUME_TIMEOUT_MS);
        const player = await playerBox(window);
        steps[mode] = { mode: view.current().mode, played, player, window: window.getBounds() };
        if (view.current().mode !== mode) failures.push(`no-${mode}-window`);
        if (player === null || !player.whole || player.width < 356 || player.height < 200) {
          failures.push(`player-not-whole-in-${mode}-window`);
        }
        if (played !== 'met') {
          if ((await pageVisibility(window)) === 'visible' && showHideNow() === 'show') {
            if (!blamedOnTheNetwork(played, changedAt, `in-${mode}-window`)) {
              failures.push(`did-not-play-in-${mode}-window`);
            }
          } else environment.push(`window-not-on-screen-in-${mode}-window`);
        }
        if (loads !== loadsBefore) failures.push(`player-reloaded-for-${mode}-window`);
      }
      details.views = steps;
    }

    if (started === 'met' && view !== undefined && tryFullScreen) {
      await fullScreen(window, view);
    }

    // A load that YouTube has not answered: the lock has to send it again.
    if (started === 'met') await lock.judgeLoads(window);

    // 8. The store works in this build. Whatever the window did, this proves or fails alone.
    if (storeProbe === undefined) failures.push('store-not-opened');
    else if (!storeProbe.ok) failures.push('store-failed');

    if (everUnmuted) failures.push('player-was-unmuted');
    if (lock.everEnded()) failures.push('youtube-ended-reported');
    finish();
  }

  setTimeout(
    () => {
      failures.push('hard-timeout');
      finish();
    },
    HARD_TIMEOUT_MS + (tryFullScreen ? FULL_SCREEN_EXTRA_MS : 0),
  );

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
        failures.push(`smoke-check-crashed: ${String(error)}`);
        finish();
      });
    },
    onPlayerReport(report) {
      if (report.kind === 'sync') {
        onSyncReport(report.report);
      } else {
        reports += 1;
        lastReport = report;
        if (report.kind === 'status') {
          lock.observe(report.status);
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
      }
    },
    onMatch(control) {
      matchControl = control;
    },
    onSong(control) {
      songControl = control;
    },
    onSyncSettings(settings) {
      syncSettings = settings;
    },
    onView(controller) {
      view = controller;
    },
    onStore(probe) {
      storeProbe = probe;
      note(`store: ${probe.ok ? 'ok' : `failed (${probe.problem ?? 'unknown'})`}`);
    },
  };
}

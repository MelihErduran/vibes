/**
 * What the smoke check (src/main/smoke.ts) reads from the app's pages and windows, and the one
 * thing it does in a page: press a button, as a person would.
 *
 * The scripts run inside the pages, through `executeJavaScript`, which the pages themselves
 * cannot do or see: they are the check's, not the app's.
 */
import { screen, type BrowserWindow, type Rectangle, type WebFrameMain } from 'electron';

/**
 * How far the cover reaches past the smoke window on every side (as far as the screen allows),
 * so that neither window's rounded corners can leave a gap.
 */
const COVER_MARGIN = 24;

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

export async function probeCsp(frame: WebFrameMain | undefined): Promise<string | null> {
  if (!frame) return null;
  try {
    const directive: unknown = await frame.executeJavaScript(CSP_PROBE);
    return typeof directive === 'string' ? directive : null;
  } catch {
    return null;
  }
}

export async function pageVisibility(window: BrowserWindow): Promise<string> {
  try {
    const state: unknown = await window.webContents.mainFrame.executeJavaScript(
      'document.visibilityState',
    );
    return typeof state === 'string' ? state : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function windowState(window: BrowserWindow): string {
  if (window.isMinimized()) return 'minimized';
  return window.isVisible() ? 'shown' : 'hidden';
}

export function contains(outer: Rectangle, inner: Rectangle): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

/** `target` grown by COVER_MARGIN on every side, but kept on its display. */
export function coverBounds(target: Rectangle): Rectangle {
  const display = screen.getDisplayMatching(target).bounds;
  const x = Math.max(display.x, target.x - COVER_MARGIN);
  const y = Math.max(display.y, target.y - COVER_MARGIN);
  const right = Math.min(display.x + display.width, target.x + target.width + COVER_MARGIN);
  const bottom = Math.min(display.y + display.height, target.y + target.height + COVER_MARGIN);
  return { x, y, width: right - x, height: bottom - y };
}

/** What the UI page shows in the stage: the player, the message that stands in for it, or both. */
export interface StageNow {
  /** Is the player's box out of the layout (`display: none`)? Null if the page has none. */
  playerHidden: boolean | null;
  message: boolean;
  /** The message's title, which says why there is no player; null with no message. */
  title: string | null;
}

/** Runs inside the UI page (src/renderer/src/player/PlayerStage.tsx names the classes). */
const STAGE_PROBE = `(() => {
  const player = document.querySelector('.stage .player');
  const title = document.querySelector('.stage .stage-message .stage-message-title');
  return {
    playerHidden: player === null ? null : getComputedStyle(player).display === 'none',
    message: document.querySelector('.stage .stage-message') !== null,
    title: title === null ? null : title.textContent,
  };
})()`;

export async function stageNow(window: BrowserWindow): Promise<StageNow> {
  return (await window.webContents.executeJavaScript(STAGE_PROBE)) as StageNow;
}

/** The player's box in the page, in CSS pixels. */
export interface PlayerBox {
  width: number;
  height: number;
  /** All of it is inside the window and inside the stage, so nothing crops it. */
  whole: boolean;
  /** It leaves no bar on the stage, and reaches past opposite edges by the same. */
  covers: boolean;
}

const PLAYER_BOX_PROBE = `(() => {
  const player = document.querySelector('.stage .player');
  const stage = document.querySelector('.stage');
  if (player === null || stage === null) return null;
  const box = player.getBoundingClientRect();
  const inside = (outer) =>
    box.left >= outer.left - 0.5 && box.top >= outer.top - 0.5 &&
    box.right <= outer.right + 0.5 && box.bottom <= outer.bottom + 0.5;
  const page = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const around = stage.getBoundingClientRect();
  const past = [
    [around.left - box.left, box.right - around.right],
    [around.top - box.top, box.bottom - around.bottom],
  ];
  return {
    width: box.width,
    height: box.height,
    whole: inside(page) && inside(around),
    covers: past.every(([a, b]) => a > -0.5 && b > -0.5 && Math.abs(a - b) < 0.5),
  };
})()`;

/** Null if the page has no player, which is never right. */
export async function playerBox(window: BrowserWindow): Promise<PlayerBox | null> {
  return (await window.webContents.executeJavaScript(PLAYER_BOX_PROBE)) as PlayerBox | null;
}

/** The strip in full screen, and where the player is at the same moment, in CSS pixels. */
export interface StripNow {
  shown: boolean;
  overPlayer: boolean;
  player: Rectangle;
  /** A mouse over the middle of the player is the player's, and YouTube answers it. */
  playerTakesMouse: boolean;
}

const STRIP_PROBE = `(() => {
  const strip = document.querySelector('.strip');
  const player = document.querySelector('.stage .player');
  if (strip === null || player === null) return null;
  const a = strip.getBoundingClientRect();
  const b = player.getBoundingClientRect();
  const apart = a.left >= b.right - 0.5 || a.right <= b.left + 0.5 ||
    a.top >= b.bottom - 0.5 || a.bottom <= b.top + 0.5;
  const shown = getComputedStyle(strip).visibility === 'visible';
  const { x, y, width, height } = b;
  const under = document.elementFromPoint(x + width / 2, y + height / 2);
  return {
    shown,
    overPlayer: shown && !apart,
    player: { x, y, width, height },
    playerTakesMouse: under !== null && under === player.querySelector('iframe'),
  };
})()`;

/** Null if the page has no strip or no player, which is never right. */
export async function stripNow(window: BrowserWindow): Promise<StripNow | null> {
  return (await window.webContents.executeJavaScript(STRIP_PROBE)) as StripNow | null;
}

/** Within half a pixel, for sides that are fractions. */
export function sameBox(a: Rectangle, b: Rectangle): boolean {
  return (['x', 'y', 'width', 'height'] as const).every(
    (side) => Math.abs(a[side] - b[side]) < 0.5,
  );
}

/**
 * Lays the page out as on a display of this shape (width / height), as large as fits into the
 * one it is on, so that any can be tried on any; null for the display's own. The page measures
 * itself, so it decides about the strip as it would there.
 */
export async function shapePage(window: BrowserWindow, ratio: number | null): Promise<void> {
  await window.webContents.executeJavaScript(`(() => {
    const ratio = ${String(ratio)};
    const { style } = document.querySelector('.app');
    style.width = ratio === null ? '' : Math.min(innerWidth, innerHeight * ratio) + 'px';
    style.height = ratio === null ? '' : Math.min(innerHeight, innerWidth / ratio) + 'px';
  })()`);
}

/**
 * The labels of the sync controls the check presses, as the UI page shows them
 * (src/renderer/src/sync/sync-text.ts: `nudgeLabel(1)`, `nudgeLabel(0.1)` and `SYNC_TEXT.reset.label`), and the name
 * of their row (`SYNC_TEXT.region`). If they change there, the check fails with the button
 * `missing` until they are changed here.
 */
export const SYNC_BUTTON = {
  nudgeAheadOneSecond: '+1 s',
  nudgeAheadOneTenth: '+0.1 s',
  reset: 'Reset',
} as const;
const SYNC_ROW = 'Sync of the video with the song';

/** What became of pressing a button. */
export type Press = 'pressed' | 'missing' | 'disabled';

/**
 * Presses the button labelled `label` in the sync controls row: a click on the element, which
 * runs the same handler a person's click does. The row may be scrolled sideways in the small
 * smoke window (D-044); a click on the element does not need it in view.
 */
export async function pressSyncButton(window: BrowserWindow, label: string): Promise<Press> {
  const script = `(() => {
    const row = document.querySelector(${JSON.stringify(`section[aria-label="${SYNC_ROW}"]`)});
    const label = ${JSON.stringify(label)};
    const button = [...(row?.querySelectorAll('button') ?? [])].find((b) => b.textContent === label);
    if (button === undefined) return 'missing';
    if (button.disabled) return 'disabled';
    button.click();
    return 'pressed';
  })()`;
  const result: unknown = await window.webContents.executeJavaScript(script);
  return result === 'pressed' || result === 'disabled' ? result : 'missing';
}

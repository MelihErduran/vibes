/**
 * Main-process side of the IPC contract in src/shared/ipc.ts.
 *
 * Every handler first checks who is calling: only the top-level frame of the UI page may use
 * the bridge. A message from any other frame (the player host, a YouTube frame) is ignored.
 */
import { app, ipcMain, type WebFrameMain } from 'electron';
import { APP_BUNDLE_ID, APP_NAME, appReferer, originOf } from '@shared/app-identity';
import { IPC, type AppInfo, type PlayerReport } from '@shared/ipc';
import type { NowPlayingSnapshot } from '@shared/now-playing';
import { parseHostStatus } from '@shared/player-protocol';

export function isTrustedSender(
  frame: Pick<WebFrameMain, 'url' | 'parent'> | null,
  uiOrigin: string,
): boolean {
  return frame !== null && frame.parent === null && originOf(frame.url) === uiOrigin;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Validates a report from the UI. The renderer is less trusted than the main process. */
export function parsePlayerReport(value: unknown): PlayerReport | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'status') {
    const status = parseHostStatus(value.status);
    return status ? { kind: 'status', status } : null;
  }
  if (value.kind === 'error') {
    return Number.isInteger(value.code) && typeof value.message === 'string'
      ? { kind: 'error', code: value.code as number, message: value.message.slice(0, 200) }
      : null;
  }
  return null;
}

export function getAppInfo(): AppInfo {
  return {
    name: APP_NAME,
    version: app.getVersion(),
    packaged: app.isPackaged,
    bundleId: APP_BUNDLE_ID,
    youtubeReferer: appReferer(),
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
  };
}

export interface IpcOptions {
  uiOrigin: string;
  onPlayerReport: (report: PlayerReport) => void;
  /** Is the window that holds these web contents shown and not minimized? */
  isWindowShown: (webContentsId: number) => boolean;
  /**
   * The now-playing state right now. Changes are pushed separately, on `IPC.nowPlaying`, by
   * whoever owns the state; this only answers the UI's first question.
   */
  getNowPlaying: () => NowPlayingSnapshot;
}

export function registerIpc({
  uiOrigin,
  onPlayerReport,
  isWindowShown,
  getNowPlaying,
}: IpcOptions): void {
  ipcMain.handle(IPC.getAppInfo, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return getAppInfo();
  });

  ipcMain.handle(IPC.getWindowShown, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return isWindowShown(event.sender.id);
  });

  ipcMain.handle(IPC.getNowPlaying, (event) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) throw new Error('untrusted sender');
    return getNowPlaying();
  });

  ipcMain.on(IPC.playerReport, (event, payload: unknown) => {
    if (!isTrustedSender(event.senderFrame, uiOrigin)) return;
    const report = parsePlayerReport(payload);
    if (report) onPlayerReport(report);
  });
}

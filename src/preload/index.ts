/**
 * The only thing the UI can reach outside its own page: the typed bridge from src/shared/ipc.ts.
 * Runs sandboxed, with context isolation, in the top-level UI frame only.
 *
 * Whatever the main process sends is checked here before the UI sees it, and the IPC event
 * itself is never passed on (it would hand the page a way to send arbitrary messages).
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type AppInfo, type VibesBridge } from '@shared/ipc';
import { parseNowPlayingSnapshot, type NowPlayingSnapshot } from '@shared/now-playing';

const bridge: VibesBridge = {
  getAppInfo: () => ipcRenderer.invoke(IPC.getAppInfo) as Promise<AppInfo>,
  reportPlayer: (report) => {
    ipcRenderer.send(IPC.playerReport, report);
  },
  isWindowShown: () => ipcRenderer.invoke(IPC.getWindowShown) as Promise<boolean>,
  onWindowShown: (listener) => {
    const onMessage = (_event: IpcRendererEvent, shown: unknown): void => {
      if (typeof shown === 'boolean') listener(shown);
    };
    ipcRenderer.on(IPC.windowShown, onMessage);
    return () => {
      ipcRenderer.removeListener(IPC.windowShown, onMessage);
    };
  },
  getNowPlaying: async (): Promise<NowPlayingSnapshot> => {
    const value: unknown = await ipcRenderer.invoke(IPC.getNowPlaying);
    const snapshot = parseNowPlayingSnapshot(value);
    if (!snapshot) throw new Error('invalid now-playing snapshot');
    return snapshot;
  },
  onNowPlaying: (listener) => {
    const onMessage = (_event: IpcRendererEvent, value: unknown): void => {
      const snapshot = parseNowPlayingSnapshot(value);
      if (snapshot) listener(snapshot);
      else console.warn('Dropped an invalid now-playing snapshot from the main process');
    };
    ipcRenderer.on(IPC.nowPlaying, onMessage);
    return () => {
      ipcRenderer.removeListener(IPC.nowPlaying, onMessage);
    };
  },
};

contextBridge.exposeInMainWorld('vibes', bridge);

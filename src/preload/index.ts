/**
 * The only thing the UI can reach outside its own page: the typed bridge from src/shared/ipc.ts.
 * Runs sandboxed, with context isolation, in the top-level UI frame only.
 */
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, type AppInfo, type KlipBridge } from '@shared/ipc';

const bridge: KlipBridge = {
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
};

contextBridge.exposeInMainWorld('klip', bridge);

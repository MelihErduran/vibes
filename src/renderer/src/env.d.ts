/// <reference types="vite/client" />
import type { KlipBridge } from '@shared/ipc';

declare global {
  interface Window {
    /** The typed IPC bridge exposed by the preload script. */
    klip: KlipBridge;
  }
}

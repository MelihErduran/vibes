/// <reference types="vite/client" />
import type { VibesBridge } from '@shared/ipc';

declare global {
  interface Window {
    /** The typed IPC bridge exposed by the preload script. */
    vibes: VibesBridge;
  }
}

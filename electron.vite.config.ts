import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

const alias = { '@shared': resolve('src/shared') };

export default defineConfig({
  main: {
    resolve: { alias },
  },
  preload: {
    resolve: { alias },
    build: {
      // Two small scripts that each have to be one self-contained file:
      //   index        the sandboxed preload, which exposes the typed IPC bridge to the UI
      //   player-host  the script of the vibes://player page, the only page that loads YouTube's
      //                code. It is built here rather than by the renderer's dev server so that
      //                the exact same bytes run in dev and in a packaged app.
      isolatedEntries: true,
      externalizeDeps: false,
      rolldownOptions: {
        input: {
          index: resolve('src/preload/index.ts'),
          'player-host': resolve('src/player-host/host.ts'),
        },
      },
    },
  },
  renderer: {
    resolve: { alias },
    plugins: [react()],
  },
});

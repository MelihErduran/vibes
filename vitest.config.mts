import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    // Read as text by the test of what stays readable (theme-colours.test.ts); left out by default.
    css: { include: [/styles\.css/] },
  },
});

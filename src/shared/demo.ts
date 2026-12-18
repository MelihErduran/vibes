/**
 * Demo mode (D-070): two songs that play with their videos and lyrics, with nobody's Spotify
 * read. The main process owns it (src/main/demo/); the UI is told whether it runs.
 *
 * Pure: compiles for both sides.
 */

/** Sent once on request, then whenever it changes. */
export interface DemoState {
  /** The demo's songs are playing, in Spotify's place. */
  running: boolean;
}

export const DEMO_OFF: DemoState = { running: false };

/** The state, or null if `value` is not one. Unknown fields are dropped. */
export function parseDemoState(value: unknown): DemoState | null {
  if (typeof value !== 'object' || value === null) return null;
  const { running } = value as Record<string, unknown>;
  return typeof running === 'boolean' ? { running } : null;
}

/**
 * What the settings window shows besides the YouTube key (src/shared/match.ts) and the output
 * latency (src/shared/sync.ts), and where the first-run setup stands. Owned by the main process.
 */
import { parseHotkeys, type Hotkeys } from './hotkeys';
import { parseTheme, type Theme } from './theme';

export interface AppSettings {
  /** Null where it cannot be set: in development macOS would open Electron, not vibes. */
  openAtLogin: boolean | null;
  hotkeys: Hotkeys;
  /** Show the controls YouTube's player has of its own: captions, quality and the rest (D-063). */
  youtubeControls: boolean;
  /** Show the clock, the player and the match in numbers, under the strip of the normal window. */
  debugPanel: boolean;
  /** What colours every window. */
  theme: Theme;
}

export function parseAppSettings(value: unknown): AppSettings | null {
  if (typeof value !== 'object' || value === null) return null;
  const fields = value as Record<string, unknown>;
  const { openAtLogin, hotkeys, youtubeControls, debugPanel } = fields;
  const parsed = parseHotkeys(hotkeys);
  if (parsed === null || (openAtLogin !== null && typeof openAtLogin !== 'boolean')) return null;
  if (typeof youtubeControls !== 'boolean' || typeof debugPanel !== 'boolean') return null;
  const theme = parseTheme(fields.theme);
  if (theme === null) return null;
  return { openAtLogin, hotkeys: parsed, youtubeControls, debugPanel, theme };
}

/**
 * The first-run setup: `welcome` until the user presses Continue, which also accepts the privacy
 * policy and terms of use, and until then nothing is sent to Spotify, so that macOS's question
 * comes after vibes has explained it. Then `spotify`, while macOS asks; then `key`, the YouTube
 * API key; then `done`, for good. `terms` is the setup of one step for someone who finished it
 * before the terms they accepted last changed (D-068).
 */
export const SETUP_STEPS = ['welcome', 'spotify', 'key', 'terms', 'done'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export function parseSetupStep(value: unknown): SetupStep | null {
  return SETUP_STEPS.find((step) => step === value) ?? null;
}

/** The part of the page's address, after the `#`, that makes it the settings window's. */
export const SETTINGS_HASH = 'settings';

/**
 * The settings window: an ordinary small window with the same page as the main one, which draws
 * the settings for its address (src/main/side-window.ts).
 */
import { APP_NAME } from '@shared/app-identity';
import { SETTINGS_HASH } from '@shared/app-settings';
import { createSideWindow, type SideWindow } from './side-window';

export interface SettingsWindowOptions {
  preload: string;
  /** URL of the UI page. */
  url: string;
  onClosed: () => void;
}

export function createSettingsWindow(options: SettingsWindowOptions): SideWindow {
  return createSideWindow({
    ...options,
    hash: SETTINGS_HASH,
    title: `${APP_NAME} Settings`,
    width: 560,
    height: 760,
  });
}

/**
 * The About window: the version, the license, the credits the data sources ask for, and the
 * links YouTube's policies ask for (D-068). A small window beside the main one, with the same
 * page, which draws it for its address (src/main/side-window.ts).
 */
import { ABOUT_HASH } from '@shared/about';
import { APP_NAME } from '@shared/app-identity';
import { createSideWindow, type SideWindow } from './side-window';

export interface AboutWindowOptions {
  preload: string;
  /** URL of the UI page. */
  url: string;
}

export function createAboutWindow(options: AboutWindowOptions): SideWindow {
  return createSideWindow({
    ...options,
    hash: ABOUT_HASH,
    title: `About ${APP_NAME}`,
    width: 440,
    height: 560,
  });
}

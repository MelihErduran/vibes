/**
 * The library window: every song vibes has kept something for, as a list that can be searched
 * (src/renderer/src/library/). A window of its own beside the main one (src/main/side-window.ts),
 * and one that can be resized, because the list is long.
 */
import { APP_NAME } from '@shared/app-identity';
import { LIBRARY_HASH } from '@shared/library';
import { createSideWindow, type SideWindow } from './side-window';

export interface LibraryWindowOptions {
  preload: string;
  /** URL of the UI page. */
  url: string;
}

export function createLibraryWindow(options: LibraryWindowOptions): SideWindow {
  return createSideWindow({
    ...options,
    hash: LIBRARY_HASH,
    title: `${APP_NAME} Library`,
    width: 760,
    height: 640,
    minimum: { width: 520, height: 360 },
  });
}

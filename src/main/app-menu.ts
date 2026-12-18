/**
 * The app's own menu, at the left of the menu bar while vibes is in front. Electron's default one
 * offers "Reload" and the developer tools, which are kept for development only. The Edit menu
 * has to be there: without it ⌘V does not paste, and a key and links are pasted here.
 */
import { Menu, type MenuItemConstructorOptions } from 'electron';
import { APP_NAME } from '@shared/app-identity';
import type { HotkeyCommand } from '@shared/hotkeys';

export interface AppMenuOptions {
  development: boolean;
  run: (command: HotkeyCommand) => void;
  show: () => void;
  openSettings: () => void;
  openLibrary: () => void;
}

export function installAppMenu(options: AppMenuOptions): void {
  const { development, run, show, openSettings, openLibrary } = options;
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  const command = (label: string, id: HotkeyCommand): MenuItemConstructorOptions => ({
    label,
    click: () => {
      run(id);
    },
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: APP_NAME,
        submenu: [
          { role: 'about' },
          separator,
          { label: 'Settings…', accelerator: 'Command+,', click: openSettings },
          separator,
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          separator,
          { role: 'quit' },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          command('Mini Player', 'mini'),
          command('Full Screen', 'full-screen'),
          command('Switch Between Cover and Video', 'cover'),
          ...(development
            ? [separator, { role: 'reload' as const }, { role: 'toggleDevTools' as const }]
            : []),
        ],
      },
      {
        label: 'Window',
        role: 'windowMenu',
        submenu: [
          { label: `Show ${APP_NAME}`, accelerator: 'Command+0', click: show },
          { label: 'Library', accelerator: 'Command+L', click: openLibrary },
          separator,
          { role: 'minimize' },
          { role: 'close' },
        ],
      },
    ]),
  );
}

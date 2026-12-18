/**
 * The app's own menu, at the left of the menu bar while vibes is in front. Electron's default one
 * offers "Reload" and the developer tools, which are kept for development only. The Edit menu
 * has to be there: without it ⌘V does not paste, and a key and links are pasted here. "About"
 * opens vibes's own window rather than macOS's panel, which cannot hold links; the Help menu
 * keeps the privacy policy and YouTube's terms one click away at all times (D-068).
 */
import { Menu, type MenuItemConstructorOptions } from 'electron';
import { APP_NAME } from '@shared/app-identity';
import type { HotkeyCommand } from '@shared/hotkeys';
import type { HelpTopic } from '@shared/ipc';

export interface AppMenuOptions {
  development: boolean;
  run: (command: HotkeyCommand) => void;
  show: () => void;
  openSettings: () => void;
  openLibrary: () => void;
  openAbout: () => void;
  openHelp: (topic: HelpTopic) => void;
  /** Starts demo mode, or ends it (D-070). The item's check mark is kept by `DEMO_MENU_ID`. */
  toggleDemo: () => void;
}

/** The Help menu's "Demo" item, checked while the demo runs. */
export const DEMO_MENU_ID = 'demo';

export function installAppMenu(options: AppMenuOptions): void {
  const { development, run, show, openSettings, openLibrary, openAbout, openHelp, toggleDemo } =
    options;
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  const command = (label: string, id: HotkeyCommand): MenuItemConstructorOptions => ({
    label,
    click: () => {
      run(id);
    },
  });
  const help = (label: string, topic: HelpTopic): MenuItemConstructorOptions => ({
    label,
    click: () => {
      openHelp(topic);
    },
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: APP_NAME,
        submenu: [
          { label: `About ${APP_NAME}`, click: openAbout },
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
      {
        role: 'help',
        submenu: [
          { id: DEMO_MENU_ID, label: 'Demo', type: 'checkbox', checked: false, click: toggleDemo },
          separator,
          help(`${APP_NAME} Privacy Policy and Terms`, 'privacy-policy'),
          help('YouTube Terms of Service', 'youtube-terms'),
          help('Google Privacy Policy', 'google-privacy'),
          separator,
          help(`${APP_NAME} on GitHub`, 'source-code'),
        ],
      },
    ]),
  );
}

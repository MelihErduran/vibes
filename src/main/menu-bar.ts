/**
 * The icon in the menu bar. What its menu says is decided in menu-bar-menu.ts; this makes the
 * real menu of it, anew for every click, so that it is never out of date and nothing has to keep
 * it so. It only shows and passes on commands: closing every window leaves it there.
 */
import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron';
import { APP_NAME } from '@shared/app-identity';
import type { HotkeyCommand } from '@shared/hotkeys';
import { MENU_BAR_ICON } from './menu-bar-icon';
import { menuBarMenu, type MenuBarItem, type MenuBarState } from './menu-bar-menu';

export interface MenuBarOptions {
  state: () => MenuBarState;
  run: (command: HotkeyCommand) => void;
  show: () => void;
  hide: () => void;
  openSettings: () => void;
  openLibrary: () => void;
  quit: () => void;
}

export function createMenuBar(options: MenuBarOptions): Tray {
  const image = nativeImage.createFromDataURL(MENU_BAR_ICON.x1);
  image.addRepresentation({ scaleFactor: 2, dataURL: MENU_BAR_ICON.x2 });
  image.setTemplateImage(true);
  const tray = new Tray(image);
  tray.setToolTip(APP_NAME);

  const toItem = (item: MenuBarItem): MenuItemConstructorOptions => {
    switch (item.type) {
      case 'separator':
        return { type: 'separator' };
      case 'text':
        return { label: item.label, enabled: false };
      case 'command':
        return {
          label: item.label,
          enabled: item.enabled,
          ...(item.checked === undefined ? {} : { type: 'checkbox', checked: item.checked }),
          ...(item.accelerator === undefined ? {} : { accelerator: item.accelerator }),
          click: () => {
            options.run(item.command);
          },
        };
      case 'show':
      case 'hide':
        return {
          label: item.label,
          ...(item.accelerator === undefined ? {} : { accelerator: item.accelerator }),
          click: options[item.type],
        };
      case 'library':
        return { label: item.label, click: options.openLibrary };
      case 'settings':
        return { label: item.label, click: options.openSettings };
      case 'quit':
        return { label: item.label, click: options.quit };
    }
  };
  const open = (): void => {
    tray.popUpContextMenu(Menu.buildFromTemplate(menuBarMenu(options.state()).map(toItem)));
  };
  tray.on('click', open);
  tray.on('right-click', open);
  return tray;
}

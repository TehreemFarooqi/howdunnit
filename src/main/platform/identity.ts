import { app, Menu } from 'electron';
import { accountAvailable } from '../../shared/flavour';
import { APP_USER_MODEL_ID, DEV_APP_USER_MODEL_ID } from '../../shared/constants';
import { hostPlatform } from './host';
import { applyAppUserModelId } from './window-chrome';

/** The Windows user model id of this run: the product's when packaged, a separate one when run from the repository. */
export function appUserModelId(packaged: boolean): string {
  return packaged ? APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
}

/**
 * The paid Mac app's menu: Electron's default one, with the app menu's items naming the product. Electron takes
 * that name from the app name, which in the paid app is the data folder's and the Keychain item's too, so it
 * stays as packaged and only the labels are written here.
 */
function nameMenuAfterProduct(): void {
  const menu = Menu.buildFromTemplate([
    {
      label: 'Howdunnit',
      submenu: [
        { role: 'about', label: 'About Howdunnit' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Howdunnit' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Howdunnit' },
      ],
    },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]);
  Menu.setApplicationMenu(menu);
}

/**
 * Gives the app its own Windows user model id, so the taskbar groups its windows under the product's icon and not Electron's.
 * An unpackaged run uses a separate id: Windows takes the taskbar icon of an id from the Start Menu shortcut that carries it, so with
 * the product's id an installed copy (even an old one) would decide the icon of a run from the repository.
 * Call it before any window is made. The user model id is Windows only. On macOS the paid app also gets its
 * menu, once ready.
 */
export function applyAppIdentity(): void {
  applyAppUserModelId(hostPlatform(), (id) => app.setAppUserModelId(id), appUserModelId(app.isPackaged));
  if (accountAvailable() && hostPlatform() === 'darwin') void app.whenReady().then(nameMenuAfterProduct);
}

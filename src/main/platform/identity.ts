import { app, Menu, type MenuItemConstructorOptions } from 'electron';
import { accountAvailable } from '../../shared/flavour';
import { APP_USER_MODEL_ID, DEV_APP_USER_MODEL_ID } from '../../shared/constants';
import { hostPlatform } from './host';
import { applyAppUserModelId } from './window-chrome';

/** The Windows user model id of this run: the product's when packaged, a separate one when run from the repository. */
export function appUserModelId(packaged: boolean): string {
  return packaged ? APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
}

/**
 * The paid Mac app's app menu: Electron's default one, with its items naming the product. Electron takes that name
 * from the app name, which in the paid app is the data folder's and the Keychain item's too, so it stays as packaged
 * and only the labels are written here.
 */
const PRODUCT_MENU: MenuItemConstructorOptions = {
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
};

/** The View menu of a packed app: Electron's without Reload and the developer tools. */
const PACKED_VIEW: MenuItemConstructorOptions = {
  label: 'View',
  submenu: [
    { role: 'resetZoom' },
    { role: 'zoomIn' },
    { role: 'zoomOut' },
    { type: 'separator' },
    { role: 'togglefullscreen' },
  ],
};

function setMacMenu(): void {
  const menu = Menu.buildFromTemplate([
    accountAvailable() ? PRODUCT_MENU : { role: 'appMenu' },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    app.isPackaged ? PACKED_VIEW : { role: 'viewMenu' },
    { role: 'windowMenu' },
  ]);
  Menu.setApplicationMenu(menu);
}

/**
 * Gives the app its own Windows user model id, so the taskbar groups its windows under the product's icon and not Electron's.
 * An unpackaged run uses a separate id: Windows takes the taskbar icon of an id from the Start Menu shortcut that carries it, so with
 * the product's id an installed copy (even an old one) would decide the icon of a run from the repository.
 * Call it before any window is made. The user model id is Windows only. On macOS a packed app and the paid app
 * also get their menu, once ready; the free app run from the repository keeps Electron's.
 */
export function applyAppIdentity(): void {
  applyAppUserModelId(hostPlatform(), (id) => app.setAppUserModelId(id), appUserModelId(app.isPackaged));
  if (hostPlatform() === 'darwin' && (app.isPackaged || accountAvailable())) void app.whenReady().then(setMacMenu);
}

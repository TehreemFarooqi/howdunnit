import { app } from 'electron';
import { APP_USER_MODEL_ID, DEV_APP_USER_MODEL_ID } from '../../shared/constants';

/** The Windows user model id of this run: the product's when packaged, a separate one when run from the repository. */
export function appUserModelId(packaged: boolean): string {
  return packaged ? APP_USER_MODEL_ID : DEV_APP_USER_MODEL_ID;
}

/**
 * Gives the app its own Windows user model id, so the taskbar groups its windows under the product's icon and not Electron's.
 * An unpackaged run uses a separate id: Windows takes the taskbar icon of an id from the Start Menu shortcut that carries it, so with
 * the product's id an installed copy (even an old one) would decide the icon of a run from the repository.
 * Call it before any window is made. It does nothing on other systems.
 */
export function applyAppIdentity(): void {
  app.setAppUserModelId(appUserModelId(app.isPackaged));
}

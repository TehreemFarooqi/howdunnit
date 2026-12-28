import { BrowserWindow } from 'electron';
import { INVOKE_ARGS, IPC } from '../../shared/ipc-contract';
import type { MacUpdates } from '../services/updates/mac-updates';
import { mainWindowId } from '../windows/main-window';
import { handle } from './handle';

/** The update channels (T40), registered only in the paid build. Main window only; neither takes an argument. */
export function registerUpdateIpc(updates: Pick<MacUpdates, 'status' | 'restart'>): void {
  handle(IPC.updateStatus, INVOKE_ARGS[IPC.updateStatus], () => updates.status());
  handle(IPC.updateRestart, INVOKE_ARGS[IPC.updateRestart], () => updates.restart());
}

/** Tells the main window the update state changed, so it asks for it again. Carries no payload. */
export function notifyUpdateChanged(): void {
  const main = mainWindowId();
  if (main === null) return;
  for (const win of BrowserWindow.getAllWindows()) {
    try {
      if (!win.isDestroyed() && win.webContents.id === main) win.webContents.send(IPC.evUpdateChanged);
    } catch {
      // A window being torn down is not told.
    }
  }
}

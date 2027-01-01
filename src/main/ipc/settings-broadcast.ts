import { BrowserWindow } from 'electron';
import { barSettingsView } from '../../shared/bar-settings';
import { IPC } from '../../shared/ipc-contract';
import { mainSettingsView } from '../../shared/main-settings';
import { settings } from '../services/config/settings';
import { audioTestWindowId } from '../windows/audio-test-window';
import { mainWindowId } from '../windows/main-window';
import { isTrustedFrame, type SenderPolicy } from './handle';

/** Settings changes reach every open window showing one of our pages: the main window gets every setting, the bar only its view (T31); the audio test window is told nothing. */
export function watchSettingsBroadcast(policy: SenderPolicy): void {
  settings().subscribe((next) => {
    for (const win of BrowserWindow.getAllWindows()) {
      try {
        // The audio test's hidden window is one of our pages but is told nothing: it needs no settings.
        if (
          !win.isDestroyed() &&
          win.webContents.id !== audioTestWindowId() &&
          isTrustedFrame(win.webContents.mainFrame, policy)
        ) {
          win.webContents.send(
            IPC.evSettingsChanged,
            win.webContents.id === mainWindowId() ? mainSettingsView(next) : barSettingsView(next),
          );
        }
      } catch {
        // A frame that is being torn down is not a trusted target: skip it.
      }
    }
  });
}

import { globalShortcut } from 'electron';
import { IPC } from '../shared/ipc-contract';
import { getMeeting } from './services/registry';
import { settings } from './services/config/settings';
import { showMainWindow } from './windows/main-window';
import { getOverlay } from './windows/overlay';
import { askShortcutTarget } from './windows/window-rules';

/**
 * The press itself is cheap and does nothing but tell the overlay; the overlay decides what it means (answer what was heard, or open the typed input).
 * A bar that is minimized or not visible is brought back first, and never with focus: the shortcut must not take focus from the user's app.
 */
export function onAskHotkey(): void {
  // With no overlay the main window opens on its Ask view. No meeting can be listening without an overlay, so no press is noted.
  if (askShortcutTarget({ overlayExists: !!getOverlay() }) === 'main-ask') {
    showMainWindow({ view: 'ask' });
    return;
  }
  const meeting = getMeeting();
  const overlay = getOverlay();
  // A window that is destroyed and whose `closed` has not fired yet cannot be sent to: there is nothing to tell.
  if (overlay?.isDestroyed()) return;
  const state = meeting.status().state;
  if (state === 'listening') meeting.noteHotkey();
  if (overlay) {
    if (overlay.isMinimized()) overlay.restore();
    if (!overlay.isVisible()) overlay.showInactive();
  }
  overlay?.webContents.send(IPC.evForceAnswer);
}

/** The press only tells the bar's page, which turns the bar into the tile or back. With no bar there is nothing to tell. */
export function onCollapseHotkey(): void {
  const overlay = getOverlay();
  if (!overlay || overlay.isDestroyed()) return;
  overlay.webContents.send(IPC.evToggleCollapse);
}

/** The accelerator the collapse shortcut holds right now, or null: it was never registered, or another program already had it. */
let collapseKey: string | null = null;

/**
 * Binds `hotkeys.toggleVisibility` (the shortcut that collapses the bar to the tile and shows it again). Called when a bar is made and
 * undone when it closes, so the key is taken from other programs only while a meeting's bar exists. A key that cannot be taken is
 * warned about, as for the Answer shortcut, and the button on the bar still works.
 */
export function registerCollapseShortcut(): void {
  unregisterCollapseShortcut();
  const accelerator = settings().get().hotkeys.toggleVisibility;
  if (!accelerator) return;
  try {
    if (globalShortcut.register(accelerator, onCollapseHotkey)) collapseKey = accelerator;
    else console.warn(`[shortcuts] could not register ${accelerator} (in use by another app?)`);
  } catch (err) {
    console.error(`[shortcuts] invalid accelerator ${accelerator}:`, err);
  }
}

/** Gives the collapse key back. Only a key this app took is given back, so a key another program holds is never touched. */
export function unregisterCollapseShortcut(): void {
  if (collapseKey === null) return;
  const key = collapseKey;
  collapseKey = null;
  try {
    globalShortcut.unregister(key);
  } catch (err) {
    console.error(`[shortcuts] could not unregister ${key}:`, err);
  }
}

export function registerShortcuts(): void {
  globalShortcut.unregisterAll();
  collapseKey = null; // unregisterAll took it too
  const hk = settings().get().hotkeys;
  // Only Ask is bound here. The collapse key (`hotkeys.toggleVisibility`) is bound while a bar exists: registerCollapseShortcut.
  const bindings: [string, () => void][] = [[hk.askNow, onAskHotkey]];
  for (const [accelerator, handler] of bindings) {
    if (!accelerator) continue;
    try {
      if (!globalShortcut.register(accelerator, handler)) {
        console.warn(`[shortcuts] could not register ${accelerator} (in use by another app?)`);
      }
    } catch (err) {
      console.error(`[shortcuts] invalid accelerator ${accelerator}:`, err);
    }
  }
}

export function unregisterShortcuts(): void {
  globalShortcut.unregisterAll();
}

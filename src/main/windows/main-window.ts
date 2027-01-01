import { app, nativeTheme, type BrowserWindow } from 'electron';
import { IPC } from '../../shared/ipc-channels';
import type { ShowViewRequest, ThemeSetting } from '../../shared/types';
import { hostPlatform } from '../platform/host';
import { hideDockIcon, showDockIcon } from '../platform/window-chrome';
import { settings } from '../services/config/settings';
import { audioTest } from './audio-test';
import { getOverlay, overlayPresence, setMainWindowVisible } from './overlay';
import { createSecureWindow, titleBarColors, windowBackground } from './secure-window';
import { afterOverlayClosed, closePlan } from './window-rules';

let win: BrowserWindow | null = null;
let quitting = false;
/** Set while Windows asks whether the session may end: a close goes through, as when quitting, until the answer is no. */
let asked = false;
/** The latest view request that arrived before the page finished loading. It is sent once, on did-finish-load. */
let pending: ShowViewRequest | null = null;

const TITLE_BAR_HEIGHT = 40;

// On macOS the Dock icon goes while the window is hidden for a meeting. Putting it back takes macOS a moment, in which
// a meeting can hide the window again.
/** Whether the latest ask was to show the window rather than hide it. */
let wanted = true;
/** Counts the hides, so a show still waiting for the Dock knows it was overtaken. */
let hides = 0;
let iconGone = false;
const DOCK_SETTLE_MS = 1_100;

function hideWindow(w: BrowserWindow): void {
  w.hide();
  wanted = false;
  hides++;
  if (hideDockIcon(app.dock, hostPlatform())) iconGone = true;
}

/** Runs `show` once the Dock icon is back: at once unless it was taken away. */
function withDockIcon(show: () => void): void {
  wanted = true;
  if (!iconGone) return show();
  const asked = hides;
  void showDockIcon(app.dock, hostPlatform()).then(() => {
    if (asked === hides) {
      iconGone = false;
      show();
    } else if (!wanted) {
      // The icon came back after the meeting took it. Electron ignores a hide in the second after a show.
      setTimeout(() => {
        if (!wanted) hideDockIcon(app.dock, hostPlatform());
      }, DOCK_SETTLE_MS);
    }
  });
}

/** The main window, or null when it is not open. */
export function getMainWindow(): BrowserWindow | null {
  return win && !win.isDestroyed() ? win : null;
}

export function mainWindowId(): number | null {
  return getMainWindow()?.webContents.id ?? null;
}

const quittingListeners: Array<() => void> = [];

/** Calls `listener` whenever the app is marked as quitting, before any window goes for it. */
export function onQuitting(listener: () => void): void {
  quittingListeners.push(listener);
}

// Windows asks before it ends a session (shutdown, restart, log-off), and another program or the person may still say no.
const sessionAskedListeners: Array<{ asked: () => void; stays: () => void }> = [];
const WM_ENDSESSION = 0x0016;

/** Calls `asked` when Windows asks whether the session may end, and `stays` when the answer was no. */
export function onSessionEndAsked(asked: () => void, stays: () => void): void {
  sessionAskedListeners.push({ asked, stays });
}

/** The app is quitting: closing the main window really closes it, and the overlay's closing does not bring it back. */
export function markQuitting(): void {
  quitting = true;
  for (const listener of quittingListeners) listener();
}

export function isQuitting(): boolean {
  return quitting || asked;
}

function titleBarOverlay(theme: ThemeSetting): { color: string; symbolColor: string; height: number } {
  return { ...titleBarColors(theme, nativeTheme.shouldUseDarkColors), height: TITLE_BAR_HEIGHT };
}

/** Re-colours the open main window's background and drawn caption buttons for a changed theme setting; the overlay stays transparent. */
export function syncMainWindowTheme(theme: ThemeSetting): void {
  const w = getMainWindow();
  if (!w) return;
  w.setBackgroundColor(windowBackground(theme, nativeTheme.shouldUseDarkColors));
  w.setTitleBarOverlay?.(titleBarOverlay(theme)); // absent off Windows
}

function createMainWindow(onFirstLoad?: () => void): BrowserWindow {
  const theme = settings().get().appearance.theme;
  const w = createSecureWindow(
    'app',
    {
      width: 980,
      height: 700,
      minWidth: 760,
      minHeight: 560,
      title: 'howdunnit',
      show: false,
      titleBarStyle: 'hidden',
      titleBarOverlay: titleBarOverlay(theme),
      backgroundColor: windowBackground(theme, nativeTheme.shouldUseDarkColors),
    },
    // The main window is not set apart from screen capture: it is on the taskbar anyway, and it hides while a meeting listens.
    undefined,
    undefined,
    theme,
  );
  win = w;
  wanted = true;
  w.once('ready-to-show', () => {
    if (wanted) withDockIcon(() => void (w.isDestroyed() || w.show()));
  });
  // The page is loaded: deliver the view that was asked for meanwhile (one, the latest).
  w.webContents.on('did-finish-load', () => {
    if (onFirstLoad && !w.isDestroyed()) {
      const first = onFirstLoad;
      onFirstLoad = undefined; // once: a reload does not start it again
      first();
    }
    if (!pending || w.isDestroyed()) return;
    const req = pending;
    pending = null;
    w.webContents.send(IPC.evShowView, req);
  });
  // The audio test's gate is open for a page and a window, not for whatever comes next: a navigation, a reload, a crash or a close turns it off.
  w.webContents.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument) audioTest().end('navigation');
  });
  w.webContents.on('render-process-gone', () => audioTest().end('crashed'));
  w.on('close', (event: { preventDefault(): void }) => {
    const overlay = getOverlay();
    const { onScreen, opening } = overlayPresence();
    const plan = closePlan({ overlayOnScreen: onScreen, overlayOpening: opening, quitting: isQuitting() });
    if (plan.endTest) audioTest().end('closed');
    if (plan.decision === 'hide') {
      event.preventDefault();
      hideWindow(w);
      return;
    }
    // Closing: a hidden overlay is still an open window, so Electron would never report that all windows are closed. End it
    // with the main window (its closed handlers stop a meeting); quitting stops the main window being shown again for it.
    if (overlay && !overlay.isDestroyed()) {
      markQuitting();
      overlay.destroy();
    }
  });
  // Windows shutdown, restart and log-off do not emit the app's before-quit: without this the close handler would refuse them.
  // Asked is not yet quitting: only `session-end` says the session ends.
  w.on('query-session-end', () => {
    asked = true;
    for (const listener of sessionAskedListeners) listener.asked();
  });
  w.on('session-end', markQuitting);
  // Electron has no event for a "no": the message itself says it, with zero. Only Windows has the method.
  w.hookWindowMessage?.(WM_ENDSESSION, (wParam: Buffer) => {
    if (!wParam.every((byte) => byte === 0)) return;
    asked = false;
    for (const { stays } of sessionAskedListeners) stays();
    // A meeting that ended while Windows asked did not bring the window back.
    const { onScreen, opening } = overlayPresence();
    const back = afterOverlayClosed({ mainExists: !w.isDestroyed(), mainVisible: w.isVisible(), quitting });
    if (!onScreen && !opening && back === 'show-main') showMainWindow();
  });
  const report = (): void => setMainWindowVisible(!w.isDestroyed() && w.isVisible() && !w.isMinimized());
  w.on('show', report);
  w.on('hide', report);
  w.on('minimize', report);
  w.on('restore', report);
  w.on('closed', () => {
    audioTest().end('closed');
    if (win === w) win = null;
    pending = null;
    setMainWindowVisible(false);
  });
  return w;
}

/** Creates the main window if there is none. The one call at app start. `onFirstLoad` runs once, when the window's page has first loaded. */
export function openMainWindow(onFirstLoad?: () => void): void {
  if (!getMainWindow()) createMainWindow(onFirstLoad);
}

/**
 * Hides the main window while a meeting listens (hidden, it has no taskbar button either, and on macOS no Dock icon). It does nothing when there is no main
 * window, and never creates one. It comes back through `showMainWindow`, which the bar's closing and its menu both reach.
 */
export function hideMainWindow(): void {
  const w = getMainWindow();
  if (w) hideWindow(w);
}

/**
 * Brings the main window to the front, creating it if needed. A request names the view to show; it is sent as an event, not
 * a #fragment, because the fragment reloads the page and loses an open sheet and running progress lines. A request that
 * arrives while the page is still loading is kept (the latest wins) and sent when the page has loaded.
 */
export function showMainWindow(req?: ShowViewRequest): void {
  const w = getMainWindow() ?? createMainWindow();
  withDockIcon(() => {
    if (w.isDestroyed()) return;
    if (w.isMinimized()) w.restore();
    if (!w.isVisible()) w.show();
    w.focus();
  });
  if (!req) return;
  if (w.webContents.isLoading()) pending = req;
  else w.webContents.send(IPC.evShowView, req);
}

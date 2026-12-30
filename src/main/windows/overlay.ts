import type { BrowserWindow } from 'electron';
import { hostPlatform } from '../platform/host';
import {
  applyAlwaysOnTop,
  applyContentProtection,
  applyFocusable,
  applySkipTaskbar,
  applyVisibleOnAllWorkspaces,
} from '../platform/window-chrome';
import { screenShareForBar } from '../../shared/platform';
import { settings } from '../services/config/settings';
import { createSecureWindow } from './secure-window';
import {
  barBounds,
  barPlacement,
  overlayOpening,
  TILE_HEIGHT,
  TILE_WIDTH,
  tileBounds,
  type WorkArea,
} from './window-rules';

/**
 * What this file needs of Electron's `screen`: the display a rectangle is mostly on, and the two events that change where the screen is.
 * The real `screen` is passed in (open-overlay.ts), so this file has no display lookup of its own and tests pass a fake.
 */
export interface ScreenLike {
  getDisplayMatching(rect: WorkArea): { workArea: WorkArea };
  on(event: string, listener: () => void): unknown;
  removeListener(event: string, listener: () => void): unknown;
}
const DISPLAY_EVENTS = ['display-removed', 'display-metrics-changed'] as const;

let overlay: BrowserWindow | null = null;
/** The screen the current bar finds its display with. Set with the bar. */
let displays: ScreenLike | null = null;
/** A meeting is listening: the overlay must not take focus from the call. */
let listening = false;
/** The Ask input is open: the user is typing, so the window may take focus. */
let askInputOpen = false;
/** The main window is on screen: the bar drops from the screen-saver level to the ordinary always-on-top level. */
let mainVisible = false;
/** The current overlay window has been shown at least once, and when it was created (for the bounded "opening" state). */
let shownOnce = false;
let createdAt = 0;
/** The width the bar was last placed with. Written only by `placeBar`; used to find the display the bar is on, never to size it. */
let barWidth = 0;
/** The page draws the tile: the window is the tile's size. False whenever a bar is made. */
let collapsed = false;
/** The last height the page asked for, applied when the bar comes back from the tile. */
let lastHeight = 0;
/** The height the bar was last placed with (written only by `placeBar`, never read back): with `barWidth` it decides which display the bar is on. */
let barHeight = 0;
/** Where the bar's top-left corner was when it collapsed. The bar returns to it (moved on screen if it must be). Null while the bar is drawn. */
let restoreAt: { x: number; y: number } | null = null;
/** A meeting is holding the bar: hiding or minimizing it brings it back, or ends the meeting if that loops. */
let meetingActive = false;
/** Times the bar was brought back, so a window manager that keeps minimizing it ends the meeting instead of looping. */
let restoreTimes: number[] = [];
let recheck: ReturnType<typeof setTimeout> | null = null;
let darwinHideHooked = false;
let hideApp: { on: (event: 'hide', listener: () => void) => void } | null = null;

/** The Electron app, so a macOS Hide brings the listening bar back. Registered once, from the first bar. */
export function setDarwinHideApp(electronApp: { on: (event: 'hide', listener: () => void) => void }): void {
  hideApp = electronApp;
}

const RESTORE_WINDOW_MS = 10_000;
const RECHECK_MS = 500;

export function barStayAction(input: {
  superseded: boolean;
  destroyed: boolean;
  meetingActive: boolean;
  quitting: boolean;
  visible: boolean;
  minimized: boolean;
  now: number;
  restores: number[];
}): 'noop' | 'show' | 'restore' | 'both' | 'close' {
  if (input.superseded || input.destroyed || !input.meetingActive || input.quitting) return 'noop';
  if (input.visible && !input.minimized) return 'noop';
  const recent = input.restores.filter((at) => input.now >= at && input.now - at < RESTORE_WINDOW_MS);
  if (recent.length >= 3) return 'close';
  if (input.minimized && !input.visible) return 'both';
  if (input.minimized) return 'restore';
  return 'show';
}

let readQuitting = (): boolean => false;

/** The main process tells the bar when the app is quitting, so a close during shutdown is not treated as a hide. */
export function setBarQuitting(read: () => boolean): void {
  readQuitting = read;
}

function clearRecheck(): void {
  if (recheck === null) return;
  clearTimeout(recheck);
  recheck = null;
}

function keepBarOnScreen(win: BrowserWindow): void {
  const now = Date.now();
  const action = barStayAction({
    superseded: overlay !== null && overlay !== win,
    destroyed: win.isDestroyed(),
    meetingActive,
    quitting: readQuitting(),
    visible: win.isVisible(),
    minimized: win.isMinimized(),
    now,
    restores: restoreTimes,
  });
  if (action === 'close') {
    clearRecheck();
    win.close();
    return;
  }
  if (action !== 'noop') {
    restoreTimes = [...restoreTimes.filter((at) => now - at < RESTORE_WINDOW_MS), now];
    const platform = hostPlatform();
    if (platform === 'win32') {
      // On Windows, restore() pulls keyboard focus off the user's app and blur() drops focus on the taskbar.
      // showInactive() brings a hidden or minimized bar back without taking focus.
      win.showInactive();
    } else {
      const restoring = (action === 'restore' || action === 'both') && win.isMinimized();
      if (restoring) win.restore();
      if (action === 'show' || action === 'both') win.showInactive();
      // restore() takes the foreground on Linux. Give it back unless the bar is asking for typed input.
      if (platform === 'linux' && restoring && !askInputOpen && typeof win.blur === 'function') win.blur();
    }
  }
  // A hide that emits no event is still caught while a meeting listens. A visible bar schedules the same check.
  clearRecheck();
  if (!meetingActive) return;
  recheck = setTimeout(() => {
    recheck = null;
    if (!win.isDestroyed()) keepBarOnScreen(win);
  }, RECHECK_MS);
}

function watchDarwinHide(): void {
  if (process.platform !== 'darwin' || darwinHideHooked || !hideApp) return;
  darwinHideHooked = true;
  hideApp.on('hide', () => {
    if (overlay && !overlay.isDestroyed()) keepBarOnScreen(overlay);
  });
}

export function getOverlay(): BrowserWindow | null {
  return overlay;
}

/**
 * What the main window's close handler needs to know: the overlay is on screen (visible or minimized), or it is still opening
 * (created, never shown, and not older than the opening limit). The clock is injectable for tests.
 */
export function overlayPresence(now: () => number = Date.now): { onScreen: boolean; opening: boolean } {
  if (!overlay || overlay.isDestroyed()) return { onScreen: false, opening: false };
  return {
    onScreen: overlay.isVisible() || overlay.isMinimized(),
    opening: overlayOpening({ shownOnce, ageMs: now() - createdAt }),
  };
}

export interface OverlayHooks {
  /**
   * The overlay is gone or about to reload: closed, renderer process gone, or its page navigating. Electron 45 fires
   * did-start-navigation even for navigations the navigation guard then blocks, so a blocked cross-page attempt also
   * ends the meeting. That is deliberate and fail-safe.
   */
  onGone?: () => void;
  /** The window is closed and `getOverlay()` is already null. */
  onClosed?: () => void;
}

/**
 * The bar is always on top, whatever any setting says. While the main window is not on screen it floats at the screen-saver
 * level, above full-screen apps. That level would also cover the main window and steal its clicks, so while the main window
 * is on screen the bar sits at Electron's ordinary always-on-top level.
 */
function setLevel(w: BrowserWindow): void {
  applyAlwaysOnTop(w, hostPlatform(), mainVisible ? 'floating' : 'screen-saver');
}

function syncOverlayLevel(): void {
  if (!overlay || overlay.isDestroyed()) return;
  setLevel(overlay);
}

/** The main window was shown, hidden, minimized or restored. */
export function setMainWindowVisible(visible: boolean): void {
  mainVisible = visible;
  syncOverlayLevel();
}

/** How the bar is made for one meeting: whether it is left out of screen capture, as the meeting's agreement says (T12). */
export interface OverlayOptions {
  hideFromScreenShare: boolean;
}

/**
 * Makes the meeting bar at the top of the given work area (the primary display's, passed in so this file needs no display
 * lookup). Whether it is left out of screen capture is the meeting's agreed choice: set before its first frame and never changed
 * until it is gone (collapsing to the tile changes only the size). The window has no opacity: the page paints its own backgrounds with the setting. While the bar exists it listens for the screen
 * changing (a display removed, a size or scale changed) and moves the bar or the tile back inside the display it is on.
 */
export function createOverlay(
  hooks: OverlayHooks,
  workArea: WorkArea,
  screen: ScreenLike,
  opts: OverlayOptions,
): BrowserWindow {
  const cfg = settings().get();
  const intended = barBounds(workArea);
  const win = createSecureWindow(
    'overlay',
    {
      ...intended,
      // On macOS a regular NSWindow leaves the screen when another app enters native full screen while the app has its
      // Dock icon. A non-activating panel stays over full-screen spaces with the icon, which is there until the meeting
      // hides the main window, and without it.
      ...(hostPlatform() === 'darwin' ? { type: 'panel' as const } : {}),
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      // The bar is on screen for as long as the app listens: the user cannot minimize it away.
      minimizable: false,
      skipTaskbar: true,
      // Its height follows its content (resizeOverlay); the user cannot drag its border.
      resizable: false,
      hasShadow: false,
      // Hidden until the screen-share choice is set: a window created visible can be on screen, unprotected, for a frame.
      show: false,
    },
    (w) => {
      // The agreed choice, set before the window can be shown. Unavailable systems turn a stored "hidden" into shown
      // and do not call content protection (T12).
      const share = screenShareForBar(hostPlatform(), opts.hideFromScreenShare);
      applyContentProtection(w, hostPlatform(), share.hideFromScreenShare);
      applyVisibleOnAllWorkspaces(w, hostPlatform());
      setLevel(w);
      // Shown without activation: it must never take focus from the app the user is in.
      w.once('ready-to-show', () => {
        if (w.isDestroyed()) return;
        w.showInactive();
        if (overlay === w) shownOnce = true;
      });
    },
    undefined,
    cfg.appearance.theme, // carried in the URL; the overlay page itself always renders dark
  );
  overlay = win;
  meetingActive = false;
  restoreTimes = [];
  clearRecheck();
  collapsed = false;
  lastHeight = intended.height;
  restoreAt = null;
  displays = screen;
  // A non-resizable window is created a few pixels wider than asked on a scaled display: one setBounds with the intended numbers corrects it.
  placeBar(win, intended, intended.height, workArea);
  shownOnce = false;
  createdAt = Date.now();
  win.on('show', () => {
    if (overlay === win) shownOnce = true;
  });
  listening = false;
  askInputOpen = false;
  win.on('restore', () => {
    if (overlay) applySkipTaskbar(overlay, hostPlatform(), true);
  });
  win.on('minimize', () => keepBarOnScreen(win));
  win.on('hide', () => keepBarOnScreen(win));
  watchDarwinHide();
  // The hooks speak for the bar that exists. An old window's late event, once a newer bar has taken its place, must neither
  // end the newer meeting nor bring the main window forward over it.
  const superseded = (): boolean => overlay !== null && overlay !== win;
  const onScreenChange = (): void => {
    if (overlay === win && !win.isDestroyed()) fitToDisplay();
  };
  for (const event of DISPLAY_EVENTS) screen.on(event, onScreenChange);
  win.on('closed', () => {
    clearRecheck();
    for (const event of DISPLAY_EVENTS) screen.removeListener(event, onScreenChange);
    if (overlay === win) overlay = null;
    if (superseded()) return;
    // What the bar held is given back (onClosed) whatever onGone does: an error there still comes out of this event.
    try {
      hooks.onGone?.();
    } finally {
      hooks.onClosed?.();
    }
  });
  win.webContents.on('render-process-gone', () => {
    if (!superseded()) hooks.onGone?.();
    // A dead overlay must not stay on screen; destroying it fires `closed`.
    if (!win.isDestroyed()) win.destroy();
  });
  win.webContents.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (details.isMainFrame && !details.isSameDocument && !superseded()) hooks.onGone?.();
  });
  return win;
}

/** The shape the window has now, from constants and stored numbers (never read back from the window). */
function currentSize(): { width: number; height: number } {
  return collapsed ? { width: TILE_WIDTH, height: TILE_HEIGHT } : { width: barWidth, height: barHeight };
}

/** The work area of the display the window is mostly on, found from its position (safe to read back) and its stored size. */
function workAreaAt(win: BrowserWindow): WorkArea {
  const [x, y] = win.getPosition();
  return displays!.getDisplayMatching({ x, y, ...currentSize() }).workArea;
}

/**
 * The one place the bar is given bounds in its expanded shape (creation, resize, expand, a screen change). The rectangle is `barPlacement` of the
 * position, the wanted height and the work area of the display the bar is on; `barWidth` and `barHeight` are written here and nowhere else, so
 * they are a cache of the last placement and cannot be out of date.
 */
function placeBar(win: BrowserWindow, at: { x: number; y: number }, wantedHeight: number, wa: WorkArea): void {
  const bar = barPlacement(at, wantedHeight, wa);
  barWidth = bar.width;
  barHeight = bar.height;
  win.setBounds(bar);
}

/** The screen changed: the tile or the bar is put wholly inside the display it is on now, by the same rules as collapse and expand. */
function fitToDisplay(): void {
  if (!overlay || overlay.isDestroyed() || !displays) return;
  const [x, y] = overlay.getPosition();
  const wa = workAreaAt(overlay);
  if (collapsed) {
    overlay.setBounds(tileBounds({ x, y }, wa));
    return;
  }
  placeBar(overlay, { x, y }, lastHeight, wa);
}

/**
 * The height the bar's page asked for, between the bar's own height and 70% of the work area of the display the bar is on. The position
 * is the window's own (a dragged bar stays), the width is the one the bar was made with. A width read back from the window is never
 * passed on: on a scaled display it is a pixel or more wider than the one set, so every resize would grow the bar. No bar: nothing.
 */
export function resizeOverlay(requested: number): void {
  if (!overlay || overlay.isDestroyed()) return;
  // Remembered always, applied only while the bar is drawn: the tile is a fixed size, and expanding applies what the page asked for last.
  lastHeight = requested;
  if (collapsed) return;
  const [x, y] = overlay.getPosition();
  placeBar(overlay, { x, y }, requested, workAreaAt(overlay));
}

/** The bar's page is drawing the tile (true) or the bar (false). The one fact main keeps about the collapse. */
export function isOverlayCollapsed(): boolean {
  return collapsed;
}

/**
 * The page tells main which of the two it draws. Collapsing remembers where the bar's top-left corner is and puts the tile there, moved
 * if it must be so that it is wholly inside the work area of the display the bar is on: a bar that is partly off screen never leaves
 * an invisible tile. Expanding puts the bar back at the remembered place, moved the same way, with the stored width and the last height
 * the page asked for (clamped as usual). Every size comes from a constant or a stored number, never from the window. Level, capture
 * protection, focus and closing are not touched: it is the same window. No bar: nothing.
 */
export function setOverlayCollapsed(next: boolean): void {
  if (!overlay || overlay.isDestroyed() || !displays) return;
  if (next === collapsed) return;
  if (next) {
    const [x, y] = overlay.getPosition();
    restoreAt = { x, y };
    const wa = workAreaAt(overlay); // the display the bar is on, found while it still has the bar's size
    overlay.setBounds(tileBounds({ x, y }, wa));
    collapsed = true; // only once the window has the tile's size: if setBounds throws, the error reaches the page and nothing here changed
    return;
  }
  const at =
    restoreAt ??
    (() => {
      const [x, y] = overlay!.getPosition();
      return { x, y };
    })();
  const wa = displays.getDisplayMatching({ ...at, width: barWidth, height: barHeight }).workArea;
  placeBar(overlay, at, lastHeight, wa);
  collapsed = false;
  restoreAt = null;
}

function applyFocus(): void {
  if (!overlay || overlay.isDestroyed()) return;
  applyFocusable(overlay, hostPlatform(), !listening || askInputOpen);
  if (!overlay.isMinimized()) applySkipTaskbar(overlay, hostPlatform(), true); // a focus change can put the window on the taskbar
}

/** Passive while a meeting listens; focusable again when it ends. */
export function setOverlayListening(on: boolean): void {
  listening = on;
  if (!on) askInputOpen = false;
  applyFocus();
}

/**
 * The Ask input opens (the user chose to type) or closes. While listening, opening makes the window focusable and
 * focuses it; closing makes it passive again. On Windows making the window unfocusable moves the OS foreground to the taskbar, not back to the meeting app. When not listening the window is focusable anyway.
 */
export function setOverlayAskInput(open: boolean): void {
  if (!overlay || overlay.isDestroyed()) return;
  const wasOpen = askInputOpen;
  askInputOpen = open && listening;
  applyFocus();
  if (open) overlay.focus();
  else if (wasOpen) overlay.blur();
}

/**
 * Starts or ends a meeting's hold on the bar. While a meeting runs, a hidden or minimized bar is brought back without taking
 * focus, so End is always on screen: a visible bar always means the app is listening. Protection is not touched: the bar is
 * protected for as long as it exists.
 */
export function setOverlayMeetingActive(on: boolean): void {
  meetingActive = on;
  if (!on) {
    clearRecheck();
    return;
  }
  if (!overlay || overlay.isDestroyed()) return;
  keepBarOnScreen(overlay);
}

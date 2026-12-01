import { screen } from 'electron';
import type { BrowserWindow } from 'electron';
import { getMainWindow, isQuitting, showMainWindow } from './main-window';
import {
  createOverlay,
  getOverlay,
  resizeOverlay,
  setOverlayCollapsed,
  type OverlayOptions,
  type ScreenLike,
} from './overlay';
import { afterOverlayClosed, BAR_START_LIMIT_MS, unstartedBarShouldClose, type WorkArea } from './window-rules';

/** The timer the 15 second limit runs on. Real: setTimeout and clearTimeout. Tests pass their own so they do not wait. */
export interface BarTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/**
 * What the bar's limit needs to know about the meeting, without this file holding any meeting state. `mark` is called when a bar is
 * made and returns a function that says whether a meeting has started since; `onNeverStarted` tells the user the bar was closed.
 */
export interface BarWatch {
  mark(): () => boolean;
  onNeverStarted(): void;
}

/** The collapse shortcut, held only while a bar exists: taken when a bar is made, given back when it closes. */
export interface CollapseKey {
  register(): void;
  unregister(): void;
}

let onOverlayGone: () => void = () => undefined;
let barWatch: BarWatch | null = null;
let collapseKey: CollapseKey | null = null;
let timers: BarTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Stores what happens when the overlay goes away (a running meeting ends) and, optionally, the bar's start limit. Called once at start, before any window opens. */
export function configureWindows(h: {
  onOverlayGone: () => void;
  barWatch?: BarWatch;
  timers?: BarTimers;
  collapseKey?: CollapseKey;
}): void {
  onOverlayGone = h.onOverlayGone;
  barWatch = h.barWatch ?? null;
  collapseKey = h.collapseKey ?? null;
  if (h.timers) timers = h.timers;
}

/** The primary display's work area: where the bar is first made. After that the bar is measured against the display it is on (overlay.ts). */
const primaryWorkArea = (): WorkArea => screen.getPrimaryDisplay().workArea;

/** Bars that were already asked to close, so one bar is closed once however many ends ask. */
const closing = new WeakSet<object>();
/** The one start-limit timer of the bar that exists, if any. */
let limitTimer: { handle: unknown } | null = null;

function clearLimit(): void {
  if (limitTimer) timers.clear(limitTimer.handle);
  limitTimer = null;
}

function releaseCollapseKey(): void {
  try {
    collapseKey?.unregister();
  } catch (err) {
    console.error('[shortcuts] the collapse key could not be given back:', err);
  }
}

function closeWindow(bar: BrowserWindow): void {
  if (bar.isDestroyed() || closing.has(bar)) return;
  closing.add(bar);
  clearLimit();
  bar.close();
}

/**
 * Makes the meeting bar for a meeting that was just agreed to. A bar that exists already is left exactly as it is: the agreement
 * refuses while one exists, so this is only a guard against touching a running meeting's window. A destroyed window left in the
 * slot is no bar. A bar whose meeting has not started 15 seconds later is closed and the user is told. `opts` carries the agreed
 * screen-share choice to the window.
 */
export function createBar(opts: OverlayOptions): void {
  const existing = getOverlay();
  if (existing && !existing.isDestroyed()) return;
  clearLimit();
  const started = barWatch?.mark() ?? (() => false);
  const bar: BrowserWindow = createOverlay(
    {
      // The meeting ends with the bar, whatever closed it (the existing hook); a close that ended the meeting first finds it idle.
      // The bar that raised the event is then closed too, so a bar whose page went away with no meeting running does not stay:
      // a hidden bar would make every later agreement refuse. By the closed event there is no bar left to close.
      onGone: () => {
        try {
          onOverlayGone();
        } finally {
          if (getOverlay() === bar) closeWindow(bar);
        }
      },
      onClosed: () => {
        clearLimit();
        releaseCollapseKey();
        const main = getMainWindow();
        const next = afterOverlayClosed({
          mainExists: main !== null,
          mainVisible: main !== null && main.isVisible() && !main.isMinimized(),
          quitting: isQuitting(),
        });
        if (next === 'show-main') showMainWindow();
      },
    },
    primaryWorkArea(),
    // Electron's `screen` has its events typed per name; overlay.ts only passes the two display events it listens for.
    screen as unknown as ScreenLike,
    opts,
  );
  // The key is taken for as long as this bar exists. A refusal or an error there never stops the bar: the button still collapses it.
  try {
    collapseKey?.register();
  } catch (err) {
    console.error('[shortcuts] the collapse key could not be taken:', err);
  }
  const mine: { handle: unknown } = { handle: null };
  mine.handle = timers.set(() => {
    if (limitTimer === mine) limitTimer = null;
    const current = getOverlay();
    const isThisBar = current === bar && !bar.isDestroyed();
    if (!unstartedBarShouldClose({ isThisBar, started: started() })) return;
    try {
      barWatch?.onNeverStarted();
    } finally {
      closeWindow(bar);
    }
  }, BAR_START_LIMIT_MS);
  limitTimer = mine;
}

/**
 * Closes the bar that exists at this moment, if there is one. The window's `closed` event then ends a meeting that is still
 * running and brings the main window back. Called for every end of a meeting, so by then the meeting is idle and the event's
 * stop does nothing: there is no loop. A bar made later for the next meeting is a different window and is not touched by an
 * earlier call, because the call applies at once to what exists.
 */
export function closeBar(): void {
  const bar = getOverlay();
  if (bar) closeWindow(bar);
}

/** Sets the bar's height to what its page asked for, clamped by the work area of the display the bar is on. */
export function resizeBar(height: number): void {
  resizeOverlay(height);
}

/** Tells main the bar's page now draws the tile (true) or the bar (false); the window's size follows. */
export function collapseBar(collapsed: boolean): void {
  setOverlayCollapsed(collapsed);
}

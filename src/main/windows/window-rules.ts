// Pure rules for how the two windows hand over to each other. No Electron here, so they are tested directly.

/** How long a created overlay that has not been shown yet still counts as opening. After that its page is taken as never loading. */
export const OVERLAY_OPENING_MS = 10_000;

/** An overlay that was created and has not been shown for the first time yet, and was created less than OVERLAY_OPENING_MS ago. */
export function overlayOpening(s: { shownOnce: boolean; ageMs: number }): boolean {
  return !s.shownOnce && s.ageMs < OVERLAY_OPENING_MS;
}

/**
 * Closing the main window hides it while the overlay is on screen (visible, or minimized with a taskbar button) or still
 * opening (created, not yet painted), because a meeting may be running there. The user cannot hide or minimize the bar, so
 * with no bar, or one that is neither on screen nor opening (a window that is already closing), nothing would be left to reach:
 * the main window closes and the app ends (a bar still open is closed with it: it is an open window, so the app would not end otherwise).
 */
export function closeDecision(s: {
  overlayOnScreen: boolean;
  overlayOpening: boolean;
  quitting: boolean;
}): 'hide' | 'close' {
  return (s.overlayOnScreen || s.overlayOpening) && !s.quitting ? 'hide' : 'close';
}

/**
 * What closing the main window does to the windows around it. A close always ends an audio test: its hidden window counts as an open
 * window, so left alone it would keep the app alive after the last visible window closed. The app ends when the main window really
 * closes (the bar is closed with it and the test window is destroyed), and not when the close only hides it.
 */
export function closePlan(s: { overlayOnScreen: boolean; overlayOpening: boolean; quitting: boolean }): {
  decision: 'hide' | 'close';
  endTest: true;
  appEnds: boolean;
} {
  const decision = closeDecision(s);
  return { decision, endTest: true, appEnds: decision === 'close' };
}

/** When the overlay is gone, bring the main window back if it is hidden or minimized, unless the app is quitting. */
export function afterOverlayClosed(s: {
  mainExists: boolean;
  mainVisible: boolean;
  quitting: boolean;
}): 'show-main' | 'none' {
  return s.mainExists && !s.mainVisible && !s.quitting ? 'show-main' : 'none';
}

/** How long a bar may exist before its page starts the meeting. After that the bar is closed and the user is told. */
export const BAR_START_LIMIT_MS = 15_000;

/** The 15 second timer of a bar fired: close it only if it is still the bar the timer was made for and its meeting never started. */
export function unstartedBarShouldClose(s: { isThisBar: boolean; started: boolean }): boolean {
  return s.isThisBar && !s.started;
}

export const BAR_WIDTH = 860;
export const BAR_MARGIN = 12;
export const BAR_MIN_HEIGHT = 96;

/** A display's work area (the screen less the task bar), in screen pixels. */
export interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the meeting bar is made: `min(860, work area width - 24)` wide, centred, 12 below the top edge of the work area it is given. */
export function barBounds(workArea: WorkArea): WorkArea {
  const width = Math.max(TILE_WIDTH, Math.min(BAR_WIDTH, workArea.width - 2 * BAR_MARGIN));
  return {
    x: workArea.x + Math.floor((workArea.width - width) / 2),
    y: workArea.y + BAR_MARGIN,
    width,
    height: BAR_MIN_HEIGHT,
  };
}

/** The collapsed bar, the tile: the bar window at this fixed size. */
export const TILE_WIDTH = 132;
export const TILE_HEIGHT = 44;

/**
 * The rectangle moved, never resized, so that it is wholly inside the work area. A rectangle larger than the work area (in a direction)
 * has its edge on the work area's near edge there. Pure: the callers read the position back from a window (safe) and take the size from
 * stored numbers, never from the window.
 */
export function clampInto(rect: WorkArea, workArea: WorkArea): WorkArea {
  const fit = (pos: number, size: number, start: number, span: number): number =>
    size >= span ? start : Math.min(Math.max(pos, start), start + span - size);
  return {
    x: fit(rect.x, rect.width, workArea.x, workArea.width),
    y: fit(rect.y, rect.height, workArea.y, workArea.height),
    width: rect.width,
    height: rect.height,
  };
}

/** The tile sits where the bar's top-left corner is, moved if it must be so that it is wholly inside the work area it is given. The size is these constants. */
export function tileBounds(at: { x: number; y: number }, workArea: WorkArea): WorkArea {
  return clampInto({ x: at.x, y: at.y, width: TILE_WIDTH, height: TILE_HEIGHT }, workArea);
}

/** The height main gives the bar for the height its page asked for: not below the bar's own height, not above 70% of the work area. */
export function clampBarHeight(requested: number, workArea: { height: number }): number {
  // Integer arithmetic: 0.7 * 720 is 503.99999999999994 in floating point, which would round down to 503.
  return Math.max(BAR_MIN_HEIGHT, Math.min(requested, Math.floor((7 * workArea.height) / 10)));
}

/**
 * The one placement of the bar in its expanded shape: every bounds change of the bar is this rectangle. The width comes from `BAR_WIDTH` and the
 * work area each time (as `barBounds` gives it), the height is clamped as `clampBarHeight` does and never exceeds the work area, and the
 * position is moved (never above the top, never past an edge) so the rectangle is wholly inside the work area it is given.
 */
export function barPlacement(at: { x: number; y: number }, wantedHeight: number, workArea: WorkArea): WorkArea {
  const width = Math.max(TILE_WIDTH, Math.min(BAR_WIDTH, workArea.width - 2 * BAR_MARGIN)); // never narrower than the tile
  const height = Math.max(0, Math.min(clampBarHeight(wantedHeight, workArea), workArea.height));
  return clampInto({ x: at.x, y: at.y, width, height }, workArea);
}

/** The Ask shortcut goes to the overlay when it exists; otherwise the main window opens on its Ask view. */
export function askShortcutTarget(s: { overlayExists: boolean }): 'overlay' | 'main-ask' {
  return s.overlayExists ? 'overlay' : 'main-ask';
}

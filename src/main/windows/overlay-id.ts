import { getOverlay } from './overlay';

// Read at every call, never kept: a bar made again has a new id, and a bar being destroyed is no bar.

/** A meeting bar exists now: made, and not destroyed. */
export function barExists(): boolean {
  const win = getOverlay();
  return !!win && !win.isDestroyed();
}

/** The webContents id of the meeting bar, or null when there is none. */
export function overlayWebContentsId(): number | null {
  const win = getOverlay();
  return win && !win.isDestroyed() ? win.webContents.id : null;
}

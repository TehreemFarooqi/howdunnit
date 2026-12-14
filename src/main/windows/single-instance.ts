// One running copy of the app. A second launch quits at once and asks the first to come forward.
import { findHandBackArg } from '../services/account/protocol';

export interface SingleInstanceApp {
  requestSingleInstanceLock(): boolean;
  quit(): void;
  /** The second instance's command line is read for one thing only: a `howdunnit://` link. Its working directory is never read. */
  on(event: 'second-instance', listener: (event: unknown, argv: string[]) => void): unknown;
}

export interface SingleInstanceWindows {
  showMain(): void;
  overlay(): { isVisible(): boolean; isMinimized(): boolean; restore(): void; showInactive(): void } | null;
}

/** Returns false (after asking the app to quit) when another copy already runs; the caller then starts nothing. */
export function claimSingleInstance(
  app: SingleInstanceApp,
  windows: SingleInstanceWindows,
  onLink?: (link: string) => void,
): boolean {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return false;
  }
  app.on('second-instance', (_event, argv) => {
    const link = Array.isArray(argv) ? findHandBackArg(argv) : null;
    if (link) onLink?.(link);
    windows.showMain(); // restores a minimized window, creates a closed one, focuses
    const overlay = windows.overlay();
    // The bar is on screen for as long as it exists: one that is minimized or not visible comes back, without focus.
    if (overlay) {
      if (overlay.isMinimized()) overlay.restore();
      if (!overlay.isVisible()) overlay.showInactive();
    }
  });
  return true;
}

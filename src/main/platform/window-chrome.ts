import { hostPlatformOf, screenShareHiding } from '../../shared/platform';

/** The window calls the bar makes. Optional, so a method the table does not use is never read. */
export interface ChromeWindow {
  setContentProtection?(enable: boolean): void;
  setVisibleOnAllWorkspaces?(
    visible: boolean,
    options?: { visibleOnFullScreen?: boolean; skipTransformProcessType?: boolean },
  ): void;
  setAlwaysOnTop?(flag: boolean, level?: 'floating' | 'screen-saver'): void;
  setSkipTaskbar?(skip: boolean): void;
  setFocusable?(focusable: boolean): void;
}

function safely(call: () => void): void {
  try {
    call();
  } catch {
    // A platform call must not stop the bar being created, or a later focus change.
  }
}

/**
 * Content protection is macOS and Windows only (Electron 45.2.1). It is not called when hiding is unavailable.
 * On macOS the call is still made: the flag is only partial, because ScreenCaptureKit can ignore it.
 */
export function applyContentProtection(win: ChromeWindow, platform: string, hide: boolean): void {
  if (screenShareHiding(platform) === 'unavailable') return;
  win.setContentProtection?.(hide);
}

/**
 * `setAlwaysOnTop` itself is not limited to macOS and Windows. The level argument is (Electron 45.2.1), so Linux
 * gets the flag alone. On Wayland that call is not supported.
 */
export function applyAlwaysOnTop(win: ChromeWindow, platform: string, level: 'floating' | 'screen-saver'): void {
  safely(() => {
    if (hostPlatformOf(platform) === 'linux') win.setAlwaysOnTop?.(true);
    else win.setAlwaysOnTop?.(true, level);
  });
}

/** Once, when the macOS bar is created: visible on every Space, including a full-screen one. */
export function applyVisibleOnAllWorkspaces(win: ChromeWindow, platform: string): void {
  if (hostPlatformOf(platform) !== 'darwin') return;
  win.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
}

/** `setSkipTaskbar` is macOS and Windows only (Electron 45.2.1). */
export function applySkipTaskbar(win: ChromeWindow, platform: string, skip: boolean): void {
  if (hostPlatformOf(platform) === 'linux') return;
  safely(() => win.setSkipTaskbar?.(skip));
}

/**
 * Marked macOS and Windows only in the Electron 45.2.1 docs. On Linux the same build does not throw, and
 * `isFocusable()` becomes false, so the listening bar can stay passive. A missing method is not invoked.
 * `platform` is accepted so every chrome call has the same shape; the call is made on each named system.
 */
export function applyFocusable(win: ChromeWindow, platform: string, focusable: boolean): void {
  void platform;
  safely(() => win.setFocusable?.(focusable));
}

/** The Dock calls the main window makes. */
export interface DockChrome {
  hide(): void;
  show(): Promise<void>;
}

/** Takes the app's icon out of the Dock, which is macOS only. True when it was asked to. */
export function hideDockIcon(dock: DockChrome | undefined, platform: string): boolean {
  if (hostPlatformOf(platform) !== 'darwin' || !dock) return false;
  safely(() => dock.hide());
  return true;
}

/** Puts the icon back. macOS answers later; a refusal must not keep the window from being shown. */
export async function showDockIcon(dock: DockChrome | undefined, platform: string): Promise<void> {
  if (hostPlatformOf(platform) !== 'darwin') return;
  await dock?.show().catch(() => undefined);
}

/** `setAppUserModelId` is Windows only. A throw must not stop startup. */
export function applyAppUserModelId(platform: string, setId: (id: string) => void, id: string): void {
  if (hostPlatformOf(platform) !== 'win32') return;
  safely(() => setId(id));
}

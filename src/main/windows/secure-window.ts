import { app, BrowserWindow, type BrowserWindowConstructorOptions, type WebContents } from 'electron';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ThemeSetting } from '../../shared/types';

// The only way the app creates a window. Web preferences are fixed here and
// cannot be overridden by a caller.

export type PageName = 'overlay' | 'app' | 'audio-test';

export function secureWebPreferences(preloadPath: string): Electron.WebPreferences {
  return {
    preload: preloadPath,
    sandbox: true,
    devTools: !app.isPackaged,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    webviewTag: false,
    allowRunningInsecureContent: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    spellcheck: false,
    // No page uses Web Bluetooth, which the permission handlers do not cover; the Mac packages carry no text for it.
    disableBlinkFeatures: 'WebBluetooth',
  };
}

const THEMES: readonly string[] = ['dark', 'light', 'system'];

/**
 * Dev server URL when electron-vite sets one (unpackaged only), else the built page as a file URL.
 * The theme setting travels in the query, so the page can apply it before it renders.
 */
export function pageUrl(
  page: PageName,
  devUrl: string | undefined = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL,
  theme: ThemeSetting = 'dark',
): string {
  const query = `?theme=${THEMES.includes(theme) ? theme : 'dark'}`;
  if (devUrl) return `${devUrl}/${page}/index.html${query}`;
  return pathToFileURL(resolve(__dirname, '../renderer', page, 'index.html')).href + query;
}

/** The window colour shown before the page paints: the dark ground, or the light ground when the effective theme is light. */
export function windowBackground(theme: ThemeSetting, systemDark: boolean): '#1c1e20' | '#eef0f1' {
  const light = theme === 'light' || (theme === 'system' && !systemDark);
  return light ? '#eef0f1' : '#1c1e20';
}

/** The drawn caption buttons' colours: the `--ground` and `--ink` of tokens.css for the effective theme. */
export function titleBarColors(theme: ThemeSetting, systemDark: boolean): { color: string; symbolColor: string } {
  const light = theme === 'light' || (theme === 'system' && !systemDark);
  return light ? { color: '#eef0f1', symbolColor: '#17191b' } : { color: '#1c1e20', symbolColor: '#eef0f1' };
}

/** A file address's path with its drive letter in upper case: Chromium writes `D:` whatever case the app was started from. */
const pathKey = (u: URL): string =>
  u.protocol === 'file:' ? u.pathname.replace(/^\/([a-zA-Z]):/, (_m, d: string) => `/${d.toUpperCase()}:`) : u.pathname;

/** True when `target` is the same page as `current`: same origin, host and path, where a file address's drive letter may differ in case. The query (the theme) and the #hash may differ. */
export function isSamePage(target: string, current: string): boolean {
  try {
    const a = new URL(target);
    const b = new URL(current);
    // A file address has no origin to compare: its host says which computer.
    return a.origin === b.origin && a.host === b.host && pathKey(a) === pathKey(b);
  } catch {
    return false;
  }
}

export function guardNavigation(wc: WebContents, currentPage: string): void {
  const block = (event: { preventDefault(): void }, url: string): void => {
    if (!isSamePage(url, currentPage)) event.preventDefault();
  };
  wc.on('will-navigate', block);
  wc.on('will-redirect', block);
  wc.on('will-attach-webview', (event) => event.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
}

/**
 * The icon file to give a window, or undefined. A packaged app's executable already carries the icon and the installed folder has no
 * `build/` folder, so nothing is passed. Unpackaged, the file is looked for under the app folder (the repository) and passed only when it exists.
 */
export function windowIconPath(
  appPath: string,
  packaged: boolean,
  platform: NodeJS.Platform = process.platform,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  if (packaged) return undefined;
  const names = platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico'];
  return names.map((name) => join(appPath, 'build', name)).find((path) => exists(path));
}

export function createSecureWindow(
  page: PageName,
  options: Omit<BrowserWindowConstructorOptions, 'webPreferences'>,
  beforeLoad?: (win: BrowserWindow) => void,
  /** Opens the page at this #fragment, which the page reads as its target section. */
  fragment?: string,
  theme: ThemeSetting = 'dark',
): BrowserWindow {
  const safe: BrowserWindowConstructorOptions = { ...options };
  delete safe.webPreferences; // a caller cannot loosen the preferences
  const icon = windowIconPath(app.getAppPath(), app.isPackaged);
  const win = new BrowserWindow({
    ...safe,
    ...(icon ? { icon } : {}),
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js')),
  });
  const url = pageUrl(page, undefined, theme);
  try {
    // A peer connection sends no UDP except through a proxy, and the pages' session has none that leads anywhere.
    win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    guardNavigation(win.webContents, url);
    beforeLoad?.(win); // e.g. content protection must be set before the page is shown
  } catch (err) {
    if (!win.isDestroyed()) win.destroy();
    throw err;
  }
  // A window destroyed while it still loads (the audio test stopped at once) rejects with ERR_ABORTED: nobody is left to care. Any other failure is thrown on as before.
  win.loadURL(fragment ? url + '#' + fragment : url).catch((err: unknown) => {
    if (!win.isDestroyed()) throw err;
  });
  return win;
}

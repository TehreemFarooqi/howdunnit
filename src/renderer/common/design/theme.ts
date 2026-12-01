import type { ThemeSetting } from '../../../shared/types';

// The theme reaches a page as ?theme=<setting> in its URL and is applied as data-theme on <html> before React renders.
// The three functions below are pure; initTheme is the only part that touches window and document.

export type { ThemeSetting };

export function themeFromSearch(search: string): ThemeSetting {
  const value = new URLSearchParams(search).get('theme');
  return value === 'light' || value === 'system' || value === 'dark' ? value : 'dark';
}

export function effectiveTheme(setting: ThemeSetting, systemDark: boolean): 'dark' | 'light' {
  if (setting === 'system') return systemDark ? 'dark' : 'light';
  return setting;
}

/** Light sets data-theme="light"; dark removes it (dark is the stylesheet default). */
export function applyTheme(root: { dataset: Record<string, string | undefined> }, theme: 'dark' | 'light'): void {
  if (theme === 'light') root.dataset.theme = 'light';
  else delete root.dataset.theme;
}

type Media = { matches: boolean; addEventListener(type: 'change', fn: () => void): void };
export interface ThemeDeps {
  search: string;
  matchMedia?: (query: string) => Media;
  root: { dataset: Record<string, string | undefined> };
  onSettingsChanged?: (fn: (next: { appearance?: { theme?: string } }) => void) => void;
}

/**
 * Applies the theme from the page URL. With fixedDark (the overlay) it applies dark and listens to nothing.
 * Otherwise `system` follows the OS (dark when the browser cannot say), and a changed theme in the settings-changed event re-applies it.
 * The second parameter is for tests; the page passes nothing.
 */
export function initTheme(opts: { fixedDark?: boolean }, deps?: ThemeDeps): void {
  const d: ThemeDeps = deps ?? {
    search: location.search,
    matchMedia: window.matchMedia?.bind(window),
    root: document.documentElement,
    onSettingsChanged: window.howdunnit?.onSettingsChanged?.bind(window.howdunnit),
  };
  if (opts.fixedDark) {
    applyTheme(d.root, 'dark');
    return;
  }
  const media = d.matchMedia?.('(prefers-color-scheme: dark)');
  let setting = themeFromSearch(d.search);
  const apply = (): void => applyTheme(d.root, effectiveTheme(setting, media?.matches ?? true));
  apply();
  media?.addEventListener('change', apply);
  d.onSettingsChanged?.((next) => {
    const theme = next.appearance?.theme;
    if (theme !== 'dark' && theme !== 'light' && theme !== 'system') return;
    setting = theme;
    apply();
  });
}

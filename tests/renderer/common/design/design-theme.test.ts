import { describe, expect, it, vi } from 'vitest';
import { applyTheme, effectiveTheme, initTheme, themeFromSearch } from '../../../../src/renderer/common/design/theme';

describe('themeFromSearch', () => {
  it('reads the three values', () => {
    expect(themeFromSearch('?theme=light')).toBe('light');
    expect(themeFromSearch('?theme=system')).toBe('system');
    expect(themeFromSearch('?theme=dark')).toBe('dark');
  });
  it('gives dark for a missing, unknown or empty value', () => {
    for (const s of ['', '?theme=purple', '?x=1', '?theme=', '?theme=LIGHT', '?theme=light%00']) {
      expect(themeFromSearch(s), s).toBe('dark');
    }
  });
  it('finds the value among other parameters', () => {
    expect(themeFromSearch('?a=1&theme=light')).toBe('light');
  });
});

describe('effectiveTheme', () => {
  it('resolves all six combinations', () => {
    expect(effectiveTheme('dark', true)).toBe('dark');
    expect(effectiveTheme('dark', false)).toBe('dark');
    expect(effectiveTheme('light', true)).toBe('light');
    expect(effectiveTheme('light', false)).toBe('light');
    expect(effectiveTheme('system', true)).toBe('dark');
    expect(effectiveTheme('system', false)).toBe('light');
  });
});

describe('applyTheme', () => {
  it('sets data-theme for light and removes it for dark', () => {
    const root: { dataset: Record<string, string | undefined> } = { dataset: {} };
    applyTheme(root, 'light');
    expect(root.dataset.theme).toBe('light');
    applyTheme(root, 'dark');
    expect('theme' in root.dataset).toBe(false);
  });
});

describe('initTheme', () => {
  const mk = () => ({ dataset: {} as Record<string, string | undefined> });
  it('applies a light setting', () => {
    const root = mk();
    initTheme({}, { search: '?theme=light', root });
    expect(root.dataset.theme).toBe('light');
  });
  it('treats system as dark when matchMedia is missing', () => {
    const root = mk();
    initTheme({}, { search: '?theme=system', root });
    expect(root.dataset.theme).toBeUndefined();
  });
  it('follows the OS for system, and a later settings change', () => {
    const root = mk();
    let change: () => void = () => undefined;
    const media = { matches: false, addEventListener: (_t: 'change', fn: () => void) => void (change = fn) };
    let push: (n: { appearance?: { theme?: string } }) => void = () => undefined;
    initTheme(
      {},
      { search: '?theme=system', root, matchMedia: () => media, onSettingsChanged: (fn) => void (push = fn) },
    );
    expect(root.dataset.theme).toBe('light');
    media.matches = true;
    change();
    expect(root.dataset.theme).toBeUndefined();
    push({ appearance: { theme: 'light' } });
    expect(root.dataset.theme).toBe('light');
    push({ appearance: { theme: 'bogus' } });
    expect(root.dataset.theme).toBe('light');
  });
  it('fixedDark applies dark and never subscribes', () => {
    const root = mk();
    const onSettingsChanged = vi.fn();
    const matchMedia = vi.fn();
    initTheme({ fixedDark: true }, { search: '?theme=light', root, matchMedia, onSettingsChanged });
    expect(root.dataset.theme).toBeUndefined();
    expect(onSettingsChanged).not.toHaveBeenCalled();
    expect(matchMedia).not.toHaveBeenCalled();
  });
});

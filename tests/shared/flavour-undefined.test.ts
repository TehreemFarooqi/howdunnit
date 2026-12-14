import { afterEach, describe, expect, it, vi } from 'vitest';

const g = globalThis as Record<string, unknown>;
const saved = g.__HOWDUNNIT_FLAVOUR__;

afterEach(() => {
  g.__HOWDUNNIT_FLAVOUR__ = saved;
  vi.resetModules();
});

// The headless brain CLI runs through tsx, which defines no __HOWDUNNIT_FLAVOUR__. The module must still load, as the GitHub build.
describe('build flavour without a build-time define', () => {
  it('loads and is the GitHub flavour when the symbol does not exist', async () => {
    delete g.__HOWDUNNIT_FLAVOUR__;
    expect('__HOWDUNNIT_FLAVOUR__' in g).toBe(false);
    vi.resetModules();
    const { FLAVOUR, accountAvailable } = await import('../../src/shared/flavour');
    expect(FLAVOUR).toBe('github');
    expect(accountAvailable()).toBe(false);
  });
});

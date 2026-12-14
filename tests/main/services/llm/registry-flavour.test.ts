import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.resetModules();
  vi.doUnmock('../../../../src/shared/flavour');
});

async function registryIn(flavour: 'github' | 'store') {
  vi.doMock('../../../../src/shared/flavour', () => ({
    FLAVOUR: flavour,
    accountAvailable: () => flavour === 'store',
  }));
  return import('../../../../src/main/services/llm/registry');
}

describe('providers by build flavour', () => {
  it('the GitHub build neither lists nor returns the account provider', async () => {
    const r = await registryIn('github');
    expect(r.listLlmProviders().map((p) => p.id)).not.toContain('howdunnit');
    expect(() => r.getLlmProvider('howdunnit')).toThrow();
  });

  it('the Store build lists it after the others and does not ask for a key', async () => {
    const r = await registryIn('store');
    const ids = r.listLlmProviders().map((p) => p.id);
    expect(ids).toContain('howdunnit');
    expect(ids[ids.length - 1]).toBe('howdunnit');
    expect(r.listLlmProviders().find((p) => p.id === 'howdunnit')?.needsApiKey).toBe(false);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.doUnmock('../../src/shared/flavour'));

async function loadIn(flavour: 'github' | 'store') {
  vi.resetModules();
  vi.doMock('../../src/shared/flavour', () => ({
    FLAVOUR: flavour,
    accountAvailable: () => flavour === 'store',
  }));
  const providers = await import('../../src/shared/providers');
  const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');
  const { listensThroughAccount } = await import('../../src/shared/account-listening');
  return { providers, DEFAULT_SETTINGS, listensThroughAccount };
}

describe('what each build offers', () => {
  it('the Store build offers the Howdunnit account and no other provider', async () => {
    const { providers } = await loadIn('store');
    expect(providers.availableProviderIds()).toEqual(['howdunnit']);
  });

  it('the GitHub build offers every provider except the account', async () => {
    const { providers } = await loadIn('github');
    const ids = providers.availableProviderIds();
    expect(ids).not.toContain('howdunnit');
    expect(ids).toEqual(providers.PROVIDER_IDS.filter((id) => id !== 'howdunnit'));
  });

  it('a fresh install answers with the account in the Store build and Anthropic in the GitHub build', async () => {
    expect((await loadIn('store')).DEFAULT_SETTINGS.llm.provider).toBe('howdunnit');
    expect((await loadIn('github')).DEFAULT_SETTINGS.llm.provider).toBe('anthropic');
  });

  it('the default answer model is the same in both builds, and the account serves it', async () => {
    const store = await loadIn('store');
    const github = await loadIn('github');
    expect(store.DEFAULT_SETTINGS.llm.model).toBe(github.DEFAULT_SETTINGS.llm.model);
    expect(store.DEFAULT_SETTINGS.llm.model).toBe('claude-sonnet-5-5');
  });

  it('meetings listen through the account in the Store build only', async () => {
    expect((await loadIn('store')).listensThroughAccount()).toBe(true);
    expect((await loadIn('github')).listensThroughAccount()).toBe(false);
  });
});

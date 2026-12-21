import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '' }, safeStorage: {} }));

afterEach(() => vi.doUnmock('../../../../src/shared/flavour'));

async function statusIn(flavour: 'github' | 'store'): Promise<Record<string, boolean>> {
  vi.resetModules();
  vi.doMock('../../../../src/shared/flavour', () => ({
    FLAVOUR: flavour,
    accountAvailable: () => flavour === 'store',
  }));
  const { secretsStatus } = await import('../../../../src/main/services/config/secrets');
  // A packaged app reads no key from the environment, so the answer is only what the store holds: nothing.
  return secretsStatus({ isPackaged: true, env: {} });
}

describe('which key slots the status reports', () => {
  it('the Store build has none: it takes no own key', async () => {
    expect(await statusIn('store')).toEqual({});
  });

  it('the GitHub build reports every slot, set or not', async () => {
    expect(Object.keys(await statusIn('github')).sort()).toEqual([
      'anthropic',
      'deepgram',
      'gemini',
      'openai',
      'openai-compatible',
    ]);
  });
});

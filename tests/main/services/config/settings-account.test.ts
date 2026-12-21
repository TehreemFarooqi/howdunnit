import { tempDir } from '../../../helpers/temp';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('electron', () => ({ app: { getPath: () => h.dir } }));

beforeEach(() => {
  h.dir = tempDir('howdunnit-settings-account-');
  vi.resetModules();
  writeFileSync(
    join(h.dir, 'settings.json'),
    JSON.stringify({ llm: { provider: 'howdunnit', model: 'claude-sonnet-5-5', maxTokens: 2000 } }),
  );
});
afterEach(() => {
  vi.doUnmock('../../../../src/shared/flavour');
});

async function loadIn(flavour: 'github' | 'store') {
  vi.doMock('../../../../src/shared/flavour', () => ({
    FLAVOUR: flavour,
    accountAvailable: () => flavour === 'store',
  }));
  const { settings } = await import('../../../../src/main/services/config/settings');
  return settings().get();
}

describe('settings saved with the Howdunnit account provider', () => {
  it('the Store build keeps it', async () => {
    const s = await loadIn('store');
    expect(s.llm.provider).toBe('howdunnit');
    expect(s.llm.model).toBe('claude-sonnet-5-5');
  });

  it('the Store build replaces a stored model the account does not serve, and keeps Haiku', async () => {
    for (const [stored, expected] of [
      ['claude-opus-5-5', 'claude-sonnet-5-5'],
      ['claude-haiku-5-5', 'claude-haiku-5-5'],
    ]) {
      vi.resetModules();
      writeFileSync(
        join(h.dir, 'settings.json'),
        JSON.stringify({ llm: { provider: 'howdunnit', model: stored, maxTokens: 2000 } }),
      );
      expect((await loadIn('store')).llm.model).toBe(expected);
    }
  });

  it('the GitHub build starts on the default provider and its model', async () => {
    const { DEFAULT_PROVIDER } = await import('../../../../src/shared/providers');
    const { DEFAULT_SETTINGS } = await import('../../../../src/shared/constants');
    const s = await loadIn('github');
    expect(s.llm.provider).toBe(DEFAULT_PROVIDER);
    expect(s.llm.model).toBe(DEFAULT_SETTINGS.llm.model);
  });

  it('the Store build starts a fresh install on the account', async () => {
    rmSync(join(h.dir, 'settings.json'));
    expect((await loadIn('store')).llm.provider).toBe('howdunnit');
  });
});

describe('the Store build offers no own-key provider', () => {
  it('settings saved with an own-key provider start on the account and its model', async () => {
    writeFileSync(
      join(h.dir, 'settings.json'),
      JSON.stringify({ llm: { provider: 'openai', model: 'gpt-6.1-terra', maxTokens: 2000 } }),
    );
    const s = await loadIn('store');
    expect(s.llm.provider).toBe('howdunnit');
    expect(s.llm.model).toBe('claude-sonnet-5-5');
  });

  it('a settings update naming an own-key provider leaves the account in place', async () => {
    vi.doMock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));
    const { settings } = await import('../../../../src/main/services/config/settings');
    const next = settings().set({ llm: { provider: 'ollama', model: 'llama' } });
    expect(next.llm.provider).toBe('howdunnit');
    expect(next.llm.model).toBe('claude-sonnet-5-5');
    expect(settings().get().llm.provider).toBe('howdunnit');
  });

  it('the GitHub build still lets an update choose an own-key provider', async () => {
    vi.doMock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'github', accountAvailable: () => false }));
    const { settings } = await import('../../../../src/main/services/config/settings');
    expect(settings().set({ llm: { provider: 'openai' } }).llm.provider).toBe('openai');
  });
});

import { tempDir } from '../../../helpers/temp';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { readFileSync as ReadFileSync } from 'fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { applySettingsPatch } from '../../../../src/main/services/config/settings-patch';
import type * as SecretsModule from '../../../../src/main/services/config/secrets';
import type { settings as settingsFn } from '../../../../src/main/services/config/settings';
import { deepMerge } from '../../../../src/shared/merge';

const h = vi.hoisted(() => ({ dir: '', held: false }));
// Another program holds settings.json.
vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<{ readFileSync: typeof ReadFileSync }>();
  return {
    ...real,
    readFileSync: (...args: Parameters<typeof real.readFileSync>) => {
      if (h.held && String(args[0]).endsWith('settings.json'))
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return real.readFileSync(...args);
    },
  };
});
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isPackaged: true },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (s: string) => Buffer.from('enc:' + s)),
    decryptStringAsync: vi.fn(async (b: Buffer) => ({ result: b.toString().slice(4), shouldReEncrypt: false })),
  },
}));

type Mods = {
  apply: typeof applySettingsPatch;
  settings: typeof settingsFn;
  secrets: typeof SecretsModule;
};
let m: Mods;

const url = (s: ReturnType<Mods['settings']>) => s.get().llm.endpoints.openaiCompatible.baseURL;

beforeEach(async () => {
  h.dir = tempDir('howdunnit-patch-');
  h.held = false;
  vi.resetModules();
  m = {
    apply: (await import('../../../../src/main/services/config/settings-patch')).applySettingsPatch,
    settings: (await import('../../../../src/main/services/config/settings')).settings,
    secrets: await import('../../../../src/main/services/config/secrets'),
  };
  await m.secrets.initSecrets();
});

const patchUrl = (baseURL: string) => ({ llm: { endpoints: { openaiCompatible: { baseURL } } } });

describe('applySettingsPatch', () => {
  it('deletes the stored OpenAI-compatible key when the base URL changes', async () => {
    await m.apply(patchUrl('https://a.example/v1'));
    await m.secrets.setSecret('openai-compatible', 'sk-compat');
    await m.apply(patchUrl('https://b.example/v1'));
    expect(m.secrets.getSecret('openai-compatible')).toBeNull();
    expect(url(m.settings())).toBe('https://b.example/v1');
  });

  it('deletes it when a URL is set for the first time', async () => {
    await m.secrets.setSecret('openai-compatible', 'sk-compat');
    await m.apply(patchUrl('https://a.example/v1'));
    expect(m.secrets.getSecret('openai-compatible')).toBeNull();
  });

  it('keeps the key when the URL is the same, differing only by a trailing slash or host case', async () => {
    await m.apply(patchUrl('https://a.example/v1'));
    await m.secrets.setSecret('openai-compatible', 'sk-compat');
    await m.apply(patchUrl('https://a.example/v1/'));
    await m.apply(patchUrl('https://A.EXAMPLE/v1'));
    expect(m.secrets.getSecret('openai-compatible')).toBe('sk-compat');
  });

  it('keeps the key for patches that do not touch the endpoint, and for Ollama changes', async () => {
    await m.secrets.setSecret('openai-compatible', 'sk-compat');
    await m.apply({ setupDone: true });
    await m.apply({ llm: { endpoints: { ollama: { baseURL: 'http://localhost:11435' } } } });
    expect(m.secrets.getSecret('openai-compatible')).toBe('sk-compat');
  });

  it('keeps the key when the new URL cannot be saved because the settings file is held', async () => {
    await m.apply(patchUrl('https://a.example/v1'));
    await m.secrets.setSecret('openai-compatible', 'sk-compat');
    h.held = true;
    vi.resetModules();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const apply = (await import('../../../../src/main/services/config/settings-patch')).applySettingsPatch;
    const secrets = await import('../../../../src/main/services/config/secrets');
    await secrets.initSecrets();
    await expect(apply(patchUrl('https://b.example/v1'))).rejects.toThrow();
    expect(secrets.getSecret('openai-compatible')).toBe('sk-compat');
  });

  it('does not apply the new URL if the key could not be deleted (fails closed)', async () => {
    await m.apply(patchUrl('https://a.example/v1'));
    await m.secrets.setSecret('openai-compatible', 'sk-compat');
    const vault = join(h.dir, 'secrets.json');
    expect(existsSync(vault)).toBe(true);
    rmSync(vault);
    mkdirSync(vault); // a directory where the file should be: every write fails
    await expect(m.apply(patchUrl('https://evil.example/v1'))).rejects.toThrow();
    expect(url(m.settings())).toBe('https://a.example/v1');
  });
});

describe('settings and key writes are seen as in progress until they finish', () => {
  it('an address change (which deletes the stored key first) is in progress from the call until it is saved', async () => {
    const writes = await import('../../../../src/main/services/config/config-writes');
    expect(writes.configWriteInFlight()).toBe(false);
    const pending = m.apply(patchUrl('https://b.example/v1'));
    expect(writes.configWriteInFlight()).toBe(true);
    await pending;
    expect(writes.configWriteInFlight()).toBe(false);
  });

  it('a key save is in progress from the call until it is on disk', async () => {
    const writes = await import('../../../../src/main/services/config/config-writes');
    const pending = m.secrets.setSecret('anthropic', 'sk-test-value');
    expect(writes.configWriteInFlight()).toBe(true);
    await pending;
    expect(writes.configWriteInFlight()).toBe(false);
  });
});

describe('deepMerge prototype safety', () => {
  it('ignores __proto__, constructor and prototype keys at any depth', () => {
    const patch = JSON.parse(
      '{"a": {"__proto__": {"polluted": true}, "constructor": {"prototype": {"polluted2": true}}, "prototype": {"x": 1}, "ok": 2}}',
    );
    const out = deepMerge({ a: { ok: 1 } } as Record<string, unknown>, patch) as { a: Record<string, unknown> };
    expect(out.a.ok).toBe(2);
    expect(Object.hasOwn(out.a, '__proto__')).toBe(false);
    expect(Object.hasOwn(out.a, 'constructor')).toBe(false);
    expect(Object.hasOwn(out.a, 'prototype')).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined();
  });
});

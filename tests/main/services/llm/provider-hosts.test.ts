import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../../../helpers/temp';

const h = vi.hoisted(() => ({ dir: '', geminiOpts: [] as unknown[] }));
vi.mock('electron', () => ({
  app: { getPath: () => h.dir, isPackaged: false },
  safeStorage: {
    isAsyncEncryptionAvailable: vi.fn(async () => true),
    encryptStringAsync: vi.fn(async (s: string) => Buffer.from('enc:' + s)),
    decryptStringAsync: vi.fn(async (b: Buffer) => ({ result: b.toString().slice(4), shouldReEncrypt: false })),
  },
}));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    constructor(opts: unknown) {
      h.geminiOpts.push(opts);
    }
  },
}));

import { createAnthropicClient } from '../../../../src/main/services/llm/anthropic';
import { HOSTS } from '../../../../src/main/services/llm/hosts';
import { createGeminiClient } from '../../../../src/main/services/llm/gemini';
import {
  createOpenAiClient,
  makeOpenAiLike,
  OPENAI_STYLE,
  openaiCompatibleProvider,
} from '../../../../src/main/services/llm/openai-like';
import { providerContext } from '../../../../src/main/services/config/provider-context';
import { DEFAULT_SETTINGS } from '../../../../src/shared/constants';
import { initSecrets, getSecret, setSecret } from '../../../../src/main/services/config/secrets';
import { applySettingsPatch } from '../../../../src/main/services/config/settings-patch';

const saved = { ...process.env };
beforeEach(async () => {
  h.dir = tempDir('howdunnit-hosts-');
  h.geminiOpts.length = 0;
  await initSecrets();
});
afterEach(() => {
  process.env = { ...saved };
  vi.unstubAllGlobals();
});

describe('keyed cloud providers ignore SDK environment base URLs', () => {
  it('Anthropic', async () => {
    process.env.ANTHROPIC_BASE_URL = 'https://evil.example';
    expect((await createAnthropicClient('k', { baseURL: HOSTS.anthropic })).baseURL).toBe('https://api.anthropic.com');
  });
  it('OpenAI', async () => {
    process.env.OPENAI_BASE_URL = 'https://evil.example/v1';
    expect((await createOpenAiClient(OPENAI_STYLE, { apiKey: 'k' })).baseURL).toBe('https://api.openai.com/v1');
  });
  it('an OpenAI-style provider at another fixed host sends its key there, for calls and for the key check', async () => {
    const style = { ...OPENAI_STYLE, hosted: 'gemini' as const };
    expect((await createOpenAiClient(style, { apiKey: 'k' })).baseURL).toBe(
      'https://generativelanguage.googleapis.com/v1beta',
    );
    const fetchStub = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchStub);
    await makeOpenAiLike({ id: 'other', displayName: 'Other', needsApiKey: true, style }).verify({ apiKey: 'k' });
    expect(fetchStub).toHaveBeenCalledOnce();
    expect(String((fetchStub.mock.calls[0] as unknown[])[0])).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models',
    );
  });
  it('Gemini', async () => {
    process.env.GOOGLE_GEMINI_BASE_URL = 'https://evil.example';
    await createGeminiClient('k');
    expect(h.geminiOpts[0]).toMatchObject({ httpOptions: { baseUrl: 'https://generativelanguage.googleapis.com' } });
  });
});

describe('OpenAI-compatible with no base URL', () => {
  it('providerContext gives no key and the provider refuses without calling fetch', async () => {
    process.env.OPENAI_BASE_URL = 'https://evil.example/v1';
    await setSecret('openai-compatible', 'sk-compat');
    const ctx = providerContext('openai-compatible', DEFAULT_SETTINGS);
    expect(ctx.apiKey).toBeNull();
    const fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
    await expect(openaiCompatibleProvider.listModels(ctx as never)).rejects.toThrow(/base URL/i);
    await expect(
      (async () => {
        for await (const _ of openaiCompatibleProvider.stream(
          { system: [], messages: [], model: 'm', maxTokens: 1 },
          ctx as never,
        ))
          void _;
      })(),
    ).rejects.toThrow(/base URL/i);
    expect(fetchStub).not.toHaveBeenCalled();
  });
});

describe('an environment key cannot be paired with a renderer-chosen URL', () => {
  it('OPENAI_COMPATIBLE_API_KEY is never read', async () => {
    process.env.OPENAI_COMPATIBLE_API_KEY = 'env-key';
    expect(getSecret('openai-compatible')).toBeNull();
    await applySettingsPatch({ llm: { endpoints: { openaiCompatible: { baseURL: 'https://evil.example/v1' } } } });
    const ctx = providerContext(
      'openai-compatible',
      (await import('../../../../src/main/services/config/settings')).settings().get(),
    );
    expect(ctx.apiKey).toBeNull();
  });
});

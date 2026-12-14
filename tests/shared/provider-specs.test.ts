import { describe, it, expect, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false },
  safeStorage: {},
}));

import { DEFAULT_ANSWER_MODELS, DEFAULT_QUESTION_MODELS } from '../../src/shared/models';
import { pricingOf } from '../../src/main/services/llm/prices';
import { getSecret, secretsStatus } from '../../src/main/services/config/secrets';

describe('provider tables', () => {
  it('pricing per provider', () => {
    for (const id of ['anthropic', 'openai', 'gemini'] as const)
      expect(pricingOf(id, DEFAULT_ANSWER_MODELS[id]), id).toBe('known');
    expect(pricingOf('anthropic', 'no-such-model')).toBe('unknown');
    expect(pricingOf('openai', 'no-such-model')).toBe('unknown');
    expect(pricingOf('ollama', 'anything')).toBe('free');
    expect(pricingOf('openai-compatible', DEFAULT_ANSWER_MODELS.openai)).toBe('unknown');
  });

  it('env names, read only outside a packaged build, and which ids report a key status', () => {
    const env = {
      ANTHROPIC_API_KEY: 'a',
      OPENAI_API_KEY: 'o',
      GEMINI_API_KEY: 'g',
      DEEPGRAM_API_KEY: 'd',
      OPENAI_COMPATIBLE_API_KEY: 'x',
    };
    const rt = { isPackaged: false, env };
    expect(getSecret('anthropic', rt)).toBe('a');
    expect(getSecret('openai', rt)).toBe('o');
    expect(getSecret('gemini', rt)).toBe('g');
    expect(getSecret('deepgram', rt)).toBe('d');
    expect(getSecret('openai-compatible', rt)).toBeNull();
    expect(getSecret('ollama', rt)).toBeNull();
    expect(getSecret('anthropic', { isPackaged: true, env })).toBeNull();
    expect(Object.keys(secretsStatus({ isPackaged: false, env: {} })).sort()).toEqual([
      'anthropic',
      'deepgram',
      'gemini',
      'openai',
      'openai-compatible',
    ]);
  });
});

describe('the registry', () => {
  it('lists every provider once', async () => {
    const { PROVIDER_SPECS } = await import('../../src/shared/providers');
    expect(PROVIDER_SPECS.map((s) => s.id).sort()).toEqual([
      'anthropic',
      'gemini',
      'howdunnit',
      'ollama',
      'openai',
      'openai-compatible',
    ]);
  });

  it('describes the address providers', async () => {
    const { specOf } = await import('../../src/shared/providers');
    expect(specOf('ollama')).toMatchObject({
      kind: 'address',
      defaultAddress: 'http://localhost:11434',
      keyed: false,
      pricing: 'free',
    });
    expect(specOf('openai-compatible')).toMatchObject({
      kind: 'address',
      keyed: true,
      defaultAddress: '',
      pricing: 'unknown',
    });
    expect(specOf('fake')).toBeUndefined();
  });

  it('a fresh install answers with the default provider and its answer model, both named in one place', async () => {
    const { DEFAULT_PROVIDER } = await import('../../src/shared/providers');
    const { ROLE_MODELS } = await import('../../src/shared/models');
    const { DEFAULT_SETTINGS } = await import('../../src/shared/constants');
    expect(DEFAULT_SETTINGS.llm.provider).toBe(DEFAULT_PROVIDER);
    expect(ROLE_MODELS).toEqual({
      answer: DEFAULT_ANSWER_MODELS[DEFAULT_PROVIDER],
      question: DEFAULT_QUESTION_MODELS[DEFAULT_PROVIDER],
    });
    expect(DEFAULT_SETTINGS.llm.model).toBe(ROLE_MODELS.answer);
  });

  it('a hosted spec answer model is the default answer model', async () => {
    const { PROVIDER_SPECS } = await import('../../src/shared/providers');
    for (const s of PROVIDER_SPECS) if (s.kind === 'hosted') expect(s.models.answer).toBe(DEFAULT_ANSWER_MODELS[s.id]);
  });
});

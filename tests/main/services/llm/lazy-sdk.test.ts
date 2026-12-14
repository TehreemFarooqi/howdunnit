import { describe, expect, it, vi } from 'vitest';

// A provider's SDK is loaded when a client is first made, not when the app starts: the registry, the adapters' metadata and
// everything imported at startup must leave the SDKs alone. A mock factory runs only when its module is imported.
const h = vi.hoisted(() => ({ loaded: [] as string[] }));
vi.mock('@anthropic-ai/sdk', () => {
  h.loaded.push('anthropic');
  return {
    default: class {
      baseURL = 'x';
    },
  };
});
vi.mock('openai', () => {
  h.loaded.push('openai');
  return {
    default: class {
      baseURL = 'x';
    },
  };
});
vi.mock('@google/genai', () => {
  h.loaded.push('gemini');
  return { GoogleGenAI: class {} };
});

describe('provider SDKs load on first use', () => {
  it('importing the registry and listing providers loads none of them', async () => {
    const registry = await import('../../../../src/main/services/llm/registry');
    expect(
      registry
        .listLlmProviders()
        .map((p) => p.id)
        .sort(),
    ).toEqual(['anthropic', 'gemini', 'ollama', 'openai', 'openai-compatible']);
    expect(registry.getLlmProvider('anthropic').capabilities.nativeCitations).toBe(true);
    expect(h.loaded).toEqual([]);
  });

  it('each SDK loads when its client is made', async () => {
    const { createAnthropicClient } = await import('../../../../src/main/services/llm/anthropic');
    const { createOpenAiClient, OPENAI_STYLE } = await import('../../../../src/main/services/llm/openai-like');
    const { createGeminiClient } = await import('../../../../src/main/services/llm/gemini');
    expect(h.loaded).toEqual([]);
    await createAnthropicClient('k', { baseURL: 'https://api.anthropic.com' });
    expect(h.loaded).toEqual(['anthropic']);
    await createOpenAiClient(OPENAI_STYLE, { apiKey: 'k' });
    expect(h.loaded).toEqual(['anthropic', 'openai']);
    await createGeminiClient('k');
    expect(h.loaded).toEqual(['anthropic', 'openai', 'gemini']);
  });
});

import { describe, expect, it, vi } from 'vitest';

// Only preparation uses the AI SDK, its provider packages and secretlint, so the app startup graph must leave them alone and they load on
// first use, or when the background preload asks. A mock factory runs only when its module is imported.
const h = vi.hoisted(() => ({ loaded: [] as string[] }));
vi.mock('ai', () => {
  h.loaded.push('ai');
  return {
    asSchema: () => ({}),
    generateText: () => ({}),
    isStepCount: () => ({}),
    jsonSchema: () => ({}),
    tool: () => ({}),
  };
});
vi.mock('@ai-sdk/anthropic', () => (h.loaded.push('@ai-sdk/anthropic'), { createAnthropic: () => () => ({}) }));
vi.mock('@ai-sdk/google', () => (h.loaded.push('@ai-sdk/google'), { createGoogleGenerativeAI: () => () => ({}) }));
vi.mock('@ai-sdk/openai', () => (h.loaded.push('@ai-sdk/openai'), { createOpenAI: () => () => ({}) }));
vi.mock(
  '@ai-sdk/openai-compatible',
  () => (h.loaded.push('@ai-sdk/openai-compatible'), { createOpenAICompatible: () => () => ({}) }),
);
vi.mock('@secretlint/core', () => (h.loaded.push('@secretlint/core'), { lintSource: async () => ({ messages: [] }) }));
vi.mock('@secretlint/secretlint-rule-preset-recommend', () => (h.loaded.push('@secretlint/preset'), { rules: [] }));

const PREPARATION = [
  '@ai-sdk/anthropic',
  '@ai-sdk/google',
  '@ai-sdk/openai',
  '@ai-sdk/openai-compatible',
  '@secretlint/core',
  '@secretlint/preset',
  'ai',
];

describe('preparation libraries load on first use', () => {
  it('importing what the app loads at startup, and running its sync and index code paths up to a scan, loads none of them', async () => {
    await import('../../../../src/main/services/llm/registry');
    await import('../../../../src/main/services/llm/ai-sdk');
    await import('../../../../src/main/services/notes/preparation-preload');
    await import('../../../../src/main/brain/index/redact');
    await import('../../../../src/main/brain/index/sync');
    await import('../../../../src/main/services/notes/build/context');
    await import('../../../../src/main/services/notes/build/stage-history');
    expect(h.loaded).toEqual([]);
  });

  it('a missing key is refused before the provider package is loaded', async () => {
    const { runAgent } = await import('../../../../src/main/services/llm/ai-sdk');
    const caps = {
      nativeCitations: false,
      promptCaching: false,
      streaming: true,
      toolUse: true,
      strictTools: false,
      cachedAgentSteps: false,
      storeOptOut: false,
    };
    await expect(
      runAgent({
        provider: 'anthropic',
        capabilities: caps,
        model: 'm',
        apiKey: null,
        instructions: '',
        messages: [],
        tools: {},
        maxSteps: 1,
      }),
    ).rejects.toThrow();
    expect(h.loaded).toEqual([]);
  });

  it('the first scan for secrets loads secretlint, once', async () => {
    const { redactTexts } = await import('../../../../src/main/brain/index/redact');
    expect(await redactTexts(['hello'])).toEqual(['hello']);
    expect(h.loaded.filter((n) => n.startsWith('@secretlint'))).toEqual(['@secretlint/core', '@secretlint/preset']);
    await redactTexts(['again']);
    expect(h.loaded.filter((n) => n.startsWith('@secretlint'))).toHaveLength(2);
  });

  it('the background preload loads the AI SDK, every provider package and secretlint', async () => {
    const { preloadPreparation } = await import('../../../../src/main/services/notes/preparation-preload');
    expect(await preloadPreparation()).toBe(true);
    expect([...new Set(h.loaded)].sort()).toEqual(PREPARATION);
  });
});

describe('preloadPreparation', () => {
  it('starts both loads, and a failure of one is ignored and reported as false, never thrown', async () => {
    const { preloadPreparation } = await import('../../../../src/main/services/notes/preparation-preload');
    const agent = vi.fn(async () => {});
    const redaction = vi.fn(async () => {
      throw new Error('cannot load');
    });
    expect(await preloadPreparation({ agent, redaction })).toBe(false);
    expect(agent).toHaveBeenCalledOnce();
    expect(redaction).toHaveBeenCalledOnce();
  });
});

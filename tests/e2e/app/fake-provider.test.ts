import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('registration', () => {
  beforeEach(() => vi.resetModules());

  it('is not registered by default', async () => {
    const { listLlmProviders, getLlmProvider } = await import('../../../src/main/services/llm/registry');
    expect(listLlmProviders().map((p) => p.id)).not.toContain('fake');
    expect(() => getLlmProvider('fake')).toThrow(/Unknown LLM provider/);
  });
});

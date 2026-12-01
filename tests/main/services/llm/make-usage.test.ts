import { describe, expect, it } from 'vitest';
import { estimateCost, makeUsage, totalInputTokens } from '../../../../src/main/services/llm/prices';

describe('makeUsage', () => {
  it('carries the counts and prices them', () => {
    const u = makeUsage('anthropic', 'claude-sonnet-5-5', {
      inputTokens: 1000,
      outputTokens: 100,
      cacheReadTokens: 200,
      cacheWriteTokens: 300,
    });
    expect(u).toMatchObject({ inputTokens: 1000, outputTokens: 100, cacheReadTokens: 200, cacheWriteTokens: 300 });
    expect(u.estimatedCost).toBe(estimateCost('claude-sonnet-5-5', 1000, 100, 200, 300));
  });
  it('bills cache writes at the one-hour rate when asked', () => {
    const u = makeUsage(
      'anthropic',
      'claude-sonnet-5-5',
      { inputTokens: 1000, outputTokens: 0, cacheWriteTokens: 1000 },
      { cacheTtl: '1h' },
    );
    expect(u.estimatedCost).toBe(estimateCost('claude-sonnet-5-5', 1000, 0, 0, 1000, '1h'));
  });
  it('has no cost for an unknown model', () => {
    expect(makeUsage('anthropic', 'mystery', { inputTokens: 5, outputTokens: 5 }).estimatedCost).toBeNull();
  });
  it('has no dollar cost on a local Ollama model, whatever its name', () => {
    expect(makeUsage('ollama', 'claude-sonnet-5-5', { inputTokens: 1000, outputTokens: 100 }).estimatedCost).toBeNull();
  });
  it('has no dollar cost on a custom endpoint, even under a hosted model name', () => {
    expect(
      makeUsage('openai-compatible', 'claude-sonnet-5-5', { inputTokens: 1000, outputTokens: 100 }).estimatedCost,
    ).toBeNull();
  });
  it('totalInputTokens adds the cached parts to the uncached input', () => {
    expect(totalInputTokens(5, 10, 20)).toBe(35);
  });
});

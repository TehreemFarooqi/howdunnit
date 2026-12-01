import { describe, it, expect } from 'vitest';
import { thinkingFor, toAnthropicParams } from '../../../../src/main/services/llm/anthropic';
import type { LlmRequest } from '../../../../src/shared/types';

const base: Omit<LlmRequest, 'model'> = {
  system: [{ text: 'stable instructions', cacheable: true }, { text: 'live context' }],
  messages: [{ role: 'user', content: 'How do we deploy?' }],
  maxTokens: 300,
};

describe('toAnthropicParams', () => {
  it('turns thinking off on Haiku 5.5 and never sends temperature', () => {
    const p = toAnthropicParams({ ...base, model: 'claude-haiku-5-5' });
    expect(p.thinking).toEqual({ type: 'disabled' });
    expect('temperature' in p).toBe(false);
    expect(p.stream).toBe(true);
  });

  it('uses between_tools on Sonnet 5.5 and omits thinking on Opus 5.5', () => {
    expect(thinkingFor('claude-sonnet-5-5')).toEqual({ type: 'between_tools' });
    expect('thinking' in toAnthropicParams({ ...base, model: 'claude-opus-5-5' })).toBe(false);
  });

  it('never sends temperature, even for an old model id from a stale settings file', () => {
    expect('temperature' in toAnthropicParams({ ...base, model: 'claude-sonnet-4-6' })).toBe(false);
  });

  it('marks only cacheable system blocks for prompt caching', () => {
    const p = toAnthropicParams({ ...base, model: 'claude-haiku-5-5' });
    expect(p.system[0]).toMatchObject({ type: 'text', cache_control: { type: 'ephemeral' } });
    expect(p.system[1]).not.toHaveProperty('cache_control');
  });
});

describe('the effort of a live answer', () => {
  it('asks for the low effort level on a request marked as a meeting answer, on models that support it', () => {
    for (const model of ['claude-sonnet-5-5', 'claude-opus-5-5'])
      expect(toAnthropicParams({ ...base, model, effort: 'low' }).output_config).toEqual({ effort: 'low' });
  });

  it('sends no output_config unless asked or for a model that may not support it, never changing the cached prefix', () => {
    expect('output_config' in toAnthropicParams({ ...base, model: 'claude-sonnet-5-5' })).toBe(false);
    expect('output_config' in toAnthropicParams({ ...base, model: 'claude-haiku-5-5', effort: 'low' })).toBe(false);
    const a = toAnthropicParams({ ...base, model: 'claude-sonnet-5-5' });
    const b = toAnthropicParams({ ...base, model: 'claude-sonnet-5-5', effort: 'low' });
    expect(JSON.stringify([b.system, b.messages])).toBe(JSON.stringify([a.system, a.messages]));
  });
});

describe('cache markers on documents', () => {
  it('puts cache_control on a cacheable document only, within 4 breakpoints in total', () => {
    const docs = [
      { id: 'D1', kind: 'note' as const, title: 'a', blocks: [{ id: 'S1', text: 'x' }] },
      { id: 'D2', kind: 'note' as const, title: 'b', blocks: [{ id: 'S2', text: 'y' }], cacheable: true },
      { id: 'D3', kind: 'code' as const, title: 'c', blocks: [{ id: 'S3', text: 'z' }] },
    ];
    const p = toAnthropicParams({ ...base, model: 'claude-sonnet-5-5', documents: docs });
    const content = p.messages[0].content as { cache_control?: unknown }[];
    expect(content.map((b) => 'cache_control' in b)).toEqual([false, true, false, false]);
    const all = [...p.system, ...content].filter((b) => 'cache_control' in b);
    expect(all.length).toBeLessThanOrEqual(4);
  });
});

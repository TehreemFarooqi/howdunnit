import { describe, expect, it } from 'vitest';
import { answerDestination } from '../../../../src/main/services/llm/destination';

const llm = (o: Partial<Parameters<typeof answerDestination>[0]> = {}): Parameters<typeof answerDestination>[0] => ({
  provider: 'anthropic',
  model: 'm1',
  endpoints: { ollama: { baseURL: 'http://localhost:11434' }, openaiCompatible: { baseURL: 'http://a.example/v1' } },
  ...o,
});

describe('the one answer destination a meeting agreement is pinned to', () => {
  it('names the provider, its address and the model, and nothing else', () => {
    expect(JSON.parse(answerDestination(llm({ provider: 'ollama' })))).toEqual([
      'ollama',
      'http://localhost:11434',
      'm1',
    ]);
    expect(JSON.parse(answerDestination(llm()))).toEqual(['anthropic', '', 'm1']);
  });

  it('a changed provider changes it', () => {
    expect(answerDestination(llm({ provider: 'anthropic' }))).not.toBe(answerDestination(llm({ provider: 'gemini' })));
  });

  it('a changed Ollama base URL changes it', () => {
    const a = answerDestination(llm({ provider: 'ollama' }));
    const b = answerDestination(
      llm({
        provider: 'ollama',
        endpoints: { ollama: { baseURL: 'http://other.example:11434' }, openaiCompatible: { baseURL: '' } },
      }),
    );
    expect(a).not.toBe(b);
  });

  it('a changed openai-compatible base URL changes it', () => {
    const a = answerDestination(llm({ provider: 'openai-compatible' }));
    const b = answerDestination(
      llm({
        provider: 'openai-compatible',
        endpoints: { ollama: { baseURL: 'x' }, openaiCompatible: { baseURL: 'http://b.example/v1' } },
      }),
    );
    expect(a).not.toBe(b);
  });

  it('a changed model changes it', () => {
    expect(answerDestination(llm({ model: 'm1' }))).not.toBe(answerDestination(llm({ model: 'm2' })));
  });

  it('a base URL that is not used by the provider does not matter', () => {
    const other = { ollama: { baseURL: 'http://z' }, openaiCompatible: { baseURL: 'http://z' } };
    expect(answerDestination(llm({ provider: 'anthropic' }))).toBe(
      answerDestination(llm({ provider: 'anthropic', endpoints: other })),
    );
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ requests: [] as Record<string, unknown>[], chunks: [] as unknown[] }));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContentStream: async (req: Record<string, unknown>) => {
        h.requests.push(req);
        return (async function* () {
          for (const c of h.chunks) yield c;
        })();
      },
    };
  },
}));

import { geminiProvider, geminiThinkingLevel } from '../../../../src/main/services/llm/gemini';

async function run(model: string) {
  const events = [];
  for await (const e of geminiProvider.stream(
    { system: [], messages: [{ role: 'user', content: 'hi' }], model, maxTokens: 500 },
    { apiKey: 'k', signal: undefined } as never,
  ))
    events.push(e);
  return events;
}

const config = () => h.requests[0]?.config as Record<string, unknown>;

beforeEach(() => {
  h.requests.length = 0;
  h.chunks = [
    {
      text: 'hello',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 30 },
    },
  ];
});

describe('geminiThinkingLevel', () => {
  it.each(['gemini-4-hydrogen', 'gemini-4-argon'])('%s -> LOW, the lowest a Gemini 4 model takes', (m) => {
    expect(geminiThinkingLevel(m)).toBe('LOW');
  });
  it.each(['gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemma-4', ''])(
    '%j -> no setting (its default is already the lowest, or unknown)',
    (m) => {
      expect(geminiThinkingLevel(m)).toBeUndefined();
    },
  );
});

describe('Gemini request', () => {
  it('asks gemini-4-hydrogen for low thinking', async () => {
    await run('gemini-4-hydrogen');
    expect(config().thinkingConfig).toEqual({ thinkingLevel: 'LOW' });
  });
  it('sends no thinking config for flash-lite', async () => {
    await run('gemini-3.5-flash-lite');
    expect(config()).not.toHaveProperty('thinkingConfig');
  });
  it('counts thinking tokens as output, since Google bills them as output', async () => {
    const ev = await run('gemini-4-hydrogen');
    expect(ev).toContainEqual({ type: 'usage', inputTokens: 10, outputTokens: 34 });
  });
});

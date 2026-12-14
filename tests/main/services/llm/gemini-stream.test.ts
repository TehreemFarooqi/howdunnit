import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyError } from '../../../../src/main/services/ask/answer-runner';
import { geminiProvider } from '../../../../src/main/services/llm/gemini';
import { ConnectionClosedError, STREAM_ENDED_EARLY } from '../../../../src/main/services/llm/provider';
import type { LlmEvent } from '../../../../src/shared/types';

const h = vi.hoisted(() => ({ chunks: [] as unknown[] }));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    models = {
      generateContentStream: async () =>
        (async function* () {
          for (const c of h.chunks) yield c;
        })(),
    };
  },
}));

async function run(): Promise<LlmEvent[]> {
  const out: LlmEvent[] = [];
  for await (const e of geminiProvider.stream(
    { system: [], messages: [{ role: 'user', content: 'hi' }], model: 'gemini-4-hydrogen', maxTokens: 50 },
    { apiKey: 'k', signal: new AbortController().signal },
  ))
    out.push(e);
  return out;
}

const part = (text: string, finishReason?: string) => ({
  text,
  candidates: [{ ...(finishReason ? { finishReason } : {}) }],
});

beforeEach(() => {
  h.chunks = [];
});

describe('a Gemini stream', () => {
  it('finishes when a candidate carries a finish reason', async () => {
    h.chunks = [part('Hel'), part('lo', 'STOP')];
    expect((await run()).at(-1)).toEqual({ type: 'done', end: 'complete' });
  });

  it('ends as a refusal, like any other, when Gemini blocks the prompt: the block has no candidates and no finish reason', async () => {
    h.chunks = [{ text: '', promptFeedback: { blockReason: 'SAFETY' } }];
    const events = await run();
    expect(events).toEqual([{ type: 'done', end: 'refused' }]);
    expect(JSON.stringify(events)).not.toContain('SAFETY'); // nothing from the provider's reply is carried
  });

  it('fails as a closed connection when it ends before any finish reason, so half an answer is not kept', async () => {
    h.chunks = [part('Half an ans')];
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionClosedError);
    expect((err as Error).message).toBe(STREAM_ENDED_EARLY);
    expect(classifyError(err, 'anthropic')).toEqual({ category: 'network' });
  });
});

describe('how a Gemini stream ends', () => {
  it.each([
    ['STOP', 'complete'],
    ['MAX_TOKENS', 'length'],
    ['SAFETY', 'refused'],
    ['RECITATION', 'refused'],
    ['BLOCKLIST', 'refused'],
    ['PROHIBITED_CONTENT', 'refused'],
    ['SPII', 'refused'],
    ['OTHER', 'refused'],
    ['MALFORMED_FUNCTION_CALL', 'length'],
    ['A_REASON_ADDED_LATER', 'length'],
  ])('finish reason %s is reported as %s', async (reason, end) => {
    h.chunks = [part('T'), part('', reason)];
    expect((await run()).at(-1)).toEqual({ type: 'done', end });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyError } from '../../../../src/main/services/ask/answer-runner';
import { COMPATIBLE_STYLE, makeOpenAiLike, OPENAI_STYLE } from '../../../../src/main/services/llm/openai-like';
import { ConnectionClosedError, STREAM_ENDED_EARLY } from '../../../../src/main/services/llm/provider';
import type { LlmEvent } from '../../../../src/shared/types';

const h = vi.hoisted(() => ({ opts: [] as Record<string, unknown>[], chunks: [] as unknown[] }));
vi.mock('openai', () => ({
  default: class {
    baseURL = '';
    constructor(o: Record<string, unknown>) {
      h.opts.push(o);
    }
    chat = {
      completions: {
        create: async () =>
          (async function* () {
            for (const c of h.chunks) yield c;
          })(),
      },
    };
  },
}));

const text = (t: string) => ({ choices: [{ delta: { content: t }, finish_reason: null }] });
const stop = { choices: [{ delta: {}, finish_reason: 'stop' }] };

async function run(style = COMPATIBLE_STYLE, maxRetries?: number): Promise<LlmEvent[]> {
  const p = makeOpenAiLike({ id: 'x', displayName: 'X', needsApiKey: false, style });
  const out: LlmEvent[] = [];
  for await (const e of p.stream(
    { system: [], messages: [{ role: 'user', content: 'hi' }], model: 'm', maxTokens: 10 },
    {
      apiKey: 'k',
      baseURL: 'http://localhost:1/v1',
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      signal: new AbortController().signal,
    },
  ))
    out.push(e);
  return out;
}

beforeEach(() => {
  h.opts.length = 0;
  h.chunks = [];
});

describe('an OpenAI-style stream', () => {
  it('finishes when a chunk carries a finish reason', async () => {
    h.chunks = [text('Hel'), text('lo'), stop];
    const ev = await run();
    expect(ev.at(-1)).toEqual({ type: 'done', end: 'complete' });
  });

  it.each([
    ['compatible', COMPATIBLE_STYLE],
    ['OpenAI', OPENAI_STYLE],
  ])(
    '%s: a stream that ends before any finish reason fails as a closed connection, so half an answer is not kept',
    async (_n, style) => {
      h.chunks = [text('Half an ans')];
      const err = await run(style).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ConnectionClosedError);
      expect((err as Error).message).toBe(STREAM_ENDED_EARLY);
      expect(classifyError(err, 'anthropic')).toEqual({ category: 'network' });
    },
  );

  it('a stream that ends with no chunk at all fails the same way', async () => {
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionClosedError);
  });
});

describe('client logging', () => {
  it('is off for every style, so a debug level in the environment cannot print request bodies', async () => {
    h.chunks = [text('ok'), stop];
    await run(COMPATIBLE_STYLE);
    await run(OPENAI_STYLE);
    expect(h.opts).toHaveLength(2);
    for (const o of h.opts) expect(o).toHaveProperty('logLevel', 'off');
  });
});

describe('retries', () => {
  it("the context's maxRetries reaches the client, and is absent when unset", async () => {
    h.chunks = [text('ok'), stop];
    await run(COMPATIBLE_STYLE, 0);
    await run(COMPATIBLE_STYLE);
    await run(OPENAI_STYLE, 0);
    expect(h.opts[0]).toHaveProperty('maxRetries', 0);
    expect(h.opts[1]).not.toHaveProperty('maxRetries');
    expect(h.opts[2]).toHaveProperty('maxRetries', 0);
  });
});

describe('how an OpenAI-style stream ends', () => {
  const finish = (finish_reason: string) => ({ choices: [{ delta: {}, finish_reason }] });
  it.each([
    ['stop', 'complete'],
    ['length', 'length'],
    ['content_filter', 'refused'],
    ['eos', 'complete'],
    ['eos_token', 'complete'],
    ['end_turn', 'complete'],
    ['stop_sequence', 'complete'],
    ['tool_calls', 'length'],
    ['a_reason_only_one_server_sends', 'length'],
  ])('finish reason %s is reported as %s', async (reason, end) => {
    h.chunks = [text('T'), finish(reason)];
    expect((await run()).at(-1)).toEqual({ type: 'done', end });
  });

  it('reads the last finish reason when usage arrives in a later chunk with none', async () => {
    h.chunks = [text('T'), finish('length'), { choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } }];
    expect((await run()).at(-1)).toEqual({ type: 'done', end: 'length' });
  });
});

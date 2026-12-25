import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runAgent, type RunAgentOptions } from '../../../../src/main/services/llm/ai-sdk';
import { howdunnitProvider } from '../../../../src/main/services/llm/anthropic';
import { classifyAgentError, retryAfterMs } from '../../../../src/main/services/llm/errors';
import { getLlmProvider } from '../../../../src/main/services/llm/registry';

const MODEL = 'claude-sonnet-5-5';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Event = Record<string, unknown> & { type: string };

const start: Event = {
  type: 'message_start',
  message: {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 7, cache_creation_input_tokens: 0 },
  },
};
const said = (text: string): Event[] => [
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
];
const ended = (stop: string): Event[] => [
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } },
  { type: 'message_stop' },
];
const failed = (type: string): Event => ({ type: 'error', error: { type, message: 'x' } });

function sse(events: Event[], broken?: Error): Response {
  const encoder = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const e = events[i++];
      if (e) controller.enqueue(encoder.encode(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
      else if (broken) controller.error(broken);
      else controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

const refusal = (status: number, type: string, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(failed(type)), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

function stubFetch(respond: (init: RequestInit) => Response | Promise<Response>) {
  const spy = vi.fn(async (_url: unknown, init: RequestInit) => respond(init));
  vi.stubGlobal('fetch', spy);
  return spy;
}

const options = (more: Partial<RunAgentOptions> = {}): RunAgentOptions => ({
  provider: 'anthropic',
  capabilities: getLlmProvider('anthropic').capabilities,
  model: MODEL,
  apiKey: 'test-secret-value',
  instructions: 'instructions',
  messages: [{ role: 'user', content: 'message' }],
  tools: {},
  maxSteps: 1,
  maxOutputTokens: 40_000,
  maxRetries: 0,
  stream: true,
  ...more,
});

const caught = async (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => {
      throw new Error('the call did not fail');
    },
    (err: unknown) => err,
  );

describe('a streamed call', () => {
  it('sends the request of an unstreamed one, and only asks for a stream besides', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    stubFetch((init) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      return body.stream
        ? sse([start, ...said('hello'), ...ended('end_turn')])
        : new Response(
            JSON.stringify({
              ...(start.message as object),
              content: [{ type: 'text', text: 'hello' }],
              stop_reason: 'end_turn',
              usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 0 },
            }),
            { headers: { 'content-type': 'application/json' } },
          );
    });
    const whole = await runAgent(options({ stream: false }));
    const streamed = await runAgent(options());
    const { stream, ...rest } = bodies[1];
    expect(stream).toBe(true);
    expect(rest).toEqual(bodies[0]);
    expect(streamed).toEqual(whole);
    expect(streamed.text).toBe('hello');
    expect(streamed.usage.inputTokens).toBe(17);
    expect(streamed.usage.outputTokens).toBe(5);
  });

  it('says that a reply began, also for one that breaks off, and not for a call that got none', async () => {
    const began = vi.fn();
    stubFetch(() => sse([start, ...said('hel')], new TypeError('terminated')));
    await caught(runAgent(options({ onReply: began })));
    expect(began).toHaveBeenCalledTimes(1);
    began.mockClear();
    stubFetch(() => {
      throw new TypeError('fetch failed');
    });
    await caught(runAgent(options({ onReply: began })));
    stubFetch(() => refusal(429, 'rate_limit_error'));
    await caught(runAgent(options({ onReply: began })));
    expect(began).not.toHaveBeenCalled();
  });

  it('reports the step it ran', async () => {
    stubFetch(() => sse([start, ...said('hello'), ...ended('end_turn')]));
    const onStep = vi.fn();
    await runAgent(options({ onStep }));
    expect(onStep).toHaveBeenCalledOnce();
    expect(onStep.mock.calls[0][0]).toMatchObject({ text: 'hello', toolCalls: [] });
  });

  it('says when the reply ended at the output limit', async () => {
    stubFetch(() => sse([start, ...said('half'), ...ended('max_tokens')]));
    expect((await runAgent(options())).cutShort).toBe(true);
  });

  it.each([
    ['a rate limit', () => refusal(429, 'rate_limit_error', { 'retry-after': '7' }), 'rate limit', 7000],
    ['an overload', () => refusal(529, 'overloaded_error'), 'overloaded', undefined],
    ['a refused key', () => refusal(401, 'authentication_error'), 'auth', undefined],
    ['an error as the first event', () => sse([failed('overloaded_error')]), 'overloaded', undefined],
    [
      'an error after text had arrived',
      () => sse([start, ...said('half'), failed('overloaded_error')]),
      'overloaded',
      undefined,
    ],
    ['a stream that stops with no end', () => sse([start, ...said('half')]), 'network', undefined],
    [
      'a connection that breaks',
      () => sse([start, ...said('half')], new TypeError('terminated')),
      'network',
      undefined,
    ],
  ])('fails on %s as the retry rules read it, and logs nothing', async (_name, respond, category, wait) => {
    stubFetch(respond);
    const logged = vi.spyOn(console, 'error');
    const err = await caught(runAgent(options()));
    expect(classifyAgentError(err, 'anthropic').category).toBe(category);
    expect(retryAfterMs(err)).toBe(wait);
    expect(logged).not.toHaveBeenCalled();
  });

  it('ends as aborted when its signal fires while the reply arrives', async () => {
    const stop = new AbortController();
    stubFetch((init) => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason));
          setTimeout(() => stop.abort(), 10);
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    });
    const err = await caught(runAgent(options({ signal: stop.signal })));
    expect(classifyAgentError(err, 'anthropic').category).toBe('aborted');
  });

  it.each([
    ['tools', { tools: { echo: { description: 'e', inputSchema: z.object({}), execute: () => null } } }],
    ['more than one step', { maxSteps: 2 }],
  ])('is refused with %s, before anything is sent', async (_name, more) => {
    const spy = stubFetch(() => sse([]));
    await expect(runAgent(options(more))).rejects.toThrow(RangeError);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('a streamed call to a compatible server', () => {
  const chunk = (content: string, finish: string | null = null) => ({
    id: '1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'local',
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  });
  const served = (chunks: unknown[]) =>
    new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join(''), {
      headers: { 'content-type': 'text/event-stream' },
    });
  const local = (provider: 'ollama' | 'openai-compatible') =>
    options({
      provider,
      capabilities: getLlmProvider(provider).capabilities,
      model: 'local',
      apiKey: null,
      baseURL: 'http://127.0.0.1:1/v1',
    });

  it.each(['ollama', 'openai-compatible'] as const)(
    '%s: asks for no usage, and a reply without any is still whole',
    async (provider) => {
      const bodies: Array<Record<string, unknown>> = [];
      stubFetch((init) => {
        bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return served([chunk('hello'), chunk('', 'stop')]);
      });
      const out = await runAgent(local(provider));
      expect(out.text).toBe('hello');
      expect(out.usage).toMatchObject({ inputTokens: 0, outputTokens: 0 });
      expect(bodies[0]).not.toHaveProperty('stream_options');
    },
  );

  it.each([
    ['after some text', [chunk('half')]],
    ['before any', []],
  ])('reads a stream closed with no finish reason %s as a dropped connection', async (_name, chunks) => {
    for (const provider of ['ollama', 'openai-compatible'] as const) {
      stubFetch(() => served(chunks));
      expect(classifyAgentError(await caught(runAgent(local(provider))), provider).category).toBe('network');
    }
  });
});

describe('how much project text one request may carry', () => {
  const chars = (id: 'anthropic' | 'gemini' | 'openai' | 'openai-compatible' | 'ollama') =>
    getLlmProvider(id).capabilities.promptChars ?? 0;

  it('is stated by every provider', () => {
    for (const id of ['anthropic', 'gemini', 'openai', 'openai-compatible', 'ollama'] as const)
      expect(chars(id), id).toBeGreaterThan(0);
    expect(howdunnitProvider.capabilities.promptChars).toBeGreaterThan(0);
  });

  it('stays under the price step of OpenAI, at three characters a token', () => {
    // Above 272,000 input tokens the price of input doubles.
    expect(chars('openai')).toBeLessThanOrEqual(272_000 * 3);
  });
});

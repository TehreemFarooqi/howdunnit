import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runAgent, HAND_IN_CUT_OFF, TOOL_FAILED } from '../../../../src/main/services/llm/ai-sdk';
import { classifyAgentError } from '../../../../src/main/services/llm/errors';

const MODEL = 'claude-sonnet-5-5';
const SECRET = 'test-secret-value';

interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens?: number;
  cache_read_input_tokens?: number;
}
type Block = { type: 'text'; text: string } | { type: 'tool_use'; id: string; name: string; input: unknown };

function reply(content: Block[], usage: Usage, stop = 'end_turn'): Response {
  const body = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage,
  };
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}
const text = (t: string, u: Usage = { input_tokens: 10, output_tokens: 5 }) => reply([{ type: 'text', text: t }], u);
const toolUse = (id: string, name: string, input: unknown, u: Usage = { input_tokens: 10, output_tokens: 5 }) =>
  reply([{ type: 'tool_use', id, name, input }], u, 'tool_use');
const chatReply = () =>
  new Response(
    JSON.stringify({
      id: 'r',
      object: 'chat.completion',
      created: 1,
      model: 'm',
      choices: [{ index: 0, message: { role: 'assistant', content: 'x' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
const errorReply = (status: number, type: string, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify({ type: 'error', error: { type, message: 'x' } }), {
    status,
    headers: { 'content-type': 'application/json', ...extra },
  });

const echo = {
  description: 'Echo a word back.',
  inputSchema: z.object({ word: z.string() }),
  execute: vi.fn(async (input: { word: string }) => `echo:${input.word}`),
};

let fetchSpy: ReturnType<typeof vi.fn>;
function stubFetch(...responses: Array<Response | (() => Response | Promise<Response>)>): void {
  let i = 0;
  fetchSpy = vi.fn(async () => {
    const next = responses[Math.min(i++, responses.length - 1)];
    return typeof next === 'function' ? next() : next;
  });
  vi.stubGlobal('fetch', fetchSpy);
}
const ANTHROPIC_CAPS = {
  nativeCitations: true,
  promptCaching: true,
  streaming: true,
  toolUse: true,
  strictTools: true,
  cachedAgentSteps: true,
  storeOptOut: false,
};
const NO_FLAGS = {
  nativeCitations: false,
  promptCaching: false,
  streaming: true,
  toolUse: 'per-model' as const,
  strictTools: false,
  cachedAgentSteps: false,
  storeOptOut: false,
};
const base = () => ({
  provider: 'anthropic' as const,
  capabilities: ANTHROPIC_CAPS,
  model: MODEL,
  apiKey: SECRET,
  instructions: 'Be brief.',
  messages: [{ role: 'user' as const, content: 'hi' }],
  tools: { echo },
  maxSteps: 5,
  signal: new AbortController().signal,
});
const bodyOf = (call: number): Record<string, unknown> => JSON.parse(String(fetchSpy.mock.calls[call][1].body));

beforeEach(() => {
  echo.execute.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('runAgent request headers', () => {
  const run = { kind: 'preparation' as const, id: '00000000-0000-4000-8000-000000000001', project: 'ab'.repeat(16) };
  const headerSeen = (): string | null => new Headers(fetchSpy.mock.calls[0][1].headers).get('x-howdunnit-run');

  it('names the run to the account provider and to no other', async () => {
    vi.doMock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));
    vi.resetModules();
    const { runAgent: runStore } = await import('../../../../src/main/services/llm/ai-sdk');
    stubFetch(text('done'));
    await runStore({ ...base(), provider: 'howdunnit', baseURL: 'https://api.howdunnit.com', run });
    expect(headerSeen()).toBe(`preparation:${run.id}:${run.project}`);
    // The account build handing a run to any other provider sends it nowhere.
    stubFetch(text('done'));
    await runStore({ ...base(), run });
    expect(headerSeen()).toBeNull();
    vi.doUnmock('../../../../src/shared/flavour');
    vi.resetModules();

    stubFetch(text('done'));
    await runAgent({ ...base(), run });
    expect(headerSeen()).toBeNull();
  });
});

describe('runAgent', () => {
  it('runs a tool round-trip and returns text, tool calls and summed usage', async () => {
    stubFetch(
      toolUse('t1', 'echo', { word: 'a' }, { input_tokens: 100, output_tokens: 20 }),
      text('done', { input_tokens: 130, output_tokens: 7 }),
    );
    const steps: number[] = [];
    const r = await runAgent({ ...base(), onStep: (s) => steps.push(s.stepNumber) });
    expect(r.text).toBe('done');
    expect(echo.execute).toHaveBeenCalledTimes(1);
    expect(echo.execute.mock.calls[0][0]).toEqual({ word: 'a' });
    expect(r.toolCalls).toEqual([{ toolName: 'echo', input: { word: 'a' }, output: 'echo:a' }]);
    expect(steps).toEqual([0, 1]);
    expect(r.usage.inputTokens).toBe(230);
    expect(r.usage.outputTokens).toBe(27);
    // the second request carries the tool result back
    expect(JSON.stringify(bodyOf(1).messages)).toContain('echo:a');
    expect(bodyOf(0).system).toBeDefined();
  });

  it('stops at the step limit even when the model keeps calling tools', async () => {
    stubFetch(() => toolUse('t', 'echo', { word: 'x' }));
    const r = await runAgent({ ...base(), maxSteps: 2 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(echo.execute).toHaveBeenCalledTimes(2);
    expect(r.text).toBe('');
    expect(r.stoppedAtStepLimit).toBe(true);
  });

  it('reports a throwing tool as an error marker and lets the model continue', async () => {
    const boom = {
      description: 'Fails.',
      inputSchema: z.object({}),
      execute: vi.fn(async () => {
        throw new Error('disk on fire\n    at secret/stack.ts:1');
      }),
    };
    stubFetch(toolUse('t1', 'boom', {}), text('recovered'));
    const r = await runAgent({ ...base(), tools: { boom } });
    expect(r.text).toBe('recovered');
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].output).toEqual({ error: TOOL_FAILED });
  });

  it('sends the provider a fixed message, never the text of an error a tool threw', async () => {
    const leaky = {
      description: 'Fails.',
      inputSchema: z.object({}),
      execute: vi.fn(async () => {
        throw new Error('Cannot find module C:\\Users\\someone\\app\\secretlint.js');
      }),
    };
    stubFetch(toolUse('t1', 'leaky', {}), text('recovered'));
    const r = await runAgent({ ...base(), tools: { leaky } });
    expect(JSON.stringify(r.toolCalls)).not.toContain('someone');
    const next = JSON.stringify(bodyOf(1));
    expect(next).not.toContain('someone');
    expect(next).toContain(TOOL_FAILED);
  });

  describe('a step that ended at the output limit', () => {
    it('runs none of its tool calls and tells the model its hand-in was cut off', async () => {
      stubFetch(
        reply(
          [{ type: 'tool_use', id: 't1', name: 'echo', input: { word: 'cut' } }],
          { input_tokens: 10, output_tokens: 8000 },
          'max_tokens',
        ),
        toolUse('t2', 'echo', { word: 'short' }),
        text('done'),
      );
      const r = await runAgent(base());
      expect(echo.execute).toHaveBeenCalledTimes(1);
      expect(echo.execute.mock.calls[0][0]).toEqual({ word: 'short' });
      expect(r.toolCalls[0].output).toEqual({ error: HAND_IN_CUT_OFF });
      expect(JSON.stringify(bodyOf(1))).toContain(HAND_IN_CUT_OFF);
      expect(r.text).toBe('done');
    });

    it('ends as a run that never handed in does when every step is cut', async () => {
      stubFetch(() =>
        reply(
          [{ type: 'tool_use', id: 't1', name: 'echo', input: { word: 'cut' } }],
          { input_tokens: 10, output_tokens: 8000 },
          'max_tokens',
        ),
      );
      const r = await runAgent({ ...base(), maxSteps: 2 });
      expect(echo.execute).not.toHaveBeenCalled();
      expect(r.stoppedAtStepLimit).toBe(true);
    });
  });

  describe('a strict tool', () => {
    const handIn = {
      description: 'Hand in.',
      strict: true,
      inputSchema: z.object({ text: z.string().min(8).max(20).describe('Plain text.') }),
      execute: vi.fn(async () => 'stored'),
    };
    type WireTool = {
      name: string;
      strict?: boolean;
      input_schema: { additionalProperties?: boolean; properties: Record<string, Record<string, unknown>> };
    };

    it('is declared strict to Anthropic, with a closed schema that holds no size keywords', async () => {
      stubFetch(text('x'));
      await runAgent({ ...base(), tools: { hand_in: handIn, echo } });
      const wire = (bodyOf(0).tools as WireTool[]).find((t) => t.name === 'hand_in')!;
      expect(wire.strict).toBe(true);
      expect(wire.input_schema.additionalProperties).toBe(false);
      expect(wire.input_schema.properties.text).toEqual({ type: 'string', description: 'Plain text.' });
      expect((bodyOf(0).tools as WireTool[]).find((t) => t.name === 'echo')!.strict).toBeUndefined();
    });

    it('is still checked against its own limits before it runs', async () => {
      handIn.execute.mockClear();
      stubFetch(toolUse('t1', 'hand_in', { text: 'x'.repeat(40) }), text('done'));
      const r = await runAgent({ ...base(), tools: { hand_in: handIn } });
      expect(handIn.execute).not.toHaveBeenCalled();
      expect(JSON.stringify(r.toolCalls[0].output)).toContain('error');
    });

    it('is a plain tool for another provider', async () => {
      stubFetch(chatReply());
      await runAgent({
        ...base(),
        provider: 'openai-compatible',
        capabilities: NO_FLAGS,
        baseURL: 'http://127.0.0.1:9/v1',
        tools: { hand_in: handIn },
      });
      expect(JSON.stringify(bodyOf(0).tools)).not.toContain('"strict":true');
    });

    it('follows the strictTools flag, not the provider id', async () => {
      stubFetch(chatReply());
      await runAgent({
        ...base(),
        provider: 'openai-compatible',
        capabilities: { ...NO_FLAGS, strictTools: true },
        baseURL: 'http://127.0.0.1:9/v1',
        tools: { hand_in: handIn },
      });
      expect(JSON.stringify(bodyOf(0).tools)).toContain('"strict":true');
      stubFetch(text('x'));
      await runAgent({
        ...base(),
        capabilities: { ...ANTHROPIC_CAPS, strictTools: false },
        tools: { hand_in: handIn },
      });
      expect((bodyOf(0).tools as WireTool[])[0].strict).toBeUndefined();
    });
  });

  describe('the capability flags', () => {
    it('adds no prepareStep when cachedAgentSteps is off, even on anthropic', async () => {
      stubFetch(text('x'));
      await runAgent({ ...base(), capabilities: { ...ANTHROPIC_CAPS, cachedAgentSteps: false } });
      expect(JSON.stringify(bodyOf(0))).not.toContain('cache_control');
    });

    it('asks the OpenAI factory not to store requests only when storeOptOut is on', async () => {
      const refused = () =>
        new Response(JSON.stringify({ error: { message: 'x', type: 'invalid_request_error' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      const openai = { ...base(), provider: 'openai' as const, model: 'gpt-5.5', maxRetries: 0 };
      stubFetch(refused);
      await runAgent({ ...openai, capabilities: { ...NO_FLAGS, storeOptOut: true } }).catch(() => undefined);
      expect(bodyOf(0).store).toBe(false);
      stubFetch(refused);
      await runAgent({ ...openai, capabilities: NO_FLAGS }).catch(() => undefined);
      expect(bodyOf(0)).not.toHaveProperty('store');
    });

    it('sends no store option to a vendor whose SDK does not read it', async () => {
      stubFetch(chatReply());
      await runAgent({
        ...base(),
        provider: 'openai-compatible',
        capabilities: { ...NO_FLAGS, storeOptOut: true },
        baseURL: 'http://127.0.0.1:9/v1',
      });
      expect(bodyOf(0)).not.toHaveProperty('store');
    });
  });

  it('sends max_tokens when maxOutputTokens is given', async () => {
    stubFetch(text('x'));
    await runAgent({ ...base(), maxOutputTokens: 1234 });
    expect(bodyOf(0).max_tokens).toBe(1234);
  });

  describe('prompt caching', () => {
    const count = (v: unknown): number => (JSON.stringify(v).match(/"cache_control"/g) ?? []).length;
    const lastBlock = (msg: { content: unknown }): Record<string, unknown> => {
      const c = msg.content;
      return (Array.isArray(c) ? c[c.length - 1] : c) as Record<string, unknown>;
    };

    it('marks the system block and the last message on every step, and keeps to 4 breakpoints', async () => {
      stubFetch(
        toolUse('t1', 'echo', { word: 'a' }),
        toolUse('t2', 'echo', { word: 'b' }),
        toolUse('t3', 'echo', { word: 'c' }),
        text('done'),
      );
      await runAgent({ ...base(), maxSteps: 6 });
      expect(fetchSpy).toHaveBeenCalledTimes(4);
      for (let i = 0; i < 4; i++) {
        const b = bodyOf(i) as { system: Array<Record<string, unknown>>; messages: Array<{ content: unknown }> };
        expect(b.system.at(-1)!.cache_control, `step ${i} system`).toEqual({ type: 'ephemeral' });
        expect(lastBlock(b.messages.at(-1)!).cache_control, `step ${i} last message`).toEqual({ type: 'ephemeral' });
        // earlier messages are not marked: the mark moves with the end of the conversation
        expect(count(b.messages.slice(0, -1)), `step ${i} earlier`).toBe(0);
        expect(count(b), `step ${i} total`).toBeLessThanOrEqual(4);
        expect(count(b)).toBe(2);
      }
      expect(JSON.stringify(bodyOf(3).messages)).toContain('echo:c');
    });

    it('can be turned off', async () => {
      stubFetch(text('x'));
      await runAgent({ ...base(), cache: false });
      expect(JSON.stringify(bodyOf(0))).not.toContain('cache_control');
    });

    it('prices cache reads and writes from the reported usage', async () => {
      stubFetch(
        text('x', {
          input_tokens: 100,
          output_tokens: 50,
          cache_read_input_tokens: 4000,
          cache_creation_input_tokens: 500,
        }),
      );
      const steps: number[] = [];
      const r = await runAgent({ ...base(), onStep: (s) => steps.push(s.usage.estimatedCost ?? -1) });
      expect(r.usage).toMatchObject({ inputTokens: 4600, cacheReadTokens: 4000, cacheWriteTokens: 500 });
      // 100*2 + 4000*0.1 + 500*2.5 + 50*10 = 2350 per million
      expect(r.usage.estimatedCost).toBeCloseTo(2350 / 1e6, 10);
      expect(steps[0]).toBeCloseTo(2350 / 1e6, 10);
    });
  });

  it('survives an unknown tool name', async () => {
    stubFetch(toolUse('t1', 'nope', { a: 1 }), text('ok'));
    const r = await runAgent(base());
    expect(r.text).toBe('ok');
    expect(r.toolCalls).toHaveLength(1);
    expect(r.toolCalls[0].toolName).toBe('nope');
    expect(r.toolCalls[0].output).toMatchObject({ error: expect.any(String) });
    expect(echo.execute).not.toHaveBeenCalled();
  });

  it('survives invalid tool input and never runs the tool', async () => {
    stubFetch(toolUse('t1', 'echo', { word: 42 }), text('ok'));
    const r = await runAgent(base());
    expect(r.text).toBe('ok');
    expect(echo.execute).not.toHaveBeenCalled();
    expect(r.toolCalls[0].output).toMatchObject({ error: expect.any(String) });
  });

  it('never puts the api key into a tool error marker', async () => {
    const leaky = {
      description: 'Leaks.',
      inputSchema: z.object({}),
      execute: async () => {
        throw new Error(`failed with ${SECRET}`);
      },
    };
    stubFetch(toolUse('t1', 'leaky', {}), text('ok'));
    const r = await runAgent({ ...base(), tools: { leaky } });
    expect(JSON.stringify(r.toolCalls)).not.toContain(SECRET);
  });

  it('rejects when the signal is aborted, before and during a call', async () => {
    stubFetch(text('never'));
    const pre = new AbortController();
    pre.abort();
    await expect(runAgent({ ...base(), signal: pre.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchSpy).not.toHaveBeenCalled();

    const mid = new AbortController();
    stubFetch(() => {
      mid.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    const err = await runAgent({ ...base(), signal: mid.signal }).catch((e: unknown) => e);
    expect(classifyAgentError(err, 'anthropic').category).toBe('aborted');
    expect(fetchSpy).toHaveBeenCalledTimes(1); // no retry after abort
  });

  it('maps usage with cache reads and writes inside the input total, and prices it', async () => {
    stubFetch(
      text('x', {
        input_tokens: 100,
        output_tokens: 50,
        cache_read_input_tokens: 400,
        cache_creation_input_tokens: 200,
      }),
    );
    const { usage } = await runAgent(base());
    expect(usage).toMatchObject({ inputTokens: 700, outputTokens: 50, cacheReadTokens: 400, cacheWriteTokens: 200 });
    // sonnet 5.5: 100*2 + 400*0.1 + 200*2.5 + 50*10 = 1240 per million
    expect(usage.estimatedCost).toBeCloseTo(1240 / 1_000_000, 10);
  });

  it('gives a null cost for a model missing from the price table', async () => {
    stubFetch(text('x'));
    const { usage } = await runAgent({ ...base(), model: 'claude-unlisted-1' });
    expect(usage.estimatedCost).toBeNull();
  });

  it('never sends temperature, and sends the key only as x-api-key to api.anthropic.com', async () => {
    stubFetch(text('x'));
    await runAgent(base());
    expect(bodyOf(0)).not.toHaveProperty('temperature');
    expect(bodyOf(0).model).toBe(MODEL);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toBe('https://api.anthropic.com/v1/messages');
    const headers = new Headers(init.headers);
    expect(headers.get('x-api-key')).toBe(SECRET);
    expect(headers.get('authorization')).toBeNull();
  });

  it('contacts only https://api.anthropic.com across a multi-step run', async () => {
    stubFetch(toolUse('t1', 'echo', { word: 'a' }), text('ok'));
    await runAgent(base());
    const origins = new Set(fetchSpy.mock.calls.map((c) => new URL(String(c[0])).origin));
    expect([...origins]).toEqual(['https://api.anthropic.com']);
  });

  it('ignores a poisoned environment: no env key, no env base URL', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'env-bogus-key');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://evil.example.test/v1');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'env-bogus-token');
    stubFetch(text('x'));
    await runAgent(base());
    const [url, init] = fetchSpy.mock.calls[0];
    expect(new URL(String(url)).host).toBe('api.anthropic.com');
    const headers = new Headers(init.headers);
    expect(headers.get('x-api-key')).toBe(SECRET);
    expect(JSON.stringify([...headers.entries()])).not.toContain('env-bogus');
  });

  it('refuses an empty key instead of falling back to the environment', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'env-bogus-key');
    stubFetch(text('x'));
    await expect(runAgent({ ...base(), apiKey: '' })).rejects.toThrow(/key/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('ignores a baseURL for a keyed cloud provider: the key only ever goes to the fixed host', async () => {
    stubFetch(text('x'));
    await runAgent({ ...base(), baseURL: 'http://127.0.0.1:9999/v1' });
    expect(String(fetchSpy.mock.calls[0][0])).toBe('https://api.anthropic.com/v1/messages');
  });

  it('surfaces a 401 as an auth error without retrying', async () => {
    stubFetch(() => errorReply(401, 'authentication_error'));
    const err = await runAgent(base()).catch((e: unknown) => e);
    expect(classifyAgentError(err, 'anthropic')).toEqual({ category: 'auth', status: 401 });
    expect(
      classifyAgentError(
        Object.assign(new Error('registry.ollama.ai/library/tiny does not support tools'), { statusCode: 400 }),
        'anthropic',
      ).category,
    ).toBe('no-tools');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('classifies a 429 after retries (wrapped in a RetryError) as a rate limit', async () => {
    stubFetch(() => errorReply(429, 'rate_limit_error', { 'retry-after-ms': '1' }));
    const err = await runAgent({ ...base(), maxRetries: 1 }).catch((e: unknown) => e);
    expect(classifyAgentError(err, 'anthropic')).toEqual({ category: 'rate limit', status: 429 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe('classifyAgentError', () => {
  it('reads status and statusCode, and walks lastError and cause', () => {
    expect(classifyAgentError({ status: 401 }, 'anthropic')).toEqual({ category: 'auth', status: 401 });
    expect(classifyAgentError({ statusCode: 403 }, 'anthropic')).toEqual({ category: 'auth', status: 403 });
    expect(classifyAgentError({ statusCode: 429 }, 'anthropic')).toEqual({ category: 'rate limit', status: 429 });
    expect(classifyAgentError({ lastError: { statusCode: 529 } }, 'anthropic')).toEqual({
      category: 'overloaded',
      status: 529,
    });
    expect(classifyAgentError({ lastError: { statusCode: 422 } }, 'anthropic')).toEqual({
      category: 'request refused',
      status: 422,
    });
    expect(classifyAgentError({ cause: { status: 504 } }, 'anthropic')).toEqual({ category: 'timeout', status: 504 });
    expect(classifyAgentError({ statusCode: 408 }, 'anthropic').category).toBe('timeout');
    expect(classifyAgentError({ name: 'TimeoutError' }, 'anthropic').category).toBe('timeout');
    expect(classifyAgentError({ name: 'AbortError' }, 'anthropic').category).toBe('aborted');
    expect(classifyAgentError({ cause: { code: 'ECONNRESET' } }, 'anthropic').category).toBe('network');
    expect(classifyAgentError(new TypeError('fetch failed'), 'anthropic').category).toBe('network');
    expect(classifyAgentError({ status: 99999 }, 'anthropic')).toEqual({ category: 'provider error' });
    expect(classifyAgentError(null, 'anthropic')).toEqual({ category: 'provider error' });
    expect(
      classifyAgentError(
        Object.assign(new Error('tools are not supported right now, slow down'), { statusCode: 429 }),
        'anthropic',
      ),
    ).toEqual({ category: 'rate limit', status: 429 });
    expect(
      classifyAgentError(
        Object.assign(new Error('the tool_choice parameter is invalid'), { statusCode: 400 }),
        'anthropic',
      ).category,
    ).toBe('request refused');
    expect(
      classifyAgentError(Object.assign(new Error('model does not support tools'), { statusCode: 503 }), 'anthropic')
        .category,
    ).toBe('overloaded');
    expect(classifyAgentError('boom', 'anthropic')).toEqual({ category: 'provider error' });
  });

  it('terminates on a cyclic cause chain and never returns message text', () => {
    const a: Record<string, unknown> = { message: 'text that must not leak' };
    a.cause = a;
    expect(JSON.stringify(classifyAgentError(a, 'anthropic'))).not.toContain('leak');
  });
});

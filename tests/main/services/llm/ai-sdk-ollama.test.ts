import { afterEach, describe, expect, it, vi } from 'vitest';
import { runAgent, type RunAgentOptions } from '../../../../src/main/services/llm/ai-sdk';
import { classifyAgentError, retryAfterMs } from '../../../../src/main/services/llm/errors';
import { getLlmProvider } from '../../../../src/main/services/llm/registry';
import { afterRefusal } from '../../../../src/main/services/notes/build/stage-refresh';

const options = (over: Partial<RunAgentOptions> = {}): RunAgentOptions => ({
  provider: 'ollama',
  capabilities: getLlmProvider('ollama').capabilities,
  model: 'local',
  apiKey: null,
  baseURL: 'http://localhost:11434',
  instructions: 'Write notes.',
  messages: [{ role: 'user', content: 'x'.repeat(30_000) }],
  tools: {},
  maxSteps: 1,
  maxOutputTokens: 1_500,
  ...over,
});

interface Sent {
  url: string;
  body: { options: Record<string, unknown>; messages: Array<{ role: string }>; model: string };
}
function serve(reply: () => Response): Sent[] {
  const sent: Sent[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(init.body as string) as Sent['body'] });
    return reply();
  });
  return sent;
}
const records = (...list: unknown[]): Response => new Response(list.map((r) => `${JSON.stringify(r)}\n`).join(''));
const answer = (done: Record<string, unknown> = {}): Response =>
  records({ message: { content: 'Hel' } }, { message: { content: 'lo' } }, { done: true, ...done });
const caught = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

afterEach(() => vi.unstubAllGlobals());

describe('a preparation call to Ollama', () => {
  it.each([false, true])('names the context it needs, whether streamed or not (%s)', async (stream) => {
    const sent = serve(() => answer({ done_reason: 'stop', prompt_eval_count: 10_000, eval_count: 2 }));
    const onReply = vi.fn();
    const onStep = vi.fn();
    const out = await runAgent(options({ model: `m-${stream}`, stream, onReply, onStep }));
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe('http://localhost:11434/api/chat');
    expect(sent[0].body.options).toEqual({ num_ctx: 12_288, num_predict: 1_500 });
    expect(sent[0].body.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(out).toMatchObject({ text: 'Hello', toolCalls: [], stoppedAtStepLimit: false });
    expect(out.usage).toMatchObject({ inputTokens: 10_000, outputTokens: 2 });
    expect(out).not.toHaveProperty('cutShort');
    expect(onReply).toHaveBeenCalledOnce();
    expect(onStep).toHaveBeenCalledWith(expect.objectContaining({ text: 'Hello', usage: out.usage }));
  });

  it('says a reply that ended at the output limit is cut short', async () => {
    serve(() => answer({ done_reason: 'length' }));
    expect((await runAgent(options())).cutShort).toBe(true);
  });

  it('reads a status, a dropped reply and no server as the retry rules do', async () => {
    const category = async (): Promise<string> => {
      const error = await caught(runAgent(options()));
      expect(retryAfterMs(error)).toBeUndefined();
      return classifyAgentError(error, 'ollama').category;
    };
    serve(() => new Response('{"error":"model not found"}', { status: 404 }));
    expect(await category()).toBe('model');
    serve(() => new Response('', { status: 503 }));
    expect(await category()).toBe('overloaded');
    serve(() => records({ message: { content: 'half' } }));
    expect(await category()).toBe('network');
    serve(() => records({ message: { content: 'half' } }, { error: 'unexpected EOF' }));
    expect(await category()).toBe('overloaded');
    serve(() => new Response('{"message":{"content":"half"}}\n<html>\n'));
    expect(await category()).toBe('network');
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    expect(await category()).toBe('network');
  });

  it('ends at once when the run is stopped', async () => {
    const stop = new AbortController();
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      const signal = init.signal!;
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    });
    const run = caught(runAgent(options({ signal: stop.signal })));
    await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    expect(classifyAgentError(await run, 'ollama').category).toBe('aborted');
  });
});

describe('a computer without the memory for the context', () => {
  const noMemory = (): Response =>
    new Response('{"error":"model requires more system memory (12.1 GiB) than is available (7.9 GiB)"}', {
      status: 500,
    });

  it('is read as too little memory, and the next one asks for no more than it needs', async () => {
    let fail = true;
    const sent = serve(() => (fail ? noMemory() : answer()));
    const error = await caught(runAgent(options({ model: 'big' })));
    expect(classifyAgentError(error, 'ollama').category).toBe('no memory');
    fail = false;
    await runAgent(options({ model: 'big', messages: [{ role: 'user', content: 'short' }] }));
    expect(sent[1].body.options.num_ctx).toBe(4096);
  });

  it('is read the same from a record inside the reply', async () => {
    serve(() => records({ error: 'model requires more system memory (12.1 GiB) than is available (7.9 GiB)' }));
    expect(classifyAgentError(await caught(runAgent(options())), 'ollama').category).toBe('no memory');
  });
});

describe('a request with less to hold', () => {
  it('is asked of the preparation for too little memory as for too large', () => {
    const error = Object.assign(new Error('x'), { status: 500, data: { error: 'model requires more system memory' } });
    const ctx = { llm: { provider: 'ollama' } } as never;
    expect(afterRefusal(ctx, error, { chars: 200_000, halvings: 0, start: 200_000 }, false, 190_000)).toBe('less');
  });
});

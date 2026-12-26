import { afterEach, describe, expect, it, vi } from 'vitest';
import { OLLAMA_BAD_RECORD, OLLAMA_ERROR_RECORD, ollamaProvider } from '../../../../src/main/services/llm/ollama';
import { ConnectionClosedError, STREAM_ENDED_EARLY } from '../../../../src/main/services/llm/provider';
import type { LlmEvent, LlmRequest } from '../../../../src/shared/types';

const req: LlmRequest = {
  system: [{ text: 'rules' }],
  messages: [{ role: 'user', content: 'q' }],
  model: 'llama3',
  maxTokens: 100,
};
const ctx = { apiKey: null, baseURL: 'http://localhost:11434', signal: new AbortController().signal };

function reply(...chunks: string[]): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(
          new ReadableStream({
            start(c) {
              for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
              c.close();
            },
          }),
        ),
    ),
  );
}

async function run(): Promise<LlmEvent[]> {
  const out: LlmEvent[] = [];
  for await (const e of ollamaProvider.stream(req, ctx)) out.push(e);
  return out;
}

afterEach(() => vi.unstubAllGlobals());

describe('Ollama stream', () => {
  it('finishes on the done record with its token counts', async () => {
    reply(
      '{"message":{"content":"Hel"}}\n{"message":{"content":"lo"}}\n',
      '{"done":true,"prompt_eval_count":7,"eval_count":2}\n',
    );
    const ev = await run();
    expect(
      ev
        .filter((e) => e.type === 'delta')
        .map((e) => (e as { text: string }).text)
        .join(''),
    ).toBe('Hello');
    expect(ev).toContainEqual({ type: 'usage', inputTokens: 7, outputTokens: 2 });
    expect(ev.at(-1)).toEqual({ type: 'done', end: 'complete' });
  });

  it('reads a final done record that has no newline', async () => {
    reply('{"message":{"content":"Hi"}}\n{"message":{"content":"!"},"done":true,"prompt_eval_count":3,"eval_count":2}');
    const ev = await run();
    expect(
      ev
        .filter((e) => e.type === 'delta')
        .map((e) => (e as { text: string }).text)
        .join(''),
    ).toBe('Hi!');
    expect(ev).toContainEqual({ type: 'usage', inputTokens: 3, outputTokens: 2 });
  });

  it('fails when the stream ends before the done record, with a closed-connection error', async () => {
    reply('{"message":{"content":"Half an ans"}}\n');
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionClosedError);
    expect((err as Error).message).toBe(STREAM_ENDED_EARLY);
  });

  it('fails on an error record in the stream, without the upstream text', async () => {
    reply('{"message":{"content":"Part"}}\n{"error":"model runner stopped"}\n');
    await expect(run()).rejects.toThrow(OLLAMA_ERROR_RECORD);
    await expect(run()).rejects.not.toThrow('model runner stopped');
  });

  it('fails on a record that is not JSON, and the message does not quote it', async () => {
    reply('not json\n');
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SyntaxError);
    expect((err as Error).message).toBe(OLLAMA_BAD_RECORD);
    expect((err as Error).message).not.toContain('not json');
  });

  it('a read that fails mid-stream is a closed connection, and its text is not carried', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode('{"message":{"content":"Part"}}\n'));
              },
              pull() {
                throw new TypeError('terminated');
              },
            }),
          ),
      ),
    );
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionClosedError);
    expect((err as Error).message).not.toContain('terminated');
  });

  it('a read that fails because the caller cancelled is left as it is', async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              pull() {
                controller.abort();
                throw new DOMException('aborted', 'AbortError');
              },
            }),
          ),
      ),
    );
    const out = ollamaProvider.stream(req, { ...ctx, signal: controller.signal });
    const err = await (async () => {
      for await (const _ of out) void _;
    })().catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(ConnectionClosedError);
  });

  it('keeps a character split across two chunks', async () => {
    const bytes = new TextEncoder().encode('{"message":{"content":"é"},"done":true}\n');
    const cut = bytes.indexOf(0xc3) + 1;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              start(c) {
                c.enqueue(bytes.slice(0, cut));
                c.enqueue(bytes.slice(cut));
                c.close();
              },
            }),
          ),
      ),
    );
    const ev = await run();
    expect(ev[0]).toEqual({ type: 'delta', text: 'é' });
  });
});

describe('how an Ollama stream ends', () => {
  it.each([
    ['"stop"', 'complete'],
    ['"length"', 'length'],
    ['"load"', 'length'],
    ['"a_reason_added_later"', 'length'],
  ])('done reason %s is reported as %s', async (reason, end) => {
    reply(`{"message":{"content":"T"}}\n{"done":true,"done_reason":${reason},"eval_count":1}\n`);
    expect((await run()).at(-1)).toEqual({ type: 'done', end });
  });

  it('a final record with no reason (a server too old to send one) is a normal end', async () => {
    reply('{"message":{"content":"T"}}\n{"done":true,"eval_count":1}\n');
    expect((await run()).at(-1)).toEqual({ type: 'done', end: 'complete' });
  });
});

describe('the context size Ollama is asked for', () => {
  async function numCtx(
    chars: number,
    maxTokens: number,
    model = 'llama3',
    purpose?: LlmRequest['purpose'],
  ): Promise<unknown> {
    let body: { options: Record<string, unknown> } | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        body = JSON.parse(init.body as string) as typeof body;
        return new Response('{"done":true}\n');
      }),
    );
    for await (const _ of ollamaProvider.stream(
      {
        ...req,
        model,
        system: [{ text: 'x'.repeat(chars) }],
        messages: [{ role: 'user', content: 'q' }],
        maxTokens,
        purpose,
      },
      ctx,
    ))
      void _;
    return body!.options.num_ctx;
  }

  it('holds the request and the answer, in steps, never below 4096', async () => {
    expect(await numCtx(10, 100)).toBe(4096);
    // 30,000 characters are about 10,000 tokens; with 1,500 of answer that is over two steps.
    expect(await numCtx(30_000, 1_500)).toBe(12_288);
  });

  it('keeps room for an answer as long as the request, not for the whole limit', async () => {
    expect(await numCtx(10, 48_000, 'small')).toBe(8192);
    expect(await numCtx(30_000, 48_000, 'large')).toBe(20_480);
  });

  it('keeps the size of preparing apart from the size of questions', async () => {
    expect(await numCtx(60_000, 48_000, 'both', 'preparation')).toBe(40_960);
    expect(await numCtx(10, 100, 'both')).toBe(4096);
    expect(await numCtx(10, 100, 'both', 'preparation')).toBe(40_960);
  });

  it('does not ask a model for less than before, so a short question check does not make Ollama load it again', async () => {
    expect(await numCtx(30_000, 1_500, 'kept')).toBe(12_288);
    expect(await numCtx(10, 100, 'kept')).toBe(12_288);
    expect(await numCtx(60_000, 1_500, 'kept')).toBe(24_576);
    expect(await numCtx(10, 100, 'another')).toBe(4096);
  });

  it('counts the evidence, which travels in the message', async () => {
    let body: { options: { num_ctx: number } } | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        body = JSON.parse(init.body as string) as typeof body;
        return new Response('{"done":true}\n');
      }),
    );
    for await (const _ of ollamaProvider.stream(
      { ...req, documents: [{ id: 'D1', kind: 'code', title: 't', blocks: [{ id: 'S1', text: 'y'.repeat(60_000) }] }] },
      ctx,
    ))
      void _;
    expect(body!.options.num_ctx).toBeGreaterThanOrEqual(20_480);
  });
});

describe('a reply longer than the room in the context', () => {
  interface Sent {
    shift?: unknown;
    options: { num_ctx: number; num_predict: number };
  }
  async function ask(model: string, maxTokens: number, done: Record<string, unknown> = {}): Promise<Sent> {
    let body: Sent | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        body = JSON.parse(init.body as string) as Sent;
        return new Response(`${JSON.stringify({ done: true, ...done })}\n`);
      }),
    );
    // 30,000 characters in all, about 10,000 tokens.
    const request = { ...req, model, maxTokens, system: [{ text: 'x'.repeat(29_999) }] };
    for await (const _ of ollamaProvider.stream(request, ctx)) void _;
    return body!;
  }

  it('is never written over the beginning of the request', async () => {
    const sent = await ask('capped', 48_000);
    expect(sent.shift).toBe(false); // Ollama's own switch, beside `options`
    // Versions without the switch: the reply may not be longer than what the context has left.
    expect(sent.options).toEqual({ num_ctx: 20_480, num_predict: 10_480 });
    expect((await ask('small-limit', 1_500)).options.num_predict).toBe(1_500);
  });

  it('gets twice the context at the next ask when it stopped for the room, up to what the limit needs', async () => {
    const cut = { done_reason: 'length', eval_count: 10_480 };
    expect((await ask('grown', 48_000, cut)).options.num_ctx).toBe(20_480);
    expect((await ask('grown', 48_000, cut)).options.num_ctx).toBe(40_960);
    // 10,000 of request and 48,000 of reply are fifteen steps.
    expect((await ask('grown', 48_000, cut)).options.num_ctx).toBe(61_440);
    expect((await ask('grown', 48_000, cut)).options.num_ctx).toBe(61_440);
  });

  it('keeps its size when the reply stopped at the limit the caller set', async () => {
    await ask('at-limit', 1_500, { done_reason: 'length', eval_count: 1_500 });
    expect((await ask('at-limit', 1_500)).options.num_ctx).toBe(12_288);
  });
});

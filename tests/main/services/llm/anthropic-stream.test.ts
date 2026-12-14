import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LlmEvent, LlmRequest, SourceDocument } from '../../../../src/shared/types';

const state = vi.hoisted(() => ({ events: [] as unknown[], opts: undefined as Record<string, unknown> | undefined }));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor(o: Record<string, unknown>) {
      state.opts = o;
    }
    messages = {
      create: async () =>
        (async function* () {
          for (const e of state.events) yield e;
        })(),
    };
  },
}));

import { classifyError } from '../../../../src/main/services/ask/answer-runner';
import { anthropicProvider, toMessages } from '../../../../src/main/services/llm/anthropic';
import { ConnectionClosedError, STREAM_ENDED_EARLY } from '../../../../src/main/services/llm/provider';

const documents: SourceDocument[] = [
  {
    id: 'D1',
    kind: 'code',
    title: 'src/queue.ts',
    blocks: [
      { id: 'S1', text: 'one' },
      { id: 'S2', text: 'two' },
    ],
  },
];
const req: LlmRequest = {
  system: [{ text: 'rules' }],
  documents,
  messages: [{ role: 'user', content: 'Q?' }],
  model: 'claude-sonnet-5-5',
  maxTokens: 100,
};
const cite = (c: Record<string, unknown>) => ({
  type: 'content_block_delta',
  index: 0,
  delta: { type: 'citations_delta', citation: { cited_text: 'x', document_title: 't', ...c } },
});
const loc = (document_index: number) =>
  cite({ type: 'content_block_location', document_index, start_block_index: 0, end_block_index: 2 });

async function run(): Promise<LlmEvent[]> {
  const out: LlmEvent[] = [];
  for await (const e of anthropicProvider.stream(req, { apiKey: 'k', signal: new AbortController().signal } as never))
    out.push(e);
  return out;
}

describe('anthropicProvider.stream citations', () => {
  beforeEach(() => {
    state.events = [
      {
        type: 'message_start',
        message: { usage: { input_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
      },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Answer' } },
      loc(0),
      loc(5),
      cite({ type: 'char_location', document_index: 0, start_char_index: 0, end_char_index: 1 }),
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
      { type: 'message_stop' },
    ];
  });

  it('emits a citation with the block ids after the text delta, and drops out-of-range or other-type citations', async () => {
    const events = await run();
    const cites = events.filter((e) => e.type === 'citation');
    expect(cites).toEqual([{ type: 'citation', blockIds: ['S1', 'S2'] }]);
    expect(events.findIndex((e) => e.type === 'delta')).toBeLessThan(events.findIndex((e) => e.type === 'citation'));
    expect(events.at(-1)).toEqual({ type: 'done', end: 'complete' });
  });
});

describe('a stream that ends before message_stop', () => {
  it('fails as a closed connection, so half an answer is not kept', async () => {
    state.events = [
      { type: 'message_start', message: { usage: { input_tokens: 5 } } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Half an ans' } },
    ];
    const err = await run().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionClosedError);
    expect((err as Error).message).toBe(STREAM_ENDED_EARLY);
    expect(classifyError(err, 'anthropic')).toEqual({ category: 'network' });
  });
});

describe('client options', () => {
  it('turns the SDK logger off, so no stream content reaches the console whatever ANTHROPIC_LOG says', async () => {
    state.events = [{ type: 'message_stop' }];
    for await (const e of anthropicProvider.stream(req, { apiKey: 'k', signal: new AbortController().signal })) void e;
    expect(state.opts).toHaveProperty('logLevel', 'off');
  });
});

describe('maxRetries', () => {
  it('reaches the client options when set and is absent when unset', async () => {
    state.events = [{ type: 'message_stop' }];
    for await (const e of anthropicProvider.stream(req, {
      apiKey: 'k',
      maxRetries: 0,
      signal: new AbortController().signal,
    }))
      void e;
    expect(state.opts).toHaveProperty('maxRetries', 0);
    for await (const e of anthropicProvider.stream(req, { apiKey: 'k', signal: new AbortController().signal })) void e;
    expect(state.opts).not.toHaveProperty('maxRetries');
  });
});

describe('toMessages', () => {
  it('throws when documents are present but there is no user message', () => {
    expect(() => toMessages({ ...req, messages: [{ role: 'assistant', content: 'hi' }] })).toThrow(/user message/i);
  });
});

describe('how an Anthropic stream ends', () => {
  const ended = (stop_reason?: string) => [
    { type: 'message_start', message: { usage: { input_tokens: 1 } } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'T' } },
    { type: 'message_delta', delta: stop_reason === undefined ? {} : { stop_reason }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  it.each([
    ['end_turn', 'complete'],
    ['stop_sequence', 'complete'],
    ['max_tokens', 'length'],
    ['model_context_window_exceeded', 'length'],
    ['refusal', 'refused'],
    ['pause_turn', 'length'],
    ['a_reason_added_later', 'length'],
    [undefined, 'length'],
  ])('stop reason %s is reported as %s', async (reason, end) => {
    state.events = ended(reason);
    expect((await run()).at(-1)).toEqual({ type: 'done', end });
  });
});

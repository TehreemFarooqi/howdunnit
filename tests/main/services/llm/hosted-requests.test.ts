// Every Anthropic request the account provider sends, recorded as a shape: keys, nesting and the literals a gateway checks,
// never prompt words. The fixtures in tests/fixtures/hosted-requests/ are the source of the account server's request allowlist:
// a change to them must reach the server before a release.
//
// Call sites (grep: createAnthropicClient, messages.create, runAgent(, provider.stream(, models):
//   answer      src/main/services/ask/ask.ts (prepareAsk -> buildAnswerRequest, HOSTED_ANSWER_MAX_TOKENS), answer-runner.ts:212 provider.stream
//   answer-meeting  the same call for a heard question (meeting-ask.ts:174 -> meeting-wiring.ts stream): adds cache lifetime and effort
//   warm        src/main/services/meeting/cache-warm.ts:47 provider.stream of buildCachePrefixRequest
//   question    src/main/services/meeting/question-call.ts:70 provider.stream of askQuestionCall
//   notes-step, notes-step-tool-round   src/main/services/notes/build/context.ts runStage -> ai-sdk.ts:239 runAgent (two requests)
//   history     src/main/services/notes/build/stage-history.ts:50 runAgent with MINING_MAX_OUTPUT_TOKENS
//   models, models-verify   anthropic.ts listModels (GET /v1/models?limit=50) and verify (GET /v1/models?limit=1)
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));
// The account provider exists only in the Store build.
vi.mock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));

import { buildCachePrefixRequest, prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { noteTools } from '../../../../src/main/services/notes/build/run-tools';
import { runStage } from '../../../../src/main/services/notes/build/context';
import { MINING_MAX_OUTPUT_TOKENS } from '../../../../src/main/services/notes/decision-mining';
import { askQuestionCall } from '../../../../src/main/services/meeting/question-call';
import { runAgent } from '../../../../src/main/services/llm/ai-sdk';
import { howdunnitProvider } from '../../../../src/main/services/llm/anthropic';
import { HOSTED_ANSWER_MAX_TOKENS } from '../../../../src/shared/constants';
import type { LlmRequest } from '../../../../src/shared/types';
import { shapeOf } from '../../../helpers/request-shape';

const TOKEN = 'synthetic-session-token';
const HOST = 'https://api.howdunnit.com';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const FIXTURES = '../../../fixtures/hosted-requests';

afterEach(() => vi.unstubAllGlobals());

type Record = { method: string; path: string; headers: { [name: string]: string }; body?: unknown };

/** Headers a gateway can check by value; every other value is only noted as present. */
const LITERAL_HEADERS = new Set(['anthropic-version', 'anthropic-beta']);
/** The SDKs' own identification headers change with their versions and the machine; they are not part of the allowlist. */
const SKIPPED = (name: string): boolean => name === 'user-agent' || name.startsWith('x-stainless-');

async function recordOf(input: RequestInfo | URL, init?: RequestInit): Promise<Record> {
  const req = new Request(input, init);
  // The token is asserted, never recorded, and it travels in x-api-key alone.
  expect(req.headers.get('x-api-key')).toBe(TOKEN);
  expect(req.headers.get('authorization')).toBeNull();
  const url = new URL(req.url);
  expect(url.origin).toBe(HOST);
  const headers: { [name: string]: string } = {};
  for (const [name, value] of [...req.headers.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (name === 'x-api-key' || SKIPPED(name)) continue;
    headers[name] = LITERAL_HEADERS.has(name) ? value : '<string>';
  }
  const text = req.method === 'GET' ? '' : await req.text();
  return {
    method: req.method,
    path: url.pathname + url.search,
    headers,
    ...(text ? { body: shapeOf(JSON.parse(text)) } : {}),
  };
}

/** Stubs fetch: every request is recorded, and `respond(n)` gives the reply to the n-th. */
function stubFetch(respond: (n: number) => Response): Record[] {
  const seen: Record[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(await recordOf(input, init));
    return respond(seen.length - 1);
  });
  return seen;
}

function sse(events: Array<[string, object]>): Response {
  const body = events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** The smallest valid stream of a native Messages call: one text block and a normal end. */
const textStream = (): Response =>
  sse([
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: 'm1',
          type: 'message',
          role: 'assistant',
          content: [],
          model: SONNET,
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      },
    ],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    [
      'message_delta',
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      },
    ],
    ['message_stop', { type: 'message_stop' }],
  ]);

const message = (content: object[], stop: string): Response =>
  new Response(
    JSON.stringify({
      id: 'm1',
      type: 'message',
      role: 'assistant',
      model: SONNET,
      content,
      stop_reason: stop,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );

const ctx = () => ({ apiKey: TOKEN, baseURL: HOST, maxRetries: 0, signal: new AbortController().signal });

async function drain(events: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of events) void _;
}

async function snapshot(kind: string, rec: Record): Promise<void> {
  await expect(JSON.stringify(rec, null, 2) + '\n').toMatchFileSnapshot(`${FIXTURES}/${kind}.json`);
}

/** Synthetic notes only: no repository file is read. */
function syntheticNotes(): Store {
  const s = new Store(':memory:');
  const t = new NoteTree(s);
  const base = { links: [], related: [], status: 'ok', model: 'm' };
  t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## Purpose\nA job service.', ...base });
  t.put({
    id: 'p00',
    kind: 'feature',
    parent: 'system',
    title: 'Queue',
    text: '## Summary\nkw0 shared jobs wait here.',
    ...base,
  });
  return s;
}

function answerRequest(heard?: string[]): LlmRequest {
  const s = syntheticNotes();
  try {
    const r = prepareAsk(s, {
      projectDir: 'x',
      question: 'kw0 shared',
      model: SONNET,
      maxTokens: HOSTED_ANSWER_MAX_TOKENS,
      nativeCitations: true,
      notes: {},
      ...(heard ? { heard, written: true } : {}),
    }).request;
    if (!r) throw new Error('no request');
    return r;
  } finally {
    s.close();
  }
}

describe('shapeOf', () => {
  it('replaces words and keeps the literals a gateway checks', () => {
    expect(shapeOf({ type: 'text', text: 'a sentence', max_tokens: 60, model: 'm', other: 5 })).toEqual({
      max_tokens: 60,
      model: 'm',
      other: '<number>',
      text: '<string>',
      type: 'text',
    });
  });

  it('turns an array of like items into one shape and keeps different ones in first-seen order', () => {
    const three = [1, 2, 3].map((n) => ({ type: 'text', text: `t${n}` }));
    expect(shapeOf(three)).toEqual([{ text: '<string>', type: 'text' }]);
    expect(shapeOf([{ type: 'text', text: 'a' }, { type: 'tool_use' }, { type: 'text', text: 'b' }])).toEqual([
      { text: '<string>', type: 'text' },
      { type: 'tool_use' },
    ]);
  });

  it('keeps the field names of a tool schema', () => {
    const schema = {
      type: 'object',
      properties: { step: { type: 'string', description: 'words' }, start: { type: 'integer' } },
    };
    expect(shapeOf(schema)).toEqual({
      properties: { start: { type: 'integer' }, step: { description: '<string>', type: 'string' } },
      type: 'object',
    });
  });
});

describe('the requests the account provider sends', () => {
  it('answer: a typed question, answered at the hosted ceiling', async () => {
    const seen = stubFetch(textStream);
    const req = answerRequest();
    await drain(howdunnitProvider.stream(req, ctx()));
    expect(seen).toHaveLength(1);
    expect(seen[0].path).toBe('/v1/messages');
    await snapshot('answer', seen[0]);
  });

  it('answer-meeting: a heard question carries the cache lifetime and the effort', async () => {
    const seen = stubFetch(textStream);
    await drain(howdunnitProvider.stream(answerRequest(['Others: where is the queue']), ctx()));
    await snapshot('answer-meeting', seen[0]);
  });

  it('warm: the cache-loading request', async () => {
    const seen = stubFetch(textStream);
    const s = syntheticNotes();
    const req = buildCachePrefixRequest(s, { projectDir: 'x', model: SONNET, nativeCitations: true });
    s.close();
    await drain(howdunnitProvider.stream(req!, ctx()));
    await snapshot('warm', seen[0]);
  });

  it('question: the question call, on the fast model', async () => {
    const seen = stubFetch(() =>
      sse([
        [
          'message_start',
          {
            type: 'message_start',
            message: {
              id: 'm1',
              type: 'message',
              role: 'assistant',
              content: [],
              model: HAIKU,
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 1, output_tokens: 1 },
            },
          },
        ],
        ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
        ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'SKIP' } }],
        ['content_block_stop', { type: 'content_block_stop', index: 0 }],
        [
          'message_delta',
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 1 },
          },
        ],
        ['message_stop', { type: 'message_stop' }],
      ]),
    );
    const out = await askQuestionCall(
      {
        target: () => ({ providerId: 'howdunnit', model: HAIKU }),
        getProvider: () => howdunnitProvider,
        contextFor: () => ({ apiKey: TOKEN, baseURL: HOST }),
      },
      { projectName: 'demo', turns: [{ speaker: 'others', text: 'where is the queue?' }], answered: [], mode: 'ask' },
      new AbortController().signal,
    );
    expect(out.ok).toBe(true);
    expect(seen).toHaveLength(1);
    await snapshot('question', seen[0]);
  });

  it('notes-step and its second request after a tool round', async () => {
    const seen = stubFetch((n) =>
      n === 0
        ? message(
            [
              {
                type: 'tool_use',
                id: 'toolu_1',
                name: 'note',
                input: { step: 's', note: 'n', file: 'src/a.ts', start: 1, end: 2 },
              },
            ],
            'tool_use',
          )
        : message([{ type: 'text', text: 'done' }], 'end_turn'),
    );
    const notebook = { add: () => 'taken', done: () => 'done' };
    const stage = {
      llm: { provider: 'howdunnit', model: SONNET, apiKey: TOKEN, baseURL: HOST, pricing: 'unknown' },
      checkStop: () => null,
      stopped: () => null,
      stages: [],
      run: runAgent,
      maxRetries: 0,
      signal: new AbortController().signal,
    };
    const r = await runStage(stage as never, {
      name: 'trace',
      instructions: 'x',
      message: 'y',
      tools: noteTools(notebook as never, 'functionality'),
      maxSteps: 3,
    });
    expect(r.stop).toBeNull();
    expect(seen).toHaveLength(2);
    await snapshot('notes-step', seen[0]);
    await snapshot('notes-step-tool-round', seen[1]);
  });

  it('history: one history record read, no tools', async () => {
    const seen = stubFetch(() => message([{ type: 'text', text: '{}' }], 'end_turn'));
    await runAgent({
      provider: 'howdunnit',
      capabilities: howdunnitProvider.capabilities,
      apiKey: TOKEN,
      baseURL: HOST,
      model: HAIKU,
      instructions: 'x',
      messages: [{ role: 'user', content: 'y' }],
      tools: {},
      maxSteps: 1,
      maxRetries: 0,
      maxOutputTokens: MINING_MAX_OUTPUT_TOKENS,
      cache: false,
    });
    expect(seen).toHaveLength(1);
    await snapshot('history', seen[0]);
  });

  it('models: the model list and the sign-in check', async () => {
    const seen = stubFetch(() => new Response(JSON.stringify({ data: [{ id: SONNET }] }), { status: 200 }));
    await howdunnitProvider.listModels({ apiKey: TOKEN, baseURL: HOST });
    expect(await howdunnitProvider.verify({ apiKey: TOKEN, baseURL: HOST })).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
    await snapshot('models', seen[0]);
    await snapshot('models-verify', seen[1]);
  });
});

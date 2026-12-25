// Every Anthropic request the account provider sends, recorded as a shape: keys, nesting and the literals a gateway checks,
// never prompt words. The fixtures in tests/fixtures/hosted-requests/ are the source of the account server's request allowlist:
// a change to them must reach the server before a release.
//
// Call sites (grep: createAnthropicClient, messages.create, runAgent(, provider.stream(, models):
//   answer      src/main/services/ask/ask.ts (prepareAsk -> buildAnswerRequest, HOSTED_ANSWER_MAX_TOKENS), answer-runner.ts:212 provider.stream
//   answer-meeting  the same call for a heard question (meeting-ask.ts:174 -> meeting-wiring.ts stream): adds the cache lifetime
//   warm        src/main/services/meeting/cache-warm.ts:47 provider.stream of buildCachePrefixRequest
//   question    src/main/services/meeting/question-call.ts:70 provider.stream of askQuestionCall
//   notes-files, notes-guide-opening, notes-guide-parts, notes-guide-chapters,
//   notes-guide-refresh
//               src/main/services/notes/build/context.ts runStage (from stage-files.ts and stage-guide.ts) -> ai-sdk.ts runAgent, streamed
//   history     src/main/services/notes/build/stage-history.ts runAgent with MINING_MAX_OUTPUT_TOKENS
//   models, models-verify   anthropic.ts listModels (GET /v1/models?limit=50) and verify (GET /v1/models?limit=1)
//   listen-token, listen-token-mic, listen-minute   src/main/services/account/listen-client.ts
//   feedback    src/main/services/account/feedback-client.ts (a thumb on a finished answer)
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '', isPackaged: false }, safeStorage: {} }));
// The account provider exists only in the Store build.
vi.mock('../../../../src/shared/flavour', () => ({ FLAVOUR: 'store', accountAvailable: () => true }));

import { sendFeedback } from '../../../../src/main/services/account/feedback-client';
import { createListenClient } from '../../../../src/main/services/account/listen-client';
import { buildCachePrefixRequest, prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import { askQuestionCall } from '../../../../src/main/services/meeting/question-call';
import { runAgent } from '../../../../src/main/services/llm/ai-sdk';
import { howdunnitProvider } from '../../../../src/main/services/llm/anthropic';
import { HOSTED_ANSWER_MAX_TOKENS } from '../../../../src/shared/constants';
import type { LlmRequest } from '../../../../src/shared/types';
import { outOfDate } from '../../../helpers/changed';
import { shapeOf } from '../../../helpers/request-shape';
import { noRedact, seed } from '../../../helpers/decision-mining';

import { codeStore, guideAgent, partText, type GuideCall } from '../../../helpers/guide-agent';
import { buildDeps, MODEL } from '../../../helpers/staged-agent';

const TOKEN = 'synthetic-session-token';
const HOST = 'https://api.howdunnit.com';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const FIXTURES = '../../../fixtures/hosted-requests';
/** The only requests that carry the page key: those that write parts of the guide, asked for again too. */
const PAGE_WRITES: readonly string[] = ['notes-guide-parts', 'notes-guide-refresh'];
const carriesPageKey = (rec: Record): boolean => Object.keys(rec.headers).includes('x-howdunnit-page');

afterEach(() => vi.unstubAllGlobals());

type Record = { method: string; path: string; headers: { [name: string]: string }; body?: unknown };

/** Headers a gateway can check by value; every other value is only noted as present. */
const LITERAL_HEADERS = new Set(['anthropic-version', 'anthropic-beta']);
const PAGE_HEADER = 'x-howdunnit-page';
/** One page key or several separated by commas, each `new:` or `update:` and 32 hex digits; the digits are random. */
const pageKeyForm = (value: string): string =>
  value
    .split(',')
    .map((key) => key.replace(/^(new|update):[0-9a-f]{32}$/, '$1:<hex32>'))
    .join(',');
/** The record without how many keys its page header has, which follows the number of parts a call writes. */
const anyKeyCount = (rec: Record): Record => {
  const key = rec.headers[PAGE_HEADER]?.split(',')[0].replace(/^(new|update):/, '');
  return key === undefined ? rec : { ...rec, headers: { ...rec.headers, [PAGE_HEADER]: key } };
};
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
    if (name === PAGE_HEADER) headers[name] = pageKeyForm(value);
    else headers[name] = LITERAL_HEADERS.has(name) ? value : '<string>';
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

/** The same for a call that asks for no stream. */
const textReply = (): Response =>
  new Response(
    JSON.stringify({
      id: 'm1',
      type: 'message',
      role: 'assistant',
      model: SONNET,
      content: [{ type: 'text', text: 'done' }],
      stop_reason: 'end_turn',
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
  // An overview that lists its parts: it goes out as one block for the whole and one for each part.
  const overview =
    '# The whole system\n\nA job service.\n\n# The parts\n\n### Queue\nPeople say: jobs\nFiles: src/queue.ts';
  t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: overview, ...base });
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
      // As the app sends it: the overview, marked for the cache, then what was looked up, which is not.
      found: { hits: [], passages: [], places: [], counts: '- "kw0": in one file', behind: () => [] },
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

describe('shapeOf names and required fields', () => {
  it('keeps a name only where it names a tool, and the required entries whole and in order', () => {
    const body = {
      tools: [{ name: 'note', input_schema: { required: ['b', 'a', 'a'], properties: { name: { type: 'string' } } } }],
      tool_choice: { type: 'auto', name: 'note' },
      messages: [
        { role: 'assistant', content: [{ type: 'tool_use', name: 'note', input: { name: 'a name' } }] },
        { role: 'user', content: [{ type: 'text', text: 'x', name: 'words here' }] },
      ],
      metadata: { name: 'words' },
    };
    type Block = { name: string; input: { name: string } };
    const shaped = shapeOf(body) as {
      tools: Array<{ name: string; input_schema: { required: string[]; properties: object } }>;
      tool_choice: { name: string };
      messages: Array<{ content: Block[] }>;
      metadata: { name: string };
    };
    expect(shaped.tools[0].name).toBe('note');
    expect(shaped.tools[0].input_schema.required).toEqual(['b', 'a', 'a']);
    expect(shaped.tools[0].input_schema.properties).toEqual({ name: { type: 'string' } });
    expect(shaped.tool_choice.name).toBe('note');
    expect(shaped.messages[0].content[0].name).toBe('note');
    expect(shaped.messages[0].content[0].input.name).toBe('<string>');
    expect(shaped.messages[1].content[0].name).toBe('<string>');
    expect(shaped.metadata.name).toBe('<string>');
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

  it('answer-meeting-haiku: Haiku chosen for answers turns thinking off and sends no effort', async () => {
    const seen = stubFetch(textStream);
    await drain(howdunnitProvider.stream({ ...answerRequest(['Others: where is the queue']), model: HAIKU }, ctx()));
    await snapshot('answer-meeting-haiku', seen[0]);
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

  // Notes requests: a whole preparation runs over synthetic code and history with a recording run hook, so each call is
  // the one its stage builds. Each recorded call is then sent through the real agent loop to the stubbed gateway.
  describe('notes builds', () => {
    const FIXTURE_OF: { [kind in GuideCall['kind']]: string } = {
      files: 'notes-files',
      opening: 'notes-guide-opening',
      parts: 'notes-guide-parts',
      chapters: 'notes-guide-chapters',
      refresh: 'notes-guide-refresh',
      mining: 'history',
    };

    /**
     * Every call of a preparation in which the first reply for parts leaves all but one out, so they are asked again, and of
     * the one after a part's code changed.
     */
    async function collectCalls(): Promise<GuideCall[]> {
      let shortened = false;
      const agent = guideAgent({
        reply: (c) => {
          if (c.kind !== 'parts' || shortened) return undefined;
          shortened = true;
          return partText(c.titles[0]);
        },
      });
      const store = codeStore();
      seed(store, 1);
      try {
        const prepare = () =>
          buildNotes(
            buildDeps(store, {
              run: agent.run,
              redact: noRedact,
              llm: () => ({ provider: 'howdunnit', model: SONNET, apiKey: TOKEN, baseURL: HOST, pricing: 'unknown' }),
              currentProvider: () => 'howdunnit',
            }),
          );
        expect((await prepare()).reason).toBe('finished');
        outOfDate(store, 'queue');
        expect((await prepare()).reason).toBe('finished');
      } finally {
        store.close();
      }
      return agent.calls;
    }

    it('records every kind of notes request', async () => {
      const calls = await collectCalls();
      expect(new Set(calls.map((c) => c.kind))).toEqual(new Set(Object.keys(FIXTURE_OF)));
      // Two calls for the parts, and two more for those the first reply left out.
      expect(calls.filter((c) => c.kind === 'parts')).toHaveLength(4);
      const recorded = new Map<string, Record>();
      for (const { kind, opts } of calls) {
        expect(MODEL).toBe(SONNET);
        // The stages hand the loop the account provider, whatever the vendor: this is the request it sends.
        expect(opts.provider).toBe('howdunnit');
        const seen = stubFetch(opts.stream ? textStream : textReply);
        // What belongs to the run of the preparation, which has ended, is left out.
        await runAgent({ ...opts, maxRetries: 0, signal: undefined, onReply: undefined });
        expect(seen).toHaveLength(1);
        expect(seen[0].path).toBe('/v1/messages');
        const name = FIXTURE_OF[kind];
        expect(carriesPageKey(seen[0]), name).toBe(PAGE_WRITES.includes(name));
        // The first call of a kind is recorded; every later one has its shape, whatever the number of its page keys.
        const first = recorded.get(name);
        if (first) expect(anyKeyCount(seen[0]), name).toEqual(anyKeyCount(first));
        else {
          recorded.set(name, seen[0]);
          await snapshot(name, seen[0]);
        }
      }
    });
  });

  it('models: the model list and the sign-in check', async () => {
    const seen = stubFetch(() => new Response(JSON.stringify({ data: [{ id: SONNET }] }), { status: 200 }));
    await howdunnitProvider.listModels({ apiKey: TOKEN, baseURL: HOST });
    expect(await howdunnitProvider.verify({ apiKey: TOKEN, baseURL: HOST })).toEqual({ ok: true });
    expect(seen).toHaveLength(2);
    await snapshot('models', seen[0]);
    await snapshot('models-verify', seen[1]);
  });

  it('listen-token, listen-token-mic, listen-minute: a meeting through the account', async () => {
    const SESSION = '00000000-0000-4000-8000-000000000001';
    const seen = stubFetch((n) =>
      n < 2
        ? Response.json({ token: 'account-pass-'.padEnd(40, 'p'), expiresIn: 30, tag: 'tag_1', sessionId: SESSION })
        : new Response(null, { status: 204 }),
    );
    const listen = createListenClient({ origin: () => HOST, credential: () => TOKEN });
    await listen.token('0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d', 'pc');
    await listen.token('0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d', 'mic');
    expect(await listen.minute(SESSION)).toBe('continue');
    await snapshot('listen-token', seen[0]);
    await snapshot('listen-token-mic', seen[1]);
    await snapshot('listen-minute', seen[2]);
  });

  it('feedback: a thumb on a finished answer', async () => {
    const seen = stubFetch(() => new Response(null, { status: 204 }));
    await sendFeedback(
      {
        id: '0b6f8a7e-3c1d-4f5a-9e2b-7d4c1a2b3c4d',
        question: 'q',
        answer: 'a',
        notFound: false,
        model: SONNET,
        answeredAt: 1_700_000_000_000,
      },
      'up',
      { origin: () => HOST, credential: () => TOKEN, fetch, timeoutMs: 1000 },
    );
    await snapshot('feedback', seen[0]);
  });
});

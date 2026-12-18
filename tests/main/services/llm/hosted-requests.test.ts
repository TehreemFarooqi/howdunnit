// Every Anthropic request the account provider sends, recorded as a shape: keys, nesting and the literals a gateway checks,
// never prompt words. The fixtures in tests/fixtures/hosted-requests/ are the source of the account server's request allowlist:
// a change to them must reach the server before a release.
//
// Call sites (grep: createAnthropicClient, messages.create, runAgent(, provider.stream(, models):
//   answer      src/main/services/ask/ask.ts (prepareAsk -> buildAnswerRequest, HOSTED_ANSWER_MAX_TOKENS), answer-runner.ts:212 provider.stream
//   answer-meeting  the same call for a heard question (meeting-ask.ts:174 -> meeting-wiring.ts stream): adds the cache lifetime
//   warm        src/main/services/meeting/cache-warm.ts:47 provider.stream of buildCachePrefixRequest
//   question    src/main/services/meeting/question-call.ts:70 provider.stream of askQuestionCall
//   notes-step, notes-step-tool-round   src/main/services/notes/build/context.ts runStage -> ai-sdk.ts:239 runAgent (two requests)
//   history     src/main/services/notes/build/stage-history.ts:50 runAgent with MINING_MAX_OUTPUT_TOKENS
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
import { buildNotes, rebuildPage } from '../../../../src/main/services/notes/build/orchestrator';
import { askQuestionCall } from '../../../../src/main/services/meeting/question-call';
import { runAgent, type RunAgentOptions } from '../../../../src/main/services/llm/ai-sdk';
import { howdunnitProvider } from '../../../../src/main/services/llm/anthropic';
import { HOSTED_ANSWER_MAX_TOKENS } from '../../../../src/shared/constants';
import type { LlmRequest } from '../../../../src/shared/types';
import { shapeOf } from '../../../helpers/request-shape';
import { scriptedNotesRun } from '../../../e2e/app/notes-scripted';
import { kindOf } from '../../../helpers/build-scenarios';
import { noRedact, seed } from '../../../helpers/decision-mining';
import { buildDeps, giveText, newStore, rawMap, stagedAgent, MODEL } from '../../../helpers/staged-agent';

const TOKEN = 'synthetic-session-token';
const HOST = 'https://api.howdunnit.com';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const FIXTURES = '../../../fixtures/hosted-requests';
/** The only requests that carry the page key: every request of a topic-page write, its tool rounds included. */
const PAGE_WRITES: readonly string[] = [
  'notes-trace',
  'notes-trace-tool-round',
  'notes-page-write',
  'notes-page-write-tool-round',
  'notes-page-single',
  'notes-page-single-tool-round',
];
const carriesPageKey = (rec: Record): boolean => Object.keys(rec.headers).includes('x-howdunnit-page');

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

  // Notes requests: the real stages (map, trace, page, system, settings, history) run over synthetic notes with a recording run hook, so
  // each distinct tool set is the one the stage builds. Each recorded call is then sent through the real agent loop to the stubbed
  // gateway: once, and once more after a tool round for the stages that have tools.
  //
  // runStage/runAgent callers and their tool sets (kind: caller -> tools):
  //   planner:         stage-map.ts:195 runStage -> list_tree, read_range, search, find_symbol, callers, callees, submit_map (strict)
  //   trace:           stage-page.ts:336 and stage-settings.ts:80 runStage -> the read tools, note (strict), done_tracing
  //   page-single:     stage-page.ts:401/424 runStage -> the read tools, submit_page (strict)
  //   page-write:      text-page.ts:140 runStage after a trace -> read_range, submit_page (strict)
  //   system:          text-page.ts:140 runStage, no trace -> the read tools, submit_system (strict)
  //   settings-write:  text-page.ts:140 runStage after a trace -> read_range, submit_settings (strict, an array of objects)
  //   history:         stage-history.ts:50 deps.run -> no tools
  // (the settings trace has the tool set of the trace, so it is not recorded twice.)
  describe('notes builds', () => {
    const NOTES_KINDS = [
      'planner',
      'trace',
      'page-single',
      'page-write',
      'system',
      'settings-write',
      'mining',
    ] as const;
    const FIXTURE_OF: { [kind: string]: string } = {
      planner: 'notes-map',
      trace: 'notes-trace',
      'page-single': 'notes-page-single',
      'page-write': 'notes-page-write',
      system: 'notes-system',
      'settings-write': 'notes-settings-write',
      mining: 'history',
    };
    // A tool round with a hand-in the stage's own tool accepts, so the second request carries a realistic tool_use block.
    const ROUND: { [kind: string]: { name: string; input: object } } = {
      trace: { name: 'note', input: { step: 's', note: 'n', file: 'src/a.ts', start: 1, end: 2 } },
    };

    /** The first run of each kind a whole build over synthetic notes makes, with the account provider as the notes provider. */
    async function collectRuns(): Promise<{ [kind: string]: RunAgentOptions }> {
      const runs: { [kind: string]: RunAgentOptions } = {};
      // Two scripted agents: one takes a note while tracing (so a writing run follows), the other maps a settings file.
      const agents = [scriptedNotesRun(0), stagedAgent({ map: { ...rawMap(), settingsFiles: ['src/app.ts'] } }).run];
      for (const inner of agents) {
        const store = newStore();
        giveText(store);
        seed(store, 1);
        const deps = buildDeps(store, {
          run: (o) => {
            runs[kindOf(o)] ??= o;
            return inner(o);
          },
          redact: noRedact,
          llm: () => ({ provider: 'howdunnit', model: SONNET, apiKey: TOKEN, baseURL: HOST, pricing: 'unknown' }),
          currentProvider: () => 'howdunnit',
        });
        try {
          await buildNotes(deps);
          await rebuildPage(deps, 'billing');
        } finally {
          store.close();
        }
      }
      return runs;
    }

    it("the settings writer's trace run sends no page key", async () => {
      const o = (await collectRuns())['settings-trace'];
      expect(o.headers?.['x-howdunnit-page']).toBeUndefined();
      const seen = stubFetch(() => message([{ type: 'text', text: 'done' }], 'end_turn'));
      await runAgent({ ...o, maxRetries: 0, signal: undefined });
      expect(seen.length).toBeGreaterThan(0);
      for (const r of seen) expect(carriesPageKey(r)).toBe(false);
    });

    it('records every kind of notes request', async () => {
      const runs = await collectRuns();
      expect(Object.keys(runs).sort()).toEqual([...NOTES_KINDS, 'settings-trace'].sort());
      for (const kind of NOTES_KINDS) {
        const o = runs[kind];
        expect(MODEL).toBe(SONNET);
        // The stages hand the loop the account provider, whatever the vendor: this is the request it sends.
        expect(o.provider).toBe('howdunnit');
        const tools = Object.keys(o.tools);
        const round = ROUND[kind] ?? { name: tools[tools.length - 1], input: {} };
        // The tool reply is shaped like Sonnet 5.5's real one with tools given: it thinks by default (empty text, a signature; at
        // times redacted), and its tool_use carries a caller. The next request sends all of these back, so the gateway must allow them.
        const seen = stubFetch((n) =>
          n === 0 && tools.length > 0
            ? message(
                [
                  { type: 'thinking', thinking: '', signature: 'synthetic-signature' },
                  { type: 'redacted_thinking', data: 'synthetic-redacted' },
                  { type: 'tool_use', id: 'toolu_1', name: round.name, input: round.input, caller: { type: 'direct' } },
                ],
                'tool_use',
              )
            : message([{ type: 'text', text: 'done' }], 'end_turn'),
        );
        await runAgent({ ...o, maxRetries: 0, signal: undefined });
        expect(seen).toHaveLength(tools.length > 0 ? 2 : 1);
        expect(seen[0].path).toBe('/v1/messages');
        const name = FIXTURE_OF[kind];
        expect(carriesPageKey(seen[0]), name).toBe(PAGE_WRITES.includes(name));
        await snapshot(name, seen[0]);
        if (seen[1]) {
          expect(carriesPageKey(seen[1]), `${name}-tool-round`).toBe(PAGE_WRITES.includes(`${name}-tool-round`));
          await snapshot(`${name}-tool-round`, seen[1]);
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

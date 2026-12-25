// Entry for tests/built/notes-smoke.test.ts only, built by its own entry in electron.vite.config.ts: the BUILT bundle (out/main/testing/notes-smoke.js) is run under Electron's Node
// (ELECTRON_RUN_AS_NODE=1) to prove that the staged notes build loads the ESM-only AI SDK packages and calls runAgent. It
// imports nothing from Electron, runs against an in-memory index of three small files and a stubbed fetch, and
// contacts no network.
import { redactTexts } from '../../../src/main/brain/index/redact';
import { REPO_SCHEMA, Store } from '../../../src/main/brain/index/store';
import { NoteTree } from '../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../src/main/services/notes/build/orchestrator';

const MODEL = 'claude-sonnet-5-5';
const FILES = ['a.ts', 'b.ts', 'c.ts'];

const OPENING = `# The whole system\n\nIt starts in \`a.ts\`, stores one thing and stops.\n\n# The parts\n\n${FILES.map(
  (rel) => `### ${rel[0].toUpperCase()}\nPeople say: ${rel[0]}\nIn the code: main\nFiles: ${rel}`,
).join('\n\n')}`;
const CHAPTERS = ['What can be set', 'Easily mixed up', 'What it does not do', 'Building, running and releasing'];

/** The reply to what a request asks, in the form the app reads. */
function answerTo(message: string): string {
  if (/^=== file \d+: /m.test(message))
    return [...message.matchAll(/^=== file \d+: .+\n(\d+) /gm)]
      .map((m, i) => `${i + 1} ${m[1]}-${m[1]} | It holds one number. | what is in it`)
      .join('\n');
  if (message.startsWith('Write the opening')) return OPENING;
  const named = /Now write these parts of the guide: (.+)\. The other parts/.exec(message)?.[1];
  if (named)
    return [...named.matchAll(/"([^"]+)"/g)]
      .map((m) => `## ${m[1]}\n\nIt stores one page and stops, in \`${m[1].toLowerCase()}.ts\`.`)
      .join('\n\n');
  return CHAPTERS.map((c) => `## ${c}\n\nNothing, see \`a.ts\`.`).join('\n\n');
}

function reply(text: string, stream: boolean): Response {
  const message = {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: MODEL,
    content: [] as unknown[],
    stop_reason: null as string | null,
    stop_sequence: null,
    usage: { input_tokens: 1200, output_tokens: 1 },
  };
  if (!stream) {
    const body = {
      ...message,
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1200, output_tokens: 100 },
    };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const events = [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 100 } },
    { type: 'message_stop' },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(''), {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function main(): Promise<void> {
  const store = new Store(':memory:');
  store.meta.set('repo-schema', String(REPO_SCHEMA));
  for (const rel of FILES)
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 1,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports: [],
      pieces: [{ ord: 0, l0: 1, l1: 1, kind: 'code', names: ['one'], scope: '', text: 'export const one = 1;' }],
    });

  const hosts = new Set<string>();
  let calls = 0;
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    hosts.add(
      new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url).host,
    );
    calls += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean; messages: { content: unknown }[] };
    const last = body.messages.at(-1)!.content;
    const message = typeof last === 'string' ? last : (last as { text?: string }[]).map((c) => c.text ?? '').join('');
    return reply(answerTo(message), body.stream === true);
  }) as typeof fetch;

  const result = await buildNotes({
    store,
    projectName: 'smoke',
    llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'smoke-key-value', pricing: 'known' }),
    currentProvider: () => 'anthropic',
    consent: () => ({ on: true }),
    isIndexing: () => false,
    meetingActive: () => false,
  });
  const stored = new NoteTree(store).node('system');
  // A shape only secretlint knows: the built app carries its rules.
  const [redacted] = await redactTexts([['dop', '_v1_', '0123456789abcdef'.repeat(4)].join('')]);
  console.log(
    JSON.stringify({
      redacted,
      reason: result.reason,
      written: result.written,
      steps: result.steps,
      spentUsd: result.spentUsd,
      stored: !!stored,
      links: stored?.links ?? [],
      hosts: [...hosts],
      calls,
      pages: result.pages,
      stages: result.stages.map((s) => s.name),
    }),
  );
  store.close();
}

main().then(
  () => process.exit(0),
  (err: unknown) => {
    console.error(`notes-smoke failed: ${err instanceof Error ? err.name : 'error'}`);
    process.exit(1);
  },
);

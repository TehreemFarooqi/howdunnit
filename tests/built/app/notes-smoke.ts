// Entry for tests/built/notes-smoke.test.ts only, built by its own entry in electron.vite.config.ts: the BUILT bundle (out/main/testing/notes-smoke.js) is run under Electron's Node
// (ELECTRON_RUN_AS_NODE=1) to prove that the staged notes build loads the ESM-only AI SDK packages and calls runAgent. It
// imports nothing from Electron, runs against an in-memory index with a map already stored and a stubbed fetch, and
// contacts no network.
import { REPO_SCHEMA, Store } from '../../../src/main/brain/index/store';
import { buildMapDigest } from '../../../src/main/brain/understand/map-digest';
import { NoteTree } from '../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../src/main/services/notes/build/orchestrator';

const MODEL = 'claude-sonnet-5-5';
const FILES = ['a.ts', 'b.ts', 'c.ts'];

function reply(content: unknown[], usage: { input_tokens: number; output_tokens: number }, stop: string): Response {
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

async function main(): Promise<void> {
  const store = new Store(':memory:');
  store.meta.set('repo-schema', String(REPO_SCHEMA));
  for (const rel of FILES)
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: 'ts',
      role: 'code',
      method: 'regex',
      lines: 3,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports: [],
    });
  // The map is stored already, as a first build leaves it, so the build starts at the pages and ends with the system page.
  const digest = buildMapDigest(store);
  store.topics.replaceMap(
    FILES.map((rel, i) => ({
      id: `t-${rel[0]}`,
      kind: 'functionality' as const,
      parent: null,
      title: `Topic ${i}`,
      summary: `About ${rel}.`,
      importance: 3,
      aliases: [],
      depth: 0,
      status: 'planned' as const,
      updatedAt: Date.now(),
    })),
    FILES.map((rel) => ({ topicId: `t-${rel[0]}`, rel, role: 'core' as const })),
    [],
  );
  store.meta.set('map-seen', JSON.stringify(digest.important));

  const hosts = new Set<string>();
  let calls = 0;
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    hosts.add(
      new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url).host,
    );
    calls += 1;
    const body = JSON.parse(String(init?.body ?? '{}')) as {
      tools?: { name: string }[];
      messages?: { content: unknown }[];
    };
    const names = (body.tools ?? []).map((t) => t.name);
    const last = body.messages?.at(-1)?.content;
    if (Array.isArray(last) && last.some((c: { type?: string }) => c.type === 'tool_result'))
      return reply([{ type: 'text', text: 'Done.' }], { input_tokens: 1300, output_tokens: 5 }, 'end_turn');
    // A tracing run says at once that it is done; with no note the page is written by the single run that follows.
    const call = names.includes('done_tracing')
      ? { name: 'done_tracing', input: {} }
      : names.includes('submit_system')
        ? {
            name: 'submit_system',
            input: {
              lead: 'A tiny project that the smoke test builds a system page for.',
              purpose: 'It exists so that the smoke test can store the system page.',
              flow: 'It starts, it stores one page and it stops, which is all the test needs.',
              parts: 'It has one part, a.ts.',
              boundaries: 'It talks to nothing.',
              running: 'It is started by hand.',
              sources: [{ file: 'a.ts', start: 1, end: 3, part: 'flow' }],
            },
          }
        : {
            name: 'submit_page',
            input: {
              lead: 'A tiny project that the smoke test builds a page for.',
              does: 'It does nothing but exist, so the smoke test can store a page.',
              how: 'It starts, it stores one page and it stops, which is all the test needs.',
              setsUp: 'It sets up nothing.',
              dependsOn: 'It depends on nothing.',
              sources: [{ file: 'a.ts', start: 1, end: 3, part: 'how' }],
            },
          };
    return reply(
      [{ type: 'tool_use', id: `t${calls}`, ...call }],
      { input_tokens: 1200, output_tokens: 100 },
      'tool_use',
    );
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
  console.log(
    JSON.stringify({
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

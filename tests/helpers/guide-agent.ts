import { chunkLines } from '../../src/main/brain/index/chunks';
import type { Store } from '../../src/main/brain/index/store';
import { CHAPTERS } from '../../src/main/services/notes/build/stage-guide';
import type { RunAgentOptions, RunAgentResult } from '../../src/main/services/llm/ai-sdk';
import type { NotesBuildDeps } from '../../src/main/services/notes/build/types';
import { FILES, STEP_COST, STEP_IN, STEP_OUT, TOPICS, newStore } from './staged-agent';

// A stand-in for the model that answers every call a preparation makes: the sentences about the files, the opening of the
// guide, its parts, its closing chapters and the decisions read from the history. It answers from what it is asked, so the
// app's own readers, checks and redaction run on the replies.

export type GuideCallKind = 'files' | 'opening' | 'parts' | 'chapters' | 'refresh' | 'mining';

export interface GuideCall {
  kind: GuideCallKind;
  opts: RunAgentOptions;
  message: string;
  /** The parts a parts call asks for, or those a refresh looks at again, by title. */
  titles: string[];
  /** The files a sentences call holds. */
  files: string[];
}

export interface GuidePartScript {
  title: string;
  file: string;
}

/** The five parts of the guide of `FILES`; their ids are the lowercase titles. */
export const PARTS: GuidePartScript[] = TOPICS.map((t) => ({ title: title(t.id), file: t.file }));

function title(id: string): string {
  return id[0].toUpperCase() + id.slice(1);
}

export interface GuideScript {
  /** The parts the opening lists. */
  parts?: GuidePartScript[];
  /** The reply to a call, instead of the usual one; null is an empty reply. Throwing is the provider refusing. */
  reply?(call: GuideCall): string | null | undefined;
  /** Called before a call is answered; awaited. */
  onCall?(call: GuideCall): unknown;
  stepCost?: number | null;
}

export const openingText = (parts: GuidePartScript[] = PARTS): string =>
  `# The whole system\n\nWork comes in, is queued and billed.\n\n# The parts\n\n${parts
    .map(
      (p) =>
        `### ${p.title}\nPeople say: how is ${p.title.toLowerCase()} done; the ${p.title.toLowerCase()}\nIn the code: \`line1\`\nFiles: ${p.file}\n`,
    )
    .join('\n')}`;

export const partText = (partTitle: string, note = 'It is done step by step.'): string =>
  `## ${partTitle}\n\nWork on the ${partTitle.toLowerCase()} is done in \`src/queue.ts\`. ${note}`;

export const chaptersText = (chapters: readonly string[] = CHAPTERS): string =>
  chapters.map((c) => `## ${c}\n\nAbout ${c.toLowerCase()} (\`src/app.ts\`).`).join('\n\n');

const filesOf = (message: string): string[] => [...message.matchAll(/^=== file \d+: (.+)$/gm)].map((m) => m[1]);

/** One sentence about the first numbered line of each file the batch holds. */
export function sentencesFor(message: string): string {
  const shown = [...message.matchAll(/^=== file \d+: .+\n(\d+) /gm)].map((m) => m[1]);
  return filesOf(message)
    .map((rel, i) => `${i + 1} ${shown[i]}-${shown[i]} | ${rel} holds numbered lines | what is in ${rel}`)
    .join('\n');
}

/** "same" for every number asked, and nothing for the new files. */
export const sameReply = (message: string): string =>
  [...[...message.matchAll(/^=== (\d+)$/gm)].map((m) => `=== ${m[1]} same`), '=== nothing to add'].join('\n');

/** Every paragraph asked about written anew. */
export const anewReply = (message: string): string =>
  [
    ...[...message.matchAll(/^=== (\d+)\n(.+)$/gm)].map((m) => `=== ${m[1]} new\nIt is still so: ${m[2]}`),
    '=== nothing to add',
  ].join('\n');

function classify(opts: RunAgentOptions): GuideCall {
  const message = String(opts.messages[0].content);
  const call = { opts, message, titles: [] as string[], files: filesOf(message) };
  if (call.files.length > 0) return { ...call, kind: 'files' };
  if (message.startsWith('The code of some files of this project changed.')) {
    const others: readonly string[] = ['The whole system', ...CHAPTERS];
    const titles = [...message.matchAll(/^## (.+)\n\n=== /gm)].map((m) => m[1]).filter((t) => !others.includes(t));
    return { ...call, kind: 'refresh', titles };
  }
  if (message.startsWith('Write the opening')) return { ...call, kind: 'opening' };
  const asked = /Now write these parts of the guide: (.+)\. The other parts/.exec(message)?.[1];
  if (asked) return { ...call, kind: 'parts', titles: [...asked.matchAll(/"([^"]+)"/g)].map((m) => m[1]) };
  if (message.includes('<<<RECORD')) return { ...call, kind: 'mining' };
  // The closing chapter a call names when it asks for one alone.
  const only = /write only the chapter "## ([^"]+)"/.exec(message)?.[1];
  return { ...call, kind: 'chapters', titles: only ? [only] : [] };
}

export function guideAgent(script: GuideScript = {}) {
  const calls: GuideCall[] = [];
  const usual = (c: GuideCall): string => {
    if (c.kind === 'files') return sentencesFor(c.message);
    if (c.kind === 'opening') return openingText(script.parts);
    if (c.kind === 'parts') return c.titles.map((t) => partText(t)).join('\n\n');
    if (c.kind === 'chapters') return chaptersText();
    // Every paragraph it is asked about still holds, and new files hold nothing to tell.
    if (c.kind === 'refresh') return sameReply(c.message);
    return '{"decisions": []}';
  };
  const run: NonNullable<NotesBuildDeps['run']> = async (opts) => {
    const call = classify(opts);
    calls.push(call);
    await script.onCall?.(call);
    if (opts.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    const said = script.reply?.(call);
    const usage = {
      inputTokens: STEP_IN,
      outputTokens: STEP_OUT,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      estimatedCost: script.stepCost === undefined ? STEP_COST : script.stepCost,
    };
    const text = said === undefined ? usual(call) : (said ?? '');
    opts.onStep?.({ stepNumber: 0, text, toolCalls: [], usage });
    return { text, toolCalls: [], usage, stoppedAtStepLimit: false } satisfies RunAgentResult;
  };
  return {
    run,
    calls,
    kinds: (): GuideCallKind[] => calls.map((c) => c.kind),
    of: (kind: GuideCallKind): GuideCall[] => calls.filter((c) => c.kind === kind),
  };
}

/** `newStore` with code in its files: twenty numbered lines each, as the index holds them. */
export function codeStore(path = ':memory:', files: string[] = FILES): Store {
  const store = newStore(path, files);
  for (const rel of files) giveCode(store, rel);
  return store;
}

/** A `codeStore` whose code fills more than half of any room, so that a smaller room sends less. */
export function largeCodeStore(): Store {
  const store = codeStore();
  for (const rel of FILES) giveCode(store, rel, 0, 9_000);
  return store;
}

export function giveCode(store: Store, rel: string, version = 0, count = 20): void {
  const test = rel.startsWith('tests/');
  const text = Array.from({ length: count }, (_, i) => `const line${i + 1} = ${i + 1 + version};`).join('\n');
  store.fileTable.replaceFileIndex({
    path: `/p/${rel}`,
    rel,
    lang: 'typescript',
    role: 'code',
    method: 'regex',
    lines: count,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
    pieces: [{ ord: 0, l0: 1, l1: count, kind: test ? 'test' : 'code', names: ['line1'], scope: '', text }],
  });
  // The lines as a sync stores them, which is what the guide's writer is given.
  store.docs.replaceSource(`/p/${rel}`, chunkLines(rel, text.split('\n'), 1, `/p/${rel}`, 0));
}

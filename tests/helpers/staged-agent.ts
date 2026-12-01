import { Store, REPO_SCHEMA, type FileIndexInput } from '../../src/main/brain/index/store';
import { chunkFile } from '../../src/main/brain/index/chunks';
import { buildMapDigest } from '../../src/main/brain/understand/map-digest';
import type { RunAgentOptions, RunAgentResult } from '../../src/main/services/llm/ai-sdk';
import type { NotesBuildDeps } from '../../src/main/services/notes/build/types';
import type { Clock } from '../../src/main/services/temporary';

// A stand-in for the agent loop that plays every stage of the build of the notes: the planner hands in a map, the system
// writer a system page, the settings writer a settings page, the page writer a page. It runs the real tools (so the real validation and redaction run), reports
// two steps per call at a fixed cost, and rejects like the SDK when the build aborts it between steps.

export const FILES = [
  'src/app.ts',
  'src/queue.ts',
  'src/billing.ts',
  'src/deploy.ts',
  'src/extra.ts',
  'src/junk.ts',
  'tests/queue.test.ts',
];
export const MODEL = 'claude-sonnet-5-5';
export const STEP_COST = 0.05;
export const STEP_IN = 100;
export const STEP_OUT = 10;

export type CallKind = 'planner' | 'system-final' | 'settings-trace' | 'settings-final' | 'page' | 'mining';
export interface CallInfo {
  kind: CallKind;
  /** The topic id of a page call. */
  id?: string;
  opts: RunAgentOptions;
}

export const link = (path: string, a: number, b: number): string => `[${path}:${a}-${b}]`;

export const pageText = (id: string, extra: string[] = []): string =>
  [
    '# ' + id,
    '## Summary',
    `The ${id} topic does its job. ${link('src/queue.ts', 1, 3)}`,
    '## How it works',
    `It works in steps. ${link('src/queue.ts', 2, 6)}`,
    ...extra,
  ].join('\n');
/** A part of a hand-in has at least one plain sentence; the helper makes every part at least 40 characters. */
const atLeast40 = (t: string): string => {
  let out = t;
  while (out.length < 40) out += ' This is written for the test.';
  return out;
};

/**
 * The hand-in a page writer makes for a page written as marked-up lines (a heading per section, a [path:start-end] link ending a linked
 * line). The Summary becomes the lead; "How it works" the text of how it goes; "Configuration and operation" what it sets up; the Gaps and
 * the "Errors and limits" sections and a "Not covered here:" line what it checks; any other section what it does. Every link is a
 * source. A page with no section of a kind still hands in the required parts.
 */
export function formOf(text: string): Record<string, unknown> {
  const clean = (line: string): string =>
    line
      .replace(/\[[^\s[\]]*:[0-9][0-9-]*\]/g, '')
      .replace(/^\s*(?:[-*]|\d+[.)])\s+/, '')
      .trim();
  const buckets: Record<'lead' | 'does' | 'how' | 'setsUp' | 'dependsOn', string[]> = {
    lead: [],
    does: [],
    how: [],
    setsUp: [],
    dependsOn: [],
  };
  const sources: Array<{ file: string; start: number; end: number; part: string }> = [];
  let section = '';
  for (const line of text.split('\n')) {
    const h = /^##\s+(.*)$/.exec(line);
    if (h) {
      section = h[1].toLowerCase();
      continue;
    }
    if (line.trim() === '' || line.startsWith('# ')) continue;
    for (const m of line.matchAll(/\[([^\s[\]]+):(\d+)-(\d+)\]/g))
      sources.push({ file: m[1], start: Number(m[2]), end: Number(m[3]), part: 'how' });
    const c = clean(line.replace(/^Not covered here:\s*/i, ''));
    if (c === '') continue;
    if (/^Not covered here:/i.test(line)) buckets.setsUp.push(c);
    else if (section === 'summary') buckets.lead.push(c);
    else if (section === 'how it works') buckets.how.push(c);
    else if (section === 'configuration and operation') buckets.setsUp.push(c);
    else if (section === 'gaps' || section === 'errors and limits') buckets.setsUp.push(c);
    else buckets.does.push(c);
  }
  const join = (l: string[]): string => l.join('\n');
  return {
    lead: atLeast40(join(buckets.lead) || 'The topic does its job.'),
    does: atLeast40(join(buckets.does) || 'It is started by the people who use it.'),
    how: atLeast40(join(buckets.how) || 'It works in steps.'),
    setsUp: atLeast40(join(buckets.setsUp) || 'Nothing is set up beyond what it does.'),
    dependsOn: atLeast40(join(buckets.dependsOn) || 'It depends on no other part.'),
    sources,
  };
}

/**
 * The hand-in a system page writer makes for a page written as marked-up lines (a heading per section, a [path:start-end] link ending a
 * linked line). The Purpose becomes what it is for; "Main flows" how it flows; the components and technology the parts; "Running and
 * deployment" how it is run; any other section what talks to what. The first Purpose line is also the lead. Every link is a source. A
 * text with no purpose or flow line still hands in the required parts.
 */
export function systemFormOf(text: string): Record<string, unknown> {
  const clean = (line: string): string =>
    line
      .replace(/\[[^\s[\]]*:[0-9][0-9-]*\]/g, '')
      .replace(/^\s*[-*]\s+/, '')
      .trim();
  const buckets: Record<'purpose' | 'flow' | 'parts' | 'boundaries' | 'running', string[]> = {
    purpose: [],
    flow: [],
    parts: [],
    boundaries: [],
    running: [],
  };
  const sources: Array<{ file: string; start: number; end: number; part: string }> = [];
  let section = '';
  for (const line of text.split('\n')) {
    const h = /^##\s+(.*)$/.exec(line);
    if (h) {
      section = h[1].toLowerCase();
      continue;
    }
    if (line.trim() === '' || line.startsWith('# ')) continue;
    for (const m of line.matchAll(/\[([^\s[\]]+):(\d+)-(\d+)\]/g))
      sources.push({ file: m[1], start: Number(m[2]), end: Number(m[3]), part: 'flow' });
    const c = clean(line);
    if (c === '') continue;
    if (section === 'purpose') buckets.purpose.push(c);
    else if (section === 'main flows') buckets.flow.push(c);
    else if (section === 'components and how they connect' || section === 'technology') buckets.parts.push(c);
    else if (section === 'running and deployment') buckets.running.push(c);
    else buckets.boundaries.push(c);
  }
  const join = (l: string[]): string => l.join('\n');
  return {
    lead: atLeast40(buckets.purpose[0] ?? 'A small service.'),
    purpose: atLeast40(join(buckets.purpose) || 'A small service.'),
    flow: atLeast40(join(buckets.flow) || 'It works in steps.'),
    parts: atLeast40(join(buckets.parts) || 'The parts are the files of the project.'),
    boundaries: atLeast40(join(buckets.boundaries) || 'It talks to nothing outside itself.'),
    running: atLeast40(join(buckets.running) || 'It runs when it is started.'),
    sources,
  };
}

export const systemText = (what: string): string =>
  [
    '# Example',
    '## Purpose',
    `A small service (${what}). ${link('src/app.ts', 1, 3)}`,
    '## Components and how they connect',
    `Parts. ${link('src/queue.ts', 1, 9)}`,
  ].join('\n');

/** The hand-in the settings writer makes: its lead and settings, from the one line of text. */
export const settingsForm = (
  text = 'The retry limit is read by the sender and is three by default.',
): Record<string, unknown> => ({
  lead: atLeast40('The settings of the service.'),
  settings: [{ name: 'retry limit', text: atLeast40(text), sources: [{ file: 'src/app.ts', start: 1, end: 3 }] }],
  invariants: atLeast40('Nothing holds everywhere that the code shows.'),
  conventions: atLeast40('No shared ways of working are shown by the code.'),
  sources: [],
});

export interface Topic5 {
  id: string;
  file: string;
  importance: number;
}
/** Five topics, by importance 5, 5, 4, 3, 2 (ties by id). */
export const TOPICS: Topic5[] = [
  { id: 'queue', file: 'src/queue.ts', importance: 5 },
  { id: 'app', file: 'src/app.ts', importance: 5 },
  { id: 'billing', file: 'src/billing.ts', importance: 4 },
  { id: 'deploy', file: 'src/deploy.ts', importance: 3 },
  { id: 'extra', file: 'src/extra.ts', importance: 2 },
];
export const rawMap = (topics: Topic5[] = TOPICS) => ({
  systemPicture: 'The system takes work in, queues it and bills what was done.',
  topics: topics.map((t) => ({
    id: t.id,
    title: `Title ${t.id}`,
    summary: `About ${t.id}.`,
    importance: t.importance,
    files: [{ path: t.file, role: 'entry' }],
  })),
});

export function newStore(path = ':memory:', files: string[] = FILES): Store {
  const store = new Store(path);
  store.meta.set('repo-schema', String(REPO_SCHEMA));
  for (const rel of files) {
    const f: FileIndexInput = {
      path: `/p/${rel}`,
      rel,
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 20,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports: [],
    };
    store.fileTable.replaceFileIndex(f);
  }
  return store;
}

/** Gives the indexed files stored text (twenty numbered lines each), so the code handed to a writer is not empty. */
export function giveText(store: Store, files: string[] = FILES): void {
  for (const rel of files) {
    const text = Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');
    store.docs.replaceSource(`/p/${rel}`, chunkFile(rel, text, `/p/${rel}`, 1));
  }
}

export interface AgentScript {
  /** The map the planner hands in. */
  map?: unknown;
  /** The page of a topic, as marked-up lines (see formOf); null hands in nothing, so the topic fails. */
  page?: (id: string) => string | null;
  /** The topic ids of pages whose titles are not `Title <id>`, by title: no internal id reaches a writer, so a page call is told apart by its title. */
  ids?: Record<string, string>;
  /** The system page, as marked-up lines (see systemFormOf); null hands in nothing. */
  system?: () => { text: string } | null;
  /** The settings page: the text of its settings section; null hands in nothing. */
  settings?: () => string | null;
  /** The notes the settings trace run takes, in order; none (an empty list) ends it with no note. By default it takes one note on src/app.ts. */
  settingsNotes?: Array<{ step: string; note: string; file: string; start: number; end: number }>;
  /** The estimated cost reported for each step; STEP_COST by default. */
  stepCost?: number;
  /** The usage of the steps of one call, instead of the fixed one. `cost: null` reports no price, as a model without one does. */
  usage?: (c: CallInfo) => {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cost?: number | null;
  };
  /** Called before a call runs; awaited, so it may run tools. */
  onCall?: (c: CallInfo) => unknown;
  /** Called after the first step of a call, once its text is stored. */
  afterStep?: (c: CallInfo) => unknown;
}

const abortError = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });

function classify(opts: RunAgentOptions, ids: Record<string, string> = {}): { kind: CallKind; id?: string } {
  const names = Object.keys(opts.tools);
  const msg = String(opts.messages[0].content);
  if (names.length === 0) return { kind: 'mining' };
  if (names.includes('submit_map')) return { kind: 'planner' };
  if (names.includes('submit_system')) return { kind: 'system-final' };
  if (names.includes('submit_settings')) return { kind: 'settings-final' };
  // The entry names a functionality by its title, which the fixtures build as `Title <id>`: no internal id reaches a writer.
  const title = /^Functionality: (.+)$/m.exec(msg)?.[1] ?? '';
  const id = ids[title] ?? /^Title (\S+)$/.exec(title)?.[1];
  return { kind: 'page', id };
}

export const SETTINGS_TRACE_MARK = 'The files that define the settings';
const DEFAULT_SETTINGS_NOTES = [
  {
    step: 'The sender reads the retry limit',
    note: 'The retry limit is read from the environment and is three when it is missing.',
    file: 'src/app.ts',
    start: 1,
    end: 3,
  },
];

export function stagedAgent(script: AgentScript = {}): {
  run: NonNullable<NotesBuildDeps['run']>;
  calls: CallInfo[];
  traces: CallInfo[];
  outputs: unknown[];
  kinds(): string[];
  started(): number;
  completed(): number;
} {
  let started = 0;
  let completed = 0;
  const calls: CallInfo[] = [];
  /** The settings trace runs, kept apart from the calls so a test that counts the writers' calls is not changed by them. */
  const traces: CallInfo[] = [];
  const outputs: unknown[] = [];
  // The topics the planner hands in name their pages by title, so a page call is told apart by it.
  const titleIds: Record<string, string> = {
    ...Object.fromEntries(
      ((script.map as { topics?: Array<{ id: string; title: string }> } | undefined)?.topics ?? []).map((t) => [
        t.title,
        t.id,
      ]),
    ),
    ...script.ids,
  };
  const usage = {
    inputTokens: STEP_IN,
    outputTokens: STEP_OUT,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedCost: script.stepCost ?? STEP_COST,
  };
  const run: NonNullable<NotesBuildDeps['run']> = async (opts) => {
    // A tracing run takes no note here and ends at once, with no step and no cost, so the page is written by the single run that follows it.
    if ('done_tracing' in opts.tools) {
      if (opts.signal?.aborted) throw abortError();
      if (String(opts.messages[0].content).includes(SETTINGS_TRACE_MARK)) {
        traces.push({ kind: 'settings-trace', opts });
        for (const n of script.settingsNotes ?? DEFAULT_SETTINGS_NOTES) {
          const t = opts.tools.note;
          outputs.push(await t.execute(t.inputSchema.parse(n), { signal: opts.signal }));
        }
        await opts.tools.done_tracing.execute({}, { signal: opts.signal });
        // One step that costs nothing, so the run has a step to count and the totals of the other tests stay what they were.
        opts.onStep?.({
          stepNumber: 0,
          text: '',
          toolCalls: [],
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0 },
        });
      }
      return {
        text: '',
        toolCalls: [],
        usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0 },
        stoppedAtStepLimit: false,
      } satisfies RunAgentResult;
    }
    const info: CallInfo = { ...classify(opts, titleIds), opts };
    calls.push(info);
    await script.onCall?.(info);
    const startStep = (): void => {
      started += 1;
    };
    startStep();
    const u = script.usage?.(info) ?? {};
    const stepUsage = {
      inputTokens: u.inputTokens ?? usage.inputTokens,
      outputTokens: u.outputTokens ?? usage.outputTokens,
      cacheReadTokens: u.cacheReadTokens ?? 0,
      cacheWriteTokens: 0,
      estimatedCost: u.cost === undefined ? usage.estimatedCost : u.cost,
    };
    // The mining pass (no tools) reads the history first when the consent names decisions; it finds none.
    if (info.kind === 'mining') {
      completed += 1;
      return { text: '{"decisions": []}', toolCalls: [], usage: stepUsage, stoppedAtStepLimit: false };
    }
    const submissions: Array<[string, unknown]> = [];
    if (info.kind === 'planner') submissions.push(['submit_map', script.map ?? rawMap()]);
    else if (info.kind === 'system-final') {
      const o = script.system?.() ?? (script.system ? null : { text: systemText('final') });
      // A system page that is null ends the run with nothing handed in: no system page is stored.
      if (o !== null) submissions.push(['submit_system', systemFormOf(o.text)]);
    } else if (info.kind === 'settings-final') {
      const o = script.settings ? script.settings() : 'The retry limit is read by the sender and is three by default.';
      if (o !== null) submissions.push(['submit_settings', settingsForm(o)]);
    } else if (info.kind === 'page') {
      const text = script.page ? script.page(info.id ?? '') : pageText(info.id ?? '');
      // A page that is null ends the run with nothing handed in: the topic has no page.
      if (text !== null) submissions.push(['submit_page', formOf(text)]);
    }
    for (const [name, input] of submissions) {
      if (opts.signal?.aborted) throw abortError();
      const t = opts.tools[name];
      outputs.push(await t.execute(t.inputSchema.parse(input), { signal: opts.signal }));
    }
    opts.onStep?.({
      stepNumber: 0,
      text: '',
      toolCalls: submissions.map(([toolName, input]) => ({ toolName, input })),
      usage: stepUsage,
    });
    script.afterStep?.(info);
    if (opts.signal?.aborted) throw abortError();
    startStep();
    opts.onStep?.({ stepNumber: 1, text: '', toolCalls: [], usage: stepUsage });
    completed += 1;
    return {
      text: 'done',
      toolCalls: [],
      usage: { ...stepUsage, inputTokens: 2 * stepUsage.inputTokens, outputTokens: 2 * stepUsage.outputTokens },
      stoppedAtStepLimit: false,
    } satisfies RunAgentResult;
  };
  return {
    run,
    calls,
    traces,
    outputs,
    kinds: () => calls.map((c) => (c.id ? `${c.kind}:${c.id}` : c.kind)),
    started: () => started,
    completed: () => completed,
  };
}

/** A clock whose waits end at once and move the time forward by what was asked, so a provider's temporary trouble costs no real time. */
export function instantClock(): Clock & { t: number; slept: number[] } {
  const c = {
    t: 1_000_000,
    slept: [] as number[],
    now: () => c.t,
    random: () => 1,
    sleep: async (ms: number) => {
      c.slept.push(ms);
      c.t += ms;
    },
  };
  return c;
}

export function buildDeps(store: Store, over: Partial<NotesBuildDeps> = {}): NotesBuildDeps {
  return {
    store,
    projectName: 'example',
    llm: () => ({ provider: 'anthropic', model: MODEL, apiKey: 'test-key-value', pricing: 'known' }),
    currentProvider: () => 'anthropic',
    consent: () => ({ on: true }),
    isIndexing: () => false,
    meetingActive: () => false,
    // One page at a time unless a test says otherwise: most tests assert what happens page by page. The app's default is PAGE_CONCURRENCY.
    pageConcurrency: 1,
    clock: instantClock(),
    ...over,
  };
}

/** A map as a first build leaves it (every topic planned, the planner not needed again), so a test can begin at the pages. */
export function seedMap(store: Store, topics: Topic5[] = TOPICS): void {
  const digest = buildMapDigest(store);
  const now = Date.now();
  store.topics.replaceMap(
    topics.map((t) => ({
      id: t.id,
      kind: 'functionality' as const,
      parent: null,
      title: `Title ${t.id}`,
      summary: `About ${t.id}.`,
      importance: t.importance,
      aliases: [],
      depth: 0,
      status: 'planned' as const,
      updatedAt: now,
    })),
    topics.map((t) => ({ topicId: t.id, rel: t.file, role: 'core' as const })),
    [],
  );
  store.meta.set('map-seen', JSON.stringify(digest.important));
}

import { afterEach, describe, expect, it } from 'vitest';
import { deferred } from '../../../helpers/deferred';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { resolveCalls } from '../../../../src/main/brain/index/calls';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { Store } from '../../../../src/main/brain/index/store';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';
import {
  MAX_NOTES,
  MAX_NOTE_CHARS,
  NoteBook,
  doneTracingInput,
  groupBySize,
  noteInput,
  renderNotes,
} from '../../../../src/main/brain/understand/page-notes';
import { pageRun } from '../../../../src/main/brain/understand/page-run';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { RunAgentOptions, RunAgentResult } from '../../../../src/main/services/llm/ai-sdk';
import { Limiter } from '../../../../src/main/services/limiter';
import { createBuildContext } from '../../../../src/main/services/notes/build/context';
import { writeTopicPage } from '../../../../src/main/services/notes/build/stage-page';
import type { NotesLlm } from '../../../../src/main/services/notes/build/types';
import { formOf, pageText } from '../../../helpers/staged-agent';
import { rawSql } from '../../../helpers/raw-sql';

// A page is written in two phases: a tracing run takes notes, and a fresh writing run is given the notes, not the code, and writes the page.
// A functionality with a lot of code is traced by several runs side by side. Tracing that takes no note leaves the single run of before.

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

const topic = (id: string): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title: `Title of ${id}`,
  summary: 'Planned.',
  importance: 3,
  aliases: [],
  depth: 0,
  status: 'planned',
  updatedAt: 0,
});

async function build(files: Record<string, string>, map: TopicFile[]): Promise<Store> {
  const store = new Store(':memory:');
  stores.push(store);
  for (const [rel, src] of Object.entries(files)) {
    const facts = await extractFacts(rel, src);
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: facts.lang,
      role: facts.role,
      method: facts.method,
      lines: src.split('\n').length,
      pathTokens: rel,
      symbolTokens: '',
      symbols: facts.symbols,
      imports: facts.imports,
      uses: facts.uses,
      fnInfo: facts.fnInfo,
      aliases: facts.aliases,
      comments: facts.comments ?? [],
    });
    store.docs.replaceSource(`/p/${rel}`, chunkFile(rel, src, `/p/${rel}`, 1));
  }
  resolveCalls(store);
  store.topics.replaceMap([topic('t')], map, []);
  return store;
}

const SMALL = {
  'h/start.go': 'package h\n\nfunc Handle() {\n\tparse()\n}\n\nfunc parse() {\n\tx := 1\n\t_ = x\n}\n',
};
const smallMap: TopicFile[] = [{ topicId: 't', rel: 'h/start.go', role: 'entry', starts: ['Handle'] }];

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0.01 };
const llm: NotesLlm = { provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'test-key-value', pricing: 'known' };

type Tools = RunAgentOptions['tools'];
const phase = (tools: Tools): 'trace' | 'write' | 'single' =>
  'done_tracing' in tools ? 'trace' : 'list_tree' in tools ? 'single' : 'write';
const call = async (opts: RunAgentOptions, name: string, input: unknown): Promise<unknown> => {
  const t = opts.tools[name];
  return t.execute(t.inputSchema.parse(input), { signal: opts.signal });
};
const step = (opts: RunAgentOptions, n: number, names: string[]): void =>
  opts.onStep?.({ stepNumber: n, text: '', toolCalls: names.map((toolName) => ({ toolName, input: {} })), usage });
const done: RunAgentResult = { text: 'Done.', toolCalls: [], usage, stoppedAtStepLimit: false };
const note = (text: string, file = 'h/start.go') => ({ step: `Step ${text}`, note: text, file, start: 1, end: 2 });

interface Seen {
  phase: 'trace' | 'write' | 'single';
  names: string[];
  message: string;
  instructions: string;
  maxSteps: number;
}

function contextFor(store: Store, run: (opts: RunAgentOptions) => Promise<RunAgentResult>) {
  const consent = { on: true };
  return createBuildContext(
    {
      llm: () => llm,
      currentProvider: () => 'anthropic',
      consent: () => consent,
      isIndexing: () => false,
      meetingActive: () => false,
      run,
    },
    { store, tree: new NoteTree(store), projectName: 'example', start: { llm, provider: 'anthropic' } },
  );
}

describe('the note tool', () => {
  const lines = (rel: string): number | undefined => (rel === 'src/a.ts' ? 40 : undefined);
  const input = (over: Partial<ReturnType<typeof note>> = {}) => ({
    step: 'Reads the setting',
    note: 'It reads the setting and falls back to three.',
    file: 'src/a.ts',
    start: 3,
    end: 9,
    ...over,
  });

  it('takes a note with its step, text and lines, and counts them', () => {
    const notebook = new NoteBook(MAX_NOTES, lines);
    expect(notebook.add(noteInput.parse(input()))).toBe(`Noted (1 of ${MAX_NOTES}).`);
    expect(notebook.notes).toEqual([
      {
        step: 'Reads the setting',
        text: 'It reads the setting and falls back to three.',
        file: 'src/a.ts',
        start: 3,
        end: 9,
      },
    ]);
  });

  it('limits the size of a note and of its step, and refuses an empty one or a bad line number', () => {
    expect(noteInput.safeParse(input({ note: 'x'.repeat(MAX_NOTE_CHARS) })).success).toBe(true);
    expect(noteInput.safeParse(input({ note: 'x'.repeat(MAX_NOTE_CHARS + 1) })).success).toBe(false);
    expect(noteInput.safeParse(input({ step: 'x'.repeat(201) })).success).toBe(false);
    expect(noteInput.safeParse(input({ note: '' })).success).toBe(false);
    expect(noteInput.safeParse(input({ start: 0 })).success).toBe(false);
    expect(noteInput.safeParse(input({ file: 7 as unknown as string })).success).toBe(false);
    expect(doneTracingInput.safeParse({}).success).toBe(true);
  });

  it('refuses a file the index does not hold, a range that ends before it starts and one past the end of the file', () => {
    const notebook = new NoteBook(MAX_NOTES, lines);
    expect(notebook.add(input({ file: 'src/none.ts' }))).toContain('No indexed file');
    expect(notebook.add(input({ start: 9, end: 3 }))).toContain('before the start');
    expect(notebook.add(input({ start: 41, end: 50 }))).toContain('has 40 lines');
    expect(notebook.notes).toHaveLength(0);
  });

  it('reads a path as the index writes it, cuts the end to the file, and strips control characters', () => {
    const notebook = new NoteBook(MAX_NOTES, lines);
    notebook.add(input({ file: '.\\src\\a.ts', end: 400, note: 'Line one\u0007 and\u0000 two' }));
    expect(notebook.notes[0]).toMatchObject({ file: 'src/a.ts', end: 40, text: 'Line one and two' });
  });

  it('takes at most the number of notes a page may have, and says so', () => {
    const notebook = new NoteBook(MAX_NOTES, lines);
    for (let i = 0; i < MAX_NOTES; i++) notebook.add(input({ note: `note ${i}` }));
    expect(notebook.add(input())).toContain(`at most ${MAX_NOTES} notes`);
    expect(notebook.notes).toHaveLength(MAX_NOTES);
  });

  it('hands the notes back numbered and in order', () => {
    const notebook = new NoteBook(MAX_NOTES, lines);
    notebook.add(input({ step: 'First', note: 'one' }));
    notebook.add(input({ step: 'Second', note: 'two' }));
    expect(renderNotes(notebook.notes)).toBe('1. First (src/a.ts:3-9)\none\n\n2. Second (src/a.ts:3-9)\ntwo');
  });
});

describe('a page is traced, then written from the notes', () => {
  it('traces with the code and the call tools, then writes in a new conversation from the notes and not the code', async () => {
    const store = await build(SMALL, smallMap);
    const seen: Seen[] = [];
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      const p = phase(opts.tools);
      seen.push({
        phase: p,
        names: Object.keys(opts.tools).sort(),
        message: String(opts.messages[0].content),
        instructions: opts.instructions,
        maxSteps: opts.maxSteps,
      });
      if (p === 'trace') {
        await call(opts, 'note', note('Handle hands the request to parse and falls back to one.'));
        step(opts, 1, ['note']);
        await call(opts, 'note', note('parse stores a value and passes it on.'));
        step(opts, 2, ['note']);
        expect(await call(opts, 'done_tracing', {})).toContain('recorded');
        step(opts, 3, ['done_tracing']);
      } else {
        expect(p).toBe('write');
        expect(await call(opts, 'submit_page', formOf(pageText('t')))).toMatchObject({ stored: true });
        step(opts, 1, ['submit_page']);
      }
      return done;
    };
    const ctx = contextFor(store, run);
    expect(await writeTopicPage(ctx, 't')).toBe('written');

    expect(seen.map((s) => s.phase)).toEqual(['trace', 'write']);
    const [trace, write] = seen;
    expect(trace.names).toEqual([
      'callees',
      'callers',
      'done_tracing',
      'find_symbol',
      'list_tree',
      'note',
      'read_range',
      'search',
    ]);
    expect(trace.message).toContain('<code>');
    expect(trace.message).toContain('File: h/start.go');
    expect(trace.message).toContain('<flow>');
    expect(trace.maxSteps).toBe(60);

    expect(write.names).toEqual(['read_range', 'submit_page']);
    expect(write.maxSteps).toBe(8);
    expect(write.message).toContain('<notes>');
    expect(write.message).toContain(
      '1. Step Handle hands the request to parse and falls back to one. (h/start.go:1-2)',
    );
    expect(write.message.indexOf('Handle hands')).toBeLessThan(write.message.indexOf('parse stores'));
    expect(write.message).toContain('<flow>');
    expect(write.message).toContain('<functionality>');
    expect(write.message).not.toContain('<code>');
    expect(write.message).not.toContain('File: h/start.go');
    expect(write.instructions).not.toBe(trace.instructions);

    // The record keeps the count, never the text of a note.
    const rec = pageRun(store, 't')!;
    expect(rec).toMatchObject({ notes: 2, traceRuns: 1, traceSteps: 3, steps: 4, singleRun: false });
    expect(JSON.stringify(store.meta.get('page-run:t'))).not.toContain('falls back to one');
    expect(new NoteTree(store).node('t')?.status).toBe('ok');
    // The stage records are named after the page, so the build folds them into the pages stage.
    expect(ctx.stages.map((s) => s.name)).toEqual(['page:t:trace', 'page:t:write']);
  });

  it('rewrites a stale page by tracing, then writing: changed files go to both runs, the old page to the writer', async () => {
    const store = await build(SMALL, smallMap);
    const setHash = (hash: string): void => {
      rawSql(
        store,
        "INSERT OR REPLACE INTO files (path, kind, size, mtime_ms, content_hash) VALUES (?, 'repo', 1, 1, ?)",
      ).run('/p/h/start.go', hash);
    };
    const ownText = [
      '# t',
      '## Summary',
      'It handles requests. [h/start.go:1-5]',
      '## How it works',
      'It hands them on. [h/start.go:3-9]',
    ].join(String.fromCharCode(10));
    const seen: Seen[] = [];
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      const p = phase(opts.tools);
      seen.push({
        phase: p,
        names: [],
        message: String(opts.messages[0].content),
        instructions: opts.instructions,
        maxSteps: opts.maxSteps,
      });
      if (p === 'trace') {
        await call(opts, 'note', note('Handle hands the request to parse.'));
        await call(opts, 'done_tracing', {});
      } else {
        await call(opts, 'submit_page', formOf(ownText));
      }
      return done;
    };
    setHash('hash-when-written');
    expect(await writeTopicPage(contextFor(store, run), 't')).toBe('written');
    const first = new NoteTree(store).node('t')!.text;
    expect(first.length).toBeGreaterThan(0);
    seen.length = 0;

    setHash('hash-now');
    store.topics.setTopicState('t', { status: 'stale' });
    new NoteTree(store).setStatus('t', 'stale');
    expect(await writeTopicPage(contextFor(store, run), 't')).toBe('written');
    expect(seen.map((x) => x.phase)).toEqual(['trace', 'write']);
    const [trace, write] = seen;
    expect(trace.message).toMatch(/<changed-files>[^]*- h\/start\.go[^]*<\/changed-files>/);
    expect(trace.message).not.toContain('<old-page>');
    expect(write.message).toMatch(/<changed-files>[^]*- h\/start\.go[^]*<\/changed-files>/);
    expect(write.message).toContain('<old-page>');
    expect(write.message).toContain('<notes>');
    expect(store.topics.get('t')!.status).toBe('written');
  });

  it('writes from the notes taken when tracing ends at its step limit without done_tracing', async () => {
    const store = await build(SMALL, smallMap);
    const seen: string[] = [];
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      const p = phase(opts.tools);
      seen.push(p);
      if (p === 'trace') {
        await call(opts, 'note', note('The only note taken before the budget ran out.'));
        step(opts, 1, ['note']);
        return { ...done, stoppedAtStepLimit: true };
      }
      expect(String(opts.messages[0].content)).toContain('The only note taken before the budget ran out.');
      await call(opts, 'submit_page', formOf(pageText('t')));
      return done;
    };
    expect(await writeTopicPage(contextFor(store, run), 't')).toBe('written');
    expect(seen).toEqual(['trace', 'write']);
  });

  it('falls back to the single run that reads the material when tracing took no note, and records that', async () => {
    const store = await build(SMALL, smallMap);
    const seen: Seen[] = [];
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      const p = phase(opts.tools);
      seen.push({
        phase: p,
        names: Object.keys(opts.tools).sort(),
        message: String(opts.messages[0].content),
        instructions: opts.instructions,
        maxSteps: opts.maxSteps,
      });
      if (p === 'trace') await call(opts, 'done_tracing', {});
      else await call(opts, 'submit_page', formOf(pageText('t')));
      step(opts, 1, []);
      return done;
    };
    const ctx = contextFor(store, run);
    expect(await writeTopicPage(ctx, 't')).toBe('written');
    expect(seen.map((s) => s.phase)).toEqual(['trace', 'single']);
    expect(seen[1].names).toEqual([
      'callees',
      'callers',
      'find_symbol',
      'list_tree',
      'read_range',
      'search',
      'submit_page',
    ]);
    expect(seen[1].message).toContain('<code>');
    expect(seen[1].maxSteps).toBe(30);
    expect(pageRun(store, 't')).toMatchObject({ notes: 0, singleRun: true, traceRuns: 1 });
    expect(ctx.stages.map((s) => s.name)).toEqual(['page:t:trace', 'page:t']);
  });

  it('stores nothing and returns the stop when the build is stopped during tracing', async () => {
    const store = await build(SMALL, smallMap);
    const seen: string[] = [];
    const holder: { ctx?: ReturnType<typeof contextFor> } = {};
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      seen.push(phase(opts.tools));
      holder.ctx!.stopWith('cancelled');
      return done;
    };
    const ctx = (holder.ctx = contextFor(store, run));
    expect(await writeTopicPage(ctx, 't')).toBe('cancelled');
    expect(seen).toEqual(['trace']);
    expect(new NoteTree(store).node('t')).toBeUndefined();
  });
});

describe('a build stopped after the page was stored', () => {
  it('keeps the whole count of steps of the writing run in the page record', async () => {
    const store = await build(SMALL, smallMap);
    const holder: { ctx?: ReturnType<typeof contextFor> } = {};
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      if (phase(opts.tools) === 'trace') {
        await call(opts, 'note', note('Handle hands the request to parse.'));
        step(opts, 1, ['note']);
        await call(opts, 'done_tracing', {});
        step(opts, 2, ['done_tracing']);
        return done;
      }
      await call(opts, 'submit_page', formOf(pageText('t')));
      step(opts, 1, ['submit_page']);
      step(opts, 2, ['read_range']);
      holder.ctx!.stopWith('cancelled');
      return done;
    };
    const ctx = (holder.ctx = contextFor(store, run));
    expect(await writeTopicPage(ctx, 't')).toBe('cancelled');
    expect(pageRun(store, 't')).toMatchObject({ traceSteps: 2, steps: 4 });
  });
});

describe('a large functionality is traced by several runs', () => {
  const pad = (n: number): string => '\t_ = 1\n'.repeat(n);
  const ROOTS = 8;
  const files: Record<string, string> = {};
  const map: TopicFile[] = [];
  for (let i = 1; i <= ROOTS; i++) {
    files[`h/f${i}.go`] = `package h\n\nfunc Entry${i}() {\n\thelper${i}()\n}\n\nfunc helper${i}() {\n${pad(1500)}}\n`;
    map.push({ topicId: 't', rel: `h/f${i}.go`, role: 'entry', starts: [`Entry${i}`] });
  }

  it('splits the starting points into runs, each with the code reached from its own, notes joined in root order', async () => {
    const store = await build(files, map);
    const traces: Seen[] = [];
    const writes: string[] = [];
    let live = 0;
    let peak = 0;
    // The runs end in the reverse order of their roots: each waits for the one after it to end.
    const ended = [deferred(), deferred(), deferred(), deferred()];
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      const p = phase(opts.tools);
      const message = String(opts.messages[0].content);
      if (p === 'trace') {
        traces.push({ phase: p, names: [], message, instructions: opts.instructions, maxSteps: opts.maxSteps });
        const first = /<your-starting-points>\n- (\w+)/.exec(message)![1];
        live += 1;
        peak = Math.max(peak, live);
        // The later groups finish first, so the order of the notes is the order of the roots and not the order of finishing.
        const rank = first === 'Entry1' ? 3 : first === 'Entry3' ? 2 : first === 'Entry5' ? 1 : 0;
        if (rank > 0) await ended[rank - 1].promise;
        const file = /File: (h\/f\d\.go)/.exec(message)![1];
        await call(opts, 'note', note(`note-from-${first}`, file));
        await call(opts, 'done_tracing', {});
        live -= 1;
        ended[rank].resolve();
        return done;
      }
      writes.push(message);
      await call(opts, 'submit_page', formOf(pageText('t')));
      return done;
    };
    const ctx = contextFor(store, run);
    expect(await writeTopicPage(ctx, 't')).toBe('written');

    expect(traces).toHaveLength(4);
    expect(peak).toBeLessThanOrEqual(4);
    // Each run is told its own starting points and is handed the code reached from them, not the whole functionality.
    const focus = traces.map((t) =>
      [...t.message.matchAll(/^- (Entry\d)/gm)].map((m) => m[1]).filter((n, i, a) => a.indexOf(n) === i),
    );
    expect(focus.flat().sort()).toEqual(Array.from({ length: ROOTS }, (_, i) => `Entry${i + 1}`));
    for (const t of traces) {
      expect(t.message.length).toBeLessThan(80_000 + 20_000);
    }
    expect(traces.every((t) => t.message.includes('<flow>'))).toBe(true);
    // One writing run, with every note, in the order of the roots.
    expect(writes).toHaveLength(1);
    const at = [1, 3, 5, 7].map((n) => writes[0].indexOf(`note-from-Entry${n}`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(writes[0]).not.toContain('<code>');
    expect(pageRun(store, 't')).toMatchObject({ notes: 4, traceRuns: 4, singleRun: false });
  });

  it('is split by files, in the order they are handed and about equal in code, when the language has no outline', async () => {
    const swift: Record<string, string> = {};
    const swiftMap: TopicFile[] = [];
    for (let i = 1; i <= 6; i++) {
      swift[`S/f${i}.swift`] = `func run${i}() {\n${'  let v = 1\n'.repeat(1250)}}\n`;
      swiftMap.push({ topicId: 't', rel: `S/f${i}.swift`, role: i === 1 ? 'entry' : 'core' });
    }
    const store = await build(swift, swiftMap);
    const traces: string[] = [];
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      if (phase(opts.tools) === 'trace') {
        const message = String(opts.messages[0].content);
        traces.push(message);
        await call(opts, 'note', note('n', /File: (S\/f\d\.swift)/.exec(message)![1]));
      } else await call(opts, 'submit_page', formOf(pageText('t')));
      return done;
    };
    expect(await writeTopicPage(contextFor(store, run), 't')).toBe('written');
    expect(traces.length).toBeGreaterThan(1);
    expect(traces.length).toBeLessThanOrEqual(4);
    const mine = traces.map((m) =>
      [...(/<your-files>([\s\S]*?)<\/your-files>/.exec(m)?.[1] ?? '').matchAll(/^- (S\/f\d\.swift)/gm)].map(
        (x) => x[1],
      ),
    );
    expect(mine.flat().sort()).toEqual(Array.from({ length: 6 }, (_, i) => `S/f${i + 1}.swift`));
    // Each run is handed the code of the files it is responsible for, and no run is handed all of it.
    for (const [i, m] of traces.entries()) {
      expect(m).not.toContain('<your-starting-points>');
      for (const f of mine[i]) expect(m).toContain(`File: ${f}`);
      expect(m.match(/^File: /gm)!.length).toBeLessThan(6);
    }
    expect(mine.map((g) => g.length).sort()).toEqual(mine.map((g) => g.length).sort());
  });

  it('is traced by one run when the code is small', async () => {
    const store = await build(SMALL, smallMap);
    let traces = 0;
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      if (phase(opts.tools) === 'trace') {
        traces += 1;
        await call(opts, 'note', note('one'));
      } else await call(opts, 'submit_page', formOf(pageText('t')));
      return done;
    };
    await writeTopicPage(contextFor(store, run), 't');
    expect(traces).toBe(1);
  });
});

describe('the model runs of the page stage share one limit', () => {
  const pad = (n: number): string => '\t_ = 1\n'.repeat(n);
  const files: Record<string, string> = {
    'u/start.go': 'package u\n\nfunc Other() {\n\tstep()\n}\n\nfunc step() {\n\t_ = 1\n}\n',
  };
  const map: TopicFile[] = [{ topicId: 'u', rel: 'u/start.go', role: 'entry', starts: ['Other'] }];
  for (let i = 1; i <= 8; i++) {
    files[`h/f${i}.go`] = `package h\n\nfunc Entry${i}() {\n\thelper${i}()\n}\n\nfunc helper${i}() {\n${pad(1500)}}\n`;
    map.push({ topicId: 't', rel: `h/f${i}.go`, role: 'entry', starts: [`Entry${i}`] });
  }

  async function twoPages(): Promise<Store> {
    const store = await build(files, map);
    store.topics.replaceMap([topic('t'), topic('u')], map, []);
    return store;
  }

  function contextWith(store: Store, run: (opts: RunAgentOptions) => Promise<RunAgentResult>, pageConcurrency: number) {
    const consent = { on: true };
    return createBuildContext(
      {
        llm: () => llm,
        currentProvider: () => 'anthropic',
        consent: () => consent,
        isIndexing: () => false,
        meetingActive: () => false,
        run,
      },
      {
        store,
        tree: new NoteTree(store),
        projectName: 'example',
        start: { llm, provider: 'anthropic' },
        pageConcurrency,
      },
    );
  }

  it('starts at the pool size of the build and counts the runs of two pages together, split or not, tracing or writing', async () => {
    const store = await twoPages();
    let live = 0;
    let peak = 0;
    const twoIn = deferred(); // every run waits for a second one to be running, so two overlap if the pool lets them
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      live += 1;
      peak = Math.max(peak, live);
      if (live >= 2) twoIn.resolve();
      await twoIn.promise;
      const message = String(opts.messages[0].content);
      if (phase(opts.tools) === 'trace') {
        const file = /File: ([\w/]+\.go)/.exec(message)![1];
        await call(opts, 'note', note('n', file));
        await call(opts, 'done_tracing', {});
      } else await call(opts, 'submit_page', formOf(pageText(/Functionality: Title of (\w+)/.exec(message)![1])));
      live -= 1;
      return done;
    };
    const ctx = contextWith(store, run, 2);
    const results = await Promise.all([writeTopicPage(ctx, 't'), writeTopicPage(ctx, 'u')]);
    expect(results).toEqual(['written', 'written']);
    // The split page has four trace runs and the other page one trace run and one write run: never more than two at once, and two do go.
    expect(peak).toBe(2);
  });

  it('is lowered by setMax while runs wait, as the pool is when a rate limit halves it', async () => {
    const limiter = new Limiter(4);
    let live = 0;
    let peak = 0;
    const release = deferred(); // the first three are running when the limit is lowered
    const job = () =>
      limiter.run(async () => {
        live += 1;
        peak = Math.max(peak, live);
        await release.promise;
        live -= 1;
      });
    const first = Promise.all([job(), job(), job()]);
    limiter.setMax(1);
    release.resolve();
    await first;
    peak = 0;
    await Promise.all([job(), job(), job(), job()]);
    expect(peak).toBe(1);
  });
});

describe('a run of a split page that fails', () => {
  const pad = (n: number): string => '\t_ = 1\n'.repeat(n);
  const files: Record<string, string> = {};
  const map: TopicFile[] = [];
  for (let i = 1; i <= 8; i++) {
    files[`h/f${i}.go`] = `package h\n\nfunc Entry${i}() {\n\thelper${i}()\n}\n\nfunc helper${i}() {\n${pad(1500)}}\n`;
    map.push({ topicId: 't', rel: `h/f${i}.go`, role: 'entry', starts: [`Entry${i}`] });
  }
  const firstRoot = (message: string): string => /<your-starting-points>\n- (\w+)/.exec(message)![1];

  /** A run that plays the trace of every group, and fails the group whose first starting point is Entry3 `failures` times. */
  function script(failures: number, extra?: (opts: RunAgentOptions, root: string) => void) {
    const attempts: string[] = [];
    const writes: string[] = [];
    let left = failures;
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      const message = String(opts.messages[0].content);
      if (phase(opts.tools) === 'trace') {
        const root = firstRoot(message);
        attempts.push(root);
        extra?.(opts, root);
        await call(opts, 'note', note(`note-from-${root}`, /File: (h\/f\d\.go)/.exec(message)![1]));
        if (root === 'Entry3' && left > 0) {
          left -= 1;
          throw Object.assign(new Error('provider trouble'), { status: 400 });
        }
        await call(opts, 'done_tracing', {});
        return done;
      }
      writes.push(message);
      await call(opts, 'submit_page', formOf(pageText('t')));
      return done;
    };
    return { run, attempts, writes };
  }

  it('retraces only the failed group, once, and writes the page from all the notes', async () => {
    const store = await build(files, map);
    const s = script(1);
    expect(await writeTopicPage(contextFor(store, s.run), 't')).toBe('written');
    expect(s.attempts.filter((r) => r === 'Entry3')).toHaveLength(2);
    expect(s.attempts.filter((r) => r !== 'Entry3').sort()).toEqual(['Entry1', 'Entry5', 'Entry7']);
    expect(s.writes).toHaveLength(1);
    for (const n of [1, 3, 5, 7]) expect(s.writes[0]).toContain(`note-from-Entry${n}`);
    // The failed attempt's trace notes were dropped with its notebook: the second attempt's trace note is the only one from that group.
    expect(s.writes[0].match(/^\d+\. Step note-from-Entry3 /gm)).toHaveLength(1);
    expect(pageRun(store, 't')).toMatchObject({ notes: 4, traceRuns: 4, traceFailedRuns: 0 });
  });

  it('is written from the notes the other runs took when it fails a second time, and the failure is recorded', async () => {
    const store = await build(files, map);
    const s = script(2);
    expect(await writeTopicPage(contextFor(store, s.run), 't')).toBe('written');
    expect(s.attempts.filter((r) => r === 'Entry3')).toHaveLength(2);
    expect(s.writes).toHaveLength(1);
    expect(s.writes[0]).toContain('note-from-Entry1');
    expect(pageRun(store, 't')).toMatchObject({ traceRuns: 4, traceFailedRuns: 1, notes: 4 });
  });

  it('tells the writer which part was not traced, so the page does not read as complete', async () => {
    const store = await build(files, map);
    const s = script(2);
    expect(await writeTopicPage(contextFor(store, s.run), 't')).toBe('written');
    const m = s.writes[0];
    expect(m).toContain('<not-traced>');
    expect(m).toMatch(/<not-traced>[\s\S]*Entry3[\s\S]*<\/not-traced>/);
    expect(m).not.toMatch(/<not-traced>[\s\S]*Entry1[\s\S]*<\/not-traced>/);
  });

  it('says nothing about untraced parts when every group was traced', async () => {
    const ok = await build(files, map);
    const s2 = script(1);
    await writeTopicPage(contextFor(ok, s2.run), 't');
    expect(s2.writes[0]).not.toContain('<not-traced>');
  });

  it('fails the page when every run fails twice and no note was taken', async () => {
    const store = await build(files, map);
    const writes: string[] = [];
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      if (phase(opts.tools) === 'trace') throw Object.assign(new Error('provider trouble'), { status: 400 });
      writes.push('write');
      return done;
    };
    expect(await writeTopicPage(contextFor(store, run), 't')).toBe('error');
    expect(writes).toEqual([]);
  });

  it('goes up to the pool as a rate limit when it fails twice with one, so the pool can halve', async () => {
    const store = await build(files, map);
    const run = async (opts: RunAgentOptions): Promise<RunAgentResult> => {
      const message = String(opts.messages[0].content);
      if (phase(opts.tools) === 'trace') {
        if (firstRoot(message) === 'Entry3') throw Object.assign(new Error('too many requests'), { status: 429 });
        await call(opts, 'note', note('n', /File: (h\/f\d\.go)/.exec(message)![1]));
        return done;
      }
      return done;
    };
    const ctx = contextFor(store, run);
    expect(await writeTopicPage(ctx, 't')).toBe('error');
    expect(ctx.errorCategory).toBe('rate limit');
  });

  it('stops without a retry and without a write run when the build is stopped while the runs are going', async () => {
    const store = await build(files, map);
    const holder: { ctx?: ReturnType<typeof contextFor> } = {};
    const s = script(1, (_opts, root) => {
      if (root === 'Entry5') holder.ctx!.stopWith('cancelled');
    });
    const ctx = (holder.ctx = contextFor(store, s.run));
    expect(await writeTopicPage(ctx, 't')).toBe('cancelled');
    expect(s.attempts.filter((r) => r === 'Entry3')).toHaveLength(1);
    expect(s.writes).toEqual([]);
    expect(new NoteTree(store).node('t')).toBeUndefined();
  });
});

describe('the groups of starting points', () => {
  const size: Record<string, number> = { 'a.go': 10, 'b.go': 10, 'c.go': 10, 'd.go': 10, 'big.go': 60 };
  const sizeOf = (rel: string): number => size[rel] ?? 0;

  it('groups consecutive starting points so that each group holds about the same amount of code, and names the files of each', () => {
    const parts = [
      { head: 'One (a.go:3)', files: ['a.go'] },
      { head: 'Two (b.go:3)', files: ['b.go', 'c.go'] },
      { head: 'Three (d.go:20)', files: ['d.go'] },
    ];
    expect(groupBySize(parts, sizeOf, 4)).toEqual([
      { roots: ['One (a.go:3)'], files: ['a.go'] },
      { roots: ['Two (b.go:3)'], files: ['b.go', 'c.go'] },
      { roots: ['Three (d.go:20)'], files: ['d.go'] },
    ]);
    expect(groupBySize(parts, sizeOf, 2).map((g) => g.files)).toEqual([['a.go', 'b.go', 'c.go'], ['d.go']]);
    expect(groupBySize(parts, sizeOf, 1)).toHaveLength(1);
    expect(groupBySize([], sizeOf, 4)).toEqual([]);
  });

  it('weighs a group by its code and not by its number of starting points', () => {
    const parts = [
      { head: 'Small (a.go:1)', files: ['a.go'] },
      { head: 'Small too (b.go:1)', files: ['b.go'] },
      { head: 'Small three (c.go:1)', files: ['c.go'] },
      { head: 'Huge (big.go:1)', files: ['big.go'] },
    ];
    const groups = groupBySize(parts, sizeOf, 2);
    expect(groups.map((g) => g.roots.length)).toEqual([3, 1]);
    expect(groups[1].files).toEqual(['big.go']);
  });

  it('counts a file shared by two starting points once, in the first, and keeps it in both lists of files', () => {
    const parts = [
      { head: 'One (a.go:1)', files: ['a.go', 'big.go'] },
      { head: 'Two (b.go:1)', files: ['b.go', 'big.go'] },
      { head: 'Three (c.go:1)', files: ['c.go'] },
    ];
    const groups = groupBySize(parts, sizeOf, 3);
    expect(groups.map((g) => g.roots.length)).toEqual([1, 2]);
    expect(groups[1].files).toEqual(['b.go', 'big.go', 'c.go']);
  });

  it('puts files no starting point reaches into the last group, and splits files with none one by one', () => {
    const groups = groupBySize(
      [
        { head: 'One (a.go:1)', files: ['a.go'] },
        { head: null, files: ['d.go'] },
      ],
      sizeOf,
      2,
    );
    expect(groups).toEqual([
      { roots: ['One (a.go:1)'], files: ['a.go'] },
      { roots: [], files: ['d.go'] },
    ]);
    const byFile = groupBySize(
      ['a.go', 'b.go', 'c.go', 'd.go'].map((f) => ({ head: null, files: [f] })),
      sizeOf,
      2,
    );
    expect(byFile.map((g) => g.files)).toEqual([
      ['a.go', 'b.go'],
      ['c.go', 'd.go'],
    ]);
  });

  it('falls back to counting when nothing has a size', () => {
    expect(
      groupBySize(
        ['x', 'y', 'z', 'w'].map((f) => ({ head: null, files: [f] })),
        () => 0,
        2,
      ).map((g) => g.files),
    ).toEqual([
      ['x', 'y'],
      ['z', 'w'],
    ]);
  });
});

describe('the limit on runs side by side', () => {
  it('lets at most the set number run and lets a waiting run start when one ends or the limit rises', async () => {
    const limiter = new Limiter(2);
    let live = 0;
    let peak = 0;
    const twoIn = deferred(); // every job waits for a second one to be running, so two overlap if the limit lets them
    const job = async (): Promise<void> => {
      live += 1;
      peak = Math.max(peak, live);
      if (live >= 2) twoIn.resolve();
      await twoIn.promise;
      live -= 1;
    };
    await Promise.all(Array.from({ length: 6 }, () => limiter.run(job)));
    expect(peak).toBe(2);
    const gate = deferred();
    const order: number[] = [];
    const one = new Limiter(1);
    const a = one.run(async () => (await gate.promise, order.push(1)));
    const b = one.run(async () => order.push(2));
    one.setMax(2);
    await b; // the waiting run starts when the limit rises, while the first still holds its place
    gate.resolve();
    await a;
    expect(order).toEqual([2, 1]);
  });
});

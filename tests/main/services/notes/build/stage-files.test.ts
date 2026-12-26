import { EMBED_MODEL } from '../../../../../src/main/brain/embed/embedder';
import { textHash } from '../../../../../src/main/brain/index/store';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../../src/main/brain/index/store';
import { FactRepo } from '../../../../../src/main/brain/index/store/facts';
import { PieceRepo } from '../../../../../src/main/brain/index/store/pieces';
import { EntryRepo } from '../../../../../src/main/brain/index/store/entries';
import { FileTableRepo } from '../../../../../src/main/brain/index/store/file-table';
import { TextVectorRepo } from '../../../../../src/main/brain/index/store/text-vectors';
import { syncProject } from '../../../../../src/main/brain/sync-project';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import type { RunAgentOptions, RunAgentResult } from '../../../../../src/main/services/llm/ai-sdk';
import { AnswerRefusedError } from '../../../../../src/main/services/llm/provider';
import { createBuildContext, runStage } from '../../../../../src/main/services/notes/build/context';
import { readFiles, type FileVectors } from '../../../../../src/main/services/notes/build/stage-files';
import type { NotesLlm, RunDeps } from '../../../../../src/main/services/notes/build/types';
import { LookupRepo } from '../../../../../src/main/brain/index/store/lookup-rows';
import { FileRepo } from '../../../../../src/main/brain/index/store/files';
import { rawSql } from '../../../../helpers/raw-sql';
import { tempDir } from '../../../../helpers/temp';

const llm: NotesLlm = { provider: 'anthropic', model: 'claude-sonnet-5-5', apiKey: 'k', pricing: 'known' };
const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCost: 0.01 };
const reply = (text: string, more: Partial<RunAgentResult> = {}): RunAgentResult => ({
  text,
  toolCalls: [],
  usage,
  stoppedAtStepLimit: false,
  ...more,
});

/** The files a batch's message holds, in the order of their numbers. */
const filesIn = (o: RunAgentOptions): string[] =>
  [...o.messages[0].content.matchAll(/^=== file \d+: (.+)$/gm)].map((m) => m[1]);
/** A readable reply: one place for each file of the batch, on the first line of it that the batch shows. */
const answer = (o: RunAgentOptions): RunAgentResult => {
  const shown = [...o.messages[0].content.matchAll(/^=== file \d+: .+\n(\d+) /gm)].map((m) => m[1]);
  return reply(
    filesIn(o)
      .map((rel, i) => `${i + 1} ${shown[i]}-${shown[i]} | ${rel} holds one value | what is in ${rel} | where is it`)
      .join('\n'),
  );
};

/** A file large enough to fill a batch of its own. */
const big = (name: string): string =>
  Array.from({ length: 1400 }, (_, i) => `${name}_${i} = "the value number ${i} of ${name}"`).join('\n') + '\n';

async function project(files: Record<string, string>) {
  const dir = tempDir('stage-files-');
  mkdirSync(join(dir, 'p'));
  const write = (rel: string, text: string) => {
    mkdirSync(join(dir, 'p', rel, '..'), { recursive: true });
    writeFileSync(join(dir, 'p', rel), text);
  };
  for (const [rel, text] of Object.entries(files)) write(rel, text);
  const dbPath = join(dir, 'index.db');
  const sync = () =>
    syncProject({ projectDir: join(dir, 'p'), dbPath, claudeDir: join(dir, 'c'), cursorDir: join(dir, 'u') });
  await sync();
  return { write, sync, dbPath, remove: (rel: string) => rmSync(join(dir, 'p', rel)) };
}

interface Run {
  run: (o: RunAgentOptions) => Promise<RunAgentResult>;
  llm?: NotesLlm;
  signal?: AbortSignal;
  vectors?: FileVectors;
  progress?: Array<[number, number]>;
  consent?: RunDeps['consent'];
  redact?: (texts: string[]) => Promise<string[]>;
}

async function read(
  dbPath: string,
  { run, llm: used = llm, signal, vectors, progress = [], consent = () => ({ on: true }), redact }: Run,
) {
  const store = new Store(dbPath);
  let now = 0;
  const waits: number[] = [];
  const deps: RunDeps = {
    llm: () => used,
    currentProvider: () => used.provider,
    consent,
    isIndexing: () => false,
    meetingActive: () => false,
    run,
    signal,
    redact: redact ?? (async (texts) => texts.map((t) => t.replaceAll('hunter2', '[redacted]'))),
    clock: {
      now: () => now,
      sleep: async (ms) => {
        waits.push(ms);
        now += ms;
      },
      random: () => 0,
    },
  };
  const ctx = createBuildContext(deps, {
    store,
    tree: new NoteTree(store),
    projectName: 'p',
    start: { llm: used, provider: used.provider },
  });
  try {
    const out = await readFiles(ctx, (done, total) => progress.push([done, total]), vectors);
    return {
      ...out,
      waits,
      progress,
      entries: store.entries.all(),
      hashes: [...store.entries.fileHashes().keys()].sort(),
      stages: ctx.stages,
      category: ctx.errorCategory,
      leftOut: store.entries.leftOutCount(),
    };
  } finally {
    ctx.dispose();
    store.close();
  }
}

const trouble = (status: number) => Object.assign(new Error('busy'), { statusCode: status });

describe('going through the files', () => {
  it('asks the small model for every file and keeps a sentence with its questions', async () => {
    const p = await project({ 'a.py': 'x = 1\n', 'b.py': 'y = 2\n', 'tests/test_a.py': 'z = 3\n' });
    const run = vi.fn(async (o: RunAgentOptions) => answer(o));
    const out = await read(p.dbPath, { run });
    expect(run).toHaveBeenCalledOnce();
    const sent = run.mock.calls[0][0];
    expect(filesIn(sent)).toEqual(['a.py', 'b.py']);
    expect(sent).toMatchObject({ stream: true, cache: false, maxSteps: 1, tools: {} });
    // A batch may write more than a page writer's step.
    expect(sent.maxOutputTokens).toBeGreaterThan(8000);
    expect(sent.model).not.toBe(llm.model);
    expect(out.stop).toBeNull();
    expect(out.hashes).toEqual(['a.py', 'b.py']);
    expect(out.entries.filter((e) => e.how === 'model')).toEqual([
      {
        rel: 'a.py',
        l0: 1,
        l1: 1,
        says: 'a.py holds one value',
        asks: ['what is in a.py', 'where is it'],
        how: 'model',
      },
      {
        rel: 'b.py',
        l0: 1,
        l1: 1,
        says: 'b.py holds one value',
        asks: ['what is in b.py', 'where is it'],
        how: 'model',
      },
    ]);
    expect(out.progress.at(-1)).toEqual([2, 2]);
  });

  it('uses the notes model where a provider has no small one', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const run = vi.fn(async (o: RunAgentOptions) => answer(o));
    await read(p.dbPath, {
      run,
      llm: { ...llm, provider: 'ollama', model: 'local', baseURL: 'http://127.0.0.1:1', pricing: 'known' },
    });
    expect(run.mock.calls[0][0].model).toBe('local');
  });

  it('asks only for the files whose content changed', async () => {
    const p = await project({ 'a.py': big('a'), 'b.py': big('b') });
    await read(p.dbPath, { run: async (o) => answer(o) });
    p.write('b.py', big('c') + big('d'));
    await p.sync();
    const run = vi.fn(async (o: RunAgentOptions) => answer(o));
    const out = await read(p.dbPath, { run });
    expect(run.mock.calls.flatMap(([o]) => filesIn(o))).toEqual(['b.py', 'b.py']);
    expect(out.entries.filter((e) => e.rel === 'a.py')).toHaveLength(1);
    const starts = out.entries.filter((e) => e.rel === 'b.py').map((e) => e.l0);
    expect(starts).toHaveLength(2);
    expect(new Set(starts).size).toBe(2);
  });

  it('marks a file that is split once every part of it was read or left out', async () => {
    const p = await project({ 'a.py': big('a') + big('b') });
    let calls = 0;
    const out = await read(p.dbPath, {
      run: async (o) => (calls++ === 0 ? answer(o) : reply('9 1 | a row about a file the batch does not hold')),
    });
    expect(out).toMatchObject({ hashes: ['a.py'], unread: 0, leftOut: 1 });
    expect(out.entries).toHaveLength(1);
  });

  it.each([
    ['cannot be read', reply('9 1 | a row about a file the batch does not hold')],
    ['was cut short', reply('1 1-1 | a.py holds one value', { cutShort: true })],
    ['was cut short before any row', reply('', { cutShort: true })],
  ])('asks once more when a reply %s, then leaves the file out', async (_name, bad) => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const run = vi.fn(async () => bad);
    const out = await read(p.dbPath, { run });
    expect(run).toHaveBeenCalledTimes(2);
    expect(out).toMatchObject({ stop: null, hashes: ['a.py'], entries: [], unread: 0, leftOut: 1 });
  });

  it.each([
    ['is empty', ''],
    ['holds only a remark', 'There is nothing to say about these imports.'],
  ])('counts a small batch as read when each of two replies %s, and does not send it again', async (_name, said) => {
    const p = await project({ 'a.py': 'import os\n' });
    const run = vi.fn(async () => reply(said));
    expect(await read(p.dbPath, { run })).toMatchObject({ unread: 0, hashes: ['a.py'], entries: [] });
    expect(run).toHaveBeenCalledTimes(2);
    await read(p.dbPath, { run });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('does not believe that a large batch holds nothing to say', async () => {
    const p = await project({ 'a.py': big('a') });
    expect(await read(p.dbPath, { run: async () => reply('') })).toMatchObject({ unread: 0, leftOut: 1 });
  });

  it.each([
    ['changes', (p: Awaited<ReturnType<typeof project>>) => p.write('b.py', 'y = 3\n')],
    ['goes', (p: Awaited<ReturnType<typeof project>>) => p.remove('b.py')],
  ])('stores nothing for a file that %s while its batch is out', async (_name, change) => {
    const p = await project({ 'a.py': 'x = 1\n', 'b.py': 'y = 2\n' });
    const out = await read(p.dbPath, {
      run: async (o) => {
        change(p);
        await p.sync();
        return answer(o);
      },
    });
    expect(out.hashes).toEqual(['a.py']);
    expect(out.entries.map((e) => e.rel)).toEqual(['a.py']);
  });

  it.each([
    ['grew past the size read whole', 'a.py', 'x = 1\n' + 'y = f(2)\n'.repeat(140_000)],
    ['became an API schema', 'api.yaml', 'openapi: 3.0.0\ninfo:\n  title: t\n'],
  ])('drops the sentences of a file that %s and gives no pieces now', async (_name, rel, next) => {
    const p = await project({ [rel]: 'setting: 1\n' });
    expect((await read(p.dbPath, { run: async (o) => answer(o) })).entries).toHaveLength(1);
    p.write(rel, next);
    await p.sync();
    const run = vi.fn(async (o: RunAgentOptions) => answer(o));
    const out = await read(p.dbPath, { run });
    expect(run).not.toHaveBeenCalled();
    expect(out.entries).toEqual([]);
    expect(out.hashes).toEqual([rel]);
    const store = new Store(p.dbPath);
    try {
      const indexed = store.fileTable.contentHashes().find((f) => f.rel === rel);
      expect(store.entries.fileHashes().get(rel)).toBe(indexed?.hash);
    } finally {
      store.close();
    }
  });

  it('takes the second reply when the first could not be read', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    let calls = 0;
    const out = await read(p.dbPath, { run: async (o) => (calls++ === 0 ? reply('') : answer(o)) });
    expect(out).toMatchObject({ unread: 0, hashes: ['a.py'] });
  });

  const eight = () => Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.py`, big(`f${i}`)]));

  it('runs eight calls at a time, and half as many after the provider says it is busy', async () => {
    const p = await project(eight());
    let running = 0;
    let calls = 0;
    const together: number[] = [];
    const out = await read(p.dbPath, {
      run: async (o) => {
        const n = ++calls;
        together.push(++running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        if (n === 1) throw trouble(429);
        return answer(o);
      },
    });
    expect(Math.max(...together.slice(0, 8))).toBe(8);
    expect(Math.max(...together.slice(8))).toBeLessThanOrEqual(4);
    expect(out.waits.length).toBeGreaterThan(0);
    expect(out.hashes).toHaveLength(12);
    expect(out.stop).toBeNull();
  });

  it('gives up after the set time with no answer, and ends as an error', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const out = await read(p.dbPath, {
      run: async () => {
        throw trouble(529);
      },
    });
    expect(out).toMatchObject({ stop: 'error', category: 'overloaded', hashes: [] });
    expect(out.waits.length).toBeGreaterThan(5);
  });

  it.each(['the call is out', 'its reply is redacted'])(
    'keeps no sentence when the agreement is taken back while %s',
    async (when) => {
      const p = await project({ 'a.py': 'x = 1\n' });
      let on = true;
      const out = await read(p.dbPath, {
        consent: () => ({ on }),
        run: async (o) => {
          if (when === 'the call is out') on = false;
          return answer(o);
        },
        redact: async (texts) => {
          if (when === 'its reply is redacted') on = false;
          return texts;
        },
      });
      expect(out).toMatchObject({ stop: 'consent', entries: [], hashes: [], unread: 1 });
    },
  );

  it('keeps nothing of a file that left the index while its batch was out, when the index knew no hash of it', async () => {
    const p = await project({ 'a.py': 'x = 1\n', 'b.py': 'y = 2\n' });
    const change = (act: (store: Store) => void): void => {
      const store = new Store(p.dbPath);
      try {
        act(store);
      } finally {
        store.close();
      }
    };
    change((s) => rawSql(s, "UPDATE files SET content_hash = '' WHERE path LIKE '%a.py'").run());
    const out = await read(p.dbPath, {
      run: async (o) => {
        change((s) => s.fileTable.removeFileIndexRows(s.fileTable.fileIndexRows()[0].path));
        return answer(o);
      },
    });
    expect(out.hashes).toEqual(['b.py']);
  });

  it('keeps what was written when it is stopped', async () => {
    const p = await project(eight());
    const stop = new AbortController();
    let calls = 0;
    const out = await read(p.dbPath, {
      signal: stop.signal,
      run: async (o) => {
        if (++calls <= 3) return answer(o);
        await new Promise((r) => setTimeout(r, 5));
        stop.abort();
        throw new DOMException('stopped', 'AbortError');
      },
    });
    expect(out.stop).toBe('cancelled');
    expect(out.hashes.length).toBeGreaterThan(0);
    expect(out.hashes.length).toBeLessThan(12);
  });

  it('reads the facts and the pieces of a large project bit by bit, never a whole table at once', async () => {
    const p = await project({ 'a.py': 'def a():\n    return 1\n' });
    const spies = [vi.spyOn(FactRepo.prototype, 'all'), vi.spyOn(PieceRepo.prototype, 'all')];
    try {
      const out = await read(p.dbPath, { run: async (o) => answer(o) });
      expect(out.hashes).toEqual(['a.py']);
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('counts its tokens and cost as a stage', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const out = await read(p.dbPath, { run: async (o) => answer(o) });
    expect(out.stages).toMatchObject([{ name: 'files', inputTokens: 100, outputTokens: 10, costUsd: 0.01 }]);
  });

  it('keeps what was read when the provider reports no tokens', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const none = { ...usage, inputTokens: 0, outputTokens: 0, estimatedCost: 0 };
    const out = await read(p.dbPath, { run: async (o) => ({ ...answer(o), usage: none }) });
    expect(out).toMatchObject({ stop: null, unread: 0, hashes: ['a.py'] });
  });

  it('takes the kind and name of an unused thing from the fact, not from its sentence', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const store = new Store(p.dbPath);
    store.facts.replaceAll([
      { kind: 'unused', text: 'Other words altogether.', rel: 'a.py', line: 1, what: 'setting', name: 'maxDead_count' },
    ]);
    store.close();
    const out = await read(p.dbPath, { run: async (o) => answer(o) });
    const program = out.entries.filter((e) => e.how === 'program');
    expect(program).toMatchObject([{ rel: 'a.py', l0: 1, says: 'Other words altogether.' }]);
    expect(program[0].asks[0]).toContain('max dead count');
  });

  it('takes secrets out of what a model wrote', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const out = await read(p.dbPath, {
      run: async () => reply('1 1 | the password is hunter2 here | is it hunter2'),
    });
    expect(JSON.stringify(out.entries)).not.toContain('hunter2');
  });

  it('writes what nothing uses as entries worked out by a program, without a model', async () => {
    const p = await project({ 'internal/a.go': 'package a\n\nconst staleLimit = 5\n' });
    const out = await read(p.dbPath, { run: async (o) => answer(o) });
    const program = out.entries.filter((e) => e.how === 'program');
    expect(program).toMatchObject([{ rel: 'internal/a.go', l0: 3, l1: 3 }]);
    expect(program[0].says).toContain('staleLimit');
    expect(program[0].asks).toHaveLength(1);
  });
});

describe('the settings of a stage run', () => {
  const spy = () => vi.fn(async (_o: RunAgentOptions) => reply('text', { cutShort: true }));
  const staged = async (more: Partial<Parameters<typeof runStage>[1]>) => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const run = spy();
    const store = new Store(p.dbPath);
    const ctx = createBuildContext(
      {
        llm: () => llm,
        currentProvider: () => llm.provider,
        consent: () => ({ on: true }),
        isIndexing: () => false,
        meetingActive: () => false,
        run,
      },
      { store, tree: new NoteTree(store), projectName: 'p', start: { llm, provider: llm.provider } },
    );
    try {
      const out = await runStage(ctx, { name: 'x', instructions: 'i', message: 'm', maxOutputTokens: 8000, ...more });
      return { out, sent: run.mock.calls[0][0] };
    } finally {
      ctx.dispose();
      store.close();
    }
  };

  it('sends the output limit it was given, and asks for no stream or cache unless told', async () => {
    const { sent } = await staged({});
    expect(sent.maxOutputTokens).toBe(8000);
    expect(sent).not.toHaveProperty('stream');
    expect(sent).not.toHaveProperty('cache');
  });

  it('passes on an output limit, a stream and no cache, and hands back the text', async () => {
    const { out, sent } = await staged({ maxOutputTokens: 40_000, stream: true, cache: false });
    expect(sent).toMatchObject({ maxOutputTokens: 40_000, stream: true, cache: false });
    expect(out).toEqual({ stop: null, text: 'text', cutShort: true });
  });
});

describe('the vectors of what was gone through', () => {
  const vec = new Float32Array(384).fill(0.05);
  const embedding = (seen: string[] = []) => ({
    model: EMBED_MODEL,
    embed: async (text: string) => {
      seen.push(text);
      return vec;
    },
    close: async () => {},
  });
  const vectors = (seen?: string[], guide: Promise<unknown> = Promise.resolve()): FileVectors => ({
    embedder: async () => embedding(seen),
    guide,
  });
  const lacking = (dbPath: string): number => {
    const s = new Store(dbPath);
    try {
      const hashes = [
        ...s.pieces.all().flatMap((p) => (p.kind === 'test' ? [] : [p.hash])),
        ...s.entries.all().flatMap((e) => [e.says, ...e.asks].map(textHash)),
      ];
      return s.textVectors.missing(EMBED_MODEL, hashes).length;
    } finally {
      s.close();
    }
  };

  it('makes one for every piece, sentence and question, and counts a file when both are in', async () => {
    const p = await project({ 'a.py': 'x = 1\n', 'b.py': 'y = 2\n', 'tests/test_a.py': 'z = 3\n' });
    const seen: string[] = [];
    const out = await read(p.dbPath, { run: async (o) => answer(o), vectors: vectors(seen) });
    expect(lacking(p.dbPath)).toBe(0);
    expect(seen.some((t) => t.includes('z = 3'))).toBe(false);
    expect(seen).toContain('a.py holds one value');
    expect(out.progress.at(-1)).toEqual([2, 2]);
    // Nothing is made twice, and nothing is left to count the next time.
    const again: string[] = [];
    const second = await read(p.dbPath, { run: async (o) => answer(o), vectors: vectors(again) });
    expect(again).toEqual([]);
    expect(second.progress).toEqual([]);
  });

  it('counts a file whose sentences were written by an earlier run that stopped before its vectors', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    await read(p.dbPath, { run: async (o) => answer(o) });
    const run = vi.fn(async (o: RunAgentOptions) => answer(o));
    const out = await read(p.dbPath, { run, vectors: vectors() });
    expect(run).not.toHaveBeenCalled();
    expect(out.progress).toEqual([[1, 1]]);
    expect(lacking(p.dbPath)).toBe(0);
  });

  it('counts no file whose sentences are not in, though its pieces have their vectors', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const seen: string[] = [];
    const out = await read(p.dbPath, { run: async () => Promise.reject(trouble(401)), vectors: vectors(seen) });
    expect(out.unread).toBe(1);
    expect(out.progress.filter(([done]) => done > 0)).toEqual([]);
    expect(seen.some((t) => t.includes('x = 1'))).toBe(true);
  });

  it('makes those of the guide’s passages once no note is written any more', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    let done!: () => void;
    const guide = new Promise<void>((resolve) => (done = resolve));
    const seen: string[] = [];
    const running = read(p.dbPath, { run: async (o) => answer(o), vectors: vectors(seen, guide) });
    await vi.waitFor(() => expect(seen).toContain('a.py holds one value'));
    const s = new Store(p.dbPath);
    new NoteTree(s).put({
      id: 'system',
      kind: 'system',
      parent: null,
      title: 'p',
      text: '## What it is\nIt holds one value.',
      links: [],
      related: ['one'],
      status: 'ok',
      model: 'm',
    });
    new NoteTree(s).attachChild('system', {
      id: 'one',
      kind: 'feature',
      title: 'The value',
      text: 'The value is held in one place.',
      links: [],
      related: [],
      status: 'ok',
      model: 'm',
    });
    s.close();
    done();
    await running;
    expect(seen.some((t) => t.includes('The value is held in one place.'))).toBe(true);
  });

  it('makes no more after a stop', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const stop = new AbortController();
    stop.abort();
    const seen: string[] = [];
    const out = await read(p.dbPath, { run: async (o) => answer(o), signal: stop.signal, vectors: vectors(seen) });
    expect(out.stop).toBe('cancelled');
    expect(seen).toEqual([]);
  });

  /** An embedder whose every call runs `at` first. */
  const watched = (at: (text: string) => void | Promise<void>): FileVectors => ({
    embedder: async () => ({
      ...embedding(),
      embed: async (text: string) => {
        await at(text);
        return vec;
      },
    }),
    guide: Promise.resolve(),
  });

  it('makes first those of the files whose sentences are in', async () => {
    const p = await project({ 'b.py': 'y = 2\n' });
    await read(p.dbPath, { run: async (o) => answer(o) });
    p.write('a.py', 'x = 1\n');
    await p.sync();
    const seen: string[] = [];
    await read(p.dbPath, { run: async (o) => answer(o), vectors: vectors(seen) });
    expect(seen[0]).toContain('b.py');
  });

  it('asks the stop rules before each group, and makes none again that a stopped run had stored', async () => {
    const p = await project({ 'a.py': big('a') + big('b') });
    await read(p.dbPath, { run: async (o) => answer(o) });
    const stop = new AbortController();
    const first: string[] = [];
    await read(p.dbPath, {
      run: async (o) => answer(o),
      signal: stop.signal,
      vectors: watched((text) => {
        first.push(text);
        if (first.length === 20) stop.abort();
      }),
    });
    expect(first).toHaveLength(32);
    const second: string[] = [];
    await read(p.dbPath, { run: async (o) => answer(o), vectors: vectors(second) });
    expect(second.length).toBeGreaterThan(0);
    expect(second.filter((t) => first.includes(t))).toEqual([]);
    expect(lacking(p.dbPath)).toBe(0);
  });

  it('counts a file only once its vectors are in as well', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const progress: Array<[number, number]> = [];
    const running = read(p.dbPath, { run: async (o) => answer(o), progress, vectors: watched(() => gate) });
    await vi.waitFor(() => {
      const s = new Store(p.dbPath);
      const stored = s.entries.fileHashes().size;
      s.close();
      expect(stored).toBe(1);
    });
    expect(progress.filter(([done]) => done > 0)).toEqual([]);
    open();
    expect((await running).progress.at(-1)).toEqual([1, 1]);
  });

  it('keeps the vectors made before the model failed', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    let made = 0;
    await read(p.dbPath, {
      run: async (o) => answer(o),
      vectors: watched(() => {
        if (++made === 3) throw new Error('torn');
      }),
    });
    const later: string[] = [];
    await read(p.dbPath, { run: async (o) => answer(o), vectors: vectors(later) });
    // The piece, the sentence and the two questions: two of the four were made.
    expect(later).toHaveLength(2);
  });

  it('finishes on the sentences when the model fails while making a vector, and asks it for no other', async () => {
    const p = await project({ 'a.py': 'x = 1\n', 'b.py': 'y = 2\n' });
    const tried: string[] = [];
    const out = await read(p.dbPath, {
      run: async (o) => answer(o),
      vectors: watched((text) => {
        tried.push(text);
        throw new Error('torn');
      }),
    });
    expect(out).toMatchObject({ stop: null, unread: 0, hashes: ['a.py', 'b.py'] });
    expect(out.fatal).toBeUndefined();
    expect(tried).toHaveLength(1);
    expect(out.progress.at(-1)).toEqual([2, 2]);
  });

  it('counts the files whose sentences come in after the model failed', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    await read(p.dbPath, { run: async (o) => answer(o) });
    p.write('b.py', 'y = 2\n');
    await p.sync();
    let failed!: () => void;
    const gone = new Promise<void>((resolve) => (failed = resolve));
    const out = await read(p.dbPath, {
      run: async (o) => {
        await gone;
        return answer(o);
      },
      vectors: watched(() => {
        failed();
        throw new Error('torn');
      }),
    });
    expect(out).toMatchObject({ stop: null, unread: 0 });
    expect(out.progress.at(-1)).toEqual([2, 2]);
  });

  it('is done with the sentences alone where the model cannot be loaded', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const out = await read(p.dbPath, {
      run: async (o) => answer(o),
      vectors: { embedder: () => Promise.reject(new Error('no model')), guide: Promise.resolve() },
    });
    expect(out).toMatchObject({ stop: null, unread: 0, hashes: ['a.py'] });
    expect(out.progress.at(-1)).toEqual([1, 1]);
  });

  it('goes through more files than one call can pass as arguments', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const files = Array.from({ length: 200_000 }, (_, i) => ({ path: `/p/f${i}`, rel: `f${i}.py`, hash: 'h' }));
    const stop = new AbortController();
    const spies = [
      vi.spyOn(FileTableRepo.prototype, 'contentHashes').mockReturnValue(files),
      // What is stored is asked of the index path by path.
      vi.spyOn(LookupRepo.prototype, 'holds').mockReturnValue(true),
      vi.spyOn(FileRepo.prototype, 'fileHash').mockReturnValue('h'),
      // Blank pieces hold nothing to number: no file is sent to the model.
      vi
        .spyOn(PieceRepo.prototype, 'ofFile')
        .mockReturnValue([
          { id: 1, rel: 'x', ord: 0, l0: 1, l1: 1, kind: 'code', names: [], scope: '', text: '', hash: 'h' },
        ]),
      vi.spyOn(EntryRepo.prototype, 'ofFile').mockReturnValue([]),
      vi.spyOn(TextVectorRepo.prototype, 'missing').mockReturnValue([]),
    ];
    try {
      const out = await read(p.dbPath, {
        signal: stop.signal,
        run: async (o) => answer(o),
        vectors: {
          embedder: async () => {
            stop.abort();
            return embedding();
          },
          guide: Promise.resolve(),
        },
      });
      expect(out.unread).toBe(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  }, 60_000);

  it('waits for the making of vectors to end when something else is thrown', async () => {
    // A file in such a folder is passed over, so it is stored as gone through before any batch is asked.
    const p = await project({ 'old/a.py': 'x = 1\n' });
    const real = EntryRepo.prototype.put;
    const put = vi.spyOn(EntryRepo.prototype, 'put').mockImplementation(function (this: EntryRepo, files, entries) {
      if (files.length > 0) throw new Error('disk full');
      real.call(this, files, entries);
    });
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    let ended = false;
    try {
      const running = read(p.dbPath, { run: async (o) => answer(o), vectors: watched(() => gate) }).finally(
        () => (ended = true),
      );
      const rejected = expect(running).rejects.toThrow('disk full');
      await vi.waitFor(() => expect(put.mock.calls.some(([files]) => files.length > 0)).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(ended).toBe(false);
      open();
      await rejected;
    } finally {
      put.mockRestore();
    }
  });
});

/** What a provider may say of one batch and not of another. Each throws, except the last. */
const BAD: Array<[string, () => Promise<RunAgentResult>]> = [
  ['declined', async () => Promise.reject(new AnswerRefusedError('no'))],
  ['too large', async () => Promise.reject(Object.assign(new Error('prompt is too long: 9'), { statusCode: 400 }))],
  ['refused with no reason', async () => Promise.reject(trouble(400))],
  ['unreadable', async () => reply('a | row | that | is | none')],
];

/** Answers every call but those holding `rel`, which get `bad`; `calls` lists the files of each call. */
const except = (rel: string, bad: () => Promise<RunAgentResult>, calls: string[][] = []) => ({
  calls,
  run: async (o: RunAgentOptions) => {
    calls.push(filesIn(o));
    return filesIn(o).includes(rel) ? bad() : answer(o);
  },
});

describe('a batch the provider will not take', () => {
  it.each(BAD)('is asked again file by file when %s, and the file that fails alone is left out', async (name, bad) => {
    const p = await project({ 'a.py': 'x = 1\n', 'b.py': 'y = 2\n' });
    const { run, calls } = except('b.py', bad);
    const out = await read(p.dbPath, { run });
    const asks = name === 'unreadable' ? 2 : 1;
    expect(calls).toEqual([...Array(asks).fill(['a.py', 'b.py']), ['a.py'], ...Array(asks).fill(['b.py'])]);
    expect(out).toMatchObject({ stop: null, unread: 0, leftOut: 1, hashes: ['a.py', 'b.py'] });
    expect(out.entries.map((e) => e.rel)).toEqual(['a.py']);
    expect(out.progress.at(-1)).toEqual([2, 2]);

    // Nothing is sent again until the file changes.
    await read(p.dbPath, { run });
    expect(calls).toHaveLength(2 * asks + 1);
    p.write('b.py', 'y = 3\n');
    await p.sync();
    const again = vi.fn(async (o: RunAgentOptions) => answer(o));
    expect(await read(p.dbPath, { run: again })).toMatchObject({ leftOut: 0, unread: 0 });
    expect(filesIn(again.mock.calls[0][0])).toEqual(['b.py']);
  });

  it('is not sent a second time when it holds one file', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const { run, calls } = except('a.py', BAD[0][1]);
    expect(await read(p.dbPath, { run })).toMatchObject({ stop: null, unread: 0, leftOut: 1 });
    expect(calls).toEqual([['a.py']]);
  });

  it('ends the stage, leaving nothing out, when refused with no reason and nothing else was answered', async () => {
    const p = await project({ 'a.py': 'x = 1\n' });
    const { run, calls } = except('a.py', BAD[2][1]);
    const out = await read(p.dbPath, { run });
    expect(out).toMatchObject({ stop: 'error', category: 'request refused', unread: 1, leftOut: 0 });
    expect(calls).toEqual([['a.py']]);
  });

  it('ends the stage when every file is refused with no reason, and leaves none out', async () => {
    const p = await project({ 'a.py': 'a = 1\n', 'b.py': 'b = 2\n', 'c.py': 'c = 3\n', 'd.py': 'd = 4\n' });
    const out = await read(p.dbPath, { run: async () => BAD[2][1]() });
    expect(out).toMatchObject({ stop: 'error', category: 'request refused', unread: 4, leftOut: 0 });
  });

  it('keeps the sentences of the other parts of a file that comes in several batches', async () => {
    const p = await project({ 'a.py': big('a') + big('b') });
    let n = 0;
    const out = await read(p.dbPath, {
      run: async (o) => (++n === 2 ? BAD[0][1]() : answer(o)),
    });
    expect(n).toBeGreaterThan(1);
    expect(out).toMatchObject({ stop: null, unread: 0, leftOut: 1 });
    expect(out.entries.length).toBe(n - 1);
  });

  const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const small = (n: number) =>
    Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${String(i).padStart(2, '0')}.py`, `v${i} = ${i}\n`]));

  it('leaves out files refused sooner than the others are answered, and cuts off no call', async () => {
    const p = await project(small(24));
    const bad = ['f01.py', 'f03.py', 'f06.py'];
    const signals: AbortSignal[] = [];
    const out = await read(p.dbPath, {
      run: async (o) => {
        signals.push(o.signal!);
        if (filesIn(o).some((f) => bad.includes(f))) {
          await later(1);
          return BAD[2][1]();
        }
        await later(30);
        expect(o.signal!.aborted).toBe(false);
        return answer(o);
      },
    });
    expect(out).toMatchObject({ stop: null, unread: 0, leftOut: 3 });
    expect(out.hashes).toHaveLength(24);
    expect(out.entries).toHaveLength(21);
  });

  it('counts a file of many batches once, however often it is refused', async () => {
    const p = await project({
      'a.py': 'x = 1\n',
      'big.py': big('a') + big('b') + big('c') + big('d'),
      'c.py': 'y = 1\n',
    });
    const out = await read(p.dbPath, {
      run: async (o) => {
        if (filesIn(o).includes('big.py')) {
          await later(1);
          return BAD[2][1]();
        }
        await later(30);
        return answer(o);
      },
    });
    expect(out).toMatchObject({ stop: null, unread: 0, leftOut: 1 });
  });

  it.each(BAD.slice(1))('ends the stage when no reply can be used: %s', async (name, bad) => {
    const p = await project(small(24));
    let single = 0;
    const out = await read(p.dbPath, {
      run: async (o) => {
        if (filesIn(o).length === 1) single++;
        await later(1);
        return bad();
      },
    });
    const category = {
      'too large': 'too large',
      'refused with no reason': 'request refused',
      unreadable: 'unreadable',
    };
    expect(out).toMatchObject({
      stop: 'error',
      category: category[name as keyof typeof category],
      leftOut: 0,
      unread: 24,
    });
    // Nothing new is started once three files have failed alone: far from every file is asked.
    expect(single).toBeLessThan(24);
  });

  /** Three files that every run fails on, after a first run in which the model\u2019s replies could be used. */
  const changedAlone = async (bad: () => Promise<RunAgentResult>, used: NotesLlm = llm) => {
    const p = await project(small(8));
    const names = ['f01.py', 'f03.py', 'f06.py'];
    const run = async (o: RunAgentOptions) => (filesIn(o).some((f) => names.includes(f)) ? bad() : answer(o));
    await read(p.dbPath, { run });
    for (const name of names) p.write(name, 'w = 1\n');
    await p.sync();
    return read(p.dbPath, { run, llm: used });
  };

  it.each([BAD[1], BAD[3]])(
    'leaves out three changed files that are %s, when the model gave a usable reply before',
    async (_name, bad) => {
      expect(await changedAlone(bad)).toMatchObject({ stop: null, unread: 0, leftOut: 3 });
    },
  );

  it.each<[string, () => Promise<RunAgentResult>, NotesLlm]>([
    ['refused with no reason', BAD[2][1], llm],
    [
      'unreadable by another model',
      BAD[3][1],
      { ...llm, provider: 'ollama', model: 'm', baseURL: 'http://127.0.0.1:1' },
    ],
  ])('leaves none of them out when %s', async (_name, bad, used) => {
    expect(await changedAlone(bad, used)).toMatchObject({ stop: 'error', unread: 3, leftOut: 0 });
  });

  it('leaves no file out in a bad hour of a model that gave usable replies before, and reads them after it', async () => {
    const p = await project(small(24));
    const good = async (o: RunAgentOptions) => answer(o);
    await read(p.dbPath, { run: good });
    for (const name of Object.keys(small(24))) p.write(name, 'w = 1\n');
    await p.sync();
    expect(await read(p.dbPath, { run: BAD[3][1] })).toMatchObject({
      stop: 'error',
      category: 'unreadable',
      unread: 24,
      leftOut: 0,
    });
    expect(await read(p.dbPath, { run: good })).toMatchObject({ stop: null, unread: 0, leftOut: 0 });
  });

  /** Twelve files of a proven model, and a press of it after every one of them changed to `content`. */
  const proven = async () => {
    const p = await project(small(12));
    await read(p.dbPath, { run: async (o) => answer(o) });
    return {
      change: async (content: string) => {
        for (const name of Object.keys(small(12))) p.write(name, content);
        await p.sync();
      },
      press: (run: Run['run']) => read(p.dbPath, { run }),
    };
  };
  const failed = { stop: 'error', unread: 12, leftOut: 0 };

  it('leaves out at the second run the files that failed in a run that ended closed', async () => {
    const p = await proven();
    await p.change('w = 1\n');
    expect(await p.press(BAD[3][1])).toMatchObject(failed);
    expect(await p.press(BAD[3][1])).toMatchObject({ stop: null, unread: 0, leftOut: 12 });
  });

  it('asks twice again for a file that changed since, and after a run that ended well', async () => {
    const p = await proven();
    await p.change('w = 1\n');
    expect(await p.press(BAD[3][1])).toMatchObject(failed);
    await p.change('w = 2\n');
    expect(await p.press(BAD[3][1])).toMatchObject(failed);
    expect(await p.press(async (o) => answer(o))).toMatchObject({ stop: null, unread: 0 });
    await p.change('w = 1\n');
    expect(await p.press(BAD[3][1])).toMatchObject(failed);
  });

  it('never leaves out by that a file refused with no reason', async () => {
    const p = await proven();
    await p.change('w = 1\n');
    expect(await p.press(BAD[2][1])).toMatchObject(failed);
    expect(await p.press(BAD[2][1])).toMatchObject(failed);
  });

  it('leaves no file out when the replies stop being usable in the middle of a run', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `g${i}.py`);
    const p = await project(Object.fromEntries(names.map((name, i) => [name, big(`g${i}`)])));
    let calls = 0;
    const alone = new Set<string>();
    const out = await read(p.dbPath, {
      run: async (o) => {
        if (filesIn(o).length === 1 && calls >= 8) alone.add(filesIn(o)[0]);
        return ++calls <= 8 ? answer(o) : BAD[3][1]();
      },
    });
    expect(out).toMatchObject({ stop: 'error', category: 'unreadable', leftOut: 0 });
    // Nothing new is started once enough files have failed alone since the last usable reply.
    expect(alone.size).toBeLessThan(names.length / 2);
  });

  it('leaves out every declined file, though nothing else was answered', async () => {
    const p = await project(small(6));
    const out = await read(p.dbPath, {
      run: async () => {
        throw new AnswerRefusedError('declined');
      },
    });
    expect(out).toMatchObject({ stop: null, unread: 0, leftOut: 6 });
  });

  it('stops at once on a failure that is not about the batch', async () => {
    const p = await project({ 'a.py': 'x = 1\n', 'b.py': 'y = 2\n' });
    const run = vi.fn(async () => Promise.reject(trouble(401)));
    expect(await read(p.dbPath, { run })).toMatchObject({ stop: 'error', category: 'auth', leftOut: 0 });
    expect(run).toHaveBeenCalledOnce();
  });
});

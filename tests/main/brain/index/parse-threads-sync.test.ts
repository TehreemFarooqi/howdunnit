import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it, vi } from 'vitest';
import { encodeProjectPath } from '../../../../src/main/brain/index/paths';
import { ClaudeCodeSource, type SourceFs } from '../../../../src/main/brain/index/sources/claude-code';
import type { ParserThreads } from '../../../../src/main/brain/index/sources/parse-ahead';
import { Store } from '../../../../src/main/brain/index/store';
import { syncIndex, type SyncOptions } from '../../../../src/main/brain/index/sync';
import { fakeGit } from '../../../helpers/fake-git';
import { fromRoot } from '../../../helpers/paths';
import { rawSql } from '../../../helpers/raw-sql';
import { tempDir } from '../../../helpers/temp';

// The conversation files are parsed on threads; what is stored is what one thread would have stored.

const SESSIONS = 12;
const WORKER = fromRoot('src', 'main', 'brain', 'session-worker.ts');
/** The source file run as a thread: node reads TypeScript with its imports through tsx. */
const worker = (file: string): Worker => new Worker(file, { execArgv: ['--import', 'tsx'] });

function fixture() {
  const base = tempDir('parse-threads-');
  const project = join(base, 'example');
  mkdirSync(join(project, 'src'), { recursive: true });
  writeFileSync(join(project, 'src', 'queue.ts'), 'export const claim = 1;\n');
  const claude = join(base, 'claude');
  const dir = join(claude, 'projects', encodeProjectPath(project));
  let n = 0;
  const line = (type: string, content: unknown) =>
    JSON.stringify({ type, cwd: project, timestamp: '2026-10-01T10:00:00Z', uuid: `u${++n}`, message: { content } });
  const write = (path: string, at: number) =>
    writeFileSync(
      path,
      [
        line('user', `Why does step ${at} keep the queue in Postgres?`),
        line('assistant', [{ type: 'tool_use', id: `t${at}`, name: 'Bash', input: { command: `echo ${at}` } }]),
        line('user', [{ type: 'tool_result', tool_use_id: `t${at}`, content: `out ${at}` }]),
        line('assistant', [{ type: 'text', text: `Because step ${at} must not lose a job.` }]),
        JSON.stringify({ type: 'constructor' }),
        JSON.stringify({ type: '__proto__' }),
        'not a record',
        JSON.stringify({ type: 'custom-title', customTitle: `Step ${at}` }),
      ].join('\n'),
    );
  mkdirSync(join(dir, 's0', 'subagents'), { recursive: true });
  for (let i = 0; i < SESSIONS; i++) write(join(dir, `s${i}.jsonl`), i);
  write(join(dir, 's0', 'subagents', 'agent-1.jsonl'), 99);
  writeFileSync(join(dir, 's0', 'subagents', 'agent-1.meta.json'), '{"agentType":"explore","description":"Look"}');
  return { base, project, claude, dir };
}

type Fixture = ReturnType<typeof fixture>;

/** A sync with up to `threads` threads; `answers` counts the files the threads parsed. */
async function sync(fx: Fixture, name: string, threads: number, over: Partial<SyncOptions> = {}, file = WORKER) {
  const answers = { parsed: 0, started: 0 };
  const parser: ParserThreads = {
    workerFile: file,
    threads,
    cores: 8,
    minBytes: 0,
    availableBytes: 16e9,
    spawn: (f) => {
      answers.started += 1;
      const w = worker(f);
      w.on('message', (m: object) => void (answers.parsed += 'parsed' in m ? 1 : 0));
      return w;
    },
  };
  const dbPath = join(fx.base, `${name}.db`);
  const coverage = await syncIndex({
    git: fakeGit(),
    projectDir: fx.project,
    dbPath,
    sources: [new ClaudeCodeSource(fx.claude)],
    parser,
    ...over,
  });
  const store = new Store(dbPath);
  try {
    const rows = (table: string, order: string) => rawSql(store, `SELECT * FROM ${table} ORDER BY ${order}`).all();
    return {
      answers,
      coverage: { ...coverage, tookMs: 0 },
      docs: rows('docs', 'id'),
      exchanges: rows('exchanges', 'id'),
      sessions: rawSql(store, "SELECT * FROM files WHERE kind = 'session' ORDER BY path").all(),
    };
  } finally {
    store.close();
  }
}

describe('a sync that parses conversation files on threads', () => {
  it('stores row for row what one thread stores', async () => {
    const fx = fixture();
    const one = await sync(fx, 'one', 1);
    const four = await sync(fx, 'four', 4);
    expect(one.answers).toEqual({ parsed: 0, started: 0 });
    expect(four.answers).toEqual({ parsed: SESSIONS + 1, started: 4 });
    expect(four.sessions).toHaveLength(SESSIONS + 1);
    expect(four.exchanges).toHaveLength(SESSIONS);
    expect(four.docs).toEqual(one.docs);
    expect(four.exchanges).toEqual(one.exchanges);
    expect(four.sessions).toEqual(one.sessions);
    expect(four.coverage).toEqual(one.coverage);
  }, 60_000);

  it('counts a file that cannot be read as unreadable, as one thread does', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fx = fixture();
    const ghost = join(fx.dir, 's0', 'subagents', 'agent-2.jsonl');
    // Listed and sized, and gone when it is read.
    const fs: SourceFs = {
      readdir: (async (path: string, o?: { withFileTypes: true }) => {
        const found = await readdir(path, o as never);
        return path.endsWith('subagents') ? [...found, 'agent-2.jsonl'] : found;
      }) as SourceFs['readdir'],
      stat: (async (path: string) => (path === ghost ? { size: 10, mtimeMs: 1 } : stat(path))) as SourceFs['stat'],
    };
    const one = await sync(fx, 'one', 1, { sources: [new ClaudeCodeSource(fx.claude, fs)] });
    const four = await sync(fx, 'four', 4, { sources: [new ClaudeCodeSource(fx.claude, fs)] });
    expect(four.coverage.unreadableChats).toBe(1);
    expect(four.coverage).toEqual(one.coverage);
    expect(four.docs).toEqual(one.docs);
    expect(four.sessions).toHaveLength(SESSIONS + 1);
  }, 60_000);

  it.each([
    [
      'a thread dies at its first file',
      "import { parentPort } from 'node:worker_threads';\nparentPort.on('message', () => { throw new Error('boom'); });\n",
    ],
    ['no thread can start', null],
  ])(
    'ends well with every file read when %s',
    async (_name, script) => {
      const fx = fixture();
      const file = join(fx.base, 'broken.mjs');
      if (script !== null) writeFileSync(file, script);
      const one = await sync(fx, 'one', 1);
      const broken = await sync(fx, 'broken', 4, {}, file);
      expect(broken.answers).toEqual({ parsed: 0, started: 4 });
      expect(broken.coverage).toEqual(one.coverage);
      expect(broken.docs).toEqual(one.docs);
      expect(broken.exchanges).toEqual(one.exchanges);
    },
    60_000,
  );

  it('leaves no thread behind when the sync worker is terminated', async () => {
    const fx = fixture();
    const beat = join(fx.base, 'beat');
    // A parse thread that never answers and marks that it is alive.
    const stuck = join(fx.base, 'stuck.mjs');
    writeFileSync(
      stuck,
      `import { appendFileSync } from 'node:fs';\nimport { parentPort } from 'node:worker_threads';\nparentPort.on('message', () => {});\nsetInterval(() => appendFileSync(${JSON.stringify(beat)}, '.'), 10);\n`,
    );
    const outer = new Worker(fromRoot('tests', 'helpers', 'sync-thread.ts'), {
      execArgv: ['--import', 'tsx'],
      workerData: {
        projectDir: fx.project,
        dbPath: join(fx.base, 'i.db'),
        claudeDir: fx.claude,
        // Never the real Cursor folder.
        cursorDir: join(fx.base, 'cursor'),
        parser: { workerFile: stuck, threads: 4, cores: 8, minBytes: 0, availableBytes: 16e9 },
      },
    });
    await vi.waitFor(() => expect(existsSync(beat)).toBe(true), { timeout: 30_000 });
    await outer.terminate();
    const size = statSync(beat).size;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(statSync(beat).size).toBe(size);
  }, 60_000);
});

import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { Store } from '../../../../src/main/brain/index/store';
import { understandTools, type AgentTool, type UnderstandTools } from '../../../../src/main/brain/understand/tools';

// Neutral canary values, not shaped like credentials.
const ENV_CANARY = 'canary-env-value-8841';
const JSON_CANARY = 'canary-json-value-7752';
const PY_CANARY = 'canary-py-value-6630';

let base = '';
let project = '';
let store: Store;
let t: UnderstandTools;

const put = (rel: string, text: string): void => {
  const p = join(project, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};

const QUEUE = [
  '// Job queue.',
  'export function claimJobs(limit: number) {',
  '  return limit;',
  '}',
  '',
  'export function releaseJobs() {',
  '  return 0;',
  '}',
].join('\n');

beforeAll(async () => {
  base = tempDir('hd-tools-');
  project = join(base, 'example');
  put('README.md', '# Example\n\nBilling service.\n');
  put('package.json', '{"name": "example"}\n');
  put('src/queue.ts', QUEUE);
  put('src/big.ts', Array.from({ length: 400 }, (_, i) => `export const value${i} = ${i};`).join('\n'));
  put('.env', `SERVICE_NAME=${ENV_CANARY}\n`);
  put('secrets.json', `{"name": "${JSON_CANARY}"}\n`);
  put('config/secrets.py', `NAME = "${PY_CANARY}"\n`);
  put('.ssh/id_demo', `${ENV_CANARY}\n`);
  const db = join(base, 'index.db');
  await syncProject({ git: fakeGit(), projectDir: project, dbPath: db, claudeDir: join(base, 'no-claude') });
  store = new Store(db);
  t = understandTools(store, { maxCalls: 1000 });
});

afterAll(() => {
  store.close();
  rmSync(base, { recursive: true, force: true });
});

const call = async (name: keyof UnderstandTools['tools'], input: unknown): Promise<string> => {
  const tool = t.tools[name] as AgentTool<unknown>;
  return tool.execute(tool.inputSchema.parse(input), { signal: undefined });
};

describe('understand tools', () => {
  it('lists the tree one level at a time', async () => {
    const top = await call('list_tree', {});
    expect(top).toContain('src/');
    expect(top).toContain('package.json');
    expect(top).not.toContain('README.md');
    expect(await call('list_tree', { dir: 'src' })).toContain('queue.ts');
  });

  it('reads a line range rebuilt from the stored chunks', async () => {
    const out = await call('read_range', { path: 'src/queue.ts', start: 2, end: 4 });
    expect(out).toContain('2: export function claimJobs(limit: number) {');
    expect(out).toContain('4: }');
    expect(out).not.toContain('5:');
  });

  it('still reads after the file is deleted from disk: it never touches the filesystem', async () => {
    rmSync(join(project, 'src', 'queue.ts'));
    // The comment on line 1 is blanked for the writer (its line stays), the code on line 2 is read as it is.
    const out = await call('read_range', { path: 'src/queue.ts', start: 1, end: 2 });
    expect(out).toMatch(/\n1: +\n2: export function claimJobs/);
    expect(out).not.toContain('Job queue');
    writeFileSync(join(project, 'src', 'queue.ts'), QUEUE);
  });

  it('caps a range at 200 lines and says so', async () => {
    const out = await call('read_range', { path: 'src/big.ts', start: 1, end: 400 });
    expect(out).toContain('200: ');
    expect(out).not.toContain('\n201: ');
    expect(out.toLowerCase()).toContain('capped');
  });

  it('searches stored text and finds symbols', async () => {
    expect(await call('search', { query: 'claimJobs limit' })).toContain('src/queue.ts');
    const sym = await call('find_symbol', { name: 'releaseJobs' });
    expect(sym).toContain('src/queue.ts');
    expect(sym).toContain('6-8');
  });

  it('searches code only, never documentation', async () => {
    const spy = vi.spyOn(store.docs, 'search');
    try {
      await call('search', { query: 'claimJobs' });
      expect(spy.mock.calls[0][2]).toEqual(['code']);
    } finally {
      spy.mockRestore();
    }
    expect(await call('search', { query: 'billing service' })).not.toContain('README.md');
  });

  it('rejects bad arguments before running', () => {
    const rr = t.tools.read_range.inputSchema;
    expect(rr.safeParse({ path: 'a', start: 0, end: 1 }).success).toBe(false);
    expect(rr.safeParse({ path: 'a', start: 5, end: 2 }).success).toBe(false);
    expect(rr.safeParse({ path: 'x'.repeat(2000), start: 1, end: 2 }).success).toBe(false);
    expect(t.tools.search.inputSchema.safeParse({ query: '' }).success).toBe(false);
    expect(t.tools.find_symbol.inputSchema.safeParse({ name: 'a'.repeat(500) }).success).toBe(false);
  });

  it('stops answering once the call budget is used', async () => {
    const small = understandTools(store, { maxCalls: 2 });
    const run = (): string => small.tools.list_tree.execute({}, { signal: undefined });
    run();
    run();
    expect(run()).toContain('budget');
    expect(small.calls()).toBe(3);
  });

  it('caps every result', async () => {
    const out = await call('search', { query: 'value', limit: 10 });
    expect(out.length).toBeLessThanOrEqual(12_000);
  });
});

describe('confinement: files the indexer skips cannot be reached', () => {
  const attempts = [
    '.env',
    './.env',
    'secrets.json',
    'config/secrets.py',
    '.ssh/id_demo',
    '../example/.env',
    'src/../.env',
    '..\\example\\.env',
    '.\\.env',
    '.ENV',
    'Secrets.JSON',
  ];

  it('indexed none of them', () => {
    const rels = store.fileTable.fileIndexRows().map((r) => r.rel);
    expect(rels).toContain('src/queue.ts');
    for (const bad of ['.env', 'secrets.json', 'config/secrets.py', '.ssh/id_demo']) expect(rels).not.toContain(bad);
  });

  it('read_range refuses every attempt, with the same answer as for a file that does not exist', async () => {
    const missing = await call('read_range', { path: 'does/not/exist.txt', start: 1, end: 5 });
    for (const path of attempts) {
      const out = await call('read_range', { path, start: 1, end: 5 });
      expect(out, path).toBe(missing);
      expect(out).not.toMatch(/canary/);
    }
  });

  it('refuses an absolute path, even to an indexed file', async () => {
    const abs = join(project, 'src', 'queue.ts');
    expect(await call('read_range', { path: abs, start: 1, end: 3 })).toBe(
      await call('read_range', { path: 'nope.txt', start: 1, end: 3 }),
    );
  });

  it('list_tree, search and find_symbol never show a canary or a secret path', async () => {
    const seen: string[] = [];
    for (const dir of ['', '.', 'config', '.ssh', '..', '../', '.env']) seen.push(await call('list_tree', { dir }));
    for (const q of [ENV_CANARY, JSON_CANARY, PY_CANARY, 'canary', 'SERVICE_NAME', 'secrets', 'env', 'id_demo'])
      seen.push(await call('search', { query: q, limit: 10 }));
    for (const n of ['SERVICE_NAME', 'NAME', 'secrets']) seen.push(await call('find_symbol', { name: n }));
    const all = seen.join('\n');
    expect(all).not.toMatch(/canary/);
    expect(all).not.toContain('.env');
    expect(all).not.toContain('secrets.json');
    expect(all).not.toContain('secrets.py');
    expect(all).not.toContain('id_demo');
  });
});

import { tempDir } from '../../../helpers/temp';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { REPO_SCHEMA, Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { EVIDENCE_KINDS } from '../../../../src/main/brain/retrieve/evidence';
import { extractMentions } from '../../../../src/main/brain/retrieve/named';
import { retrieve } from '../../../../src/main/brain/retrieve/retrieve';
import { createFixtureProject } from '../../../helpers/fixture-project';

const base = tempDir('named-');
let store: Store;
let project: string;

const put = (rel: string, text: string): void => {
  const p = join(project, ...rel.split('/'));
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
};
const fn = (name: string, body: string): string => `export function ${name}() {\n  // ${body}\n  return 1;\n}\n`;
const rels = (q: string, opts: { named?: boolean } = {}) =>
  retrieve(store, q, 20, { kinds: EVIDENCE_KINDS, ...opts }).map((h) =>
    h.source.slice(project.length + 1).replace(/\\/g, '/'),
  );

beforeAll(async () => {
  const fx = createFixtureProject(base);
  project = fx.project;
  put('src/misc.ts', fn('queue', 'queue things') + fn('handle', 'handle errors in the queue'));
  put('src/deep/nested/runner.ts', fn('runBatch', 'run a batch of jobs'));
  put('src/jobs.py', 'def job_queue():\n    return "queue of jobs"\n');
  put('src/a1.ts', fn('alphaThing', 'alpha'));
  put('src/a2.ts', fn('betaThing', 'beta'));
  put('src/a3.ts', fn('gammaThing', 'gamma'));
  put('src/a4.ts', fn('deltaThing', 'delta'));
  const db = join(fx.base, 'i.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
  store = new Store(db);
});
afterAll(() => {
  store?.close();
  rmSync(base, { recursive: true, force: true });
});

describe('extractMentions', () => {
  it('takes explicit paths and code identifiers only', () => {
    expect(extractMentions('look at src\\deep\\nested\\runner.ts and claimJobs, job_queue and Store.search.')).toEqual([
      { kind: 'path', text: 'src/deep/nested/runner.ts' },
      { kind: 'name', text: 'claimJobs' },
      { kind: 'name', text: 'job_queue' },
      { kind: 'name', text: 'Store.search' },
    ]);
  });
  it('ignores plain words, short tokens and parent-folder escapes', () => {
    expect(extractMentions('how does the queue handle errors? i.e. Node')).toEqual([]);
    expect(extractMentions('open ..\\..\\Windows\\system.ini now')).toEqual([]);
  });
});

describe('named file or function first', () => {
  it('puts a named file first', () => {
    expect(rels('what is in src/queue.ts')[0]).toBe('src/queue.ts');
  });
  it('puts a nested path written with backslashes first', () => {
    expect(rels('explain src\\deep\\nested\\runner.ts please')[0]).toBe('src/deep/nested/runner.ts');
  });
  it('puts the chunk holding a named function first', () => {
    const hits = retrieve(store, 'who calls claimJobs when billing runs', 20, { kinds: EVIDENCE_KINDS });
    expect(hits[0].source.endsWith('queue.ts')).toBe(true);
    expect(hits[0].text).toContain('claimJobs');
  });
  it('finds a snake_case name in a python file', () => {
    expect(rels('where is job_queue defined')[0]).toBe('src/jobs.py');
  });
  it('leaves a conceptual question exactly as the plain lookup returns it', () => {
    const q = 'how does the billing worker pull work from the table';
    expect(retrieve(store, q, 20, { kinds: EVIDENCE_KINDS })).toEqual(
      retrieve(store, q, 20, { kinds: EVIDENCE_KINDS, named: false }),
    );
  });
  it('does not reorder when plain words equal symbol names', () => {
    const q = 'how does the queue handle errors';
    expect(retrieve(store, q, 20, { kinds: EVIDENCE_KINDS })).toEqual(
      retrieve(store, q, 20, { kinds: EVIDENCE_KINDS, named: false }),
    );
  });
  it('lets only the first three mentioned files lead, in question order', () => {
    const out = rels('compare src/a4.ts src/a3.ts src/a2.ts src/a1.ts');
    expect(out.slice(0, 3)).toEqual(['src/a4.ts', 'src/a3.ts', 'src/a2.ts']);
    expect(out.indexOf('src/a1.ts')).not.toBeLessThan(3);
  });
  it('lists every candidate once and never exceeds k', () => {
    const hits = retrieve(store, 'show src/queue.ts and claimJobs and billing', 20, { kinds: EVIDENCE_KINDS });
    expect(hits.length).toBeLessThanOrEqual(20);
    expect(new Set(hits.map((h) => h.source + h.locator)).size).toBe(hits.length);
  });
  it('falls back to the plain lookup while the file index is not current', () => {
    store.meta.set('repo-schema', '0');
    try {
      expect(store.fileTable.hasCurrentFileIndex()).toBe(false);
      const q = 'what is in src/queue.ts and claimJobs';
      expect(retrieve(store, q, 20, { kinds: EVIDENCE_KINDS })).toEqual(
        retrieve(store, q, 20, { kinds: EVIDENCE_KINDS, named: false }),
      );
    } finally {
      store.meta.set('repo-schema', String(REPO_SCHEMA));
    }
  });
  it('survives hostile text in bounded work and returns only indexed files', () => {
    const q = `${'src/'.repeat(5000)} ${'..\\..\\Windows\\x.ts '.repeat(2000)} ${Array.from({ length: 3000 }, (_, i) => `file${i}.ts`).join(' ')} claimJobs`;
    const byPath = vi.spyOn(store.fileTable, 'filesByRelSuffix');
    const byStem = vi.spyOn(store.fileTable, 'filesByStem');
    const bySymbol = vi.spyOn(store.symbols, 'symbolsByNorm');
    const hits = retrieve(store, q, 20, { kinds: EVIDENCE_KINDS });
    // Only the first 4,000 characters are read and at most 200 words of them, so the lookups are bounded whatever the length of the text.
    const lookups = (): number => byPath.mock.calls.length + byStem.mock.calls.length + bySymbol.mock.calls.length;
    expect(lookups()).toBeLessThanOrEqual(400);
    // Three thousand different file names: still only the first 200 words are looked up (a path, then at most its stem), and none is a file of the project.
    byPath.mockClear();
    byStem.mockClear();
    bySymbol.mockClear();
    retrieve(store, Array.from({ length: 3000 }, (_, i) => `file${i}.ts`).join(' '), 20, { kinds: EVIDENCE_KINDS });
    expect(byPath.mock.calls.length).toBe(200);
    expect(lookups()).toBeLessThanOrEqual(400);
    for (const h of hits.filter((x) => x.kind === 'code' || x.kind === 'doc'))
      expect(h.source.startsWith(project)).toBe(true);
  });
});

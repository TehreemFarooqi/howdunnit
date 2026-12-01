import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { redactDocs } from '../../../../src/main/brain/index/redact';
import { Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';
import {
  CODE_CHARS,
  codeSignature,
  flowCode,
  flowOrder,
  settingsCode,
  systemCode,
} from '../../../../src/main/brain/understand/flow-code';
import { understandTools } from '../../../../src/main/brain/understand/tools';
import { SECRET_SHAPES } from '../../../helpers/secret-shapes';

// What a functionality page's writer is handed before it reads anything: the code of its files in the order it runs (see flow-code.ts).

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

let store: Store;
beforeEach(() => {
  store = new Store(':memory:');
});
afterEach(() => store.close());

interface Add {
  role?: FileIndexInput['role'];
  symbols?: Array<[number, number]>;
  comments?: FileIndexInput['comments'];
  redact?: boolean;
}

/** An indexed file with its stored chunks, the way the indexer stores them. */
async function addFile(rel: string, lines: string[], o: Add = {}): Promise<void> {
  const text = lines.join('\n');
  const f: FileIndexInput = {
    path: `/p/${rel}`,
    rel,
    lang: 'typescript',
    role: o.role ?? 'code',
    method: 'regex',
    lines: lines.length,
    pathTokens: rel,
    symbolTokens: '',
    symbols: (o.symbols ?? []).map(([a, b], i) => ({
      name: `fn${i}`,
      kind: 'function' as const,
      startLine: a,
      endLine: b,
      depth: 0,
    })),
    imports: [],
    ...(o.comments ? { comments: o.comments } : {}),
  };
  store.fileTable.replaceFileIndex(f);
  let docs = chunkFile(rel, text, f.path, 1);
  if (o.redact) docs = await redactDocs(docs);
  store.docs.replaceSource(f.path, docs);
}

const body = (prefix: string, n: number, width = 30): string[] =>
  Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`.padEnd(width, 'x'));

function setTopic(files: TopicFile[]): void {
  store.topics.replaceMap([topic('t')], files, []);
}
/** Import edges between indexed files, by path: `from` imports `to`. */
function imports(...pairs: Array<[string, string]>): void {
  const id = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r.id] as const));
  store.imports.replaceEdges(pairs.map(([a, b]) => ({ src: id.get(a)!, dst: id.get(b)!, kind: 'import' as const })));
}

const readRange = (path: string, start: number, end: number): string =>
  understandTools(store).tools.read_range.execute({ path, start, end }, { signal: undefined });

describe('flowCode', () => {
  it('holds a file as numbered lines identical to what read_range returns for the same lines', async () => {
    await addFile('src/a.ts', body('line', 12));
    setTopic([{ topicId: 't', rel: 'src/a.ts', role: 'core' }]);
    const { text } = flowCode(store, 't');
    const readLines = readRange('src/a.ts', 1, 12).split('\n').slice(1);
    expect(readLines).toHaveLength(12);
    for (const l of readLines) expect(text).toContain(l);
    expect(text).toContain('src/a.ts (12 lines)');
  });

  it('has the comments blanked, exactly as a read does', async () => {
    await addFile('src/a.ts', ['const a = 1; // secret reason', 'const b = 2;'], {
      comments: [{ startRow: 0, startCol: 13, endRow: 0, endCol: 29 }],
    });
    setTopic([{ topicId: 't', rel: 'src/a.ts', role: 'core' }]);
    const { text } = flowCode(store, 't');
    expect(text).not.toContain('secret reason');
    for (const l of readRange('src/a.ts', 1, 2).split('\n').slice(1)) expect(text).toContain(l);
  });

  it('passes the stored, already redacted text on: a secret in a file never appears', async () => {
    const secret = SECRET_SHAPES.npmToken;
    await addFile('src/a.ts', ['const a = 1;', `const t = "${secret}";`], { redact: true });
    setTopic([{ topicId: 't', rel: 'src/a.ts', role: 'core' }]);
    const { text } = flowCode(store, 't');
    expect(text).toContain('const a = 1;');
    expect(text).not.toContain(secret);
  });

  it('is empty for a functionality with no files to hand over', () => {
    store.topics.replaceMap([topic('t')], [], []);
    expect(flowCode(store, 't')).toEqual({ text: '', handed: [], parts: [] });
    expect(flowOrder(store, 't')).toEqual([]);
  });

  it('leaves out files that are not code to explain: no stored text and other roles', async () => {
    await addFile('src/a.ts', body('a', 5));
    await addFile('data/big.json', body('d', 5), { role: 'other' });
    store.fileTable.replaceFileIndex({
      path: '/p/src/none.ts',
      rel: 'src/none.ts',
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 9,
      pathTokens: '',
      symbolTokens: '',
      symbols: [],
      imports: [],
    });
    setTopic([
      { topicId: 't', rel: 'src/a.ts', role: 'core' },
      { topicId: 't', rel: 'data/big.json', role: 'support' },
      { topicId: 't', rel: 'src/huge.ts', role: 'support' },
      { topicId: 't', rel: 'src/none.ts', role: 'support' },
    ]);
    const r = flowCode(store, 't');
    expect(r.handed.map((h) => h.file)).toEqual(['src/a.ts']);
    expect(r.text).not.toContain('d1x');
  });

  it('never hands over a test file, even one the map names', async () => {
    await addFile('src/a.ts', body('a', 5));
    await addFile('src/a.test.ts', body('t', 5));
    await addFile('tests/helper.ts', body('h', 5));
    setTopic([
      { topicId: 't', rel: 'src/a.ts', role: 'core' },
      { topicId: 't', rel: 'src/a.test.ts', role: 'support' },
      { topicId: 't', rel: 'tests/helper.ts', role: 'support' },
    ]);
    expect(flowCode(store, 't').handed.map((h) => h.file)).toEqual(['src/a.ts']);
  });
});

describe('the order of the flow', () => {
  it('starts with the starting-point files, then their imports in the functionality, then the rest by role', async () => {
    for (const n of ['start', 'a', 'b', 'a2', 'other', 'core', 'sup', 'outside'])
      await addFile(`src/${n}.ts`, body(n, 3));
    setTopic([
      { topicId: 't', rel: 'src/sup.ts', role: 'support' },
      { topicId: 't', rel: 'src/core.ts', role: 'core' },
      { topicId: 't', rel: 'src/start.ts', role: 'entry', starts: ['run'] },
      { topicId: 't', rel: 'src/a.ts', role: 'core' },
      { topicId: 't', rel: 'src/b.ts', role: 'support' },
      { topicId: 't', rel: 'src/a2.ts', role: 'support' },
      { topicId: 't', rel: 'src/other.ts', role: 'core' },
    ]);
    // start imports b then a; a imports a2; b imports a file outside the functionality, which is never taken.
    imports(
      ['src/start.ts', 'src/b.ts'],
      ['src/start.ts', 'src/a.ts'],
      ['src/a.ts', 'src/a2.ts'],
      ['src/b.ts', 'src/outside.ts'],
    );
    const order = flowOrder(store, 't').map((r) => r.rel);
    // Breadth first: the files start imports (in path order), then what those import, then the rest by role (core, then support), each by path.
    expect(order).toEqual([
      'src/start.ts',
      'src/a.ts',
      'src/b.ts',
      'src/a2.ts',
      'src/core.ts',
      'src/other.ts',
      'src/sup.ts',
    ]);
    expect(flowCode(store, 't').handed.map((h) => h.file)).toEqual(order);
    expect(order).not.toContain('src/outside.ts');
  });

  it('puts every starting point first, and a file reached twice only once', async () => {
    for (const n of ['e1', 'e2', 'x']) await addFile(`src/${n}.ts`, body(n, 3));
    setTopic([
      { topicId: 't', rel: 'src/x.ts', role: 'core' },
      { topicId: 't', rel: 'src/e1.ts', role: 'entry' },
      { topicId: 't', rel: 'src/e2.ts', role: 'entry' },
    ]);
    imports(['src/e1.ts', 'src/x.ts'], ['src/e2.ts', 'src/x.ts']);
    expect(flowOrder(store, 't').map((r) => r.rel)).toEqual(['src/e1.ts', 'src/e2.ts', 'src/x.ts']);
  });

  it('starts from the core files, in path order, when the functionality has no entry file', async () => {
    for (const n of ['c1', 'c2', 'c3', 's']) await addFile(`src/${n}.ts`, body(n, 3));
    // The entry path of the map did not resolve, so only core and support files are stored.
    setTopic([
      { topicId: 't', rel: 'src/s.ts', role: 'support' },
      { topicId: 't', rel: 'src/c1.ts', role: 'core' },
      { topicId: 't', rel: 'src/c2.ts', role: 'core' },
      { topicId: 't', rel: 'src/c3.ts', role: 'core' },
    ]);
    imports(['src/c1.ts', 'src/c3.ts'], ['src/c1.ts', 'src/s.ts']);
    const order = flowOrder(store, 't').map((r) => r.rel);
    // The core files are the starting points: all three come before the support file their first one imports.
    expect(order).toEqual(['src/c1.ts', 'src/c2.ts', 'src/c3.ts', 'src/s.ts']);
  });

  it('starts from the support files when the functionality has nothing else, and ignores an entry file the index does not hold', async () => {
    await addFile('src/s1.ts', body('s', 3));
    await addFile('src/s2.ts', body('t', 3));
    setTopic([
      { topicId: 't', rel: 'src/gone.ts', role: 'entry' },
      { topicId: 't', rel: 'src/s1.ts', role: 'support' },
      { topicId: 't', rel: 'src/s2.ts', role: 'support' },
    ]);
    expect(flowOrder(store, 't').map((r) => r.rel)).toEqual(['src/s1.ts', 'src/s2.ts']);
  });
});

describe('the budget', () => {
  it('keeps to its budget, cuts a file at a whole-function boundary and lists the lines it left out', async () => {
    // Three functions of 10 lines each, 60 characters a line, after a small file that takes part of the room.
    await addFile('src/first.ts', body('f', 4, 60));
    await addFile('src/a.ts', body('l', 30, 60), {
      symbols: [
        [1, 10],
        [11, 20],
        [21, 30],
      ],
    });
    setTopic([
      { topicId: 't', rel: 'src/first.ts', role: 'entry' },
      { topicId: 't', rel: 'src/a.ts', role: 'core' },
    ]);
    const r = flowCode(store, 't', { budget: 2000 });
    expect(r.handed.at(-1)).toEqual({ file: 'src/a.ts', from: 1, to: 20 });
    expect(r.text).toContain('l20');
    expect(r.text).not.toContain('l21');
    expect(r.text).toMatch(/Not included[^\n]*src\/a\.ts[^\n]*lines 21-30 of 30/);
    expect(r.text).toContain('read_range');
    const code = r.text
      .split('\n')
      .filter((l) => /^\d+: /.test(l))
      .join('\n');
    expect(code.length).toBeLessThanOrEqual(2000);
  });

  it('cuts at a line when the parse gives no boundary', async () => {
    await addFile('src/first.ts', body('f', 10));
    await addFile('src/a.ts', body('l', 40));
    setTopic([
      { topicId: 't', rel: 'src/first.ts', role: 'entry' },
      { topicId: 't', rel: 'src/a.ts', role: 'core' },
    ]);
    const r = flowCode(store, 't', { budget: 1700 });
    expect(r.handed).toHaveLength(2);
    const to = r.handed[1].to;
    expect(to).toBeGreaterThan(5);
    expect(to).toBeLessThan(40);
    expect(r.text).toContain(`lines ${to + 1}-40 of 40`);
  });

  it("hands a file larger than the writer's budget as an outline of path, size and definitions", async () => {
    await addFile('src/a.ts', body('l', 4000, 60), {
      symbols: [
        [1, 1000],
        [1001, 2000],
        [2001, 4000],
      ],
    });
    await addFile('src/b.ts', body('b', 3));
    setTopic([
      { topicId: 't', rel: 'src/a.ts', role: 'entry' },
      { topicId: 't', rel: 'src/b.ts', role: 'core' },
    ]);
    const r = flowCode(store, 't');
    expect(r.handed.map((h) => h.file)).toEqual(['src/b.ts']);
    expect(r.text).not.toContain('l1xx');
    expect(r.text).toMatch(/Not included: src\/a\.ts, 4000 lines, \d+ characters[^\n]*fn0, fn1, fn2/);
    expect(r.text).toContain('read_range');
  });

  it("keeps cutting at a function boundary for a caller with a smaller budget, when the file is within the writer's budget", async () => {
    await addFile('src/a.ts', body('l', 30, 60), {
      symbols: [
        [1, 10],
        [11, 20],
        [21, 30],
      ],
    });
    setTopic([{ topicId: 't', rel: 'src/a.ts', role: 'core' }]);
    const r = flowCode(store, 't', { budget: 1700 });
    expect(r.handed).toEqual([{ file: 'src/a.ts', from: 1, to: 20 }]);
    expect(r.text).toMatch(/Not included[^\n]*src\/a\.ts[^\n]*lines 21-30 of 30/);
  });

  it('lists the files that do not fit at all as not included, and still hands over a later file that fits', async () => {
    await addFile('src/a.ts', body('a', 10));
    await addFile('src/b.ts', body('b', 4, 900));
    await addFile('src/c.ts', body('c', 3));
    setTopic([
      { topicId: 't', rel: 'src/a.ts', role: 'entry' },
      { topicId: 't', rel: 'src/b.ts', role: 'core' },
      { topicId: 't', rel: 'src/c.ts', role: 'support' },
    ]);
    const r = flowCode(store, 't', { budget: 700 });
    expect(r.handed.map((h) => h.file)).toContain('src/a.ts');
    expect(r.handed.map((h) => h.file)).not.toContain('src/b.ts');
    expect(r.handed.map((h) => h.file)).toContain('src/c.ts');
    expect(r.text).toMatch(/Not included: src\/b\.ts, 4 lines/);
  });

  it('counts the files it cannot list, and keeps the code within the budget with many files', async () => {
    for (let i = 0; i < 50; i++) await addFile(`src/f${String(i).padStart(2, '0')}.ts`, body('f', 40, 40));
    setTopic(
      Array.from({ length: 50 }, (_, i) => ({
        topicId: 't',
        rel: `src/f${String(i).padStart(2, '0')}.ts`,
        role: 'core' as const,
      })),
    );
    const r = flowCode(store, 't', { budget: 3000 });
    const code = r.text
      .split('\n')
      .filter((l) => /^\d+: /.test(l))
      .join('\n');
    expect(code.length).toBeLessThanOrEqual(3000);
    expect(r.text).toMatch(/Not included: \d+ more files/);
  });
});

describe('the signature of what a page was written from', () => {
  it('changes with the files and lines handed over and with a file that changed', async () => {
    await addFile('src/a.ts', body('a', 5));
    setTopic([{ topicId: 't', rel: 'src/a.ts', role: 'core' }]);
    const before = codeSignature(store, flowCode(store, 't'));
    expect(codeSignature(store, flowCode(store, 't'))).toBe(before);
    await addFile('src/b.ts', body('b', 5));
    setTopic([
      { topicId: 't', rel: 'src/a.ts', role: 'core' },
      { topicId: 't', rel: 'src/b.ts', role: 'core' },
    ]);
    expect(codeSignature(store, flowCode(store, 't'))).not.toBe(before);
  });
});

describe('the code of the settings page and of the system page', () => {
  it('hands the settings page the files the map named in order, in full, skipping a name the index lacks', async () => {
    await addFile('config/defaults.ts', ['export const RETRIES = 3; // retries', 'export const WAIT = 24;'], {
      comments: [{ startRow: 0, startCol: 24, endRow: 0, endCol: 34 }],
    });
    await addFile('src/other.ts', body('o', 10));
    store.meta.set('map-settings-files', JSON.stringify(['src/other.ts', 'config/none.ts', 'config/defaults.ts']));
    const c = settingsCode(store);
    expect(c.handed.map((h) => h.file)).toEqual(['src/other.ts', 'config/defaults.ts']);
    expect(c.text).toContain('File: config/defaults.ts (2 lines)');
    expect(c.text).not.toContain('// retries');
  });

  it('is empty when the map named no settings files, and keeps to CODE_CHARS', async () => {
    expect(settingsCode(store).text).toBe('');
    await addFile('config/big.ts', body('b', 6000, 40));
    store.meta.set('map-settings-files', JSON.stringify(['config/big.ts']));
    const c = settingsCode(store);
    expect(c.text.length).toBeLessThanOrEqual(CODE_CHARS + 400);
    expect(c.text).toContain('Not included');
  });

  it('hands the system page the build and deployment files first, then the starting points of the functionalities, each once', async () => {
    await addFile('Dockerfile', ['FROM node:24', 'CMD ["node", "main.js"]'], { role: 'config' });
    await addFile('src/main.ts', ['export function start() {}']);
    await addFile('src/second.ts', ['export function second() {}']);
    await addFile('src/core.ts', ['export const x = 1;']);
    store.topics.replaceMap(
      [topic('a'), topic('b')],
      [
        { topicId: 'a', rel: 'src/main.ts', role: 'entry' },
        { topicId: 'a', rel: 'src/core.ts', role: 'core' },
        { topicId: 'b', rel: 'src/main.ts', role: 'entry' },
        { topicId: 'b', rel: 'src/second.ts', role: 'entry' },
      ],
      [],
    );
    const c = systemCode(store);
    expect(c.handed.map((h) => h.file)).toEqual(['Dockerfile', 'src/main.ts', 'src/second.ts']);
    expect(c.text).toContain('FROM node:24');
  });

  it("never hands over a dropped functionality's starting point", async () => {
    await addFile('src/gone.ts', ['export const gone = 1;']);
    store.topics.replaceMap(
      [{ ...topic('g'), status: 'dropped' }],
      [{ topicId: 'g', rel: 'src/gone.ts', role: 'entry' }],
      [],
    );
    expect(systemCode(store).handed).toEqual([]);
  });
});

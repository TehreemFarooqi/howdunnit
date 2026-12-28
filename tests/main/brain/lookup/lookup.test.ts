import { afterEach, describe, expect, it } from 'vitest';
import type { Store } from '../../../../src/main/brain/index/store';
import { Lookup, type Question } from '../../../../src/main/brain/lookup/lookup';
import { banMessages } from '../../../helpers/eslint-ban';
import { rawSql } from '../../../helpers/raw-sql';
import { at, embed, embedPiece, project, vector, type FilePart } from './project';

const open: Store[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});
const made = (...args: Parameters<typeof project>): Store => {
  const s = project(...args);
  open.push(s);
  return s;
};

const ask = (question: string, more: Partial<Question> = {}): Question => ({ question, vector: null, ...more });
const places = (lookup: Lookup, q: Question) => lookup.find(q).map((h) => `${h.rel}:${h.l0}`);

/** Pieces with words of their own, so that the pieces a test is about are not the only ones. */
const filler = (n: number): string[] => Array.from({ length: n }, (_, i) => `const other${i} = shelf(${i});`);

describe('the pieces found for a question', () => {
  it('puts the piece with the rare word before those with the common one', async () => {
    const store = made({
      'a.ts': ['send send send send send the mail'],
      'b.ts': ['send the mail'],
      'c.ts': ['send the mail'],
      'd.ts': ['a drone'],
    });
    const lookup = await Lookup.load(store);
    expect(places(lookup, ask('send by drone'))[0]).toBe('d.ts:1');
  });

  it('counts two words that stand together as a word of their own', async () => {
    const store = made({
      'a.ts': ['context of a request, and later a span of time, context, span'],
      'b.ts': ['class SpanContext {}'],
    });
    const lookup = await Lookup.load(store);
    expect(places(lookup, ask('where is the span context made'))[0]).toBe('b.ts:1');
  });

  it('leads to the lines a question was written about beforehand', async () => {
    const store = made({ 'a.ts': filler(3), 'b.ts': ['q.push(item)', 'q.shift()'] });
    store.entries.replaceProgram([
      { rel: 'b.ts', ...at(1), says: 'Takes the oldest one.', asks: ['what happens to the backlog'], how: 'model' },
    ]);
    const lookup = await Lookup.load(store);
    expect(places(lookup, ask('how is the backlog drained'))[0]).toBe('b.ts:11');
  });

  it('leaves out what a model wrote about a file that changed since', async () => {
    const store = made({ 'a.ts': ['q.shift()'], 'b.ts': ['q.pop()'] });
    const hash = 'the hash it was read at';
    const entry = (rel: string, says: string) => ({ rel, ...at(0), says, asks: [], how: 'model' as const });
    store.entries.put([{ rel: 'a.ts', hash }], [entry('a.ts', 'drains the backlog')]);
    store.entries.put(
      [{ rel: 'b.ts', hash: store.files.fileHash('b.ts') ?? '' }],
      [entry('b.ts', 'takes the newest invoice')],
    );
    const lookup = await Lookup.load(store);
    expect(places(lookup, ask('backlog'))).toEqual([]);
    expect(places(lookup, ask('invoice'))).toEqual(['b.ts:1']);
  });

  it('leaves out what a program found in a file that changed since it was read', async () => {
    const store = made({ 'a.ts': ['q.shift()'] });
    store.entries.put([{ rel: 'a.ts', hash: 'the hash it was read at' }], []);
    store.entries.replaceProgram([
      { rel: 'a.ts', ...at(0), says: 'Nothing uses the backlog.', asks: [], how: 'model' },
    ]);
    const lookup = await Lookup.load(store);
    expect(places(lookup, ask('backlog'))).toEqual([]);
  });

  it('finds by meaning a piece that shares no word with the question', async () => {
    const store = made({ 'a.ts': ['alpha beta', 'gamma delta'] });
    embedPiece(store, 'a.ts', 0, vector(0));
    embedPiece(store, 'a.ts', 1, vector(1));
    const lookup = await Lookup.load(store);
    expect(places(lookup, ask('unrelated wording'))).toEqual([]);
    expect(places(lookup, ask('unrelated wording', { vector: vector(1) }))[0]).toBe('a.ts:11');
  });

  it('gives what was said before a small share: the question comes first', async () => {
    const store = made({
      'a.ts': ['parcel tracking', 'parcel label', 'parcel weight', 'parcel price'],
      'b.ts': ['invoice export'],
    });
    const lookup = await Lookup.load(store);
    const found = places(lookup, ask('what about the parcel', { talk: { text: 'the invoice export', vector: null } }));
    expect(found[0]).toMatch(/^a\.ts/);
    expect(found).toContain('b.ts:1');
  });

  it('keeps pieces that fit equally well in the order of path and line', async () => {
    const store = made({ 'b.ts': ['same words', 'same words'], 'a.ts': ['same words', 'same words'] });
    const lookup = await Lookup.load(store);
    expect(places(lookup, ask('same words'))).toEqual(['a.ts:1', 'a.ts:11', 'b.ts:1', 'b.ts:11']);
  });

  it('holds no test pieces', async () => {
    const store = made({ 'a.test.ts': [{ text: 'drone delivery', kind: 'test' }], 'a.ts': ['drone'] });
    const lookup = await Lookup.load(store);
    expect(lookup.size).toBe(1);
  });

  it('gives the places whose sentences mean nearly the same, each once', async () => {
    const store = made({ 'a.ts': ['one two', 'three four'] });
    const entry = (ord: number, says: string, asks: string[]) => ({
      rel: 'a.ts',
      ...at(ord),
      says,
      asks,
      how: 'model' as const,
    });
    store.entries.replaceProgram([entry(0, 'first', ['first?']), entry(1, 'second', [])]);
    embed(store, [
      ['first', vector(0, 5)],
      ['first?', vector(0)],
      ['second', vector(1)],
    ]);
    const lookup = await Lookup.load(store);
    expect(lookup.places(ask('x', { vector: vector(0) })).map((p) => p.says)).toEqual(['first', 'second']);
    expect(lookup.places(ask('x'))).toEqual([]);
  });

  it('gives what a program found only while the facts still say it', async () => {
    const store = made({ 'a.ts': ['one two'] });
    const fact = { kind: 'unused' as const, text: 'Nothing else holds it.', rel: 'a.ts', line: 1 };
    store.facts.replaceAll([fact]);
    store.entries.replaceProgram([{ rel: 'a.ts', ...at(0), says: fact.text, asks: [], how: 'program' }]);
    embed(store, [[fact.text, vector(0)]]);
    const found = async () => (await Lookup.load(store)).places(ask('x', { vector: vector(0) })).map((p) => p.says);
    expect(await found()).toEqual([fact.text]);
    // Another file holds the name now: the file of the entry is as it was, the fact is gone.
    store.facts.replaceAll([]);
    expect(await found()).toEqual([]);
  });

  it('stands for the index as it was: the stamp changes with the next write', async () => {
    const store = made({ 'a.ts': ['one'] });
    const lookup = await Lookup.load(store);
    expect(lookup.stamp).toBe(store.lookup.stamp());
    store.entries.replaceProgram([{ rel: 'a.ts', ...at(0), says: 'x', asks: [], how: 'model' }]);
    expect(lookup.stamp).not.toBe(store.lookup.stamp());
  });

  it('is old once the calls are resolved, which a sync does after writing the pieces', async () => {
    const store = made({ 'a.ts': ['one'] });
    const lookup = await Lookup.load(store);
    store.calls.replaceCallEdges([]);
    expect(lookup.stamp).not.toBe(store.lookup.stamp());
  });

  it('gives the event loop back while it loads', async () => {
    const store = made(Object.fromEntries(Array.from({ length: 1_500 }, (_, i) => [`f${i}.ts`, filler(5)])));
    let turns = 0;
    let loading = true;
    const count = (): void => {
      turns++;
      if (loading) setImmediate(count);
    };
    setImmediate(count);
    await Lookup.load(store);
    loading = false;
    expect(turns).toBeGreaterThan(3);
  });

  it('stops loading when told to', async () => {
    const store = made({ 'a.ts': filler(50) });
    await expect(Lookup.load(store, { signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
  });
});

describe('the links followed from the best pieces', () => {
  const linked = (lookup: Lookup, question: string) =>
    lookup
      .find(ask(question))
      .filter((h) => h.why === 'linked')
      .map((h) => h.rel);

  it('reach the caller of what was found', async () => {
    const symbol = (name: string) => ({ name, kind: 'function' as const, startLine: 1, endLine: 5, depth: 0 });
    const store = made(
      { 'a.ts': ['boot() { go() }'], 'b.ts': ['function go() { zeppelin }'] },
      { 'a.ts': [symbol('boot')], 'b.ts': [symbol('go')] },
    );
    const id = (name: string) => Number(rawSql(store, 'SELECT id FROM symbols WHERE name = ?').get(name)!.id);
    rawSql(
      store,
      "INSERT INTO call_edges (src, dst, kind, tier, line, scan) VALUES (?, ?, 'call', 'certain', 1, 0)",
    ).run(id('boot'), id('go'));
    const lookup = await Lookup.load(store);
    expect(linked(lookup, 'zeppelin')).toEqual(['a.ts']);
  });

  it('reach a file that names the one found by its path', async () => {
    const store = made({ 'compose.yml': ['command: ./deploy/start.sh'], 'deploy/start.sh': ['zeppelin'] });
    const lookup = await Lookup.load(store);
    expect(linked(lookup, 'zeppelin')).toEqual(['compose.yml']);
  });

  describe('made from history', () => {
    /** `files` indexed files and `beyond` files of other kinds, all changed by two commits. */
    const history = (files: number, subject = 'send by drone', beyond = 0) => {
      const names = Array.from({ length: files }, (_, i) => `f${i}.ts`);
      const others = Array.from({ length: beyond }, (_, i) => `other${i}.bin`);
      const store = made(Object.fromEntries(names.map((n, i) => [n, [i === 0 ? 'zeppelin' : `unit${i}`]])));
      const commits = ['one', 'two'];
      store.docs.replaceSource(
        'git',
        commits.map((sha) => ({
          kind: 'commit' as const,
          source: 'git',
          locator: sha,
          ts: 1,
          text: `Commit ${sha} (2026-01-01): ${subject}`,
        })),
        commits.flatMap((sha) => [...names, ...others].map((path) => ({ sha, path }))),
      );
      return store;
    };

    it('links files that changed together in small commits', async () => {
      const lookup = await Lookup.load(history(2));
      expect(linked(lookup, 'zeppelin')).toEqual(['f1.ts']);
    });

    it('links files changed together by up to 15 indexed files, however much else the commit held', async () => {
      expect(linked(await Lookup.load(history(15)), 'zeppelin')).toHaveLength(14);
      expect(linked(await Lookup.load(history(2, 'send by drone', 40)), 'zeppelin')).toEqual(['f1.ts']);
      expect(linked(await Lookup.load(history(16)), 'zeppelin')).toEqual([]);
    });

    it('links lines of one commit only if it changed at most 12 files', async () => {
      const lines = async (beyond: number) => {
        const store = made({ 'a.ts': ['zeppelin'], 'b.ts': ['harbour'] });
        const paths = ['a.ts', 'b.ts', ...Array.from({ length: beyond }, (_, i) => `other${i}.bin`)];
        // One commit only: files change together when two commits hold both.
        store.docs.replaceSource(
          'git',
          [],
          paths.map((path) => ({ sha: 'one', path })),
        );
        for (const rel of ['a.ts', 'b.ts'])
          store.lineCommits.replaceOfFile(rel, store.files.fileHash(rel) ?? '', [{ ...at(0), sha: 'one' }]);
        return linked(await Lookup.load(store), 'zeppelin');
      };
      expect(await lines(10)).toEqual(['b.ts']);
      expect(await lines(11)).toEqual([]);
    });

    it('makes no link from commits of routine upkeep', async () => {
      const lookup = await Lookup.load(history(2, 'chore(deps): update all'));
      expect(linked(lookup, 'zeppelin')).toEqual([]);
    });

    it('links lines last written by one commit only if the history holds that commit', async () => {
      const store = made({ 'a.ts': ['zeppelin'], 'b.ts': ['harbour'] });
      for (const rel of ['a.ts', 'b.ts'])
        store.lineCommits.replaceOfFile(rel, store.files.fileHash(rel) ?? '', [{ ...at(0), sha: 'one' }]);
      expect(linked(await Lookup.load(store), 'zeppelin')).toEqual([]);
      store.docs.replaceSource(
        'git',
        [],
        [
          { sha: 'one', path: 'a.ts' },
          { sha: 'one', path: 'b.ts' },
        ],
      );
      expect(linked(await Lookup.load(store), 'zeppelin')).toEqual(['b.ts']);
    });

    it('links lines of a commit that names its files as they were called then', async () => {
      const store = made({ 'a.ts': ['zeppelin'], 'b.ts': ['harbour'] });
      store.docs.replaceSource('git', [], [{ sha: 'one', path: 'before-the-rename.ts' }]);
      for (const rel of ['a.ts', 'b.ts'])
        store.lineCommits.replaceOfFile(rel, store.files.fileHash(rel) ?? '', [{ ...at(0), sha: 'one' }]);
      expect(linked(await Lookup.load(store), 'zeppelin')).toEqual(['b.ts']);
    });
  });
});

describe('each other kind of link', () => {
  const linked = (lookup: Lookup, question: string) =>
    lookup
      .find(ask(question))
      .filter((h) => h.why === 'linked')
      .map((h) => `${h.rel}:${h.l0}`);
  const symbol = (name: string, kind: 'type') => ({ name, kind, startLine: 1, endLine: 10, depth: 0 });

  it('leads from a use of a name to where it is declared, and back', async () => {
    const make = () =>
      made(
        { 'a.ts': ['type Manifest = { zeppelin: 1 }'], 'b.ts': ['const x: Manifest = harbour()'] },
        { 'a.ts': [symbol('Manifest', 'type')] },
      );
    expect(linked(await Lookup.load(make()), 'harbour')).toEqual(['a.ts:1']);
    expect(linked(await Lookup.load(make()), 'zeppelin')).toEqual(['b.ts:1']);
  });

  it('leads between files that share a setting that stands in few places', async () => {
    const store = made({ 'a.ts': ['retryBudget zeppelin'], 'b.ini': ['retry_budget = 3'] });
    expect(linked(await Lookup.load(store), 'zeppelin')).toEqual(['b.ini:1']);
  });
});

describe('the passages of the guide', () => {
  const guide = (
    files: Record<string, Array<string | FilePart>>,
    notes: Array<[string, string, string]>,
    symbols?: Parameters<typeof project>[1],
  ) => {
    const store = made(files, symbols);
    const put = (id: string, title: string, text: string, related: string[] = []) =>
      store.notes.put(
        { id, kind: id === 'system' ? 'system' : 'feature', title, text, links: [], related, status: 'ok', model: '' },
        { now: 1, vocabulary: '', sections: [], snapshotOf: null },
      );
    for (const [id, title, text] of notes) put(id, title, text);
    put(
      'system',
      'The system',
      'An overview.',
      notes.map(([id]) => id),
    );
    return store;
  };

  it('are those that fit, in the order of the guide, with the files they name', async () => {
    const store = guide({ 'src/post.ts': ['x'] }, [
      ['p2', 'Posting', 'Letters leave by drone from `src/post.ts`.'],
      ['p1', 'Billing', 'Invoices go out monthly.'],
      ['settings', 'Settings', '## What can be set\n\nThe drone speed is set in one place.'],
    ]);
    const lookup = await Lookup.load(store);
    const found = lookup.passages(ask('how fast is the drone'));
    expect(found.map((p) => p.chapter)).toEqual(['Posting', 'What can be set']);
    expect(found[0]).toMatchObject({ noteId: 'p2', files: ['src/post.ts'] });
  });

  it('name the files of a settings key and of no test file, as the guide was checked', async () => {
    const declare = (kind: 'key' | 'function', name: string) => ({ name, kind, startLine: 1, endLine: 1, depth: 0 });
    const store = guide(
      { 'conf.yml': ['x'], 'src/post.ts': ['x'], 'src/post.test.ts': ['x'], 'other.ts': ['x'] },
      [['p1', 'Posting', 'Letters leave by drone after `parcelWindow` and `sendParcel`.']],
      {
        'conf.yml': [declare('key', 'parcelWindow')],
        'src/post.ts': [declare('function', 'sendParcel')],
        'src/post.test.ts': [declare('function', 'sendParcel')],
      },
    );
    const lookup = await Lookup.load(store);
    expect(lookup.passages(ask('drone'))[0].files).toEqual(['conf.yml', 'src/post.ts']);
  });

  it('never include why it is this way', async () => {
    const store = guide({}, [
      ['p1', 'Posting', 'Letters leave daily.\n\n## Why it is this way\n\nA drone was chosen over a van.'],
    ]);
    const lookup = await Lookup.load(store);
    expect(
      lookup
        .passages(ask('drone van letters'))
        .map((p) => p.text)
        .join(' '),
    ).not.toMatch(/van/);
  });
});

describe('a project built to be slow', () => {
  // Each of these would take minutes, or run out of memory, if a search over it were not bounded.
  it('loads files made of endless paths, dots and capitals, and large sets of sentences', async () => {
    const long = ['a/'.repeat(4_000), 'a.'.repeat(4_000), 'A'.repeat(8_000), '-a'.repeat(4_000), '//'.repeat(4_000)];
    const store = made(Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`d/f${i}.ts`, long])));
    store.entries.replaceProgram(
      Array.from({ length: 3_000 }, (_, i) => ({
        rel: 'd/f0.ts',
        l0: 1,
        l1: 50,
        says: `sentence ${i} ${'word '.repeat(200)}`,
        asks: [],
        how: 'model' as const,
      })),
    );
    const before = performance.now();
    await Lookup.load(store);
    expect(performance.now() - before).toBeLessThan(20_000);
  }, 60_000);
});

describe('the relevance score of a question against loaded vectors', () => {
  it('returns null when the project holds no vectors', async () => {
    const store = made({ 'a.ts': ['const retries = 5;'] });
    const lookup = await Lookup.load(store);
    expect(lookup.relevance(vector(0))).toBeNull();
  });

  it('returns the highest cosine similarity across piece vectors, key vectors and guide passage vectors', async () => {
    const store = made({ 'a.ts': ['alpha beta', 'gamma delta'] });
    embedPiece(store, 'a.ts', 0, vector(0));
    store.entries.replaceProgram([
      { rel: 'a.ts', ...at(1), says: 'retries five times', asks: ['how many retries'], how: 'model' },
    ]);
    embed(store, [['how many retries', vector(1)]]);
    const lookup = await Lookup.load(store);
    expect(lookup.relevance(vector(0))).toBeCloseTo(1, 5);
    expect(lookup.relevance(vector(1))).toBeCloseTo(1, 5);
    expect(lookup.relevance(vector(2))).toBeCloseTo(0, 5);
  });
});

describe('the layer rules', () => {
  it('keep the lookup away from the file system', async () => {
    const code = "import { readFileSync } from 'node:fs';\n";
    expect(await banMessages('no-restricted-imports', 'src/main/brain/lookup/load.ts', code)).not.toEqual([]);
  });

  it('keep the index from reading the lookup', async () => {
    const code = "import { Lookup } from '../lookup/lookup';\n";
    expect(await banMessages('no-restricted-imports', 'src/main/brain/index/store.ts', code)).not.toEqual([]);
  });
});

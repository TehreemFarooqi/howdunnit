import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CODE_CHARS,
  PLACES_SHOWN,
  foundBy,
  givenEvidence,
  readyOverview,
  small,
} from '../../../../src/main/brain/answer/given';
import { finalizeAnswer } from '../../../../src/main/brain/answer/contract';
import { commitFilesOf, decisionLabeller } from '../../../../src/main/brain/answer/pipeline';
import type { Store } from '../../../../src/main/brain/index/store';
import { Lookup } from '../../../../src/main/brain/lookup/lookup';
import type { Evidence } from '../../../../src/main/brain/retrieve/evidence';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { sourceLines } from '../../../../src/renderer/common/sources';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';
import { embed, project, vector, type FilePart } from '../lookup/project';

const open: Store[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});
const made = (files: Record<string, Array<string | FilePart>>): Store => {
  const s = project(files);
  open.push(s);
  return s;
};

const NONE: Evidence = { documents: [], references: {}, totalChars: 0 };
const base = { links: [], related: [], status: 'ok', model: 'm' };

function notes(store: Store, overview = '## What it is\nA postal service that flies zeppelins.'): void {
  const tree = new NoteTree(store);
  tree.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: overview, ...base }, 1_000);
  tree.attachChild(
    'system',
    {
      id: 'post',
      kind: 'feature',
      title: 'Posting',
      text: '## How it goes\n\nA zeppelin carries the post. See src/post.ts for the loading.',
      ...base,
    },
    2_000,
  );
}

const given = async (store: Store, question: string, history: Evidence = NONE, v: Float32Array | null = null) => {
  const lookup = await Lookup.load(store);
  return givenEvidence(store, {
    projectDir: '/p/harbour',
    found: await foundBy(lookup, store, { question, vector: v }),
    history,
  });
};

const history: Evidence = {
  documents: [
    { id: 'D1', kind: 'history', title: 'Commit aaaaaaa', blocks: [{ id: 'S1', text: 'first' }] },
    {
      id: 'D2',
      kind: 'history',
      title: 'A session',
      blocks: [
        { id: 'S2', text: 'second' },
        { id: 'S3', text: 'third' },
      ],
    },
    { id: 'D3', kind: 'code', title: 'src/rule.ts', blocks: [{ id: 'S4', text: 'commented lines' }] },
  ],
  references: {
    S1: {
      kind: 'history',
      blockId: 'S1',
      sessionId: 'aaaaaaa',
      title: 'c',
      date: '2026-01-01',
      excerpt: 'first',
      files: ['a.ts'],
    },
    S2: {
      kind: 'history',
      blockId: 'S2',
      sessionId: 's',
      title: 's',
      date: '2026-01-02',
      excerpt: 'second',
      files: ['b.ts'],
    },
    S3: {
      kind: 'history',
      blockId: 'S3',
      sessionId: 's',
      title: 's',
      date: '2026-01-02',
      excerpt: 'third',
      files: ['c.ts', 'b.ts'],
    },
    S4: { kind: 'code', blockId: 'S4', path: 'src/rule.ts', startLine: 1, endLine: 2, date: '2026-01-03' },
  },
  totalChars: 0,
};

const titles = (e: Evidence) => e.documents.map((d) => d.title);

describe('what a question is given', () => {
  const files = {
    'src/post.ts': [{ text: 'send by zeppelin\nand wait', scope: 'class Post' }],
    'src/far.ts': ['const shelf = 1;'],
  };

  it('puts the documents in their order, each block with an id of its own', async () => {
    const store = made(files);
    notes(store);
    const e = await given(store, 'what about the zeppelin?', history);
    expect(titles(e).slice(0, 3)).toEqual([
      'Overview of harbour',
      'Explanations that fit the question',
      'Code and settings',
    ]);
    expect(titles(e).slice(-3)).toEqual([
      "Where the question's words occur in the code and settings (the project's text documents are not read)",
      "From the project's history",
      'src/rule.ts',
    ]);
    const ids = e.documents.flatMap((d) => d.blocks.map((b) => b.id));
    expect(ids).toEqual(ids.map((_, i) => `S${i + 1}`));
    expect(new Set(e.documents.map((d) => d.id)).size).toBe(e.documents.length);
    expect(e.documents[0].cacheable).toBe(true);
    expect(e.documents.slice(1).some((d) => d.cacheable)).toBe(false);
    expect(e.totalChars).toBe(e.documents.flatMap((d) => d.blocks).reduce((n, b) => n + b.text.length, 0));
  });

  it('refers a piece to its lines, a passage to the files it names, the overview to its note, and the count to nothing', async () => {
    const store = made(files);
    notes(store);
    const e = await given(store, 'zeppelin', history);
    const block = (title: string) => e.documents.find((d) => d.title === title)!.blocks[0];
    const ref = (title: string) => e.references[block(title).id];

    expect(block('Code and settings').text).toBe('src/post.ts [1] in class Post\nsend by zeppelin\nand wait');
    expect(ref('Code and settings')).toEqual({
      kind: 'code',
      blockId: block('Code and settings').id,
      path: 'src/post.ts',
      startLine: 1,
      endLine: 10,
      date: '',
    });
    expect(block('Explanations that fit the question').text).toContain('A zeppelin carries the post.');
    expect(ref('Explanations that fit the question')).toMatchObject({
      kind: 'note',
      noteId: 'post',
      title: 'Posting',
      updatedAt: 2_000,
      files: ['src/post.ts'],
    });
    // This overview names no file.
    expect(ref('Overview of harbour')).toEqual({
      kind: 'note',
      blockId: block('Overview of harbour').id,
      noteId: 'system',
      title: 'Overview',
      updatedAt: 1_000,
    });
    expect(ref(titles(e).find((t) => t.startsWith("Where the question's words"))!)).toBeUndefined();
  });

  it('dates a piece by its file as the index read it', async () => {
    const store = made(files);
    store.files.putFile({
      path: '/p/src/post.ts',
      kind: 'repo',
      size: 1,
      mtimeMs: Date.UTC(2026, 0, 5),
      present: true,
      info: '{}',
    });
    const e = await given(store, 'zeppelin');
    const piece = e.documents.find((d) => d.title === 'Code and settings')!.blocks[0];
    expect(e.references[piece.id]).toMatchObject({ date: '2026-01-05' });
  });

  it('packs the history into one document, one block for each thing it was, under its own title', async () => {
    const store = made(files);
    notes(store);
    const e = await given(store, 'zeppelin', history);
    const doc = e.documents.find((d) => d.title === "From the project's history")!;
    expect(doc.blocks.map((b) => b.text)).toEqual(['Commit aaaaaaa\nfirst', 'A session\nsecond\n\nthird']);
    const [one, two] = doc.blocks.map((b) => e.references[b.id]);
    expect(one).toMatchObject({ kind: 'history', blockId: doc.blocks[0].id, sessionId: 'aaaaaaa', files: ['a.ts'] });
    expect(two).toMatchObject({ kind: 'history', sessionId: 's', files: ['b.ts', 'c.ts'] });
    const rule = e.documents.find((d) => d.title === 'src/rule.ts')!;
    expect(e.references[rule.blocks[0].id]).toMatchObject({ kind: 'code', blockId: rule.blocks[0].id });
    expect(Object.keys(e.references).sort()).toEqual(
      e.documents
        .flatMap((d) => d.blocks.map((b) => b.id))
        .filter((id) => e.references[id] !== undefined)
        .sort(),
    );
  });

  const OVERVIEW = [
    '# The whole system',
    '',
    'Post is queued first (`src/post.ts`) and nothing is kept in `src/gone.ts`.',
    '',
    '# The parts',
    '',
    '### Fares',
    'People say: the fare; what it costs',
    'In the code: `countFare`',
    'Files: src/fare.ts, src/gone.ts, Makefile',
    '',
    '### Shelves',
    'People say: the shelf',
    'In the code: `shelf`',
    'Files: src/far.ts',
    '',
    'Sorted as `src\\post.ts` says.',
  ].join('\n');
  const listed = { ...files, 'src/fare.ts': ['count the fare'], Makefile: ['build:'] };

  it('cuts the overview before each part it lists, each block with the files it names and the index holds', () => {
    const store = made(listed);
    notes(store, OVERVIEW);
    const make = () => givenEvidence(store, { projectDir: '/p/harbour', found: null, history: NONE });
    const e = make();
    const [doc] = e.documents;
    expect(doc.cacheable).toBe(true);
    // The words sent are those of the note, with nothing added or lost at a seam.
    expect(doc.blocks.map((b) => b.text).join('')).toBe(OVERVIEW);
    expect(doc.blocks.map((b) => b.text.split('\n', 1)[0])).toEqual(['# The whole system', '### Fares', '### Shelves']);
    expect(doc.blocks.map((b) => e.references[b.id])).toMatchObject(
      [['src/post.ts'], ['src/fare.ts', 'Makefile'], ['src/far.ts', 'src/post.ts']].map((of, i) => ({
        kind: 'note',
        blockId: doc.blocks[i].id,
        noteId: 'system',
        files: of,
      })),
    );
    expect(make()).toEqual(e);

    // An answer that rests on one part shows that part's files and no others.
    const answer = finalizeAnswer({
      raw: 'Fares are counted by the letter.',
      question: 'what does it cost?',
      citedIds: [doc.blocks[1].id],
      evidence: e,
      nativeCitations: true,
    });
    expect(sourceLines(answer.references, true).map((l) => l.path)).toEqual(['src/fare.ts', 'Makefile']);
  });

  it('lists under the first block what the note was linked to when it was written', () => {
    const store = made(listed);
    notes(store);
    new NoteTree(store).put(
      {
        id: 'system',
        kind: 'system',
        parent: null,
        title: 'Overview',
        text: '# The whole system\n\nFares are counted in fare.ts.',
        ...base,
        links: [
          { path: 'src/fare.ts', start: 1, end: 10, section: '' },
          { path: 'src/gone.ts', start: 1, end: 1, section: '' },
        ],
      },
      1_000,
    );
    const e = givenEvidence(store, { projectDir: '/p/harbour', found: null, history: NONE });
    expect(e.references[e.documents[0].blocks[0].id]).toMatchObject({ files: ['src/fare.ts'] });
  });

  it('holds the work on an overview crafted to name files without end', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`src/f${i}.ts`, ['x']]));
    const store = made(many);
    const cites = Array.from({ length: 3_000 }, (_, i) => `\`no/such${i}.ts\``).join(' ');
    const named = Object.keys(many)
      .map((rel) => `\`${rel}\``)
      .join(' ');
    notes(store, `# The parts\n### All\n${named}\n${'### x\n'.repeat(3_000)}${cites}`);
    const asked = vi.spyOn(store.lookup, 'holds');
    const e = givenEvidence(store, { projectDir: '/p/harbour', found: null, history: NONE });
    const [doc] = e.documents;
    expect(doc.blocks.length).toBeLessThanOrEqual(82);
    const refs = doc.blocks.map((b) => e.references[b.id]);
    expect(Math.max(...refs.map((r) => (r.kind === 'note' ? (r.files?.length ?? 0) : 0)))).toBe(12);
    expect(asked.mock.calls.length).toBeLessThanOrEqual(2_000);
  });

  it('asks the index about the files of the overview by an index, so a larger project costs a question no more', () => {
    const store = made(listed);
    notes(store, OVERVIEW);
    const core = (
      store as unknown as { core: { st(sql: string): unknown; db: { prepare(sql: string): { all(): unknown[] } } } }
    ).core;
    const read = vi.spyOn(core, 'st');
    givenEvidence(store, { projectDir: '/p/harbour', found: null, history: NONE });
    const statements = read.mock.calls.map(([sql]) => sql);
    read.mockRestore();
    expect(statements.some((sql) => sql.includes('file_index'))).toBe(true);
    for (const sql of new Set(statements)) {
      const plan = core.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>;
      expect(plan.filter((row) => row.detail.startsWith('SCAN'))).toEqual([]);
    }
  });

  it('makes the blocks of the overview once for a loaded project, ahead of its first question', async () => {
    const store = made(listed);
    notes(store, OVERVIEW);
    const lookup = await Lookup.load(store);
    readyOverview(store, lookup);
    const asked = vi.spyOn(store.lookup, 'holds');
    const ask = () =>
      givenEvidence(store, {
        projectDir: '/p/harbour',
        // Nothing looked up: what is asked of the index is then the overview's own.
        found: { hits: [], passages: [], places: [], counts: '', behind: () => [], from: lookup },
        history: NONE,
      });
    const before = ask();
    expect(asked).not.toHaveBeenCalled();
    expect(before.documents[0].blocks).toHaveLength(3);

    // Written again, the overview is made again, and only once.
    notes(store, OVERVIEW.replace('src/far.ts', 'src/fare.ts'));
    const after = ask();
    expect(after.references[after.documents[0].blocks[2].id]).toMatchObject({ files: ['src/fare.ts', 'src/post.ts'] });
    expect(asked).toHaveBeenCalled();
    asked.mockClear();
    expect(ask()).toEqual(after);
    expect(asked).not.toHaveBeenCalled();
  });

  it('gives the overview whole, and the history, when nothing could be looked up', () => {
    const store = made(files);
    const long = `## What it is\n${'A line about the harbour.\n'.repeat(800)}The end.`;
    notes(store, long);
    const e = givenEvidence(store, { projectDir: '/p/harbour', found: null, history });
    expect(titles(e)).toEqual(['Overview of harbour', "From the project's history", 'src/rule.ts']);
    expect(e.documents[0].blocks[0].text).toBe(long);
  });

  it('cuts an overview that no preparation could have written', () => {
    const store = made(files);
    notes(store, 'x'.repeat(2_000_000));
    const e = givenEvidence(store, { projectDir: '/p/harbour', found: null, history: NONE });
    expect(e.documents[0].blocks[0].text.length).toBeLessThanOrEqual(60_000);
  });

  it('holds the pieces to their room', async () => {
    const piece = (i: number) => `zeppelin ${i}\n${'loading the post into the hold\n'.repeat(150)}`;
    const store = made(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.ts`, [piece(i)]])));
    notes(store);
    const e = await given(store, 'zeppelin');
    const pieces = e.documents.find((d) => d.title === 'Code and settings')!.blocks;
    const chars = pieces.reduce((n, b) => n + b.text.length, 0);
    expect(chars).toBeLessThanOrEqual(CODE_CHARS);
    expect(pieces.length).toBeGreaterThan(3);
    expect(pieces.length).toBeLessThan(12);
  });

  it('tells of other places by their sentence, at most so many, none of them on lines that are shown', async () => {
    const store = made({
      'a.ts': Array.from({ length: 30 }, (_, i) => `zeppelin ${i}\n${'ballast and rope\n'.repeat(400)}`),
    });
    notes(store);
    const says = Array.from({ length: 30 }, (_, i) => `Sentence number ${i}.`);
    store.entries.replaceProgram(
      says.map((s, i) => ({
        rel: 'a.ts',
        l0: i * 10 + 1,
        l1: i * 10 + 10,
        says: s,
        asks: [],
        how: 'model' as const,
      })),
    );
    embed(
      store,
      says.map((s) => [s, vector(0)] as [string, Float32Array]),
    );
    const e = await given(store, 'zeppelin', NONE, vector(0));
    const places = e.documents.find((d) => d.title === 'Other places in the code')!.blocks;
    expect(places).toHaveLength(PLACES_SHOWN);
    const shown = e.documents
      .find((d) => d.title === 'Code and settings')!
      .blocks.map((b) => e.references[b.id])
      .map((r) => (r.kind === 'code' ? r.startLine : 0));
    expect(shown.length).toBeGreaterThan(0);
    for (const p of places) {
      const ref = e.references[p.id];
      expect(ref.kind).toBe('code');
      if (ref.kind !== 'code') continue;
      expect(shown).not.toContain(ref.startLine);
      expect(p.text).toMatch(new RegExp(`^a\\.ts:${ref.startLine}-${ref.endLine}: Sentence number \\d+\\.$`));
    }
  });
});

describe('what was changed and decided about the lines shown', () => {
  it('gives each commit and each decision a block of its own, cited as that commit and that decision are', async () => {
    const store = made({ 'src/post.ts': ['send by zeppelin'] });
    notes(store);
    const sha = 'c'.repeat(40);
    store.docs.replaceSource(
      'git',
      [{ kind: 'commit', source: 'git', locator: sha, ts: 1, text: 'Commit ccccccc (2026-01-01): fly the post' }],
      [{ sha, path: 'src/post.ts' }],
    );
    store.lineCommits.replaceOfFile('src/post.ts', store.files.fileHash('src/post.ts') ?? '', [{ l0: 1, l1: 1, sha }]);
    store.decisions.putDecisions({ id: 'e1', hash: 'h', files: ['src/post.ts'] }, [
      {
        id: 'd1',
        episode: 'e1',
        title: 'Letters go by air',
        statement: 's',
        reason: 'r',
        alternatives: [],
        kind: 'behaviour',
        anchors: [],
        evidence: [],
        status: 'implemented',
        decidedAt: Date.UTC(2026, 0, 2),
        supersededBy: null,
        replaces: null,
        model: 'm',
      },
    ]);
    const lookup = await Lookup.load(store);
    const e = givenEvidence(store, {
      projectDir: '/p/harbour',
      found: await foundBy(lookup, store, { question: 'zeppelin', vector: null }),
      history: NONE,
      labels: { decision: decisionLabeller(store), commitFiles: commitFilesOf(store) },
    });
    const doc = e.documents.find((d) => d.title === 'What was changed and decided about the lines shown')!;
    expect(doc.blocks).toHaveLength(2);
    const [commit, decision] = doc.blocks.map((b) => e.references[b.id]);
    expect(commit).toMatchObject({
      kind: 'history',
      blockId: doc.blocks[0].id,
      sessionId: sha,
      title: 'commit ccccccc',
      files: ['src/post.ts'],
    });
    expect(decision).toMatchObject({
      kind: 'history',
      blockId: doc.blocks[1].id,
      sessionId: 'd1',
      title: 'Letters go by air',
      status: 'implemented',
      date: '2026-01-02',
    });
  });
});

describe('a lookup that is behind the index', () => {
  const load = (i: number) => `zeppelin mooring ${i}\n${'loading the post into the hold\n'.repeat(150)}`;
  const files = {
    'src/secret.ts': ['zeppelin zeppelin zeppelin passphrase hunter2'],
    'src/post.ts': ['send by zeppelin'],
    ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`other${i}.ts`, [`const shelf${i} = ${i};`]])),
  };

  async function behind(store: Store, change: () => void): Promise<Evidence> {
    const lookup = await Lookup.load(store);
    change();
    return givenEvidence(store, {
      projectDir: '/p/harbour',
      found: await foundBy(lookup, store, { question: 'zeppelin passphrase', vector: vector(0) }),
      history: NONE,
    });
  }
  const all = (e: Evidence) => JSON.stringify([e.documents, e.references]);

  it('gives no piece, other place, counted line or commit of a file the index no longer holds', async () => {
    const store = made(files);
    notes(store);
    store.entries.replaceProgram([
      { rel: 'src/secret.ts', l0: 1, l1: 10, says: 'Keeps the passphrase.', asks: [], how: 'model' as const },
    ]);
    embed(store, [['Keeps the passphrase.', vector(0)]]);
    store.lineCommits.replaceOfFile('src/secret.ts', store.files.fileHash('src/secret.ts') ?? '', [
      { l0: 1, l1: 1, sha: 'c'.repeat(40) },
    ]);
    store.docs.replaceSource('git', [
      {
        kind: 'commit',
        source: 'git',
        locator: 'c'.repeat(40),
        ts: 1,
        text: 'Commit ccccccc (2026-01-01): keep the passphrase for the zeppelin',
      },
    ]);
    const before = await behind(store, () => {});
    expect(all(before)).toContain('hunter2');
    expect(all(before)).toContain('src/secret.ts');
    expect(all(before)).toContain('ccccccc');

    const after = await behind(store, () => store.fileTable.deleteFileIndex('/p/src/secret.ts'));
    for (const gone of ['hunter2', 'src/secret.ts', 'Keeps the passphrase', 'ccccccc'])
      expect(all(after)).not.toContain(gone);
    expect(all(after)).toContain('send by zeppelin');
  });

  it('asks the index about no file while the lookup is as new as it', async () => {
    const store = made(files);
    notes(store);
    const held = vi.spyOn(store.lookup, 'holds');
    await behind(store, () => {});
    expect(held).not.toHaveBeenCalled();
  });

  it('keeps a file that only changed until the new lookup is ready', async () => {
    const store = made(files);
    notes(store);
    const e = await behind(store, () =>
      store.fileTable.replaceFileIndex({
        path: '/p/src/post.ts',
        rel: 'src/post.ts',
        lang: 'typescript',
        role: 'code',
        method: 'tree-sitter',
        lines: 10,
        pathTokens: 'src/post.ts',
        symbolTokens: '',
        symbols: [],
        imports: [],
        pieces: [{ ord: 0, l0: 1, l1: 10, kind: 'code', names: [], scope: '', text: 'send by drone' }],
      }),
    );
    expect(all(e)).toContain('send by zeppelin');
  });

  it('names no file the index no longer holds in the list of a passage', async () => {
    const store = made(files);
    notes(store);
    const passage = (e: Evidence) => {
      const block = e.documents.find((d) => d.title === 'Explanations that fit the question')!.blocks[0];
      return e.references[block.id];
    };
    expect(passage(await behind(store, () => {}))).toMatchObject({ files: ['src/post.ts'] });
    const after = passage(await behind(store, () => store.fileTable.deleteFileIndex('/p/src/post.ts')));
    expect(after.kind).toBe('note');
    expect(after).not.toHaveProperty('files');
  });

  it('gives no passage for the names in a file the index no longer holds', async () => {
    const store = made(files);
    notes(store);
    const rel = 'src/mast.ts';
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: 'typescript',
      role: 'code',
      method: 'tree-sitter',
      lines: 2,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports: [],
      pieces: [{ ord: 0, l0: 1, l1: 2, kind: 'code', names: ['mooringMast'], scope: '', text: 'zeppelin passphrase' }],
    });
    new NoteTree(store).attachChild('system', {
      id: 'mast',
      kind: 'feature',
      title: 'Tower',
      text: '## Height\n\nThe mooringMast stands forty metres high.',
      ...base,
    });
    expect(all(await behind(store, () => {}))).toContain('forty metres');
    const after = await behind(store, () => store.fileTable.deleteFileIndex(`/p/${rel}`));
    expect(all(after)).not.toContain('forty metres');
  });

  it('gives the room of a removed file to the next pieces found', async () => {
    const store = made(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}.ts`, [load(i)]])));
    notes(store);
    const count = (e: Evidence) => e.documents.find((d) => d.title === 'Code and settings')!.blocks.length;
    const before = await behind(store, () => {});
    const gone = before.documents.find((d) => d.title === 'Code and settings')!.blocks[0].text.split(' ')[0];
    const after = await behind(store, () => store.fileTable.deleteFileIndex(`/p/${gone}`));
    expect(all(after)).not.toContain(gone);
    expect(count(after)).toBe(count(before));
  });

  it('gives no passage of a note that is gone or dropped', async () => {
    for (const take of [
      (s: Store) => new NoteTree(s).setStatus('post', 'dropped'),
      (s: Store) => new NoteTree(s).clear(),
    ]) {
      const store = made(files);
      notes(store);
      expect(all(await behind(store, () => {}))).toContain('carries the post');
      expect(all(await behind(store, () => take(store)))).not.toContain('carries the post');
    }
  });
});

describe('a piece written small', () => {
  it('drops blank lines, import lists and licence heads, and keeps one space for a step', () => {
    const text = [
      '// Copyright 2026 The Harbour Authors',
      "import { rope } from './rope';",
      'using Harbour.Ropes;',
      '',
      '    class Post {',
      '\t\tsend()   {',
      '            go();',
      '        }',
      '    }',
    ].join('\n');
    expect(small('a.ts', text)).toBe('class Post {\n send() {\n  go();\n }\n}');
  });

  it('keeps those lines in a document', () => {
    expect(small('licence.txt', 'Copyright 2026\nimport nothing')).toBe('Copyright 2026\nimport nothing');
  });

  it('takes no longer over lines made to make a pattern try every way', () => {
    const lines = [
      `import a${' '.repeat(200_000)}!`,
      `import ${'a '.repeat(100_000)}!`,
      `a "${'.'.repeat(200_000)}`,
      `from x${' '.repeat(200_000)}!`,
    ].join('\n');
    const from = performance.now();
    small('a.ts', lines);
    expect(performance.now() - from).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });

  it('takes no longer over many short lines of dots in an open quotation', () => {
    // Each line is short enough to be looked at, and a path with its dot can be cut in as many places as it has dots.
    const lines = Array<string>(20_000)
      .fill(`a "${'.'.repeat(490)}`)
      .join('\n');
    const from = performance.now();
    small('a.ts', lines);
    expect(performance.now() - from).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
  });

  it('drops an import written as a name and a quoted path, and keeps one without a dot', () => {
    expect(small('a.go', 'alias "harbour/v2.1/ropes"\nprint "done"')).toBe('print "done"');
  });
});

describe('what was written before its code last changed', () => {
  const files = { 'src/post.ts': ['send by zeppelin'], 'src/fare.ts': ['count the fare'] };
  const MARK = 'written before its code last changed';

  /** A part with one paragraph on each file, the first of which may have changed since. */
  function guide(store: Store, o: { changed?: boolean; overviewStale?: boolean } = {}): void {
    notes(store);
    const tree = new NoteTree(store);
    tree.attachChild(
      'system',
      {
        id: 'post',
        kind: 'feature',
        title: 'Posting',
        text: '### The load\n\nA zeppelin carries the post.\n\n### The price\n\nA zeppelin fare is counted per letter.',
        ...base,
      },
      2_000,
    );
    const hash = (rel: string): string => store.files.fileHash(rel) ?? '';
    // A heading is no paragraph of its own.
    store.anchors.replaceOfNote('post', [
      { para: 0, rel: 'src/post.ts', hash: o.changed ? 'before' : hash('src/post.ts') },
      { para: 1, rel: 'src/fare.ts', hash: hash('src/fare.ts') },
    ]);
    if (o.changed) tree.setStatus('post', 'stale', 3_000);
    if (o.overviewStale) tree.setStatus('system', 'stale', 3_000);
  }
  const textOf = async (store: Store) => {
    const e = await given(store, 'zeppelin');
    return Object.fromEntries(e.documents.map((d) => [d.title, d.blocks.map((b) => b.text)]));
  };

  it('says so above a passage made from such a paragraph, and above no other', async () => {
    const store = made(files);
    guide(store, { changed: true });
    const passages = (await textOf(store))['Explanations that fit the question'];
    expect(passages.find((t) => t.includes('carries the post'))).toContain(MARK);
    expect(passages.find((t) => t.includes('counted per letter'))).not.toContain(MARK);
  });

  it('says so in one line above the overview while the overview is out of date', async () => {
    const store = made(files);
    guide(store, { overviewStale: true });
    const e = await given(store, 'zeppelin');
    expect(e.references[e.documents[0].blocks[0].id]).toMatchObject({ noteId: 'system', stale: true });
    const [overview] = (await textOf(store))['Overview of harbour'];
    expect(overview.split('\n')[0]).toContain(MARK);
    expect(overview).toContain('A postal service that flies zeppelins.');
  });

  it('adds nothing when nothing is out of date', async () => {
    const plain = made(files);
    guide(plain);
    const all = Object.values(await textOf(plain))
      .flat()
      .join('\n');
    expect(all).not.toContain(MARK);
  });

  it('finds the paragraph of a passage that was cut out of a long one, within the time a question has', async () => {
    const store = made(files);
    guide(store, { changed: true });
    const long = Array.from({ length: 300 }, (_, i) => `The zeppelin makes its stop number ${i} on the way.`).join(' ');
    new NoteTree(store).attachChild(
      'system',
      { id: 'post', kind: 'feature', title: 'Posting', text: `### The load\n\n${long}`, ...base },
      4_000,
    );
    store.anchors.replaceOfNote('post', [{ para: 0, rel: 'src/post.ts', hash: 'before' }]);
    new NoteTree(store).setStatus('post', 'stale', 4_000);
    const lookup = await Lookup.load(store);
    const found = await foundBy(lookup, store, { question: 'zeppelin stop', vector: null });
    const before = performance.now();
    const e = givenEvidence(store, { projectDir: '/p/harbour', found, history: NONE });
    expect(performance.now() - before).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
    const passages = e.documents.find((d) => d.title === 'Explanations that fit the question')!.blocks;
    expect(passages.length).toBeGreaterThan(0);
    for (const b of passages) expect(b.text).toContain(MARK);
  });
});

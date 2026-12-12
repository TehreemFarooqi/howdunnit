import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { MAX_BLOCKS_PER_DOCUMENT, buildEvidence } from '../../../../src/main/brain/retrieve/evidence';
import type { SearchHit } from '../../../../src/main/brain/types';

const root = join(tmpdir(), 'proj');
const claude = join(tmpdir(), 'claude', 'projects', 'p');
const OCT1 = Date.UTC(2026, 9, 1, 10);
let n = 0;

const hit = (h: Pick<SearchHit, 'kind' | 'source' | 'locator' | 'text'> & Partial<SearchHit>): SearchHit => ({
  id: ++n,
  ts: OCT1,
  score: -1,
  ...h,
});
const code = (rel: string, start: number, end: number, body = 'export const x = 1;', extra: Partial<SearchHit> = {}) =>
  hit({
    kind: 'code',
    source: join(root, ...rel.split('/')),
    locator: `L${start}-${end}`,
    text: `File: ${rel} (lines ${start}-${end})\n${body}`,
    ...extra,
  });
const said = (session: string, uuid: string, text: string, extra: Partial<SearchHit> = {}) =>
  hit({ kind: 'message', source: join(claude, `${session}.jsonl`), locator: `${session}#${uuid}`, text, ...extra });

const titles: Record<string, string> = {};
const opts = { projectDir: root, sessionTitle: (s: string) => titles[s] };

describe('buildEvidence', () => {
  it('makes one document per file, with the path and line range of each block', () => {
    const ev = buildEvidence(
      [code('src/queue.ts', 1, 13), code('src/queue.ts', 61, 90), code('src/billing.ts', 1, 5)],
      opts,
    );
    expect(ev.documents.map((d) => [d.id, d.kind, d.title, d.blocks.length])).toEqual([
      ['D1', 'code', 'src/queue.ts', 2],
      ['D2', 'code', 'src/billing.ts', 1],
    ]);
    expect(ev.references.S1).toEqual({
      kind: 'code',
      blockId: 'S1',
      path: 'src/queue.ts',
      startLine: 1,
      endLine: 13,
      date: '2026-10-01',
    });
    expect(ev.references.S2).toMatchObject({ path: 'src/queue.ts', startLine: 61, endLine: 90 });
  });

  it('makes one document per session, with its title, date and the redacted excerpt', () => {
    const file = join(claude, 's1.jsonl');
    titles[file] = 'Choose the job queue design';
    const ev = buildEvidence(
      [
        said('s1', 'u1', 'User: why SKIP LOCKED?'),
        said('s1', 'u2', 'Assistant: workers share Postgres', { ts: OCT1 + 20_000 }),
      ],
      opts,
    );
    expect(ev.documents).toHaveLength(1);
    expect(ev.documents[0]).toMatchObject({
      kind: 'history',
      title: 'Claude Code session: Choose the job queue design',
    });
    expect(ev.references.S1).toEqual({
      kind: 'history',
      blockId: 'S1',
      sessionId: 's1',
      title: 'Choose the job queue design',
      date: '2026-10-01',
      excerpt: 'User: why SKIP LOCKED?',
    });
  });

  it('heads a Cursor chat with Cursor, not Claude Code', () => {
    const source = join(tmpdir(), 'Cursor', 'User', 'globalStorage', 'state.vscdb', 'chat-1');
    titles[source] = 'Retry policy';
    const ev = buildEvidence(
      [hit({ kind: 'message', source, locator: 'chat-1#u1', text: 'User: why five retries?' })],
      opts,
    );
    expect(ev.documents[0].title).toBe('Cursor session: Retry policy');
    expect(ev.documents[0].title).not.toContain('Claude Code');
    expect(ev.documents[0].blocks[0].text).toContain('[Cursor history, message]');
    expect(ev.documents[0].blocks[0].text).not.toContain('Claude Code');
  });

  it('uses a placeholder title when the session has none', () => {
    const ev = buildEvidence([said('abcdef123456', 'u1', 'User: hi')], opts);
    expect(ev.references.S1).toMatchObject({ kind: 'history', title: 'Untitled session abcdef12' });
  });

  it('labels every block with its kind and date, and tells repo files from history', () => {
    const ev = buildEvidence([code('src/a.ts', 1, 3), said('s2', 'u1', 'User: hi')], opts);
    const [a, h] = ev.documents.map((d) => d.blocks[0].text);
    expect(a).toMatch(/repo file.*src\/a\.ts.*2026-10-01/i);
    expect(h).toMatch(/Claude Code history.*2026-10-01/i);
  });

  it('numbers blocks S1, S2, ... across documents, in the order shown, and has a reference for each', () => {
    const ev = buildEvidence(
      [said('s1', 'u1', 'User: a'), code('src/a.ts', 1, 3), code('src/a.ts', 61, 70), said('s1', 'u2', 'User: b')],
      opts,
    );
    const ids = ev.documents.flatMap((d) => d.blocks.map((b) => b.id));
    expect(ids).toEqual(['S1', 'S2', 'S3', 'S4']);
    expect(Object.keys(ev.references).sort()).toEqual(ids);
  });

  it('keeps documents in the order of their best hit', () => {
    const ev = buildEvidence([code('src/b.ts', 1, 2), code('src/a.ts', 1, 2), code('src/b.ts', 61, 62)], opts);
    expect(ev.documents.map((d) => d.title)).toEqual(['src/b.ts', 'src/a.ts']);
  });

  it('stays inside the character budget, keeping the best-ranked hits and never cutting a block', () => {
    const big = 'y'.repeat(900);
    const hits = Array.from({ length: 10 }, (_, i) => code(`src/f${i}.ts`, 1, 20, big));
    const ev = buildEvidence(hits, { ...opts, budgetChars: 3000 });
    expect(ev.totalChars).toBeLessThanOrEqual(3000);
    expect(ev.documents.map((d) => d.title)).toEqual(['src/f0.ts', 'src/f1.ts', 'src/f2.ts']);
    for (const d of ev.documents) for (const b of d.blocks) expect(b.text.endsWith(big)).toBe(true);
  });

  it('caps the blocks of one document', () => {
    const hits = Array.from({ length: 9 }, (_, i) => code('src/big.ts', i * 60 + 1, i * 60 + 60, `part ${i}`));
    expect(buildEvidence(hits, opts).documents[0].blocks).toHaveLength(MAX_BLOCKS_PER_DOCUMENT);
  });

  it('orders the blocks inside a document by position, whatever their rank', () => {
    const ev = buildEvidence(
      [code('src/q.ts', 61, 90, 'ranked first'), code('src/q.ts', 1, 13, 'ranked second')],
      opts,
    );
    expect(ev.documents[0].blocks.map((b) => b.id)).toEqual(['S1', 'S2']);
    expect(ev.references.S1).toMatchObject({ startLine: 1, endLine: 13 });
    expect(ev.references.S2).toMatchObject({ startLine: 61, endLine: 90 });
    expect(ev.documents[0].blocks[1].text).toContain('ranked first');
  });

  it('when a document is over its cap, keeps the first blocks in rank order, not the first by position', () => {
    const hits = Array.from({ length: 9 }, (_, i) =>
      code('src/big.ts', (8 - i) * 60 + 1, (8 - i) * 60 + 60, `part ${i}`),
    );
    const text = buildEvidence(hits, opts)
      .documents[0].blocks.map((b) => b.text)
      .join(' ');
    for (const kept of [0, 1, 2, 3, 4, 5]) expect(text).toContain(`part ${kept}`);
    for (const dropped of [6, 7, 8]) expect(text).not.toContain(`part ${dropped}`);
  });

  it('skips a hit that does not fit and carries on with smaller ones behind it', () => {
    const hits = [
      code('src/a.ts', 1, 2, 'a'.repeat(100)),
      code('src/huge.ts', 1, 2, 'h'.repeat(5000)),
      code('src/b.ts', 1, 2, 'b'.repeat(100)),
    ];
    const ev = buildEvidence(hits, { ...opts, budgetChars: 1000 });
    expect(ev.documents.map((d) => d.title)).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('fits exactly at the budget and drops a hit one character over', () => {
    const hits = [code('src/a.ts', 1, 2, 'a'.repeat(100)), code('src/b.ts', 1, 2, 'b'.repeat(100))];
    const all = buildEvidence(hits, opts).totalChars;
    expect(buildEvidence(hits, { ...opts, budgetChars: all }).documents).toHaveLength(2);
    const tight = buildEvidence(hits, { ...opts, budgetChars: all - 1 });
    expect(tight.documents.map((d) => d.title)).toEqual(['src/a.ts']);
    expect(tight.totalChars).toBeLessThanOrEqual(all - 1);
  });

  it('cuts a history excerpt at 500 characters and marks the cut, leaving the block text whole', () => {
    const long = 'w'.repeat(600);
    const exact = 'x'.repeat(500);
    const ev = buildEvidence([said('s1', 'u1', long), said('s1', 'u2', exact, { ts: OCT1 + 1000 })], opts);
    const refs = Object.values(ev.references) as { excerpt: string }[];
    const cut = refs.find((r) => r.excerpt.startsWith('w'))!;
    expect(cut.excerpt).toBe('w'.repeat(500) + '…');
    expect(refs.find((r) => r.excerpt.startsWith('x'))!.excerpt).toBe(exact);
    expect(ev.documents[0].blocks.some((b) => b.text.endsWith(long))).toBe(true);
  });

  it('turns spaces, non-ASCII letters and backslashes into a forward-slash project-relative path', () => {
    const h = hit({
      kind: 'code',
      source: join(root, 'src', 'café notes.ts'),
      locator: 'L1-4',
      text: 'File: src/café notes.ts (lines 1-4)\nx',
    });
    expect(buildEvidence([h], opts).references.S1).toMatchObject({ path: 'src/café notes.ts' });
  });

  it('drops hits whose file lies outside the project, and hits it cannot place', () => {
    const outside = hit({
      kind: 'code',
      source: join(tmpdir(), 'other', 'secret.ts'),
      locator: 'L1-2',
      text: 'File: x (lines 1-2)\nx',
    });
    const sibling = hit({
      kind: 'code',
      source: join(`${root}-evil`, 'x.ts'),
      locator: 'L1-2',
      text: 'File: x (lines 1-2)\nx',
    });
    const noLines = hit({ kind: 'code', source: join(root, 'a.ts'), locator: 'whatever', text: 'x' });
    expect(buildEvidence([outside, sibling, noLines], opts).documents).toEqual([]);
  });

  it('uses commits and memory notes as evidence, each named by its locator', () => {
    const commit = hit({ kind: 'commit', source: 'git', locator: 'abc1234567', text: 'Fix queue' });
    const memory = hit({
      kind: 'memory',
      source: join(claude, 'memory', 'n.md'),
      locator: 'n.md',
      text: 'Memory note',
    });
    const e = buildEvidence([commit, memory], opts);
    expect(e.documents.map((d) => d.title)).toEqual(['Commit abc1234', 'Memory note: n.md']);
    expect(e.documents[0].blocks[0].text).toContain('commit abc1234');
    expect(e.documents[1].blocks[0].text).toContain('memory n.md');
    expect(Object.values(e.references).map((r) => (r.kind === 'history' ? r.title : ''))).toEqual([
      'commit abc1234',
      'memory n.md',
    ]);
  });
});

describe('neighbouring chunks', () => {
  const chunks = [
    code('src/q.ts', 1, 10, 'first chunk'),
    code('src/q.ts', 11, 20, 'middle chunk'),
    code('src/q.ts', 21, 30, 'last chunk'),
  ];
  const around = (h: SearchHit): SearchHit[] => {
    const i = chunks.findIndex((c) => c.locator === h.locator && c.source === h.source);
    return i < 0 ? [] : [chunks[i - 1], chunks[i + 1]].filter((c): c is SearchHit => c !== undefined);
  };
  const lines = (ev: ReturnType<typeof buildEvidence>): string[] =>
    ev.documents.flatMap((d) => d.blocks.map((b) => b.text.split('\n')[1]));

  it('adds the previous and next chunk after the normal hits', () => {
    const other = code('src/other.ts', 1, 5, 'other hit');
    const ev = buildEvidence([chunks[1], other], { ...opts, neighbours: around });
    expect(ev.documents.map((d) => d.title)).toEqual(['src/q.ts', 'src/other.ts']);
    expect(lines(ev)).toEqual(['first chunk', 'middle chunk', 'last chunk', 'other hit']);
    expect(Object.values(ev.references).map((r) => (r.kind === 'code' ? r.startLine : 0))).toEqual([1, 11, 21, 1]);
  });

  it('never displaces a normal hit: only the neighbours that fit are appended, in hit order', () => {
    const a = code('src/q.ts', 11, 20, 'a'.repeat(100));
    const b = code('src/z.ts', 1, 5, 'b'.repeat(100));
    const room = a.text.length + b.text.length + 80 + 20;
    const small = (k: string) => code('src/q.ts', k === 'p' ? 1 : 21, k === 'p' ? 10 : 30, k.repeat(150));
    const prev = small('p');
    const next = code('src/q.ts', 21, 30, 'n'.repeat(10));
    const ev = buildEvidence([a, b], {
      ...opts,
      budgetChars: room + 60,
      neighbours: (h) => (h === a ? [prev, next] : []),
    });
    // prev (does not fit) is skipped and the walk goes on; next fits.
    expect(ev.documents.map((d) => d.title)).toEqual(['src/q.ts', 'src/z.ts']);
    expect(ev.documents[0].blocks.map((x) => x.text.split('\n')[1])).toEqual(['a'.repeat(100), 'n'.repeat(10)]);
    expect(ev.totalChars).toBeLessThanOrEqual(room + 60);
  });

  it('does not repeat a neighbour that is already a normal hit', () => {
    const ev = buildEvidence([chunks[1], chunks[2]], { ...opts, neighbours: around });
    expect(lines(ev)).toEqual(['first chunk', 'middle chunk', 'last chunk']);
  });

  it('adds one neighbour for the first and for the last chunk', () => {
    expect(lines(buildEvidence([chunks[0]], { ...opts, neighbours: around }))).toEqual(['first chunk', 'middle chunk']);
    expect(lines(buildEvidence([chunks[2]], { ...opts, neighbours: around }))).toEqual(['middle chunk', 'last chunk']);
  });

  it('asks for neighbours of code hits only', () => {
    const asked: string[] = [];
    const ask = (h: SearchHit): SearchHit[] => (asked.push(h.kind), []);
    const commit = hit({ kind: 'commit', source: 'git', locator: 'abc1234567', text: 'Fix queue' });
    const memory = hit({
      kind: 'memory',
      source: join(claude, 'memory', 'n.md'),
      locator: 'n.md',
      text: 'Memory note',
    });
    buildEvidence([said('s1', 'u1', 'User: hi'), commit, memory, chunks[1]], { ...opts, neighbours: ask });
    expect(asked).toEqual(['code']);
  });

  it('Store.codeNeighbours returns exactly the two neighbours of a file with many chunks', () => {
    const store = new Store(':memory:');
    try {
      const f = join(root, 'src', 'many.ts');
      const docs = Array.from({ length: 30 }, (_, i) => ({
        kind: 'code' as const,
        source: f,
        locator: `L${i * 10 + 1}-${i * 10 + 10}`,
        ts: OCT1,
        text: `chunk ${i}`,
      }));
      store.docs.replaceSource(f, docs);
      expect(store.docs.codeNeighbours({ source: f, locator: 'L151-160' }).map((h) => h.text)).toEqual([
        'chunk 14',
        'chunk 16',
      ]);
      expect(store.docs.codeNeighbours({ source: f, locator: 'L999-1000' })).toEqual([]);
    } finally {
      store.close();
    }
  });

  it('Store.codeNeighbours returns the previous and next chunk of the same file from the index, in line order', () => {
    const store = new Store(':memory:');
    try {
      const f = join(root, 'src', 'q.ts');
      const g = join(root, 'src', 'g.ts');
      const doc = (source: string, a: number, b: number) => ({
        kind: 'code' as const,
        source,
        locator: `L${a}-${b}`,
        ts: OCT1,
        text: `File: x (lines ${a}-${b})\n${source}${a}`,
      });
      store.docs.replaceSource(f, [doc(f, 21, 30), doc(f, 1, 10), doc(f, 11, 20), doc(f, 101, 110)]);
      store.docs.replaceSource(g, [doc(g, 11, 20)]);
      const hits = store.docs.search('q', 5);
      expect(hits).toBeDefined();
      const mid = { ...code('src/q.ts', 11, 20), source: f };
      expect(store.docs.codeNeighbours(mid).map((h) => h.locator)).toEqual(['L1-10', 'L21-30']);
      expect(store.docs.codeNeighbours({ ...mid, locator: 'L1-10' }).map((h) => h.locator)).toEqual(['L11-20']);
      expect(store.docs.codeNeighbours({ ...mid, locator: 'L101-110' }).map((h) => h.locator)).toEqual(['L21-30']);
    } finally {
      store.close();
    }
  });
});

describe('Store.sessionTitle', () => {
  it('returns the title of a session, or undefined', () => {
    const store = new Store(':memory:');
    try {
      const source = join(claude, 's9.jsonl');
      store.docs.replaceSource(source, [
        { kind: 'title', source, locator: 's9#title', ts: OCT1, text: 'Session: Fix the build' },
        { kind: 'message', source, locator: 's9#u1', ts: OCT1, text: 'User: hi' },
      ]);
      expect(store.docs.sessionTitle(source)).toBe('Fix the build');
      expect(store.docs.sessionTitle(join(claude, 'none.jsonl'))).toBeUndefined();
    } finally {
      store.close();
    }
  });
});

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildEvidence, NOTE_HEADER } from '../../../../src/main/brain/retrieve/evidence';
import type { NoteNode } from '../../../../src/main/brain/model/note';
import type { SearchHit } from '../../../../src/main/brain/types';

const root = join(tmpdir(), 'proj');
const OCT1 = Date.UTC(2026, 9, 1, 10);
const opts = { projectDir: root, sessionTitle: () => undefined };

const node = (o: Partial<NoteNode> & { id: string }): NoteNode => ({
  kind: 'feature',
  parent: 'system',
  title: `Title ${o.id}`,
  text: '## What it does\nIt does a thing.\n\n## Caveats\nIt may be stale.',
  links: [],
  related: [],
  history: [],
  status: 'ok',
  model: 'm',
  updatedAt: OCT1,
  staleAt: null,
  ...o,
});
const code = (rel: string, body: string): SearchHit => ({
  id: 1,
  ts: OCT1,
  score: -1,
  kind: 'code',
  source: join(root, ...rel.split('/')),
  locator: 'L1-9',
  text: `File: ${rel} (lines 1-9)\n${body}`,
});

describe('buildEvidence with project notes', () => {
  it('makes one document per note, titled "Project note: <title>", one block per ## section', () => {
    const ev = buildEvidence([], {
      ...opts,
      notes: {
        system: node({ id: 'system', kind: 'system', parent: null, title: 'Overview' }),
        features: [node({ id: 'billing', title: 'Billing' })],
      },
    });
    expect(ev.documents.map((d) => [d.kind, d.title, d.blocks.length])).toEqual([
      ['note', 'Project note: Overview', 2],
      ['note', 'Project note: Billing', 2],
    ]);
    const first = ev.documents[1].blocks[0].text;
    expect(first).toContain(NOTE_HEADER);
    expect(first).toContain('## What it does');
    expect(ev.documents[1].blocks[1].text).toContain('## Caveats');
  });

  it('keeps text before the first ## heading as its own block, and ignores ## inside code fences', () => {
    const text = '# Billing\nIntro line.\n\n## One\n```\n## not a heading\n```\n\n## Two\nB';
    const ev = buildEvidence([], { ...opts, notes: { system: null, features: [node({ id: 'b', text })] } });
    const blocks = ev.documents[0].blocks;
    expect(blocks).toHaveLength(3);
    expect(blocks[0].text).toContain('Intro line.');
    expect(blocks[1].text).toContain('## not a heading');
  });

  it('puts the overview first, notes before code, and resolves each block to a note reference', () => {
    const ev = buildEvidence([code('src/a.ts', 'x')], {
      ...opts,
      notes: {
        system: node({ id: 'system', kind: 'system', parent: null, title: 'Overview', updatedAt: OCT1 }),
        features: [node({ id: 'billing', title: 'Billing', updatedAt: OCT1 })],
      },
    });
    expect(ev.documents.map((d) => d.kind)).toEqual(['note', 'note', 'code']);
    expect(ev.documents.map((d) => d.id)).toEqual(['D1', 'D2', 'D3']);
    expect(ev.references.S1).toEqual({
      kind: 'note',
      blockId: 'S1',
      noteId: 'system',
      title: 'Overview',
      updatedAt: OCT1,
    });
    expect(ev.references.S3).toMatchObject({ kind: 'note', noteId: 'billing', title: 'Billing' });
    expect(Object.values(ev.references).filter((r) => r.kind === 'code')).toHaveLength(1);
  });

  it('keeps all notes outside the budget; code shares the budget only with history', () => {
    const big = `## Big
${'o'.repeat(5000)}`;
    const overview = node({ id: 'system', kind: 'system', parent: null, text: big });
    const feature = node({
      id: 'f',
      text: `## F
${'f'.repeat(300)}`,
    });
    const ev = buildEvidence([code('src/a.ts', 'y'.repeat(300))], {
      ...opts,
      budgetChars: 1000,
      notes: { system: overview, features: [feature] },
    });
    expect(ev.documents.map((d) => d.kind)).toEqual(['note', 'note', 'code']);
    expect(ev.totalChars).toBeGreaterThan(300);
    expect(ev.totalChars).toBeLessThanOrEqual(1000);
  });

  it('is unchanged without notes', () => {
    const a = buildEvidence([code('src/a.ts', 'x')], opts);
    const b = buildEvidence([code('src/a.ts', 'x')], { ...opts, notes: { system: null, features: [] } });
    expect(b).toEqual(a);
  });
});

describe('history labels on a note reference', () => {
  const feature = node({
    id: 'f',
    title: 'F',
    history: [
      { type: 'commit', sha: 'a'.repeat(40) },
      { type: 'session', locator: 'gone#1' },
      { type: 'memory', locator: 'm.md' },
    ],
  });
  const historyLabel = (l: { type: string }) =>
    l.type === 'session'
      ? null
      : { label: l.type === 'commit' ? 'aaaaaaa add worker' : 'Memory note m.md', date: '2026-10-01' };

  it('carries the labels it can resolve, bounded to five', () => {
    const ev = buildEvidence([], { ...opts, historyLabel, notes: { system: null, features: [feature] } });
    expect(ev.references.S1).toMatchObject({
      kind: 'note',
      history: [
        { label: 'aaaaaaa add worker', date: '2026-10-01' },
        { label: 'Memory note m.md', date: '2026-10-01' },
      ],
    });
    const many = node({
      id: 'g',
      history: Array.from({ length: 9 }, (_, i) => ({ type: 'commit' as const, sha: `${i}`.repeat(40) })),
    });
    const r = buildEvidence([], { ...opts, historyLabel, notes: { system: null, features: [many] } }).references.S1;
    expect(r.kind === 'note' && r.history).toHaveLength(5);
  });

  it('adds no history field when there are none', () => {
    const r = buildEvidence([], { ...opts, historyLabel, notes: { system: null, features: [node({ id: 'x' })] } })
      .references.S1;
    expect('history' in r).toBe(false);
  });
});

describe('notes outside the budget, cached as a block', () => {
  const overview = node({ id: 'system', kind: 'system', parent: null, title: 'Overview' });
  const feats = Array.from({ length: 12 }, (_, i) =>
    node({
      id: `f${String(i).padStart(2, '0')}`,
      title: `Feature ${i}`,
      text: `## What it does\n${'x'.repeat(4000)}\n\n## Caveats\nStale.`,
    }),
  );

  it('keeps every feature note whatever the budget, and the budget applies to code and history only', () => {
    const ev = buildEvidence([code('src/a.ts', 'y'.repeat(300))], {
      ...opts,
      budgetChars: 1000,
      notes: { system: overview, features: feats },
    });
    expect(ev.documents.filter((d) => d.kind === 'note')).toHaveLength(13);
    expect(ev.documents.map((d) => d.kind).at(-1)).toBe('code');
    expect(ev.totalChars).toBeLessThanOrEqual(1000);
    const codeDoc = ev.documents.at(-1)!;
    expect(codeDoc.blocks[0].text).toContain('y'.repeat(300));
  });

  it('marks only the last note document cacheable', () => {
    const ev = buildEvidence([code('src/a.ts', 'y')], { ...opts, notes: { system: overview, features: feats } });
    const marked = ev.documents.filter((d) => d.cacheable);
    expect(marked).toHaveLength(1);
    expect(marked[0]).toBe(ev.documents.filter((d) => d.kind === 'note').at(-1));
    const overviewOnly = buildEvidence([], { ...opts, notes: { system: overview, features: [] } });
    expect(overviewOnly.documents.filter((d) => d.cacheable)).toHaveLength(1);
    expect(buildEvidence([code('src/a.ts', 'y')], opts).documents.some((d) => d.cacheable)).toBe(false);
  });

  it('renders the notes byte-identically across two different questions', () => {
    const notePart = (hits: SearchHit[]) =>
      JSON.stringify(
        buildEvidence(hits, { ...opts, notes: { system: overview, features: feats } }).documents.filter(
          (d) => d.kind === 'note',
        ),
      );
    expect(notePart([code('src/a.ts', 'one')])).toBe(notePart([code('src/b.ts', 'two'), code('src/c.ts', 'three')]));
  });

  it('keeps 12 notes of the v0.1 size under about 60k characters', () => {
    const ev = buildEvidence([], { ...opts, notes: { system: overview, features: feats } });
    const chars = ev.documents.flatMap((d) => d.blocks).reduce((n, b) => n + b.text.length, 0);
    console.log(`notes-context chars for 12 features x ~4k + overview: ${chars}`);
    expect(chars).toBeLessThan(60_000);
  });
});

describe('stale notes in evidence', () => {
  const NOV20 = Date.UTC(2026, 10, 20, 9);
  const stale = node({ id: 'billing', title: 'Billing', status: 'stale', staleAt: NOV20 });

  it('labels a stale note in its title, in the first line of each block, and on its reference', () => {
    const ev = buildEvidence([], { ...opts, notes: { system: null, features: [stale] } });
    const label = 'Project note (STALE: code it links to changed on 2026-11-20): Billing';
    expect(ev.documents[0].title).toBe(label);
    for (const b of ev.documents[0].blocks) expect(b.text.split('\n')[0]).toBe(label);
    expect(
      Object.values(ev.references).every((r) => r.kind === 'note' && r.stale === true && r.updatedAt === OCT1),
    ).toBe(true);
  });

  it('drops the date from the label when staleAt is unknown', () => {
    const ev = buildEvidence([], { ...opts, notes: { system: null, features: [{ ...stale, staleAt: null }] } });
    expect(ev.documents[0].title).toBe('Project note (STALE: code it links to changed): Billing');
  });

  it('leaves ok notes unlabelled and without the stale flag', () => {
    const ev = buildEvidence([], { ...opts, notes: { system: null, features: [node({ id: 'b', title: 'Billing' })] } });
    expect(ev.documents[0].title).toBe('Project note: Billing');
    expect(JSON.stringify(ev.references)).not.toContain('stale');
  });
});

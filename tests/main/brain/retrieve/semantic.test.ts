import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import {
  denseTopicOrder,
  fuseRanks,
  sectionKey,
  semanticSections,
  semanticTopics,
} from '../../../../src/main/brain/retrieve/semantic';
import { selectKnowledge } from '../../../../src/main/brain/retrieve/select';
import type { Topic } from '../../../../src/main/brain/model/topic';
import {
  putSectionVectors,
  sectionsWithoutVector,
  syncSectionVectors,
} from '../../../../src/main/brain/understand/section-vectors';
import { fusedTopicHits, topicHits, topicRanking } from '../../../../src/main/brain/understand/topic-search';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { NewNote } from '../../../../src/main/brain/model/note';
import { basis, fakeEmbedder } from '../../../helpers/fake-embedder';
import { rawSql, recordSql } from '../../../helpers/raw-sql';

const open: Store[] = [];
afterEach(() => {
  for (const s of open.splice(0)) {
    try {
      s.close();
    } catch {
      // a test closed it already
    }
  }
});
function fresh(): { store: Store; tree: NoteTree } {
  const store = new Store(':memory:');
  open.push(store);
  const tree = new NoteTree(store);
  tree.put({
    id: 'system',
    kind: 'system',
    parent: null,
    title: 'Overview',
    text: '## What\nA shop.',
    status: 'ok',
    links: [],
    related: [],
    model: 'm',
  });
  return { store, tree };
}
const base = { links: [], related: [], model: 'm', status: 'ok' };
const page = (
  tree: NoteTree,
  n: Pick<NewNote, 'id' | 'kind' | 'title' | 'text'> & { status?: string },
  parent = 'system',
): void => tree.attachChild(parent, { ...base, ...n });
function setMap(store: Store, levels: Record<string, number>, edges: Array<[string, string]> = []): void {
  const topics: Topic[] = Object.entries(levels).map(([id, importance]) => ({
    id,
    kind: 'functionality',
    parent: null,
    title: id,
    summary: '',
    importance,
    aliases: [],
    depth: 1,
    status: 'written',
    updatedAt: 0,
  }));
  store.topics.replaceMap(
    topics,
    [],
    edges.map(([src, dst]) => ({ src, dst, kind: 'related' as const })),
  );
}
const M = 'fake-model';
/** Stores the given vector for the first section of a page (or all sections when the note has several, the same vector). */
function vec(store: Store, noteId: string, v: Float32Array, model = M): void {
  putSectionVectors(
    store,
    model,
    sectionsWithoutVector(store, model)
      .filter((r) => r.noteId === noteId)
      .map((r) => ({ noteId, key: r.key, text: r.text, vec: v })),
  );
}

describe('fuseRanks', () => {
  it('sums 1 / (k + position) over the lists', () => {
    // a: 1/61 + 1/62 ; b: 1/62 + 1/61 ; c: 1/63 ; d: 1/63. The ties fall back to id order.
    expect(
      fuseRanks([
        ['a', 'b', 'c'],
        ['b', 'a', 'd'],
      ]),
    ).toEqual(['a', 'b', 'c', 'd']);
    expect(
      fuseRanks([
        ['a', 'x'],
        ['b', 'a'],
      ]),
    ).toEqual(['a', 'b', 'x']);
  });
  it('gives nothing for a missing id, counts a duplicate once, and breaks ties by the given order', () => {
    expect(fuseRanks([['a', 'a', 'a'], ['b']])).toEqual(['a', 'b']);
    expect(fuseRanks([['a', 'b'], []])).toEqual(['a', 'b']);
    expect(fuseRanks([['b'], ['a']])).toEqual(['a', 'b']);
    expect(fuseRanks([['b'], ['a']], (x, y) => (x < y ? 1 : -1))).toEqual(['b', 'a']);
    expect(fuseRanks([])).toEqual([]);
  });
  it('a first place in one list can beat a low place in two lists', () => {
    const low = Array.from({ length: 69 }, (_, i) => `f${i}`);
    // a: 1/61 = 0.01639 from one list; b: 2 / (60 + 70) = 0.01538 from two.
    const fused = fuseRanks([['a'], [...low, 'b'], [...low, 'b']]);
    expect(fused.indexOf('a')).toBeLessThan(fused.indexOf('b'));
  });
  it('is sensitive to K = 60 and to 1-based positions', () => {
    // a holds places 1, 1 and 20 in three lists and b holds 4, 5 and 10. With K = 60 b scores higher (by 8e-6); with K = 59, or with 0-based positions, a would.
    const filler = (prefix: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const l1 = ['a', ...filler('x', 2), 'b'];
    const l2 = ['a', ...filler('y', 3), 'b'];
    const l3 = [...filler('z', 9), 'b', ...filler('w', 9), 'a'];
    expect(l1.indexOf('b')).toBe(3);
    expect(l2.indexOf('b')).toBe(4);
    expect(l3.indexOf('b')).toBe(9);
    expect(l3.indexOf('a')).toBe(19);
    const fused = fuseRanks([l1, l2, l3]);
    expect(fused.indexOf('b')).toBeLessThan(fused.indexOf('a'));
  });
  it('treats scores that differ by less than 1e-12 as a tie and sends them to tieBreak', () => {
    // z holds places 1, 2, 7 and a holds 7, 1, 2: the same set of places, added in a different order, so the raw sums differ in the last bit.
    const l1 = ['z', 'p1', 'p2', 'p3', 'p4', 'p5', 'a'];
    const l2 = ['a', 'z'];
    const l3 = ['q1', 'a', 'q2', 'q3', 'q4', 'q5', 'z'];
    const byId = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
    const fused = fuseRanks([l1, l2, l3], byId);
    expect(fused.indexOf('a')).toBeLessThan(fused.indexOf('z'));
    const reversed = fuseRanks([l1, l2, l3], (x, y) => byId(y, x));
    expect(reversed.indexOf('z')).toBeLessThan(reversed.indexOf('a'));
  });
});

describe('denseTopicOrder', () => {
  it('ranks by the best section (max, not sum) and takes the max over several queries', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'one-strong', kind: 'feature', title: 'One', text: '## A\nx' });
    page(tree, { id: 'three-mid', kind: 'feature', title: 'Three', text: '## A\nx\n## B\ny\n## C\nz' });
    setMap(store, { 'one-strong': 3, 'three-mid': 3 });
    vec(store, 'one-strong', basis(0));
    const mid = new Float32Array(384);
    mid[0] = 0.5;
    vec(store, 'three-mid', mid);
    expect(denseTopicOrder(store, M, [basis(0)])).toEqual(['one-strong', 'three-mid']);
    // A second query pointing elsewhere does not lower a topic: the highest score over all queries counts.
    expect(denseTopicOrder(store, M, [basis(5), basis(0)])).toEqual(['one-strong', 'three-mid']);
  });
  it('takes the highest score over the query vectors, not their sum', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'one-query', kind: 'feature', title: 'One', text: '## A\nx' });
    page(tree, { id: 'both-queries', kind: 'feature', title: 'Both', text: '## A\nx' });
    vec(store, 'one-query', basis(0));
    const both = new Float32Array(384);
    both[0] = 0.6;
    both[1] = 0.6;
    vec(store, 'both-queries', both);
    // max: one-query 1 against both-queries 0.6. Sum: 1 against 1.2, which would put both-queries first.
    expect(denseTopicOrder(store, M, [basis(0), basis(1)])).toEqual(['one-query', 'both-queries']);
  });
  it('ranks from vectors given to it, without reading the store for them', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'a', kind: 'feature', title: 'A', text: '## A\nx' });
    expect(denseTopicOrder(store, M, [basis(0)], [{ ownerId: 'a', vec: basis(0) }])).toEqual(['a']);
    expect(denseTopicOrder(store, M, [basis(0)], [])).toEqual([]);
  });
  it('leaves out scores of 0 or less', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'a', kind: 'feature', title: 'A', text: '## A\nx' });
    page(tree, { id: 'b', kind: 'feature', title: 'B', text: '## A\nx' });
    vec(store, 'a', basis(0));
    vec(store, 'b', basis(1));
    expect(denseTopicOrder(store, M, [basis(0)])).toEqual(['a']);
    const neg = basis(0).map((x) => -x);
    rawSql(store, 'DELETE FROM note_section_vectors WHERE note_id = ?').run('a');
    vec(store, 'a', neg);
    expect(denseTopicOrder(store, M, [neg])).toEqual(['a']);
    // Against basis(0) the stored vector of a scores -1 and that of b scores 0: neither is kept.
    expect(denseTopicOrder(store, M, [basis(0)])).toEqual([]);
    expect(denseTopicOrder(store, M, [])).toEqual([]);
  });
  it('orders equal scores by importance, then id', () => {
    const { store, tree } = fresh();
    for (const id of ['a', 'b', 'c']) {
      page(tree, { id, kind: 'feature', title: id, text: '## A\nx' });
      vec(store, id, basis(0));
    }
    setMap(store, { a: 2, b: 5, c: 5 });
    expect(denseTopicOrder(store, M, [basis(0)])).toEqual(['b', 'c', 'a']);
  });
});

describe('semanticSections', () => {
  it('returns section keys best first, each section on its own, and null when it cannot be used', async () => {
    const { store, tree } = fresh();
    page(tree, { id: 'a', kind: 'feature', title: 'A', text: '## One\nalpha stuff\n## Two\nbeta stuff' });
    page(tree, { id: 'b', kind: 'feature', title: 'B', text: '## Only\nbeta things' });
    const e = fakeEmbedder();
    expect(await semanticSections(store, e, ['beta question'])).toBeNull();
    await syncSectionVectors(store, e);
    e.calls.length = 0;
    const got = await semanticSections(store, e, ['about beta']);
    // the second section of page a is found under its own name, not under page a's first section
    expect(got).toEqual(expect.arrayContaining([sectionKey('a', 'Two'), sectionKey('b', 'Only')]));
    expect(got).not.toContain(sectionKey('a', 'One'));
    expect(e.calls.map((c) => c.kind)).toEqual(['query']);
    expect(await semanticSections(store, e, ['about alpha'])).toEqual([sectionKey('a', 'One')]);
    expect(await semanticSections(store, e, ['123', ''])).toBeNull();
    expect(
      await semanticSections(store, { ...e, embed: () => Promise.reject(new Error('boom')) }, ['beta']),
    ).toBeNull();
  });
});

describe('semanticTopics', () => {
  function synced(): { store: Store; e: ReturnType<typeof fakeEmbedder> } {
    const { store, tree } = fresh();
    page(tree, { id: 'a', kind: 'feature', title: 'A', text: '## What\nalpha stuff' });
    page(tree, { id: 'b', kind: 'feature', title: 'B', text: '## What\nbeta stuff' });
    return { store, e: fakeEmbedder() };
  }
  it('returns null when the vectors are incomplete', async () => {
    const { store, e } = synced();
    expect(await semanticTopics(store, e, ['alpha question'])).toBeNull();
  });
  it('ranks topics, embedding each text as a query', async () => {
    const { store, e } = synced();
    await syncSectionVectors(store, e);
    e.calls.length = 0;
    expect(await semanticTopics(store, e, ['about alpha', 'and also beta'])).toEqual(['a', 'b']);
    expect(e.calls.map((c) => c.kind)).toEqual(['query', 'query']);
  });
  it('returns null for texts without letters, and when the embedder rejects', async () => {
    const { store, e } = synced();
    await syncSectionVectors(store, e);
    expect(await semanticTopics(store, e, ['123 ... 456', ''])).toBeNull();
    expect(await semanticTopics(store, e, [])).toBeNull();
    const bad = { ...e, embed: () => Promise.reject(new Error('boom')) };
    expect(await semanticTopics(store, bad, ['alpha'])).toBeNull();
  });
  it('returns null, and does not reject, when the store is closed between the await and the read', async () => {
    const { store, e } = synced();
    await syncSectionVectors(store, e);
    const closing = {
      ...e,
      embed: async (t: string, k: 'query' | 'passage') => {
        store.close();
        return e.embed(t, k);
      },
    };
    await expect(semanticTopics(store, closing, ['alpha'])).resolves.toBeNull();
  });
  it('decodes the vectors once per call', async () => {
    const { store, e } = synced();
    await syncSectionVectors(store, e);
    const sql = recordSql(store);
    await semanticTopics(store, e, ['about alpha']);
    expect(sql.filter((s) => /SELECT\s+note_id,\s*vec\b/i.test(s))).toHaveLength(1);
  });
});

describe('fusedTopicHits', () => {
  function projectNotes(): Store {
    const { store, tree } = fresh();
    page(tree, { id: 'a', kind: 'feature', title: 'Invoices', text: '## What\nInvoices are posted to the ledger.' });
    page(tree, { id: 'b', kind: 'feature', title: 'Refunds', text: '## What\nMoney goes back to customers.' });
    page(tree, { id: 'c', kind: 'feature', title: 'Shipping', text: '## What\nParcels leave the warehouse.' });
    setMap(store, { a: 3, b: 3, c: 3 });
    return store;
  }
  it('equals topicHits for null and for an empty list', () => {
    const store = projectNotes();
    const t = 'invoices posted to the ledger';
    expect(fusedTopicHits(store, t, null)).toEqual(topicHits(store, t));
    expect(fusedTopicHits(store, t, [])).toEqual(topicHits(store, t));
    expect(topicRanking(store, t).slice(0, 2)).toEqual(topicHits(store, t));
  });
  it('returns a topic the keywords miss but meaning ranks first', () => {
    const store = projectNotes();
    expect(topicHits(store, 'zzzz qqqq')).toEqual([]);
    expect(fusedTopicHits(store, 'zzzz qqqq', ['c', 'b'])).toEqual([
      { id: 'c', title: 'Shipping' },
      { id: 'b', title: 'Refunds' },
    ]);
  });
  it('fuses with the keyword ranking, ignores an unknown id, and returns at most 2', () => {
    const store = projectNotes();
    const t = 'invoices posted to the ledger';
    expect(fusedTopicHits(store, t, ['nope', 'c', 'a', 'b']).map((h) => h.id)).toEqual(['a', 'c']);
    expect(fusedTopicHits(store, t, ['nope'])).toEqual(topicHits(store, t));
    expect(fusedTopicHits(store, t, ['b', 'c', 'a'])).toHaveLength(2);
  });
  it('ignores failed, dropped and unknown ids in the semantic list', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'a', kind: 'feature', title: 'Invoices', text: '## What\nInvoices are posted to the ledger.' });
    page(tree, { id: 'f', kind: 'feature', title: 'Failed', text: '## What\nNothing.', status: 'failed' });
    page(tree, { id: 'd', kind: 'feature', title: 'Dropped', text: '## What\nNothing.', status: 'dropped' });
    page(tree, { id: 'c', kind: 'feature', title: 'Shipping', text: '## What\nParcels leave the warehouse.' });
    setMap(store, { a: 3, c: 3 });
    expect(fusedTopicHits(store, 'zzzz qqqq', ['f', 'd', 'nope', 'c'])).toEqual([{ id: 'c', title: 'Shipping' }]);
    expect(fusedTopicHits(store, 'zzzz qqqq', ['f', 'd', 'nope'])).toEqual(topicHits(store, 'zzzz qqqq'));
  });
  it('never names a page that is not a usable topic page, by keywords or in the fusion', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'c', kind: 'feature', title: 'Shipping', text: '## What\nParcels leave the warehouse.' });
    page(tree, {
      id: 'd',
      kind: 'feature',
      title: 'Dropped',
      text: '## What\nThe ledger of old invoices.',
      status: 'dropped',
    });
    setMap(store, { c: 3 });
    expect(topicRanking(store, 'ledger invoices')).toEqual([]);
    expect(fusedTopicHits(store, 'ledger invoices', ['c']).map((h) => h.id)).toEqual(['c']);
  });
});

describe('selectKnowledge with semantic', () => {
  /** Page ids by meaning; each page counts on its own. */
  function twoTopics(): Store {
    const { store, tree } = fresh();
    page(tree, { id: 'a', kind: 'feature', title: 'A', text: '## What\nledger ledger ledger invoices.' });
    page(tree, { id: 'b', kind: 'feature', title: 'B', text: '## What\nledger once.' });
    page(tree, { id: 'c', kind: 'feature', title: 'C', text: '## What\nnothing shared.' });
    setMap(store, { a: 3, b: 3, c: 3 }, [['b', 'c']]);
    return store;
  }
  it('without semantic nothing changes, and an empty semantic list is the same', () => {
    const store = twoTopics();
    const plain = selectKnowledge(store, 'ledger invoices', {});
    expect(plain.topicIds).toEqual(['a', 'b']);
    expect(selectKnowledge(store, 'ledger invoices', { semantic: [] })).toEqual(plain);
    expect(selectKnowledge(store, 'ledger invoices', { semantic: ['unknown'] })).toEqual(plain);
  });
  it('the fused order can put B first where keywords alone put A first', () => {
    const store = twoTopics();
    expect(selectKnowledge(store, 'ledger invoices', {}).topicIds[0]).toBe('a');
    const fused = selectKnowledge(store, 'ledger invoices', { semantic: ['b', 'a'], activeTopics: ['b'] });
    expect(fused.topicIds).toEqual(['b', 'a']);
  });
  it('in large notes the pages sent follow the fused order, including pages found by one kind of match alone', () => {
    const { store, tree } = fresh();
    // Five pages of about 6,300 characters that matter and ten more that never match: over the 60,000 budget.
    const filler = ' filler'.repeat(900);
    const ballast = Array.from({ length: 10 }, (_, i): [string, string] => [`z${i}`, 'nothing.']);
    const specs: Array<[string, string]> = [
      ['a', 'ledger ledger ledger invoices.'],
      ['a2', 'ledger ledger invoices.'],
      ['a3', 'ledger invoices.'],
      ['b', 'nothing shared.'],
      ['d', 'plain.'],
      ...ballast,
    ];
    for (const [id, words] of specs)
      page(tree, { id, kind: 'feature', title: id.toUpperCase(), text: ['## What', `${words}${filler}`].join('\n') });
    setMap(store, Object.fromEntries(specs.map(([id]) => [id, 3])));
    const ids = (s: { pages: Array<{ id: string }> }): string[] => s.pages.map((p) => p.id);
    const plain = selectKnowledge(store, 'ledger invoices', {});
    expect(plain.perQuestion).toBe(true);
    expect(plain.topicIds).toEqual(['a', 'a2', 'a3']);
    expect(ids(plain)).toEqual(['a', 'a2', 'a3']);
    // Meaning finds the pages b and d, which no keyword matches.
    const fused = selectKnowledge(store, 'ledger invoices', { semantic: ['b', 'd'] });
    expect(fused.perQuestion).toBe(true);
    // Ranked: a and b (first of their lists, a by id), then a2 and d (second), then a3.
    expect(fused.topicIds).toEqual(['a', 'b', 'a2', 'd', 'a3']);
    expect(ids(fused)).toEqual(['a', 'a2', 'a3', 'b', 'd']);
    // The same call again gives the same answer.
    expect(selectKnowledge(store, 'ledger invoices', { semantic: ['b', 'd'] })).toEqual(fused);
  });
  it('does not apply the neighbour boost: a neighbour of an active topic stays out', () => {
    const store = twoTopics();
    // Today: active 'b' boosts its neighbour 'c' into topicIds.
    expect(selectKnowledge(store, 'ledger invoices', { activeTopics: ['b'] }).topicIds).toContain('c');
    expect(selectKnowledge(store, 'ledger invoices', { semantic: ['a'], activeTopics: ['b'] }).topicIds).not.toContain(
      'c',
    );
  });
  it('coverage stays none when the keywords matched nothing, even with semantic topics', () => {
    const store = twoTopics();
    const r = selectKnowledge(store, 'zzzz qqqq', { semantic: ['a', 'b'] });
    expect(r.coverage).toBe('none');
    expect(r.reasons).toEqual(['no-match']);
    expect(r.topicIds).toEqual(['a', 'b']);
  });
});

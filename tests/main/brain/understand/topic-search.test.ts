import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import type { Topic } from '../../../../src/main/brain/model/topic';
import { topicHits } from '../../../../src/main/brain/understand/topic-search';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { NewNote } from '../../../../src/main/brain/model/note';
import { rawSql } from '../../../helpers/raw-sql';
import { tempDir } from '../../../helpers/temp';

const open: Store[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

function fresh(): { store: Store; tree: NoteTree } {
  const store = new Store(join(tempDir('topic-search-'), 'index.db'));
  open.push(store);
  const tree = new NoteTree(store);
  tree.put({
    id: 'system',
    kind: 'system',
    parent: null,
    title: 'Overview',
    text: '## What\nOrders and invoices for a shop. Orders and invoices everywhere.',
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

function setImportance(store: Store, levels: Record<string, number>): void {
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
  store.topics.replaceMap(topics, [], []);
}

describe('topicHits: section matches summed per topic', () => {
  it('a topic with two matching sections beats a topic with one equally matching section', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'a-one', kind: 'feature', title: 'Alpha', text: '## What\nInvoices are posted to the ledger.' });
    page(tree, {
      id: 'b-two',
      kind: 'feature',
      title: 'Beta',
      text: '## What\nInvoices are posted to the ledger.\n## How it works\nInvoices are posted to the ledger.',
    });
    setImportance(store, { 'a-one': 3, 'b-two': 3 });
    expect(topicHits(store, 'invoices posted to the ledger').map((h) => h.id)).toEqual(['b-two', 'a-one']);
  });

  it('with equal matches the more important topic wins', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'a-minor', kind: 'feature', title: 'Alpha', text: '## What\nInvoices are posted to the ledger.' });
    page(tree, {
      id: 'b-central',
      kind: 'feature',
      title: 'Beta',
      text: '## What\nInvoices are posted to the ledger.',
    });
    setImportance(store, { 'a-minor': 2, 'b-central': 5 });
    expect(topicHits(store, 'invoices posted to the ledger').map((h) => h.id)).toEqual(['b-central', 'a-minor']);
  });

  it('a minor page that matches harder by raw score loses to a central page when the weighting says so', () => {
    const { store, tree } = fresh();
    // The side page matches the text in three sections; the central page in one.
    const side = ['What', 'How it works', 'Notes']
      .map((h) => `## ${h}\nRefund invoices are posted to the ledger after the refund.`)
      .join('\n');
    page(tree, { id: 'side-archive', kind: 'feature', title: 'Archive notes', text: side });
    page(tree, {
      id: 'central',
      kind: 'feature',
      title: 'Refunds',
      text: '## What\nRefund invoices are posted to the ledger after the refund.',
    });
    setImportance(store, { 'side-archive': 1, central: 5 });
    const text = 'refund invoices posted to the ledger';
    const raw = new Map<string, number>();
    for (const h of store.notes.searchSections(text, 100))
      raw.set(h.noteId, (raw.get(h.noteId) ?? 0) + Math.max(0, -h.score));
    expect(raw.get('side-archive')!).toBeGreaterThan(raw.get('central')!);
    expect(topicHits(store, text).map((h) => h.id)).toEqual(['central', 'side-archive']);
  });

  it('names the page id and title of a topic page that matches', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'billing', kind: 'feature', title: 'Billing', text: '## What\nChargebacks reverse an invoice.' });
    setImportance(store, { billing: 3 });
    expect(topicHits(store, 'chargebacks reverse an invoice')).toEqual([{ id: 'billing', title: 'Billing' }]);
  });

  it('never returns a failed or dropped page, a row of a kind no build writes, or the overview', () => {
    const { store, tree } = fresh();
    page(tree, {
      id: 'failed-page',
      kind: 'feature',
      title: 'Failed',
      text: '## What\nInvoices invoices invoices ledger.',
      status: 'failed',
    });
    page(tree, {
      id: 'dropped-page',
      kind: 'feature',
      title: 'Dropped',
      text: '## What\nInvoices invoices invoices ledger.',
      status: 'dropped',
    });
    page(tree, {
      id: 'unknown-kind',
      kind: 'deep' as never,
      title: 'Unknown kind',
      text: '## What\nInvoices ledger detail.',
    });
    page(tree, { id: 'good', kind: 'feature', title: 'Good', text: '## What\nInvoices go to the ledger.' });
    setImportance(store, { good: 1 });
    expect(topicHits(store, 'orders and invoices ledger').map((h) => h.id)).toEqual(['good']);
  });

  it('returns at most 2, and an empty list when nothing matches', () => {
    const { store, tree } = fresh();
    for (const id of ['p1', 'p2', 'p3'])
      page(tree, { id, kind: 'feature', title: id, text: '## What\nInvoices are posted to the ledger.' });
    expect(topicHits(store, 'invoices posted to the ledger')).toHaveLength(2);
    expect(topicHits(store, 'zzzz qqqq')).toEqual([]);
  });

  it('finds no topic when no section rows exist: the note text alone is not searched', () => {
    const { store, tree } = fresh();
    page(tree, {
      id: 'billing',
      kind: 'feature',
      title: 'Billing invoices',
      text: '## What\nBilling creates invoices monthly.',
    });
    rawSql(store, 'DELETE FROM note_sections_fts').run();
    expect(store.notes.noteIdsWithSections().size).toBe(0);
    expect(topicHits(store, 'billing creates invoices monthly')).toEqual([]);
  });
});

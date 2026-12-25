import { tempDir } from '../../../helpers/temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { EVIDENCE_KINDS } from '../../../../src/main/brain/retrieve/evidence';
import { SYSTEM_PAGE_MAX_CHARS, lookupNotes } from '../../../../src/main/brain/retrieve/notes';
import { OPENING_CHARS } from '../../../../src/main/brain/understand/guide/notes';
import { PAGE_LIMIT } from '../../../../src/main/brain/understand/page-text';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { NewNote } from '../../../../src/main/brain/model/note';
import { createFixtureProject } from '../../../helpers/fixture-project';

const base = tempDir('notes-lookup-');
let store: Store;
let tree: NoteTree;

const note = (o: Partial<NewNote> & { id: string }): NewNote => ({
  kind: 'feature',
  title: `Title ${o.id}`,
  text: `Body of ${o.id}`,
  links: [],
  related: [],
  status: 'ok',
  model: 'claude-sonnet-5-5',
  ...o,
});
const rels = (hits: { source: string }[], project: string) =>
  hits.map((h) => h.source.slice(project.length + 1).replaceAll(String.fromCharCode(92), '/'));
let project: string;

beforeAll(async () => {
  const fx = createFixtureProject(base);
  project = fx.project;
  const db = join(fx.base, 'i.db');
  await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
  store = new Store(db);
  tree = new NoteTree(store);
  tree.put(
    note({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: '## What it is\nA job service.' }),
  );
  tree.attachChild(
    'system',
    note({ id: 'billing', title: 'Billing invoices', text: '## What it does\nBilling creates invoices every month.' }),
  );
  tree.attachChild(
    'system',
    note({
      id: 'webhooks',
      title: 'Webhook delivery',
      text: '## What it does\nWebhook delivery retries failed callbacks.',
    }),
  );
  tree.attachChild(
    'system',
    note({
      id: 'auth',
      title: 'Login sessions',
      text: '## What it does\nLogin sessions expire after a day. Billing is separate.',
    }),
  );
  tree.attachChild(
    'system',
    note({
      id: 'search',
      title: 'Search index',
      text: '## What it does\nSearch index for billing invoices and webhook delivery.',
    }),
  );
});
afterAll(() => {
  store?.close();
  rmSync(base, { recursive: true, force: true });
});

const kinds = EVIDENCE_KINDS;

describe('lookupNotes', () => {
  it('returns the overview and ALL usable feature notes in stable order (by id), whatever the question', () => {
    const ids = ['auth', 'billing', 'search', 'webhooks'];
    for (const q of ['billing invoices webhook delivery login sessions', 'zebra xylophone quartz', '']) {
      const r = lookupNotes(store, q, { kinds });
      expect(r.system?.id).toBe('system');
      expect(r.features.map((n) => n.id)).toEqual(ids);
    }
  });

  it('does not reorder for a working context: the notes stay byte-stable for caching', () => {
    const plain = lookupNotes(store, 'billing invoices', { kinds });
    const topic = lookupNotes(store, 'billing invoices', { kinds, workingContext: ['webhooks', 'nope', 'system'] });
    expect(topic.features.map((n) => n.id)).toEqual(plain.features.map((n) => n.id));
  });

  it('leaves out the overview when it is missing or failed', () => {
    const s = new Store(':memory:');
    const t = new NoteTree(s);
    t.put(note({ id: 'billing', title: 'Billing', text: 'Billing creates invoices.' }));
    expect(lookupNotes(s, 'billing invoices', { kinds }).system).toBeNull();
    t.put(
      note({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: 'Billing system', status: 'failed' }),
    );
    const r = lookupNotes(s, 'billing invoices', { kinds });
    expect(r.system).toBeNull();
    expect(r.features.map((n) => n.id)).toEqual(['billing']);
    s.close();
  });

  it('skips failed feature notes', () => {
    const s = new Store(':memory:');
    new NoteTree(s).put(note({ id: 'billing', title: 'Billing', text: 'Billing creates invoices.', status: 'failed' }));
    expect(lookupNotes(s, 'billing invoices', { kinds }).features).toEqual([]);
    s.close();
  });

  it('always runs the plain code lane, even when notes match the question', () => {
    const r = lookupNotes(store, 'billing invoices and the queue', { kinds });
    expect(rels(r.hits, project)).toContain('src/queue.ts');
    expect(r.hits.some((h) => h.kind === 'code' || h.kind === 'doc')).toBe(true);
  });

  it('keeps the named file first', () => {
    const r = lookupNotes(store, 'billing invoices in src/queue.ts', { kinds });
    expect(rels(r.hits, project)[0]).toBe('src/queue.ts');
  });

  it.each([
    ['stopwords only', 'the a of and is it'],
    ['FTS syntax', '"" ( ) AND OR NOT NEAR(* ^ - : "unterminated'],
    ['2,000 characters', 'billing '.repeat(250)],
    ['non-English', '請求書 の 送信 Rechnungen überprüfen пожалуйста'],
    ['empty', ''],
  ])('does not throw for %s', (_n, q) => {
    expect(() => lookupNotes(store, q, { kinds })).not.toThrow();
  });
});

describe('history lane with notes', () => {
  it('keeps the history hits next to the code hits when notes exist', () => {
    const r = lookupNotes(store, 'billing invoices and why we chose SKIP LOCKED for the job queue', { kinds });
    expect(r.hits.some((h) => h.kind === 'message' || h.kind === 'summary' || h.kind === 'title')).toBe(true);
    expect(r.hits.some((h) => h.kind === 'code' || h.kind === 'doc')).toBe(true);
  });
});

describe('bounds on the notes layer', () => {
  it('takes every topic page, in id order with no limit on their number, and cuts oversized notes at a line boundary', () => {
    const s = new Store(':memory:');
    const t = new NoteTree(s);
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i} ${'w'.repeat(40)}`).join('\n');
    t.put(note({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: lines(1000) }));
    for (let i = 0; i < 20; i++) t.attachChild('system', note({ id: `f${String(i).padStart(2, '0')}`, text: 'short' }));
    const r = lookupNotes(s, 'anything', { kinds });
    expect(r.features.map((n) => n.id)).toEqual(Array.from({ length: 20 }, (_, i) => `f${String(i).padStart(2, '0')}`));
    expect(r.system!.text.length).toBeLessThanOrEqual(SYSTEM_PAGE_MAX_CHARS);
    // An opening this long and a full page are more than the notes' budget together, so the page is cut beside a short one.
    t.put(note({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: 'short' }));
    t.put(note({ id: 'f03', parent: 'system', text: lines(1000) }));
    const long = lookupNotes(s, 'anything', { kinds }).features[3].text;
    expect(long.length).toBeLessThanOrEqual(PAGE_LIMIT);
    for (const text of [r.system!.text, long]) {
      expect(text.split('\n').every((l) => /^line \d+ w{40}$/.test(l))).toBe(true);
    }
    expect(r.features[0].text).toBe('short');
    s.close();
  });
});

describe('the opening of the guide beside an answer', () => {
  it('is kept whole up to the limit the opening is written within', () => {
    const s = new Store(':memory:');
    const text = `# The whole system\n\n${'The post goes by zeppelin.\n'.repeat(1_400)}The last line.`;
    expect(text.length).toBeLessThan(OPENING_CHARS);
    new NoteTree(s).put(note({ id: 'system', kind: 'system', parent: null, title: 'Overview', text }));
    expect(lookupNotes(s, 'anything', { kinds }).system!.text).toBe(text);
    s.close();
  });
});

describe('lookupNotes with stale and dropped notes', () => {
  it('keeps stale notes in id order, leaves dropped ones out, and renders byte-identically across questions', () => {
    tree.setStatus('webhooks', 'stale', Date.UTC(2026, 10, 20));
    tree.setStatus('search', 'dropped');
    const a = lookupNotes(store, 'billing invoices', { kinds });
    const b = lookupNotes(store, 'login sessions', { kinds });
    expect(a.features.map((f) => f.id)).toEqual(['auth', 'billing', 'webhooks']);
    expect(a.features.find((f) => f.id === 'webhooks')?.status).toBe('stale');
    expect(JSON.stringify(a.features)).toBe(JSON.stringify(b.features));
    tree.setStatus('system', 'dropped');
    expect(lookupNotes(store, 'x', { kinds }).system).toBeNull();
  });
});

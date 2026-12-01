import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareAsk } from '../../../../src/main/brain/answer/pipeline';
import { Store } from '../../../../src/main/brain/index/store';
import { NOTES_BUDGET_CHARS, SYSTEM_PAGE_MAX_CHARS, lookupNotes } from '../../../../src/main/brain/retrieve/notes';
import { buildEvidence } from '../../../../src/main/brain/retrieve/evidence';
import type { Topic } from '../../../../src/main/brain/model/topic';
import { pageRunKey } from '../../../../src/main/brain/understand/page-run';
import { PAGE_LIMIT } from '../../../../src/main/brain/understand/page-text';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { NewNote, NoteNode } from '../../../../src/main/brain/model/note';
import { rawSql } from '../../../helpers/raw-sql';

const base = { links: [], related: [], status: 'ok', model: 'm' };
const topic = (id: string, importance: number): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title: `Topic ${id}`,
  summary: 's',
  importance,
  aliases: [],
  depth: 1,
  status: 'written',
  updatedAt: 0,
});

/** A page of about 4,970 characters: a heading line, a line with the given words, then filler lines. */
const bigText = (words: string): string =>
  `## Summary\n${words}\n${Array.from({ length: 99 }, () => 'y'.repeat(49)).join('\n')}`;
const idOf = (i: number): string => `p${String(i).padStart(2, '0')}`;

let open: Store[] = [];
const fresh = (): { s: Store; t: NoteTree } => {
  const s = new Store(':memory:');
  open.push(s);
  return { s, t: new NoteTree(s) };
};
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of open) s.close();
  open = [];
});

const overview = (t: NoteTree, text = '## Purpose\nA job service.'): void =>
  t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text, ...base });
const page = (t: NoteTree, id: string, text: string, o: Partial<NewNote> = {}): void =>
  t.put({ id, kind: 'feature', parent: 'system', title: `Page ${id}`, text, ...base, ...o });
const longOverview = (): string => `## Purpose\n${'o'.repeat(1480)}`;

/** Big notes: 14 pages of about 4,970 characters each, so 12 of them do not fit beside the overview. */
function bigNotes(words: (i: number) => string = (i) => `kw${String(i).padStart(2, '0')} shared`): {
  s: Store;
  t: NoteTree;
} {
  const b = fresh();
  overview(b.t, longOverview());
  for (let i = 0; i < 14; i++) page(b.t, idOf(i), bigText(words(i)));
  return b;
}
const ids = (r: { features: Array<{ id: string }> }): string[] => r.features.map((n) => n.id);
const total = (r: ReturnType<typeof lookupNotes>): number =>
  (r.system?.text.length ?? 0) + r.features.reduce((a, n) => a + n.text.length, 0);

describe('notes that fit the budget', () => {
  it('sends the overview and every usable page in id order, byte-identical for two questions', () => {
    const { s, t } = fresh();
    overview(t);
    page(t, 'queue', '## Summary\nThe queue holds jobs.');
    page(t, 'billing', '## Summary\nBilling makes invoices.');
    const a = lookupNotes(s, 'how are invoices made');
    const b = lookupNotes(s, 'zebra xylophone');
    expect(a.system?.id).toBe('system');
    expect(ids(a)).toEqual(['billing', 'queue']);
    expect(JSON.stringify({ o: a.system, f: a.features })).toBe(JSON.stringify({ o: b.system, f: b.features }));
    expect(a.perQuestion).toBe(false);
  });

  it('is still whole when the text is exactly at the budget', () => {
    const { s, t } = fresh();
    overview(t, `## Purpose\n${'o'.repeat(100)}`);
    const ovLen = lookupNotes(s, 'x').system!.text.length;
    // Four pages of 12,000 characters and one more make the overview and the pages together exactly the budget.
    for (let i = 0; i < 4; i++) page(t, idOf(i), 'z'.repeat(12_000));
    page(t, idOf(4), 'z'.repeat(NOTES_BUDGET_CHARS - ovLen - 4 * 12_000));
    const r = lookupNotes(s, 'x');
    expect(total(r)).toBe(NOTES_BUDGET_CHARS);
    expect(r.perQuestion).toBe(false);
    expect(r.features).toHaveLength(5);
  });

  it('leaves out failed and dropped pages', () => {
    const { s, t } = fresh();
    overview(t);
    page(t, 'a', '## S\nalpha');
    page(t, 'b', '## S\nbeta', { status: 'failed' });
    page(t, 'c', '## S\ngamma');
    t.setStatus('c', 'dropped');
    expect(ids(lookupNotes(s, 'alpha'))).toEqual(['a']);
  });

  it('keeps a stale page and its stale label', () => {
    const { s, t } = fresh();
    overview(t);
    page(t, 'a', '## S\nalpha');
    t.setStatus('a', 'stale', Date.UTC(2026, 10, 5));
    const r = lookupNotes(s, 'alpha');
    expect(r.features[0].status).toBe('stale');
    const ev = buildEvidence([], { projectDir: 'x', sessionTitle: () => undefined, notes: r });
    expect(ev.documents.map((d) => d.title)).toEqual([
      'Project note: Overview',
      'Project note (STALE: code it links to changed on 2026-11-05): Page a',
    ]);
  });
});

describe('notes larger than the budget', () => {
  it('sends the overview and the matching whole pages in id order, inside the budget', () => {
    const { s } = bigNotes();
    const r = lookupNotes(s, 'kw09 kw03');
    expect(r.perQuestion).toBe(true);
    expect(r.system?.id).toBe('system');
    const got = ids(r);
    expect(got).toContain('p03');
    expect(got).toContain('p09');
    expect([...got].sort()).toEqual(got);
    expect(total(r)).toBeLessThanOrEqual(NOTES_BUDGET_CHARS);
  });

  it('sends only the pages that match, and a different question gets different pages', () => {
    const { s } = bigNotes();
    expect(ids(lookupNotes(s, 'kw02'))).toEqual(['p02']);
    expect(ids(lookupNotes(s, 'kw11 kw05'))).toEqual(['p05', 'p11']);
  });

  it('never cuts a page: each sent page is its stored text, whole', () => {
    const { s, t } = bigNotes();
    const r = lookupNotes(s, 'shared kw13');
    expect(r.features.length).toBeGreaterThan(5);
    expect(r.features.length).toBeLessThan(14);
    for (const n of r.features) expect(n.text).toBe(t.node(n.id)!.text);
    expect(total(r)).toBeLessThanOrEqual(NOTES_BUDGET_CHARS);
    expect(ids(r)).toContain('p13');
  });

  it('skips a page that does not fit and goes on to a smaller one', () => {
    const { s, t } = bigNotes(() => 'alpha beta');
    // Eleven big pages fill most of the budget and a twelfth does not fit; the small page, which scores lowest, still does.
    page(t, 'z-small', '## S\nalpha tiny');
    const r = lookupNotes(s, 'alpha beta');
    expect(ids(r)).toContain('z-small');
    expect(r.features.length).toBeLessThan(15);
    expect(total(r)).toBeLessThanOrEqual(NOTES_BUDGET_CHARS);
    for (const n of r.features) expect(n.text).toBe(t.node(n.id)!.text);
  });

  it('breaks ties by importance, then by id', () => {
    const { s } = bigNotes(() => 'shared');
    s.topics.replaceMap([topic('p00', 1), ...Array.from({ length: 13 }, (_, i) => topic(idOf(i + 1), 3))], [], []);
    // Every section scores alike and not all fit: p00 is the least important and drops out, then the highest ids drop out.
    const got = ids(lookupNotes(s, 'shared'));
    expect(got.length).toBeGreaterThan(3);
    expect(got).toEqual(Array.from({ length: got.length }, (_, i) => idOf(i + 1)));
  });

  it('counts a note with no topic row as importance 3', () => {
    const { s } = bigNotes(() => 'shared');
    // p00 has no topic row (an old note). The others are importance 2, so p00 beats them on the tie.
    s.topics.replaceMap(
      Array.from({ length: 13 }, (_, i) => topic(idOf(i + 1), 2)),
      [],
      [],
    );
    const got = ids(lookupNotes(s, 'shared'));
    expect(got.length).toBeGreaterThan(3);
    expect(got).toEqual(Array.from({ length: got.length }, (_, i) => idOf(i)));
  });

  it('sends the matching sections of each page, not its other sections', () => {
    const { s, t } = fresh();
    overview(t, longOverview());
    const sec = (name: string) => `## ${name}\nquokka ${'y'.repeat(1000)}`;
    const filler = (n: number) => `## C\n${'x'.repeat(n)}`;
    // Every page has a matching section and a long one that does not match: the matching sections of all fourteen fit, the others are left out.
    for (let i = 0; i < 14; i++)
      page(t, idOf(i), i === 13 ? [sec('A'), sec('B'), filler(2900)].join('\n') : [sec('A'), filler(3900)].join('\n'));
    const r = lookupNotes(s, 'quokka');
    expect(ids(r)).toHaveLength(14);
    for (const n of r.features) expect(n.text).not.toContain('## C');
    expect(r.features.find((n) => n.id === 'p13')!.text).toContain('## B');
  });

  it('packs pages one by one, skipping one that does not fit and taking smaller ones after it', () => {
    const { s, t } = bigNotes(); // 'shared' matches every page alike
    const huge = (id: string, size: number): void => {
      page(
        t,
        id,
        ['## S', 'shared', ...Array.from({ length: Math.ceil(size / 50) }, () => 'd'.repeat(49))].join(
          String.fromCharCode(10),
        ),
      );
      // A run record with a 35,000-character limit, so the page is sent as written.
      s.meta.set(pageRunKey(id), JSON.stringify({ pageLimit: 35_000 }));
    };
    for (const n of [1, 2, 3, 4, 5]) huge(`x${n}`, 30_000);
    const r = lookupNotes(s, 'shared');
    expect(ids(r).filter((id) => id.startsWith('x')).length).toBeLessThan(5);
    expect(ids(r).some((id) => id.startsWith('p'))).toBe(true);
    expect(total(r)).toBeLessThanOrEqual(NOTES_BUDGET_CHARS);
    expect(r).not.toHaveProperty('leftOut');
  });

  it('gives the overview and the code lookup for a question that matches nothing', () => {
    const { s } = bigNotes();
    const r = lookupNotes(s, 'zebra xylophone quartz');
    expect(r.system?.id).toBe('system');
    expect(r.features).toEqual([]);
    expect(r.perQuestion).toBe(true);
    expect(r.hits).toEqual([]); // nothing is indexed here; the lookup ran without throwing
  });

  it('caps the overview and each page by kind', () => {
    const { s, t } = bigNotes();
    const lines = (n: number) => Array.from({ length: n }, () => 'w'.repeat(49)).join('\n');
    t.put({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: `## P\n${lines(1000)}`, ...base });
    t.put({ id: 'p00', kind: 'feature', parent: 'system', title: 'Page', text: `## P\nkw00\n${lines(1000)}`, ...base });
    expect(lookupNotes(s, 'kw00').system!.text.length).toBeLessThanOrEqual(SYSTEM_PAGE_MAX_CHARS);
    // With a short overview, so that the page's one long section fits the section budget.
    overview(t);
    const r = lookupNotes(s, 'kw00');
    // These pages have no run record, so they are cut at today's limit.
    expect(r.features.find((n) => n.id === 'p00')!.text.length).toBeLessThanOrEqual(PAGE_LIMIT);
  });

  it('cuts a page at the limit its record keeps, and a page with no record at today’s limit', () => {
    const { s, t } = fresh();
    overview(t);
    const lines = (n: number) => Array.from({ length: n }, () => 'w'.repeat(49)).join('\n');
    page(t, 'none', `## P\nkw\n${lines(600)}`);
    page(t, 'kept', `## P\nkw\n${lines(600)}`);
    s.meta.set(pageRunKey('kept'), JSON.stringify({ pageLimit: 29_000 }));
    const r = lookupNotes(s, 'kw');
    expect(r.features.find((n) => n.id === 'none')!.text.length).toBeLessThanOrEqual(PAGE_LIMIT);
    expect(r.features.find((n) => n.id === 'kept')!.text.length).toBeGreaterThan(PAGE_LIMIT);
  });

  it('chooses a page by its section rows alone: a page with none is not chosen, and the note-level text does not count', () => {
    const { s } = bigNotes();
    rawSql(s, 'DELETE FROM note_sections_fts WHERE note_id = ?').run('p07');
    expect(ids(lookupNotes(s, 'kw07'))).toEqual([]);
    // p05 keeps a section row, but one that says nothing about kw05; its note text still has the word.
    rawSql(s, 'DELETE FROM note_sections_fts WHERE note_id = ?').run('p05');
    rawSql(s, 'INSERT INTO note_sections_fts (note_id, section, title, aliases, body) VALUES (?, ?, ?, ?, ?)').run(
      'p05',
      'Summary',
      'Page p05',
      '',
      'nothing relevant here',
    );
    expect(ids(lookupNotes(s, 'kw05 kw07'))).toEqual([]);
  });

  it('does not send a row of a kind no build writes', () => {
    const { s, t } = bigNotes();
    page(t, 'unwritten-x', '## S\nmarmot', { kind: 'unwritten' as never });
    expect(ids(lookupNotes(s, 'marmot'))).toEqual([]);
  });

  it('makes one section query per question', () => {
    const { s } = bigNotes();
    const sec = vi.spyOn(s.notes, 'searchSections');
    lookupNotes(s, 'kw01 kw02 kw03');
    expect(sec).toHaveBeenCalledTimes(1);
  });
});

describe('the selection fields and the working context', () => {
  it('passes workingContext to the selection and carries topic ids, decisions and coverage', () => {
    const { s } = bigNotes();
    s.topics.replaceMap(
      Array.from({ length: 14 }, (_, i) => topic(idOf(i), 3)),
      [],
      [],
    );
    const r = lookupNotes(s, 'zebra xylophone quartz', { workingContext: ['p05'] });
    // The active topic leads the topics but sends no section: sections are chosen by what the question matches.
    expect(ids(r)).toEqual([]);
    expect(r.topicIds).toEqual(['p05']);
    expect(r.decisions).toEqual([]);
    // The question matched nothing in the notes: not covered.
    expect(r.coverage).toBe('none');
    expect(r.reasons).toEqual(['no-match']);
    const none = lookupNotes(s, 'zebra xylophone quartz');
    expect(none.coverage).toBe('none');
    expect(none.reasons).toEqual(['no-match']);
  });
});

describe('the cache marker', () => {
  it('finds the overview by its identity, and marks nothing when there is none', () => {
    const { s, t } = bigNotes();
    t.setStatus('system', 'failed'); // removing it would remove every page under it
    const noOverview = lookupNotes(s, 'kw03 kw08');
    expect(noOverview.system).toBeNull();
    expect(noOverview.perQuestion).toBe(true);
    const ev = buildEvidence([], { projectDir: 'x', sessionTitle: () => undefined, notes: noOverview });
    expect(ev.documents.map((d) => d.title)).toEqual(['Project note: Page p03', 'Project note: Page p08']);
    expect(ev.documents.some((d) => d.cacheable)).toBe(false);
  });

  const ask = (s: Store, question: string) =>
    prepareAsk(s, { projectDir: 'x', question, model: 'm', maxTokens: 10, nativeCitations: true, notes: {} });

  it('sits after the last page when every page is sent', () => {
    const { s, t } = fresh();
    overview(t);
    page(t, 'a', '## S\nalpha');
    page(t, 'b', '## S\nbeta');
    expect(
      ask(s, 'alpha')
        .request!.documents!.filter((d) => d.cacheable)
        .map((d) => d.title),
    ).toEqual(['Project note: Page b']);
  });

  it('sits after the overview when pages are chosen per question', () => {
    const { s } = bigNotes();
    const r = ask(s, 'kw03 kw08').request!;
    expect(r.documents!.map((d) => d.title)).toEqual([
      'Project note: Overview',
      'Project note: Page p03',
      'Project note: Page p08',
    ]);
    expect(r.documents!.filter((d) => d.cacheable).map((d) => d.title)).toEqual(['Project note: Overview']);
  });

  it('marks the overview when no page matches, and the overview alone is still not a match', () => {
    const { s } = bigNotes();
    const ev = buildEvidence([], {
      projectDir: 'x',
      sessionTitle: () => undefined,
      notes: lookupNotes(s, 'zebra xylophone'),
    });
    expect(ev.documents.map((d) => d.title)).toEqual(['Project note: Overview']);
    expect(ev.documents[0].cacheable).toBe(true);
    expect(ask(s, 'zebra xylophone').request).toBeNull();
  });
});

describe('a match in the system page counts', () => {
  const deployed =
    '## Purpose\nA job service.\n\n## Deployment\nThe service is deployed on Azure Container Apps behind a front door.';
  const ask = (s: Store, question: string) =>
    prepareAsk(s, { projectDir: 'x', question, model: 'm', maxTokens: 10, nativeCitations: true, notes: {} });

  it('answers from the system page when only one of its sections matches, in notes too big to send whole', () => {
    const { s, t } = fresh();
    overview(t, deployed);
    for (let i = 0; i < 14; i++) page(t, idOf(i), bigText(`kw${i} shared`));
    const q = 'Which platform is the service deployed on, Azure Container Apps?';
    expect(lookupNotes(s, q).systemMatch).toBe(true);
    const r = ask(s, q);
    expect(r.request).not.toBeNull();
    expect(r.evidence.documents.map((d) => d.title)).toContain('Project note: Overview');
    expect(r.trace.coverage).not.toBe('none');
  });

  it('does not count a section ranked by meaning alone: with vectors every section is ranked, so it would match every question', () => {
    const { s, t } = fresh();
    overview(t, deployed);
    for (let i = 0; i < 14; i++) page(t, idOf(i), bigText(`kw${i} shared`));
    const notes = { semanticSections: ['system\u0000Deployment', 'system\u0000Purpose'] };
    expect(lookupNotes(s, 'zebra xylophone', notes).systemMatch).toBe(false);
    const r = prepareAsk(s, {
      projectDir: 'x',
      question: 'zebra xylophone',
      model: 'm',
      maxTokens: 10,
      nativeCitations: true,
      notes,
    });
    expect(r.request).toBeNull();
    expect(r.trace.coverage).toBe('none');
  });

  it('still ends early with no call when nothing matches anywhere', () => {
    const { s, t } = fresh();
    overview(t, deployed);
    for (let i = 0; i < 14; i++) page(t, idOf(i), bigText(`kw${i} shared`));
    expect(lookupNotes(s, 'zebra xylophone').systemMatch).toBe(false);
    expect(ask(s, 'zebra xylophone').request).toBeNull();
  });
});

describe('a page reference carries the code files the page was written from', () => {
  it('lists each linked file once, in the page order, so the answer can point at the code', async () => {
    const { buildEvidence: build } = await import('../../../../src/main/brain/retrieve/evidence');
    const page = {
      id: 'billing',
      kind: 'feature',
      parent: 'system',
      title: 'Billing',
      text: '## What it does\nBills monthly.',
      links: [
        { path: 'src/bill.ts', start: 1, end: 9, section: '## What it does' },
        { path: 'src/queue.ts', start: 3, end: 4, section: '## What it does' },
        { path: 'src/bill.ts', start: 20, end: 30, section: '## What it does' },
      ],
      related: [],
      status: 'ok',
      model: 'm',
      history: [],
      updatedAt: 0,
      staleAt: null,
    } as unknown as NoteNode;
    const ev = build([], {
      projectDir: 'x',
      sessionTitle: () => undefined,
      notes: { system: null, features: [page], perQuestion: true },
    });
    const refs = Object.values(ev.references).filter((r) => r.kind === 'note');
    expect(refs.length).toBeGreaterThan(0);
    for (const r of refs) expect(r.kind === 'note' && r.files).toEqual(['src/bill.ts', 'src/queue.ts']);
  });
});

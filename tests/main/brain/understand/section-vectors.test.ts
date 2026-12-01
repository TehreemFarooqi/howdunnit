import { afterEach, describe, expect, it } from 'vitest';
import { EMBED_DIM } from '../../../../src/main/brain/embed/embedder';
import { Store } from '../../../../src/main/brain/index/store';
import {
  dropOtherSectionVectors,
  putSectionVectors,
  sectionText,
  sectionVectors,
  sectionVectorsComplete,
  sectionsWithoutVector,
  syncSectionVectors,
} from '../../../../src/main/brain/understand/section-vectors';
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
const M = 'fake-model';

function seed(): { store: Store; tree: NoteTree } {
  const b = fresh();
  page(b.tree, { id: 'billing', kind: 'feature', title: 'Billing', text: '## What\nalpha text.\n## How\nbeta text.' });
  page(b.tree, { id: 'shipping', kind: 'feature', title: 'Shipping', text: '## Edge\ngamma text.' });
  return b;
}
const listed = (store: Store, model = M) => sectionsWithoutVector(store, model);

describe('storage', () => {
  it('lists the sections of usable pages, with the owning topic, and never the overview', () => {
    const { store } = seed();
    const l = listed(store);
    expect(l.map((r) => [r.noteId, r.section, r.ownerId, r.ownerTitle, r.body])).toEqual([
      ['billing', 'What', 'billing', 'Billing', 'alpha text.'],
      ['billing', 'How', 'billing', 'Billing', 'beta text.'],
      ['shipping', 'Edge', 'shipping', 'Shipping', 'gamma text.'],
    ]);
  });

  it('writes vectors and reads them back equal, with their owner', () => {
    const { store } = seed();
    const rows = listed(store).map((r, i) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(i) }));
    putSectionVectors(store, M, rows);
    expect(listed(store)).toEqual([]);
    const back = sectionVectors(store, M);
    expect(back.map((r) => r.ownerId)).toEqual(['billing', 'billing', 'shipping']);
    expect(back).toHaveLength(3);
    expect(back.map((r) => [...r.vec.keys()].find((k) => r.vec[k] === 1))).toEqual([0, 1, 2]);
    expect(back[0].vec).toBeInstanceOf(Float32Array);
    expect(back[0].vec.length).toBe(EMBED_DIM);
  });

  it('put of a note drops that note only; clear and remove drop theirs', () => {
    const { store, tree } = seed();
    page(tree, { id: 'other', kind: 'feature', title: 'Other', text: '## What\ndelta.' });
    const store2 = () => listed(store).map((r) => r.noteId);
    putSectionVectors(
      store,
      M,
      listed(store).map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
    );
    expect(store2()).toEqual([]);
    page(tree, { id: 'other', kind: 'feature', title: 'Other', text: '## What\ndelta changed.' });
    expect(store2()).toEqual(['other']);
    expect(sectionVectors(store, M)).toHaveLength(3);
    tree.remove('shipping');
    expect(sectionVectors(store, M)).toHaveLength(2);
    const count = () =>
      Number((rawSql(store, 'SELECT COUNT(*) AS n FROM note_section_vectors').get() as { n: number }).n);
    expect(count()).toBe(2);
    tree.clear();
    expect(count()).toBe(0);
  });

  it('keeps a vector for each of two sections that share a name', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'dup', kind: 'feature', title: 'Dup', text: '## Notes\nalpha one.\n## Notes\nbeta two.' });
    const l = listed(store);
    expect(l).toHaveLength(2);
    putSectionVectors(
      store,
      M,
      l.map((r, i) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(i) })),
    );
    expect(sectionVectors(store, M)).toHaveLength(2);
  });

  it('does not return vectors of another model, and drops them on request', () => {
    const { store } = seed();
    putSectionVectors(
      store,
      'old',
      listed(store, 'old').map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
    );
    expect(sectionVectors(store, M)).toEqual([]);
    expect(sectionVectors(store, 'old')).toHaveLength(3);
    expect(listed(store)).toHaveLength(3);
    dropOtherSectionVectors(store, M);
    expect(sectionVectors(store, 'old')).toEqual([]);
  });

  it('ignores failed and dropped pages, and empty sections', () => {
    const { store, tree } = fresh();
    page(tree, { id: 'f', kind: 'feature', title: 'F', text: '## What\nalpha.', status: 'failed' });
    page(tree, { id: 'd', kind: 'feature', title: 'D', text: '## What\nalpha.', status: 'dropped' });
    page(tree, { id: 'ok', kind: 'feature', title: 'Ok', text: '## Empty\n\n## Full\nbeta.' });
    expect(listed(store).map((r) => [r.noteId, r.section])).toEqual([['ok', 'Full']]);
    putSectionVectors(store, M, [
      { noteId: 'ok', key: listed(store)[0].key, text: sectionText('Ok', 'Full', 'beta.'), vec: basis(1) },
    ]);
    // A vector written while the page was usable stops counting once the page is dropped.
    tree.setStatus('ok', 'dropped');
    expect(sectionVectors(store, M)).toEqual([]);
    expect(listed(store)).toEqual([]);
  });

  it('skips a row whose section changed since it was listed', () => {
    const { store, tree } = seed();
    const l = listed(store);
    page(tree, {
      id: 'billing',
      kind: 'feature',
      title: 'Billing',
      text: '## What\nalpha text CHANGED.\n## How\nbeta text.',
    });
    putSectionVectors(
      store,
      M,
      l
        .filter((r) => r.noteId === 'billing')
        .map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
    );
    const back = listed(store).map((r) => r.section);
    // Nothing was stored before the rewrite. The stale What row (made from the old text) is refused; the How row still holds the text it was made from, so it is stored.
    expect(back).toContain('What');
    expect(back).not.toContain('How');
    expect(sectionVectors(store, M)).toHaveLength(1);
  });

  it('refuses a row whose heading was renamed with the same body', () => {
    const { store } = seed();
    const l = listed(store).filter((r) => r.noteId === 'billing');
    // Same bodies, different heading, written without going through put's vector deletion.
    rawSql(store, "UPDATE note_sections_fts SET section = 'Why' WHERE note_id = 'billing' AND section = 'What'").run();
    expect(
      putSectionVectors(
        store,
        M,
        l.map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
      ),
    ).toBe(1);
  });

  it('refuses rows when the owning topic was retitled or fewer sections exist', () => {
    const { store } = seed();
    const all = listed(store);
    const rowsOf = (id: string) =>
      all.filter((r) => r.noteId === id).map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) }));
    rawSql(store, "UPDATE notes SET title = 'Payments' WHERE id = 'billing'").run();
    expect(putSectionVectors(store, M, rowsOf('billing'))).toBe(0);
    rawSql(store, "UPDATE notes SET title = 'Billing' WHERE id = 'billing'").run();
    expect(putSectionVectors(store, M, rowsOf('billing'))).toBe(2);
    // Fewer sections: the second one is gone.
    rawSql(store, "DELETE FROM note_sections_fts WHERE note_id = 'billing' AND section = 'How'").run();
    expect(putSectionVectors(store, M, rowsOf('billing'))).toBe(1);
  });

  it('refuses rows when sections were reordered', () => {
    const { store, tree } = seed();
    const rows = listed(store)
      .filter((r) => r.noteId === 'billing')
      .map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) }));
    page(tree, { id: 'billing', kind: 'feature', title: 'Billing', text: '## How\nbeta text.\n## What\nalpha text.' });
    expect(putSectionVectors(store, M, rows)).toBe(0);
  });

  it("putting a topic page again with a new title makes its own sections lack vectors, and no other page's", () => {
    const { store, tree } = seed();
    putSectionVectors(
      store,
      M,
      listed(store).map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
    );
    expect(listed(store)).toEqual([]);
    page(tree, { id: 'billing', kind: 'feature', title: 'Payments', text: '## What\nalpha text.\n## How\nbeta text.' });
    expect(listed(store).map((r) => r.noteId)).toEqual(['billing', 'billing']);
    expect(listed(store).every((r) => r.ownerTitle === 'Payments')).toBe(true);
  });

  it('putting another topic page or the overview leaves the vectors of unrelated pages', () => {
    const { store, tree } = seed();
    page(tree, { id: 'other', kind: 'feature', title: 'Other', text: '## What\ndelta.' });
    putSectionVectors(
      store,
      M,
      listed(store).map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
    );
    page(tree, { id: 'other', kind: 'feature', title: 'Other', text: '## What\ndelta two.' });
    tree.put({
      id: 'system',
      kind: 'system',
      parent: null,
      title: 'Overview',
      text: '## What\nA shop two.',
      status: 'ok',
      links: [],
      related: [],
      model: 'm',
    });
    expect(listed(store).map((r) => r.noteId)).toEqual(['other']);
  });

  it('throws on a vector of the wrong length, and counts a stored one of the wrong length as lacking and skips it when reading', () => {
    const { store } = seed();
    const l = listed(store);
    expect(() =>
      putSectionVectors(store, M, [{ noteId: l[0].noteId, key: l[0].key, text: l[0].text, vec: new Float32Array(3) }]),
    ).toThrow();
    putSectionVectors(
      store,
      M,
      l.map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
    );
    expect(sectionVectorsComplete(store, M)).toBe(true);
    rawSql(
      store,
      "UPDATE note_section_vectors SET vec = x'00112233' WHERE note_id = 'billing' AND section = '1'",
    ).run();
    expect(listed(store).map((r) => [r.noteId, r.key])).toEqual([['billing', '1']]);
    expect(sectionVectors(store, M)).toHaveLength(2);
    expect(sectionVectorsComplete(store, M)).toBe(false);
  });
});

describe('sectionText', () => {
  it('is the owner title, section and body, cut to 1,500 characters', () => {
    expect(sectionText('Billing', 'What', 'body')).toBe('Billing. What.\nbody');
    expect(sectionText('T', 'S', 'x'.repeat(3000))).toHaveLength(1500);
  });
});

describe('syncSectionVectors', () => {
  it('embeds everything as passages with the owning topic title, then nothing the second time', async () => {
    const { store } = seed();
    const e = fakeEmbedder();
    const r = await syncSectionVectors(store, e);
    expect(r).toEqual({ embedded: 3, left: 0, stopped: false });
    expect(e.calls.every((c) => c.kind === 'passage')).toBe(true);
    expect(e.calls.map((c) => c.text)).toContain(sectionText('Shipping', 'Edge', 'gamma text.'));
    expect(await syncSectionVectors(store, e)).toEqual({ embedded: 0, left: 0, stopped: false });
    expect(e.calls).toHaveLength(3);
  });

  it('stops before the first batch when asked, and after one batch of 16', async () => {
    const { store, tree } = fresh();
    for (let i = 0; i < 40; i++)
      page(tree, {
        id: `p${String(i).padStart(2, '0')}`,
        kind: 'feature',
        title: `P${i}`,
        text: `## What\nalpha ${i}.`,
      });
    const e = fakeEmbedder();
    expect(await syncSectionVectors(store, e, { shouldStop: () => true })).toEqual({
      embedded: 0,
      left: 40,
      stopped: true,
    });
    expect(e.calls).toHaveLength(0);
    let asked = 0;
    const r = await syncSectionVectors(store, e, { shouldStop: () => ++asked > 1 });
    expect(r).toEqual({ embedded: 16, left: 24, stopped: true });
    expect(sectionVectors(store, e.model)).toHaveLength(16);
  });

  it('drops vectors of other models first', async () => {
    const { store } = seed();
    putSectionVectors(
      store,
      'old',
      listed(store, 'old').map((r) => ({ noteId: r.noteId, key: r.key, text: r.text, vec: basis(0) })),
    );
    await syncSectionVectors(store, fakeEmbedder());
    expect(sectionVectors(store, 'old')).toEqual([]);
  });

  it('does not store a vector for a page rewritten while it was being embedded', async () => {
    const { store, tree } = seed();
    const e = fakeEmbedder();
    const slow = {
      ...e,
      embed: async (t: string, k: 'query' | 'passage') => {
        page(tree, { id: 'shipping', kind: 'feature', title: 'Shipping', text: '## Edge\nrewritten.' });
        return e.embed(t, k);
      },
    };
    const r = await syncSectionVectors(store, slow);
    expect(r.embedded).toBe(2);
    expect(sectionVectors(store, e.model)).toHaveLength(2);
    expect(listed(store, e.model).map((x) => x.noteId)).toEqual(['shipping']);
  });

  it('never rejects: an embedder that fails on the 20th call keeps the first batch and reports failed', async () => {
    const { store, tree } = fresh();
    for (let i = 0; i < 40; i++)
      page(tree, {
        id: `p${String(i).padStart(2, '0')}`,
        kind: 'feature',
        title: `P${i}`,
        text: `## What\nalpha ${i}.`,
      });
    const inner = fakeEmbedder();
    let n = 0;
    const flaky = {
      ...inner,
      embed: async (t: string, k: 'query' | 'passage') => {
        if (++n === 20) throw new Error('boom');
        return inner.embed(t, k);
      },
    };
    const r = await syncSectionVectors(store, flaky);
    expect(r).toEqual({ embedded: 16, left: 24, stopped: false, failed: true });
    expect(sectionVectors(store, inner.model)).toHaveLength(16);
    // A later sync finishes the rest.
    expect(await syncSectionVectors(store, inner)).toEqual({ embedded: 24, left: 0, stopped: false });
  });

  it('never rejects: a store that is closed in the middle ends the sync with failed', async () => {
    const { store, tree } = fresh();
    for (let i = 0; i < 20; i++)
      page(tree, {
        id: `p${String(i).padStart(2, '0')}`,
        kind: 'feature',
        title: `P${i}`,
        text: `## What\nalpha ${i}.`,
      });
    const inner = fakeEmbedder();
    let n = 0;
    const closing = {
      ...inner,
      embed: async (t: string, k: 'query' | 'passage') => {
        if (++n === 3) store.close();
        return inner.embed(t, k);
      },
    };
    const r = await syncSectionVectors(store, closing);
    expect(r.failed).toBe(true);
    expect(r.stopped).toBe(false);
    expect(r.embedded).toBe(0);
    expect(r.left).toBe(20);
  });

  it('never rejects when the store is closed before it starts', async () => {
    const { store } = seed();
    store.close();
    const r = await syncSectionVectors(store, fakeEmbedder());
    expect(r.failed).toBe(true);
    expect(r.embedded).toBe(0);
  });
});

describe('sectionVectorsComplete', () => {
  it('is false for an empty index, false with a section lacking, true when all have one', async () => {
    const empty = fresh();
    expect(sectionVectorsComplete(empty.store, M)).toBe(false);
    const { store, tree } = seed();
    expect(sectionVectorsComplete(store, M)).toBe(false);
    const e = fakeEmbedder();
    await syncSectionVectors(store, e);
    expect(sectionVectorsComplete(store, M)).toBe(true);
    page(tree, { id: 'more', kind: 'feature', title: 'More', text: '## What\ndelta.' });
    expect(sectionVectorsComplete(store, M)).toBe(false);
    expect(sectionVectorsComplete(store, 'other-model')).toBe(false);
  });

  it('reads no section body and decodes no vector', async () => {
    const { store } = seed();
    await syncSectionVectors(store, fakeEmbedder());
    const sql = recordSql(store);
    expect(sectionVectorsComplete(store, M)).toBe(true);
    expect(sql.length).toBeGreaterThan(0);
    // The statements that list bodies and that read vector bytes are not used by the check.
    expect(
      sql.filter((s) => /SELECT\s+note_id,\s*section,\s*body/i.test(s) || /SELECT\s+note_id,\s*vec\b/i.test(s)),
    ).toEqual([]);
  });
});

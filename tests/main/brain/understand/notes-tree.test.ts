import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { NoteTree, vocabularyOf } from '../../../../src/main/brain/understand/tree';
import type { NewNote } from '../../../../src/main/brain/model/note';
import { rawSql } from '../../../helpers/raw-sql';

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

function setup(): { store: Store; tree: NoteTree } {
  const store = new Store(':memory:');
  return { store, tree: new NoteTree(store) };
}

describe('NoteTree storage', () => {
  it('creates, reads, updates and deletes a node', () => {
    const { tree } = setup();
    tree.put(note({ id: 'system', kind: 'system', parent: null, title: 'Overview', text: 'The system.' }), 1000);
    const n = tree.node('system')!;
    expect(n).toMatchObject({
      id: 'system',
      kind: 'system',
      parent: null,
      title: 'Overview',
      text: 'The system.',
      status: 'ok',
      updatedAt: 1000,
    });
    tree.put(note({ id: 'system', kind: 'system', parent: null, title: 'Overview 2', text: 'Changed.' }), 2000);
    expect(tree.node('system')).toMatchObject({ title: 'Overview 2', text: 'Changed.', updatedAt: 2000 });
    expect(tree.count()).toBe(1);
    tree.remove('system');
    expect(tree.node('system')).toBeUndefined();
    expect(tree.count()).toBe(0);
  });

  it('has an empty history by default', () => {
    const { tree, store } = setup();
    tree.put(note({ id: 'a', kind: 'system', parent: null }));
    tree.put(note({ id: 'a', kind: 'system', parent: null, text: 'again' }));
    expect(tree.node('a')!.history).toEqual([]);
    const raw = rawSql(store, 'SELECT history FROM notes WHERE id = ?').get('a') as { history: string };
    expect(raw.history).toBe('[]');
  });

  it('stores the history links it is given and returns them', () => {
    const { tree, store } = setup();
    const history = [
      { type: 'commit' as const, sha: 'a'.repeat(40) },
      { type: 'session' as const, locator: 's1#u9' },
      { type: 'memory' as const, locator: 'm1' },
    ];
    tree.put(note({ id: 'a', kind: 'system', parent: null, history }));
    expect(tree.node('a')!.history).toEqual(history);
    expect(
      JSON.parse((rawSql(store, 'SELECT history FROM notes WHERE id = ?').get('a') as { history: string }).history),
    ).toEqual(history);
    tree.put(note({ id: 'a', kind: 'system', parent: null }));
    expect(tree.node('a')!.history).toEqual([]);
  });

  it('navigates: children, related, path to root, catalogue', () => {
    const { tree } = setup();
    tree.put(note({ id: 'system', kind: 'system', parent: null, related: ['billing', 'auth'] }));
    tree.attachChild('system', note({ id: 'billing', related: ['auth', 'ghost'] }));
    tree.attachChild('system', note({ id: 'auth' }));
    expect(tree.children('system').map((n) => n.id)).toEqual(['auth', 'billing']);
    expect(tree.related('billing').map((n) => n.id)).toEqual(['auth']); // a missing node is skipped
    expect(tree.pathToRoot('billing').map((n) => n.id)).toEqual(['billing', 'system']);
    expect(
      tree
        .catalogue()
        .map((c) => c.id)
        .sort(),
    ).toEqual(['auth', 'billing', 'system']);
    expect(Object.keys(tree.catalogue()[0]).sort()).toEqual(['id', 'kind', 'status', 'title', 'updatedAt']);
  });

  it('refuses a child of a missing parent and survives a parent cycle', () => {
    const { tree } = setup();
    expect(() => tree.attachChild('nope', note({ id: 'x' }))).toThrow();
    tree.put(note({ id: 'a', parent: 'b' }));
    tree.put(note({ id: 'b', parent: 'a' }));
    expect(tree.pathToRoot('a').map((n) => n.id)).toEqual(['a', 'b']);
  });

  it('a stored page always has section rows, whatever its text, so it can be found by its sections', () => {
    const { store, tree } = setup();
    const pages = [
      ['empty', ''],
      ['blank', ['  ', ' '].join(String.fromCharCode(10))],
      ['plain', 'No headings.'],
      ['headed', ['## A', 'x', '', '## B', 'y'].join(String.fromCharCode(10))],
    ] as const;
    for (const [id, text] of pages) tree.put(note({ id, text }));
    expect(store.notes.noteIdsWithSections()).toEqual(new Set(['empty', 'blank', 'plain', 'headed']));
  });

  it('keeps the section rows in step with updates and removal', () => {
    const { store, tree } = setup();
    tree.put(note({ id: 'a', title: 'Zebra', text: ['## Stripes', 'zebra stripes'].join(String.fromCharCode(10)) }));
    expect(store.notes.searchSections('zebra', 3)).toHaveLength(1);
    tree.put(note({ id: 'a', title: 'Giraffe', text: ['## Necks', 'necks'].join(String.fromCharCode(10)) }));
    expect(store.notes.searchSections('zebra', 3)).toHaveLength(0);
    expect(store.notes.searchSections('giraffe', 3)).toHaveLength(1);
    tree.remove('a');
    expect(store.notes.searchSections('giraffe', 3)).toHaveLength(0);
  });

  it('removing a node removes its descendants and leaves the rest', () => {
    const { tree } = setup();
    tree.put(note({ id: 'system', kind: 'system', parent: null }));
    tree.attachChild('system', note({ id: 'a' }));
    tree.attachChild('a', note({ id: 'a1' }));
    tree.attachChild('system', note({ id: 'b' }));
    tree.remove('a');
    expect(
      tree
        .catalogue()
        .map((c) => c.id)
        .sort(),
    ).toEqual(['b', 'system']);
    tree.clear();
    expect(tree.count()).toBe(0);
  });

  it('reads the everyday words section only', () => {
    expect(vocabularyOf('# T\nbody\n## Everyday words\nfoo, bar\nbaz\n## Related features\nqux')).toBe('foo, bar\nbaz');
    expect(vocabularyOf('no sections')).toBe('');
  });
});

describe('the notes table has no history_version column', () => {
  const columns = (store: Store): string[] =>
    (rawSql(store, 'PRAGMA table_info(notes)').all() as Array<{ name: string }>).map((c) => c.name);

  it('a new index does not have it', () => {
    const store = new Store(':memory:');
    expect(columns(store)).not.toContain('history_version');
    store.close();
  });

  it('an index of this version that already has the history_version column opens and accepts writes', () => {
    const store = new Store(':memory:');
    rawSql(store, 'ALTER TABLE notes ADD COLUMN history_version INTEGER NOT NULL DEFAULT 0').run();
    const tree = new NoteTree(store);
    tree.put(note({ id: 'a' }));
    tree.put(note({ id: 'a', title: 'Again' }));
    expect(tree.node('a')!.title).toBe('Again');
    store.close();
  });
});

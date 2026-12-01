import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chunkFile } from '../../../../src/main/brain/index/chunks';
import { Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import { splitChildrenOf } from '../../../../src/main/brain/understand/map';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';
import { childTitle, groupByFolder, ownAndSplit, splitOversized } from '../../../../src/main/brain/understand/split';
import { decisionRecord } from '../../../helpers/decision-mining';

// A functionality whose code is larger than what a page's writer is handed is divided by folder by the app, with no model call.

const topic = (id: string, title = `Title of ${id}`): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title,
  summary: `Summary of ${id}.`,
  importance: 4,
  aliases: ['alpha', 'beta'],
  depth: 0,
  status: 'planned',
  updatedAt: 0,
});

let store: Store;
beforeEach(() => {
  store = new Store(':memory:');
});
afterEach(() => store.close());

/** An indexed file of `n` lines of 40 characters, about 45 characters a line once numbered. */
function addFile(rel: string, n = 20): void {
  const lines = Array.from({ length: n }, (_, i) => `${rel.slice(-6)}${i + 1}`.padEnd(40, 'x'));
  const f: FileIndexInput = {
    path: `/p/${rel}`,
    rel,
    lang: 'typescript',
    role: 'code',
    method: 'regex',
    lines: n,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
  };
  store.fileTable.replaceFileIndex(f);
  store.docs.replaceSource(f.path, chunkFile(rel, lines.join('\n'), f.path, 1));
}

function setMap(topics: Topic[], files: TopicFile[]): void {
  store.topics.replaceMap(topics, files, []);
}
const own = (id: string, rels: string[], role: TopicFile['role'] = 'core'): TopicFile[] =>
  rels.map((rel) => ({ topicId: id, rel, role }));
const live = (): Topic[] => store.topics.all().filter((t) => t.status !== 'dropped');

// One file is about 900 characters of what is handed over.
const BUDGET = 3500;

describe('groupByFolder', () => {
  const sizes = (o: Record<string, number>): Map<string, number> => new Map(Object.entries(o));

  it('keeps everything in one group when it fits', () => {
    expect(groupByFolder(sizes({ 'a/x.ts': 100, 'b/y.ts': 100 }), 1000)).toHaveLength(1);
  });

  it('makes one group of each of two folders that do not fit together', () => {
    const g = groupByFolder(sizes({ 'a/x.ts': 600, 'a/y.ts': 600, 'b/z.ts': 600, 'b/w.ts': 600 }), 1500);
    expect(g.map((x) => x.folder).sort()).toEqual(['a', 'b']);
    expect(g.find((x) => x.folder === 'a')!.rels).toEqual(['a/x.ts', 'a/y.ts']);
  });

  it('joins the smallest sibling folders into their parent while they fit, and leaves a larger one alone', () => {
    const g = groupByFolder(
      sizes({ 'src/a/1.ts': 300, 'src/b/1.ts': 300, 'src/c/1.ts': 300, 'src/d/1.ts': 1400 }),
      1500,
    );
    expect(g.map((x) => [x.folder, x.rels.length]).sort()).toEqual([
      ['src', 3],
      ['src/d', 1],
    ]);
  });

  it('descends into a deep folder that is too large and joins what is below it', () => {
    const g = groupByFolder(
      sizes({ 'a/b/c/1.ts': 700, 'a/b/c/2.ts': 700, 'a/b/d/1.ts': 700, 'a/e/1.ts': 700, 'f.ts': 200 }),
      1500,
    );
    expect(g.flatMap((x) => x.rels).sort()).toEqual(['a/b/c/1.ts', 'a/b/c/2.ts', 'a/b/d/1.ts', 'a/e/1.ts', 'f.ts']);
    for (const x of g) expect(x.size).toBeLessThanOrEqual(1500);
  });

  it('leaves a folder larger than the budget as one group: the folder is not divided', () => {
    const g = groupByFolder(sizes({ 'a/1.ts': 900, 'a/2.ts': 900, 'b/1.ts': 100 }), 1500);
    expect(g.find((x) => x.rels.includes('a/1.ts'))!.rels).toEqual(['a/1.ts', 'a/2.ts']);
    expect(g).toHaveLength(2);
  });

  it('is the same for the same files in another order', () => {
    const a = groupByFolder(sizes({ 'a/1.ts': 600, 'b/1.ts': 600, 'c/1.ts': 600 }), 1000);
    const b = groupByFolder(sizes({ 'c/1.ts': 600, 'a/1.ts': 600, 'b/1.ts': 600 }), 1000);
    expect(b).toEqual(a);
  });
});

describe('ownAndSplit', () => {
  it('places the files no one owns, then divides, and names the child each placed file went to', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/a/3.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts'];
    for (const r of [...rels, 'src/b/4.ts']) addFile(r);
    setMap([topic('billing')], own('billing', rels));
    const placed = ownAndSplit(store, { budget: BUDGET });
    expect(placed).toHaveLength(1);
    expect(placed[0].rel).toBe('src/b/4.ts');
    const holder = live().find((t) => store.topics.topicFiles(t.id).some((f) => f.rel === 'src/b/4.ts'))!;
    expect(holder.id).not.toBe('billing');
    expect(placed[0].topicId).toBe(holder.id);
  });

  it('attaches the decision records again when it divided, so the children have them, and not otherwise', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/a/3.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts'];
    for (const r of rels) addFile(r);
    setMap([topic('billing')], own('billing', rels));
    store.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
      decisionRecord({
        id: 'd1',
        episode: 'commit:d1',
        title: 'T',
        statement: 'S',
        reason: 'R',
        alternatives: [],
        anchors: ['src/b/1.ts'],
        evidence: [],
        status: 'implemented',
        decidedAt: 1,
      }),
    ]);
    store.topics.replaceDecisionTopics([{ decisionId: 'd1', topicId: 'billing' }]);
    ownAndSplit(store, { budget: BUDGET });
    const child = live().find((t) => store.topics.topicFiles(t.id).some((f) => f.rel === 'src/b/1.ts'))!;
    expect(store.topics.decisionsOfTopic(child.id).map((d) => d.id)).toEqual(['d1']);
    expect(store.topics.decisionsOfTopic('billing')).toEqual([]);
  });
});

describe('splitOversized', () => {
  it('does nothing to a functionality that fits', () => {
    for (const r of ['src/a/1.ts', 'src/b/1.ts']) addFile(r);
    setMap([topic('billing')], own('billing', ['src/a/1.ts', 'src/b/1.ts']));
    expect(splitOversized(store, { budget: BUDGET })).toEqual([]);
    expect(live().map((t) => t.id)).toEqual(['billing']);
  });

  it('divides a functionality of two folders into one child functionality each, and the parent keeps no files', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/a/3.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts'];
    for (const r of rels) addFile(r);
    setMap([topic('billing', 'Billing')], own('billing', rels));
    const done = splitOversized(store, { budget: BUDGET });
    expect(done).toHaveLength(1);
    expect(done[0].parent).toBe('billing');
    expect(store.topics.topicFiles('billing')).toEqual([]);
    expect([...splitChildrenOf(store)].sort()).toEqual(done[0].children.slice().sort());
    expect(store.topics.get('billing')!.status).toBe('dropped');
    const kids = live();
    expect(kids.map((t) => t.title).sort()).toEqual(['Billing: a', 'Billing: b']);
    for (const k of kids) {
      expect(k.id).toMatch(/^billing--[a-z0-9-]+$/);
      expect(k.summary).toBe('Summary of billing.');
      expect(k.importance).toBe(4);
      expect(k.aliases).toEqual(['alpha', 'beta']);
      expect(k.status).toBe('planned');
      expect(k.parent).toBeNull();
    }
    expect(store.topics.topicFiles(kids.find((t) => t.title === 'Billing: a')!.id).map((f) => f.rel)).toEqual([
      'src/a/1.ts',
      'src/a/2.ts',
      'src/a/3.ts',
    ]);
  });

  it('keeps a starting point, its role and its starts with the child that holds its file', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/a/3.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts'];
    for (const r of rels) addFile(r);
    const files = own('billing', rels, 'support');
    files[3] = { topicId: 'billing', rel: 'src/b/1.ts', role: 'entry', starts: ['charge', 'refund'] };
    setMap([topic('billing')], files);
    splitOversized(store, { budget: BUDGET });
    const holder = live().find((t) => store.topics.topicFiles(t.id).some((f) => f.rel === 'src/b/1.ts'))!;
    expect(store.topics.topicFiles(holder.id).find((f) => f.rel === 'src/b/1.ts')).toEqual({
      topicId: holder.id,
      rel: 'src/b/1.ts',
      role: 'entry',
      starts: ['charge', 'refund'],
    });
    const other = live().find((t) => t.id !== holder.id)!;
    expect(store.topics.topicFiles(other.id).every((f) => f.role === 'support' && f.starts === undefined)).toBe(true);
  });

  it('keeps a single file larger than the budget in one group, not cut', () => {
    addFile('src/a/huge.ts', 120);
    for (const r of ['src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts', 'src/c/1.ts']) addFile(r);
    setMap(
      [topic('billing')],
      own('billing', ['src/a/huge.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts', 'src/c/1.ts']),
    );
    splitOversized(store, { budget: BUDGET });
    const holder = live().find((t) => store.topics.topicFiles(t.id).some((f) => f.rel === 'src/a/huge.ts'))!;
    expect(store.topics.topicFiles(holder.id).map((f) => f.rel)).toContain('src/a/huge.ts');
    expect(
      live()
        .flatMap((t) => store.topics.topicFiles(t.id))
        .map((f) => f.rel)
        .sort(),
    ).toEqual(['src/a/huge.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts', 'src/c/1.ts']);
  });

  it('does nothing more on a second run', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/a/3.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts'];
    for (const r of rels) addFile(r);
    setMap([topic('billing')], own('billing', rels));
    splitOversized(store, { budget: BUDGET });
    const before = JSON.stringify([store.topics.all(), live().map((t) => store.topics.topicFiles(t.id))]);
    expect(splitOversized(store, { budget: BUDGET })).toEqual([]);
    expect(JSON.stringify([store.topics.all(), live().map((t) => store.topics.topicFiles(t.id))])).toBe(before);
  });

  it('gives every child a valid, bounded, unique id, even for long ids and folders that read alike', () => {
    const parent = 'a-functionality-with-a-rather-long-id-x';
    const rels = [
      'src/a-b/1.ts',
      'src/a-b/2.ts',
      'src/a-b/3.ts',
      'src/a/b/1.ts',
      'src/a/b/2.ts',
      'src/a/b/3.ts',
      'detail/1.ts',
      'detail/2.ts',
      'detail/3.ts',
    ];
    for (const r of rels) addFile(r);
    setMap([topic(parent), topic('other')], [...own(parent, rels), ...own('other', [])]);
    splitOversized(store, { budget: BUDGET });
    const ids = live()
      .filter((t) => t.id.startsWith(parent.slice(0, 20)))
      .map((t) => t.id);
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,39}$/);
      expect(id).not.toMatch(/--(detail|part-\d+)$/);
    }
  });

  it('gives each child the parent of the functionality it divides, so the hierarchy does not dangle', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/a/3.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts'];
    for (const r of rels) addFile(r);
    addFile('lib/x.ts');
    setMap(
      [topic('core'), { ...topic('billing'), parent: 'core' }],
      [...own('billing', rels), ...own('core', ['lib/x.ts'])],
    );
    splitOversized(store, { budget: BUDGET });
    const kids = live().filter((t) => t.id.startsWith('billing--'));
    expect(kids).toHaveLength(2);
    for (const k of kids) expect(k.parent).toBe('core');
  });

  it('measures only the files that functionalities own', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/b/1.ts'];
    for (const r of rels) addFile(r);
    addFile('unowned/huge.ts', 400);
    setMap([topic('billing')], own('billing', rels));
    expect(splitOversized(store, { budget: BUDGET })).toEqual([]);
  });

  it('carries the relations of the parent to each child', () => {
    const rels = ['src/a/1.ts', 'src/a/2.ts', 'src/a/3.ts', 'src/b/1.ts', 'src/b/2.ts', 'src/b/3.ts'];
    for (const r of rels) addFile(r);
    addFile('lib/x.ts');
    store.topics.replaceMap(
      [topic('billing'), topic('lib')],
      [...own('billing', rels), ...own('lib', ['lib/x.ts'])],
      [{ src: 'billing', dst: 'lib', kind: 'depends-on' }],
    );
    splitOversized(store, { budget: BUDGET });
    for (const k of live().filter((t) => t.id.startsWith('billing--')))
      expect(store.topics.topicEdges(k.id)).toContainEqual({ src: k.id, dst: 'lib', kind: 'depends-on' });
  });
});

describe('the title of a child of a divided functionality', () => {
  it.each([
    ['Billing', 'src/invoice_items', 'Billing: invoice items'],
    ['Billing', 'internal/billing/payments', 'Billing: billing payments'],
    ['Orders', 'Sources/App/Checkout/Cart-Rules', 'Orders: Checkout Cart Rules'],
    ['Orders', 'lib/orders', 'Orders: orders'],
    ['Search', 'pkg/api/v2/index.builder', 'Search: v2 index builder'],
    ['Search', 'src', 'Search: top level'],
    ['Search', '', 'Search: top level'],
  ])('%s with the folder %s is titled %s', (parent, folder, want) => expect(childTitle(parent, folder)).toBe(want));
  it('is never a full path, and never longer than a title may be', () => {
    const t = childTitle('A'.repeat(200), 'src/very/deep/folder/under/the/tree');
    expect(t.length).toBeLessThanOrEqual(80);
    expect(childTitle('Billing', 'src/very/deep/folder/under/the/tree')).toBe('Billing: the tree');
    expect(childTitle('Billing', 'src/very/deep/folder/under/the/tree')).not.toContain('/');
  });
});

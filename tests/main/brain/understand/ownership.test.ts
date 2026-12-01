import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';
import { MAX_TOPICS, addSplitChildren } from '../../../../src/main/brain/understand/map';
import { OTHER_CODE_ID, assignUnownedFiles, ownUnownedFiles } from '../../../../src/main/brain/understand/ownership';

// Every non-test file of code belongs to a functionality: decided by the app, in a fixed order, with no model call.
// A configuration file is placed only when the planner named it, so the app never places one.

const f = (rel: string, role: 'code' | 'config' | 'other' = 'code') => ({ rel, role });
const own = (topicId: string, rel: string): TopicFile => ({ topicId, rel, role: 'core' });

describe('assignUnownedFiles', () => {
  it('gives a file to the topic that owns the most files in the same folder', () => {
    const files = [f('src/a/x.ts'), f('src/a/y.ts'), f('src/a/z.ts'), f('src/a/new.ts')];
    const owned = [own('big', 'src/a/x.ts'), own('big', 'src/a/y.ts'), own('small', 'src/a/z.ts')];
    const r = assignUnownedFiles(files, owned, [], { canMakeOther: true });
    expect(r).toEqual([{ topicId: 'big', rel: 'src/a/new.ts', role: 'support' }]);
  });

  it('breaks a tie between topics by topic id, so the result never depends on order', () => {
    const files = [f('src/a/x.ts'), f('src/a/y.ts'), f('src/a/new.ts')];
    const owned = [own('zeta', 'src/a/x.ts'), own('alpha', 'src/a/y.ts')];
    expect(assignUnownedFiles(files, owned, [], { canMakeOther: true })[0].topicId).toBe('alpha');
  });

  it('then looks at the nearest parent folder, counting the files below it', () => {
    const files = [f('src/a/deep/x.ts'), f('src/a/b/c/new.ts'), f('src/q/other.ts')];
    const owned = [own('one', 'src/a/deep/x.ts'), own('two', 'src/q/other.ts')];
    const r = assignUnownedFiles(files, owned, [], { canMakeOther: true });
    expect(r).toEqual([{ topicId: 'one', rel: 'src/a/b/c/new.ts', role: 'support' }]);
  });

  it('does not treat the project root as a parent folder: that rung would take every file', () => {
    const files = [f('top.ts'), f('src/a/x.ts'), f('lonely/new.ts')];
    const owned = [own('one', 'src/a/x.ts'), own('root', 'top.ts')];
    const r = assignUnownedFiles(files, owned, [], { canMakeOther: true });
    expect(r).toEqual([{ topicId: OTHER_CODE_ID, rel: 'lonely/new.ts', role: 'core' }]);
  });

  it('then follows imports: the topic of a file that imports it or that it imports', () => {
    const files = [f('lib/util.ts'), f('app/main.ts'), f('app/other.ts')];
    const owned = [own('app', 'app/main.ts')];
    // lib/util.ts has no owned neighbour in its folders; app/main.ts imports it.
    const r = assignUnownedFiles(files, owned, [{ src: 'app/main.ts', dst: 'lib/util.ts' }], { canMakeOther: true });
    expect(r.find((a) => a.rel === 'lib/util.ts')).toEqual({ topicId: 'app', rel: 'lib/util.ts', role: 'support' });
  });

  it('follows a chain of imports through files that were just assigned', () => {
    const files = [f('a/one.ts'), f('b/two.ts'), f('c/three.ts')];
    const owned = [own('t', 'a/one.ts')];
    const imports = [
      { src: 'a/one.ts', dst: 'b/two.ts' },
      { src: 'b/two.ts', dst: 'c/three.ts' },
    ];
    const r = assignUnownedFiles(files, owned, imports, { canMakeOther: true });
    expect(r.map((a) => [a.rel, a.topicId])).toEqual([
      ['b/two.ts', 't'],
      ['c/three.ts', 't'],
    ]);
  });

  it('makes the Other code topic for a file nothing else places', () => {
    const files = [f('a/x.ts'), f('zzz/alone.ts')];
    const r = assignUnownedFiles(files, [own('t', 'a/x.ts')], [], { canMakeOther: true });
    expect(r).toEqual([{ topicId: OTHER_CODE_ID, rel: 'zzz/alone.ts', role: 'core' }]);
  });

  it('never assigns a test file, a file of role other, or a file already owned', () => {
    const files = [f('a/x.ts'), f('a/x.test.ts'), f('tests/helper.ts'), f('a/data.bin', 'other'), f('a/y.ts')];
    const r = assignUnownedFiles(files, [own('t', 'a/x.ts')], [], { canMakeOther: true });
    expect(r.map((a) => a.rel)).toEqual(['a/y.ts']);
  });

  it('never places a configuration file, a manifest or a settings file: they belong to a page only when the planner named them', () => {
    const files = [
      f('a/x.ts'),
      f('a/app.yaml', 'config'),
      f('bundle/manifests/csv.yaml', 'config'),
      f('config/crd/bases/widgets.yaml', 'config'),
      f('a/new.ts'),
    ];
    expect(assignUnownedFiles(files, [own('t', 'a/x.ts')], [], { canMakeOther: true }).map((a) => a.rel)).toEqual([
      'a/new.ts',
    ]);
  });

  it('keeps a configuration file the planner named in a functionality, and counts it as a neighbour', () => {
    const files = [f('a/x.ts'), f('a/app.yaml', 'config'), f('a/new.ts')];
    const owned = [own('t', 'a/x.ts'), own('named', 'a/app.yaml'), own('named', 'a/app2.yaml')];
    expect(assignUnownedFiles(files, owned, [], { canMakeOther: true })).toEqual([
      { topicId: 'named', rel: 'a/new.ts', role: 'support' },
    ]);
  });

  it('falls back to the topic with the most files when Other code would break the topic limit', () => {
    const files = [f('a/x.ts'), f('b/y.ts'), f('b/z.ts'), f('zzz/alone.ts')];
    const owned = [own('small', 'a/x.ts'), own('large', 'b/y.ts'), own('large', 'b/z.ts')];
    const r = assignUnownedFiles(files, owned, [], { canMakeOther: false });
    expect(r).toEqual([{ topicId: 'large', rel: 'zzz/alone.ts', role: 'support' }]);
  });

  it('is a no-op once everything is owned', () => {
    const files = [f('a/x.ts'), f('a/y.ts')];
    const first = assignUnownedFiles(files, [own('t', 'a/x.ts')], [], { canMakeOther: true });
    const again = assignUnownedFiles(files, [own('t', 'a/x.ts'), ...first], [], { canMakeOther: true });
    expect(first).toHaveLength(1);
    expect(again).toEqual([]);
  });
});

describe('ownUnownedFiles', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(':memory:');
  });
  afterEach(() => store.close());

  const topic = (id: string): Topic => ({
    id,
    kind: 'functionality',
    parent: null,
    title: `Title ${id}`,
    summary: 'S.',
    importance: 3,
    aliases: [],
    depth: 0,
    status: 'planned',
    updatedAt: 0,
  });
  const add = (rel: string, imports: string[] = []): void => {
    const input: FileIndexInput = {
      path: `/p/${rel}`,
      rel,
      lang: 'typescript',
      role: 'code',
      method: 'regex',
      lines: 5,
      pathTokens: rel,
      symbolTokens: '',
      symbols: [],
      imports: imports.map((spec) => ({ spec, kind: 'import' })),
    };
    store.fileTable.replaceFileIndex(input);
  };

  it('stores the rows once and makes the second call a no-op', () => {
    add('src/a/x.ts');
    add('src/a/new.ts');
    add('src/a/new.test.ts');
    store.topics.replaceMap([topic('t')], [{ topicId: 't', rel: 'src/a/x.ts', role: 'core' }], []);
    expect(ownUnownedFiles(store)).toBe(1);
    expect(store.topics.topicFiles('t').map((x) => x.rel)).toEqual(['src/a/new.ts', 'src/a/x.ts']);
    expect(ownUnownedFiles(store)).toBe(0);
    expect(store.topics.topicFiles('t')).toHaveLength(2);
  });

  it('leaves a configuration file of the index unplaced', () => {
    add('src/a/x.ts');
    store.fileTable.replaceFileIndex({
      path: '/p/src/a/app.yaml',
      rel: 'src/a/app.yaml',
      lang: 'yaml',
      role: 'config',
      method: 'regex',
      lines: 5,
      pathTokens: 'src/a/app.yaml',
      symbolTokens: '',
      symbols: [],
      imports: [],
    });
    store.topics.replaceMap([topic('t')], [{ topicId: 't', rel: 'src/a/x.ts', role: 'core' }], []);
    expect(ownUnownedFiles(store)).toBe(0);
    expect(store.topics.topicFiles('t').map((x) => x.rel)).toEqual(['src/a/x.ts']);
    expect(store.topics.get(OTHER_CODE_ID)).toBeUndefined();
  });

  it('makes the Other code topic only when a file needs it, and a later call keeps it', () => {
    add('src/a/x.ts');
    store.topics.replaceMap([topic('t')], [{ topicId: 't', rel: 'src/a/x.ts', role: 'core' }], []);
    expect(ownUnownedFiles(store)).toBe(0);
    expect(store.topics.get(OTHER_CODE_ID)).toBeUndefined();
    add('far/away.ts');
    expect(ownUnownedFiles(store)).toBe(1);
    const other = store.topics.get(OTHER_CODE_ID)!;
    expect(other.title).toBe('Other code');
    expect(other.status).toBe('planned');
    expect(store.topics.topicFiles(OTHER_CODE_ID).map((x) => x.rel)).toEqual(['far/away.ts']);
    expect(ownUnownedFiles(store)).toBe(0);
  });

  it('counts Other code against the limit of topics', () => {
    add('src/a/x.ts');
    add('far/away.ts');
    const topics = Array.from({ length: MAX_TOPICS }, (_, i) => topic(`t${String(i).padStart(2, '0')}`));
    store.topics.replaceMap(topics, [{ topicId: 't00', rel: 'src/a/x.ts', role: 'core' }], []);
    expect(ownUnownedFiles(store)).toBe(1);
    expect(store.topics.get(OTHER_CODE_ID)).toBeUndefined();
    expect(store.topics.all()).toHaveLength(MAX_TOPICS);
    expect(store.topics.topicFiles('t00').map((x) => x.rel)).toContain('far/away.ts');
  });

  it('does not count the functionalities the app made by dividing a large one against the limit', () => {
    add('src/a/x.ts');
    add('far/away.ts');
    const topics = Array.from({ length: MAX_TOPICS }, (_, i) => topic(`t${String(i).padStart(2, '0')}`));
    store.topics.replaceMap(topics, [{ topicId: 't00', rel: 'src/a/x.ts', role: 'core' }], []);
    addSplitChildren(store, ['t01', 't02']);
    expect(ownUnownedFiles(store)).toBe(1);
    expect(store.topics.topicFiles(OTHER_CODE_ID).map((x) => x.rel)).toEqual(['far/away.ts']);
  });

  it('uses the import edges of the index', () => {
    add('app/main.ts');
    add('lib/util.ts');
    const rows = store.fileTable.fileIndexRows();
    const id = (rel: string): number => rows.find((r) => r.rel === rel)!.id;
    store.imports.replaceEdges([{ src: id('app/main.ts'), dst: id('lib/util.ts'), kind: 'import' }]);
    store.topics.replaceMap([topic('app')], [{ topicId: 'app', rel: 'app/main.ts', role: 'core' }], []);
    ownUnownedFiles(store);
    expect(store.topics.topicFiles('app').map((x) => x.rel)).toEqual(['app/main.ts', 'lib/util.ts']);
  });
});

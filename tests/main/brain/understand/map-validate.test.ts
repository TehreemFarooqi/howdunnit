import { describe, expect, it } from 'vitest';
import { Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import type { Decision } from '../../../../src/main/brain/understand/decisions';
import {
  MAX_TOPICS,
  attachDecisions,
  coverage,
  mapInput,
  validateMap,
  type MapCheck,
  type RawMap,
  type RawTopic,
} from '../../../../src/main/brain/understand/map';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';
import { decisionRecord } from '../../../helpers/decision-mining';

const FILES = [
  'src/app.ts',
  'src/queue.ts',
  'src/billing/Invoice.ts',
  'src/billing/tax.ts',
  'src/deploy.ts',
  'config/app.json',
  'tests/queue.test.ts',
  'tests/tax.test.ts',
];
const known = new Map(FILES.map((f) => [f.toLowerCase(), f] as const));
const ctx = {
  hasFile: (rel: string): boolean => FILES.includes(rel),
  realRel: (rel: string): string | undefined => known.get(rel.toLowerCase()),
};

const topic = (id: string, over: Partial<RawTopic> = {}): RawTopic => ({
  id,
  title: `Title of ${id}`,
  summary: `What ${id} does.`,
  importance: 3,
  files: [{ path: 'src/app.ts', role: 'entry' }],
  ...over,
});
const goodMap = (): RawMap => ({
  systemPicture: 'Orders are queued, billed and deployed.',
  topics: [
    topic('queue', {
      files: [
        { path: 'src/queue.ts', role: 'entry' },
        { path: 'tests/queue.test.ts', role: 'support' },
      ],
      related: ['billing'],
    }),
    topic('billing', {
      files: [
        { path: 'src/billing/Invoice.ts', role: 'entry' },
        { path: 'src/billing/tax.ts', role: 'support' },
      ],
      dependsOn: ['queue'],
    }),
    topic('deploy', { files: [{ path: 'src/deploy.ts', role: 'entry' }], parent: 'queue' }),
  ],
});
const reasons = (r: MapCheck): Record<string, string> => Object.fromEntries(r.dropped.map((d) => [d.id, d.reason]));

describe('validateMap', () => {
  it('keeps a good map and returns topics, files and edges, with nothing dropped', () => {
    const r = validateMap(goodMap(), ctx);
    expect(r.topics.map((t) => t.id)).toEqual(['queue', 'billing', 'deploy']);
    expect(r.topics[2]).toMatchObject({
      kind: 'functionality',
      parent: 'queue',
      depth: 0,
      status: 'planned',
      importance: 3,
      aliases: [],
    });
    expect(r.files).toContainEqual({ topicId: 'billing', rel: 'src/billing/Invoice.ts', role: 'entry' });
    expect(r.edges).toEqual(
      expect.arrayContaining([
        { src: 'queue', dst: 'billing', kind: 'related' },
        { src: 'billing', dst: 'queue', kind: 'depends-on' },
      ]),
    );
    expect(r.notes).toEqual([]);
    expect(r.dropped).toEqual([]);
  });

  it('parses input through the schema without losing optional fields, and without a kind', () => {
    const parsed = mapInput.parse({ ...goodMap(), settingsFiles: ['config/app.json'] });
    expect(parsed.topics).toHaveLength(3);
    expect(parsed.settingsFiles).toEqual(['config/app.json']);
    expect(mapInput.safeParse({ topics: 'no' }).success).toBe(false);
    expect(mapInput.safeParse({ topics: goodMap().topics }).success).toBe(false);
    const withKind = mapInput.parse({ systemPicture: 'x', topics: [{ ...topic('a'), kind: 'workflow' }] });
    expect('kind' in withKind.topics[0]).toBe(false);
  });

  it('clips the picture of the system to one paragraph of at most 1,200 characters', () => {
    const r = validateMap({ ...goodMap(), systemPicture: `First line.\n\n${'word '.repeat(400)}` }, ctx);
    expect(r.systemPicture.length).toBe(1_200);
    expect(r.systemPicture).not.toContain('\n');
    expect(validateMap(goodMap(), ctx).systemPicture).toBe('Orders are queued, billed and deployed.');
  });

  it('leaves out an invented path with a note and stores the path in the index casing', () => {
    const raw = goodMap();
    raw.topics[0].files.push(
      { path: 'src/invented.ts', role: 'support' },
      { path: 'SRC\\Billing\\TAX.ts', role: 'support' },
    );
    const r = validateMap(raw, ctx);
    expect(
      r.files
        .filter((f) => f.topicId === 'queue')
        .map((f) => f.rel)
        .sort(),
    ).toEqual(['src/billing/tax.ts', 'src/queue.ts', 'tests/queue.test.ts']);
    expect(r.notes.join('\n')).toContain('src/invented.ts');
  });

  it('drops a duplicate id, the reserved ids and a bad id, and keeps the rest', () => {
    const raw = goodMap();
    raw.topics.push(topic('queue'), topic('system'), topic('settings'), topic('Bad Id'));
    const r = validateMap(raw, ctx);
    expect(r.topics.map((t) => t.id)).toEqual(['queue', 'billing', 'deploy']);
    expect(r.dropped).toEqual([
      { id: 'queue', reason: 'duplicate-id' },
      { id: 'system', reason: 'reserved-id' },
      { id: 'settings', reason: 'reserved-id' },
      { id: 'Bad Id', reason: 'bad-id' },
    ]);
  });

  it('drops a functionality with no entry file, only tests, or no entry or core file left in the project', () => {
    const raw = goodMap();
    raw.topics.push(
      topic('only-tests', { files: [{ path: 'tests/tax.test.ts', role: 'entry' }] }),
      topic('only-core', { files: [{ path: 'src/app.ts', role: 'core' }] }),
      topic('only-support', { files: [{ path: 'src/app.ts', role: 'support' }] }),
      topic('no-files', { files: [] }),
      topic('ghost', {
        files: [
          { path: 'src/nowhere.ts', role: 'entry' },
          { path: 'src/app.ts', role: 'support' },
        ],
      }),
      topic('no-title', { title: '  ' }),
    );
    const r = validateMap(raw, ctx);
    expect(r.topics.map((t) => t.id)).toEqual(['queue', 'billing', 'deploy']);
    expect(reasons(r)).toEqual({
      'only-tests': 'only-tests',
      'only-core': 'no-entry',
      'only-support': 'no-entry',
      'no-files': 'no-entry',
      ghost: 'unknown-files',
      'no-title': 'no-title',
    });
  });

  it('keeps the function names of an entry file, trimmed and bounded, and none for other roles', () => {
    const raw = goodMap();
    raw.topics[0].files = [
      {
        path: 'src/queue.ts',
        role: 'entry',
        starts: ['runNightly', ' runNightly ', '', 'x'.repeat(300), ...Array.from({ length: 20 }, (_, i) => `h${i}`)],
      },
      { path: 'src/app.ts', role: 'core', starts: ['ignored'] },
    ];
    const r = validateMap(raw, ctx);
    const entry = r.files.find((f) => f.rel === 'src/queue.ts')!;
    expect(entry.starts).toHaveLength(10);
    expect(entry.starts![0]).toBe('runNightly');
    expect(entry.starts![1]).toHaveLength(120);
    expect(r.files.find((f) => f.rel === 'src/app.ts')).toEqual({ topicId: 'queue', rel: 'src/app.ts', role: 'core' });
  });

  it('drops a parent loop, a self parent and an unknown parent, and a child of a dropped topic in turn', () => {
    const raw: RawMap = {
      systemPicture: 'x',
      topics: [
        topic('a', { parent: 'b' }),
        topic('b', { parent: 'a' }),
        topic('c', { parent: 'c' }),
        topic('d', { parent: 'nowhere' }),
        topic('e', { parent: 'd' }),
        topic('f', { parent: 'a' }),
        topic('ok', { files: [{ path: 'src/queue.ts', role: 'entry' }] }),
        topic('child', { parent: 'ok' }),
        topic('lost', { files: [] }),
        topic('orphan', { parent: 'lost' }),
      ],
    };
    const r = validateMap(raw, ctx);
    expect(r.topics.map((t) => t.id)).toEqual(['ok', 'child']);
    expect(reasons(r)).toEqual({
      a: 'parent-loop',
      b: 'parent-loop',
      c: 'self-parent',
      d: 'unknown-parent',
      e: 'unknown-parent',
      f: 'parent-loop',
      lost: 'no-entry',
      orphan: 'unknown-parent',
    });
  });

  it('takes a parent from the topics that already exist, and refuses their ids', () => {
    const raw: RawMap = {
      systemPicture: 'x',
      topics: [topic('new', { parent: 'old', dependsOn: ['old'] }), topic('old')],
    };
    const r = validateMap(raw, ctx, { known: new Set(['old']) });
    expect(r.topics.map((t) => t.id)).toEqual(['new']);
    expect(r.edges).toEqual([{ src: 'new', dst: 'old', kind: 'depends-on' }]);
    expect(r.dropped).toEqual([{ id: 'old', reason: 'duplicate-id' }]);
  });

  it('drops edges to unknown ids', () => {
    const raw = goodMap();
    raw.topics[0].related = ['billing', 'nowhere'];
    raw.topics[0].dependsOn = ['nowhere'];
    const r = validateMap(raw, ctx);
    expect(r.edges.some((e) => e.dst === 'nowhere')).toBe(false);
    expect(r.notes.join('\n')).toContain('unknown');
  });

  it('has no minimum number of functionalities, and takes at most MAX_TOPICS, the rest dropped as too many', () => {
    expect(validateMap({ ...goodMap(), topics: goodMap().topics.slice(0, 1) }, ctx).topics).toHaveLength(1);
    expect(validateMap({ systemPicture: 'x', topics: [] }, ctx)).toMatchObject({ topics: [], dropped: [] });
    const many: RawMap = {
      systemPicture: 'x',
      topics: Array.from({ length: MAX_TOPICS + 2 }, (_, i) => topic(`t${i}`)),
    };
    const r = validateMap(many, ctx);
    expect(r.topics).toHaveLength(MAX_TOPICS);
    expect(r.dropped).toEqual([
      { id: `t${MAX_TOPICS}`, reason: 'too-many' },
      { id: `t${MAX_TOPICS + 1}`, reason: 'too-many' },
    ]);
    expect(
      validateMap(many, ctx, { known: new Set(Array.from({ length: 79 }, (_, i) => `k${i}`)) }).topics,
    ).toHaveLength(1);
  });

  it('does not count the functionalities the app made by dividing a large one against the limit', () => {
    const many: RawMap = { systemPicture: 'x', topics: Array.from({ length: 10 }, (_, i) => topic(`t${i}`)) };
    const known = Array.from({ length: 79 }, (_, i) => `k${i}`);
    const derived = new Set(known.slice(0, 5));
    expect(validateMap(many, ctx, { known: new Set(known), derived }).topics).toHaveLength(6);
  });

  it('names the settings files that exist, in the index casing, without repeats', () => {
    const r = validateMap(
      { ...goodMap(), settingsFiles: ['config/app.json', 'CONFIG/App.json', 'nowhere.json', './src/app.ts'] },
      ctx,
    );
    expect(r.settingsFiles).toEqual(['config/app.json', 'src/app.ts']);
    expect(validateMap(goodMap(), ctx).settingsFiles).toEqual([]);
  });

  it('caps summaries, titles and aliases, and clamps importance', () => {
    const raw = goodMap();
    raw.topics[0] = topic('queue', {
      title: `T${'x'.repeat(200)}`,
      summary: 'y'.repeat(900),
      importance: 9,
      aliases: Array.from({ length: 12 }, (_, i) => `alias ${i} ${'z'.repeat(100)}`),
      files: [{ path: 'src/queue.ts', role: 'entry' }],
    });
    raw.topics[1].importance = -2;
    const r = validateMap(raw, ctx);
    const q = r.topics[0];
    expect(q.title).toHaveLength(80);
    expect(q.summary).toHaveLength(300);
    expect(q.importance).toBe(5);
    expect(q.aliases).toHaveLength(8);
    expect(q.aliases.every((a) => a.length <= 60)).toBe(true);
    expect(r.topics[1].importance).toBe(1);
  });
});

describe('coverage', () => {
  const f = (topicId: string, rel: string): TopicFile => ({ topicId, rel, role: 'core' });
  it('counts the claimed files over all important files and lists the rest', () => {
    const c = coverage(['a', 'b', 'c', 'd'], [f('t', 'a'), f('t', 'zzz')]);
    expect(c).toEqual({ claimed: 1, total: 4, unclaimed: ['b', 'c', 'd'] });
    expect(coverage([], [])).toEqual({ claimed: 0, total: 0, unclaimed: [] });
  });
});

describe('attachDecisions', () => {
  const dec = (id: string, anchors: string[]): Decision =>
    decisionRecord({
      id,
      episode: 'ep',
      title: id,
      statement: 's',
      reason: 'r',
      alternatives: [],
      anchors,
      evidence: [],
      status: 'implemented',
      decidedAt: 1,
    });
  const fileInput = (rel: string): FileIndexInput => ({
    path: `/p/${rel}`,
    rel,
    lang: 'typescript',
    role: 'code',
    method: 'regex',
    lines: 5,
    pathTokens: rel,
    symbolTokens: '',
    symbols: [],
    imports: [],
  });
  const t = (id: string, importance = 3): Topic => ({
    id,
    kind: 'functionality',
    parent: null,
    title: id,
    summary: '',
    importance,
    aliases: [],
    depth: 0,
    status: 'planned',
    updatedAt: 0,
  });

  it('ties a decision to the topics it shares the most files with, at most 3', () => {
    const store = new Store(':memory:');
    for (const rel of ['a1', 'a2', 'a3', 'b1', 'b2', 'c1', 'd1', 'e1'])
      store.fileTable.replaceFileIndex(fileInput(rel));
    const topics = ['ta', 'tb', 'tc', 'td', 'te'].map((id) => t(id));
    const files: TopicFile[] = [
      ...['a1', 'a2', 'a3'].map((rel) => ({ topicId: 'ta', rel, role: 'core' as const })),
      ...['b1', 'b2'].map((rel) => ({ topicId: 'tb', rel, role: 'core' as const })),
      { topicId: 'tc', rel: 'c1', role: 'core' },
      { topicId: 'td', rel: 'd1', role: 'core' },
      { topicId: 'te', rel: 'e1', role: 'core' },
    ];
    store.topics.replaceMap(topics, files, []);
    store.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
      dec('wide', ['a1', 'a2', 'b1', 'c1', 'd1', 'e1']),
      dec('narrow', ['b2']),
      dec('none', []),
    ]);
    attachDecisions(store);
    expect(store.topics.decisionsOfTopic('ta').map((d) => d.id)).toEqual(['wide']);
    expect(
      store.topics
        .decisionsOfTopic('tb')
        .map((d) => d.id)
        .sort(),
    ).toEqual(['narrow', 'wide']);
    // wide shares 2 with ta, 1 each with tb, tc, td, te: three topics, ta first; ties go to the more important topic, then the id
    const tied = ['ta', 'tb', 'tc', 'td', 'te'].filter((id) =>
      store.topics.decisionsOfTopic(id).some((d) => d.id === 'wide'),
    );
    expect(tied).toHaveLength(3);
    expect(tied).toContain('ta');
    expect(
      ['ta', 'tb', 'tc', 'td', 'te'].filter((id) => store.topics.decisionsOfTopic(id).some((d) => d.id === 'none')),
    ).toEqual([]);
    store.close();
  });

  it('ties a decision that shares no file with a topic to the topics its title or statement names', () => {
    const store = new Store(':memory:');
    store.fileTable.replaceFileIndex(fileInput('a1'));
    const named = (id: string, importance: number, title: string, aliases: string[] = []): Topic => ({
      ...t(id, importance),
      title,
      aliases,
    });
    store.topics.replaceMap(
      [
        named('ta', 2, 'Payments'),
        named('tb', 5, 'Retry queue', ['job retries']),
        named('tc', 3, 'Exports'),
        named('td', 4, 'Search index'),
        named('te', 1, 'Auth', ['sso']),
      ],
      [{ topicId: 'ta', rel: 'a1', role: 'core' }],
      [],
    );
    const withText = (id: string, title: string, statement: string): Decision => ({ ...dec(id, []), title, statement });
    store.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
      withText('byTitle', 'Retry queue keeps jobs in SQLite', 'Jobs are stored in SQLite.'),
      withText('byAlias', 'Backoff', 'The JOB RETRIES wait longer each time, and exports follow the same rule.'),
      withText(
        'many',
        'Rules for every area',
        'Payments, the retry queue, exports and the search index share one rule.',
      ),
      withText('shortAlias', 'Single sign on', 'We use sso for logins.'),
      withText('partial', 'Prepayments', 'Nothing named here.'),
      withText('nothing', 'Logging', 'Logs go to a file.'),
    ]);
    attachDecisions(store);
    const topicsOf = (id: string): string[] =>
      ['ta', 'tb', 'tc', 'td', 'te'].filter((tp) => store.topics.decisionsOfTopic(tp).some((d) => d.id === id));
    expect(topicsOf('byTitle')).toEqual(['tb']);
    expect(topicsOf('byAlias')).toEqual(['tb', 'tc']);
    // Four topics are named; the three most important are kept: tb (5), td (4), tc (3).
    expect(topicsOf('many')).toEqual(['tb', 'tc', 'td']);
    // An alias of 3 characters is not looked for, and a topic is matched on whole words only.
    expect(topicsOf('shortAlias')).toEqual([]);
    expect(topicsOf('partial')).toEqual([]);
    expect(topicsOf('nothing')).toEqual([]);
    store.close();
  });

  it('leaves a decision that shares a file with a topic to the file rule, even if its text names another topic', () => {
    const store = new Store(':memory:');
    store.fileTable.replaceFileIndex(fileInput('a1'));
    const named = (id: string, title: string): Topic => ({ ...t(id), title });
    store.topics.replaceMap(
      [named('ta', 'Payments'), named('tb', 'Exports')],
      [{ topicId: 'ta', rel: 'a1', role: 'core' }],
      [],
    );
    store.decisions.putDecisions({ id: 'ep', hash: 'h' }, [
      { ...dec('d', ['a1']), title: 'Exports are slow', statement: 'About exports.' },
    ]);
    attachDecisions(store);
    expect(store.topics.decisionsOfTopic('ta').map((d) => d.id)).toEqual(['d']);
    expect(store.topics.decisionsOfTopic('tb')).toEqual([]);
    store.close();
  });

  it('replaces the earlier rows, so a rerun does not pile up', () => {
    const store = new Store(':memory:');
    store.fileTable.replaceFileIndex(fileInput('a1'));
    store.topics.replaceMap([t('ta')], [{ topicId: 'ta', rel: 'a1', role: 'core' }], []);
    store.decisions.putDecisions({ id: 'ep', hash: 'h' }, [dec('d1', ['a1'])]);
    attachDecisions(store);
    attachDecisions(store);
    expect(store.topics.decisionsOfTopic('ta')).toHaveLength(1);
    store.close();
  });
});

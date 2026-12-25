import { describe, expect, it } from 'vitest';
import { Store, type FileIndexInput } from '../../../../src/main/brain/index/store';
import type { Decision } from '../../../../src/main/brain/understand/decisions';
import { attachDecisions, coverage } from '../../../../src/main/brain/understand/map';
import type { Topic, TopicFile } from '../../../../src/main/brain/model/topic';
import { decisionRecord } from '../../../helpers/decision-mining';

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

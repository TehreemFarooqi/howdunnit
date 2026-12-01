import { tempDir } from '../../../helpers/temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { lookupNotes } from '../../../../src/main/brain/retrieve/notes';
import { recomputeStatuses, type Decision } from '../../../../src/main/brain/understand/decisions';
import { buildMapDigest } from '../../../../src/main/brain/understand/map-digest';
import { attachDecisions, isTopicPage } from '../../../../src/main/brain/understand/map';
import type { Topic, TopicEdge, TopicFile } from '../../../../src/main/brain/model/topic';
import { selectKnowledge } from '../../../../src/main/brain/retrieve/select';
import { topicHits } from '../../../../src/main/brain/understand/topic-search';
import { NoteTree, vocabularyOf } from '../../../../src/main/brain/understand/tree';
import type { NewNote, NoteKind } from '../../../../src/main/brain/model/note';
import { rawSql } from '../../../helpers/raw-sql';
import { decisionRecord } from '../../../helpers/decision-mining';

const topic = (id: string, over: Partial<Topic> = {}): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title: `Title of ${id}`,
  summary: `Summary of ${id}`,
  importance: 3,
  aliases: ['a phrase'],
  depth: 0,
  status: 'planned',
  updatedAt: 0,
  ...over,
});

const decision = (id: string): Decision =>
  decisionRecord({
    id,
    episode: `commit:${id}`,
    title: `Decision ${id}`,
    alternatives: [],
    anchors: [],
    evidence: [],
    status: 'implemented',
    decidedAt: 1000,
  });

const note = (id: string, text: string, over: Partial<NewNote> = {}): NewNote => ({
  id,
  kind: 'feature',
  title: `Note ${id}`,
  text,
  links: [],
  related: [],
  status: 'ok',
  model: 'm',
  ...over,
});

const sections = (s: Store, id: string): Array<{ section: string; title: string; aliases: string; body: string }> =>
  (
    rawSql(s, 'SELECT section, title, aliases, body FROM note_sections_fts WHERE note_id = ? ORDER BY rowid').all(
      id,
    ) as Array<Record<string, unknown>>
  ).map((r) => ({
    section: String(r.section),
    title: String(r.title),
    aliases: String(r.aliases),
    body: String(r.body),
  }));

describe('map types', () => {
  it('knows which note kinds are topic pages', () => {
    expect(isTopicPage('feature')).toBe(true);
    expect(isTopicPage('system')).toBe(false);
    for (const unknown of ['flow', 'module', 'deep', '']) expect(isTopicPage(unknown)).toBe(false);
  });
  it('admits only the kinds a build writes (checked by the type checker)', () => {
    const kinds: NoteKind[] = ['system', 'feature'];
    // @ts-expect-error no build writes a deep note, so the type does not admit one
    const deep: NoteKind = 'deep';
    // @ts-expect-error nor a module or a flow note
    const module: NoteKind = 'module';
    expect(kinds).toHaveLength(2);
    expect([deep, module]).toHaveLength(2);
  });
});

describe('the map in the store', () => {
  it('round-trips topics, files and edges', () => {
    const s = new Store(':memory:');
    const topics = [topic('a', { aliases: ['x', 'y z'], importance: 5 }), topic('b', { parent: 'a' })];
    const files: TopicFile[] = [
      { topicId: 'a', rel: 'src/a.ts', role: 'entry' },
      { topicId: 'a', rel: 'src/b.ts', role: 'support' },
      { topicId: 'b', rel: 'src/b.ts', role: 'core' },
    ];
    const edges: TopicEdge[] = [{ src: 'a', dst: 'b', kind: 'depends-on' }];
    s.topics.replaceMap(topics, files, edges);
    expect(
      s.topics
        .all()
        .map((t) => t.id)
        .sort(),
    ).toEqual(['a', 'b']);
    expect(s.topics.get('a')).toMatchObject({
      kind: 'functionality',
      parent: null,
      importance: 5,
      aliases: ['x', 'y z'],
      depth: 0,
      status: 'planned',
    });
    expect(s.topics.get('b')?.parent).toBe('a');
    expect(s.topics.get('nope')).toBeUndefined();
    expect(s.topics.topicFiles('a')).toEqual([
      { topicId: 'a', rel: 'src/a.ts', role: 'entry' },
      { topicId: 'a', rel: 'src/b.ts', role: 'support' },
    ]);
    expect(s.topics.topicEdges('a')).toEqual(edges);
    expect(s.topics.topicEdges('b')).toEqual(edges);
    s.close();
  });

  it('keeps depth, status and updatedAt of a topic whose id survives, and drops the rest', () => {
    const s = new Store(':memory:');
    s.topics.replaceMap([topic('a', { updatedAt: 5 }), topic('b')], [{ topicId: 'a', rel: 'f.ts', role: 'core' }], []);
    s.topics.setTopicState('a', { status: 'written', depth: 1 });
    const before = s.topics.get('a')!;
    s.topics.replaceMap(
      [topic('a', { title: 'New title', depth: 0, status: 'planned', updatedAt: 0 }), topic('c')],
      [{ topicId: 'a', rel: 'g.ts', role: 'core' }],
      [],
    );
    expect(s.topics.get('a')).toMatchObject({
      title: 'New title',
      depth: 1,
      status: 'written',
      updatedAt: before.updatedAt,
    });
    expect(s.topics.get('b')).toBeUndefined();
    expect(s.topics.get('c')).toMatchObject({ depth: 0, status: 'planned' });
    expect(s.topics.topicFiles('a').map((f) => f.rel)).toEqual(['g.ts']);
    s.close();
  });

  it('a topic dropped from the map loses its files, edges and decision rows', () => {
    const s = new Store(':memory:');
    s.decisions.putDecisions({ id: 'e1', hash: 'h' }, [decision('d1')]);
    s.topics.replaceMap(
      [topic('a'), topic('b')],
      [{ topicId: 'b', rel: 'b.ts', role: 'core' }],
      [{ src: 'a', dst: 'b', kind: 'depends-on' }],
    );
    s.topics.replaceDecisionTopics([
      { decisionId: 'd1', topicId: 'a' },
      { decisionId: 'd1', topicId: 'b' },
    ]);
    s.topics.replaceMap([topic('a')], [], []);
    expect(s.topics.decisionsOfTopic('b')).toEqual([]);
    expect(s.topics.decisionsOfTopic('a').map((d) => d.id)).toEqual(['d1']);
    expect(s.topics.topicFiles('b')).toEqual([]);
    expect(s.topics.topicEdges('b')).toEqual([]);
    s.close();
  });

  it('stores a new topic that reuses the id of a dropped one as planned, not dropped', () => {
    const s = new Store(':memory:');
    s.topics.replaceMap([topic('a'), topic('b')], [], []);
    s.topics.setTopicState('a', { status: 'dropped', depth: 1 });
    // The dropped topic passed through as dropped stays dropped.
    s.topics.replaceMap([s.topics.get('a')!, topic('b')], [], []);
    expect(s.topics.get('a')).toMatchObject({ status: 'dropped' });
    // A new topic with the same id is a live topic again.
    s.topics.replaceMap([topic('a', { title: 'Back again' }), topic('b')], [], []);
    expect(s.topics.get('a')).toMatchObject({ title: 'Back again', status: 'planned', depth: 0 });
    s.close();
  });

  it('clamps importance to 1 to 5 and cuts the aliases to 8 on write', () => {
    const s = new Store(':memory:');
    const aliases = Array.from({ length: 12 }, (_, i) => `phrase ${i}`);
    s.topics.replaceMap(
      [
        topic('a', { importance: 9, aliases }),
        topic('b', { importance: 0 }),
        topic('c', { importance: -3 }),
        topic('d', { importance: 2.7 }),
      ],
      [],
      [],
    );
    expect([
      s.topics.get('a')!.importance,
      s.topics.get('b')!.importance,
      s.topics.get('c')!.importance,
      s.topics.get('d')!.importance,
    ]).toEqual([5, 1, 1, 2]);
    expect(s.topics.get('a')!.aliases).toEqual(aliases.slice(0, 8));
    s.close();
  });

  it('deleteDecision also removes the decision rows of its topics', () => {
    const s = new Store(':memory:');
    s.decisions.putDecisions({ id: 'e1', hash: 'h' }, [decision('d1'), decision('d2')]);
    s.topics.replaceDecisionTopics([
      { decisionId: 'd1', topicId: 't' },
      { decisionId: 'd2', topicId: 't' },
    ]);
    s.decisions.deleteDecision('d1');
    expect(rawSql(s, 'SELECT decision_id FROM decision_topics').all()).toEqual([{ decision_id: 'd2' }]);
    expect(s.topics.decisionsOfTopic('t').map((d) => d.id)).toEqual(['d2']);
    s.close();
  });

  it('leaves out the records of an episode mined under older rules, in every list that feeds a page, a document or a map', () => {
    const s = new Store(':memory:');
    s.decisions.putDecisions({ id: 'commit:dOld', hash: 'h', rules: 0, files: ['src/a.ts'] }, [decision('dOld')]);
    s.decisions.putDecisions({ id: 'commit:dNew', hash: 'h', files: ['src/a.ts'] }, [decision('dNew')]);
    s.topics.replaceDecisionTopics([
      { decisionId: 'dOld', topicId: 't' },
      { decisionId: 'dNew', topicId: 't' },
    ]);
    expect(
      s.decisions
        .all()
        .map((d) => d.id)
        .sort(),
    ).toEqual(['dNew', 'dOld']); // still stored until the episode is mined again
    expect(s.decisions.currentDecisions().map((d) => d.id)).toEqual(['dNew']);
    expect(s.topics.decisionsOfTopic('t').map((d) => d.id)).toEqual(['dNew']);
    expect(s.decisions.decisionsForFile('src/a.ts', 10).map((d) => d.id)).toEqual(['dNew']);
    // Mined again under the current rules, the record is back.
    s.decisions.putDecisions({ id: 'commit:dOld', hash: 'h2', files: ['src/a.ts'] }, [decision('dOld')]);
    expect(
      s.decisions
        .currentDecisions()
        .map((d) => d.id)
        .sort(),
    ).toEqual(['dNew', 'dOld']);
    s.close();
  });

  it('attaches no old-rules record to a topic, writes no decision document for it and leaves its title out of the map digest', async () => {
    const s = new Store(':memory:');
    s.decisions.putDecisions({ id: 'commit:dOld', hash: 'h', rules: 0, files: ['src/a.ts'] }, [decision('dOld')]);
    s.decisions.putDecisions({ id: 'commit:dNew', hash: 'h', files: ['src/a.ts'] }, [decision('dNew')]);
    s.topics.replaceMap([topic('t')], [{ topicId: 't', rel: 'src/a.ts', role: 'core' }], []);
    attachDecisions(s);
    expect(rawSql(s, 'SELECT decision_id FROM decision_topics').all()).toEqual([{ decision_id: 'dNew' }]);
    await recomputeStatuses(s, { prune: false });
    expect(rawSql(s, "SELECT locator FROM docs WHERE kind = 'decision'").all()).toEqual([{ locator: 'dNew' }]);
    const digest = buildMapDigest(s);
    expect(digest.text).toContain('Decision dNew');
    expect(digest.text).not.toContain('Decision dOld');
    s.close();
  });

  it('setTopicState changes only the fields given', () => {
    const s = new Store(':memory:');
    s.topics.replaceMap([topic('a')], [], []);
    s.topics.setTopicState('a', { summary: 'Fresh' });
    expect(s.topics.get('a')).toMatchObject({ summary: 'Fresh', status: 'planned', depth: 0 });
    s.topics.setTopicState('a', { status: 'stale' });
    expect(s.topics.get('a')).toMatchObject({ summary: 'Fresh', status: 'stale' });
    s.close();
  });

  it('finds the topics of a file', () => {
    const s = new Store(':memory:');
    s.topics.replaceMap(
      [topic('a'), topic('b')],
      [
        { topicId: 'a', rel: 'src/shared.ts', role: 'core' },
        { topicId: 'b', rel: 'src/shared.ts', role: 'support' },
        { topicId: 'b', rel: 'src/only-b.ts', role: 'core' },
      ],
      [],
    );
    expect(s.topics.topicsOfFile('src/shared.ts').sort()).toEqual(['a', 'b']);
    expect(s.topics.topicsOfFile('src/only-b.ts')).toEqual(['b']);
    expect(s.topics.topicsOfFile('src/none.ts')).toEqual([]);
    s.close();
  });

  it('finds the decisions of a topic and replaces the rows as a whole', () => {
    const s = new Store(':memory:');
    s.decisions.putDecisions({ id: 'e1', hash: 'h' }, [decision('d1'), decision('d2')]);
    s.topics.replaceDecisionTopics([
      { decisionId: 'd1', topicId: 't' },
      { decisionId: 'd2', topicId: 't' },
      { decisionId: 'd2', topicId: 'u' },
    ]);
    expect(
      s.topics
        .decisionsOfTopic('t')
        .map((d) => d.id)
        .sort(),
    ).toEqual(['d1', 'd2']);
    expect(s.topics.decisionsOfTopic('u').map((d) => d.id)).toEqual(['d2']);
    s.topics.replaceDecisionTopics([{ decisionId: 'd1', topicId: 'u' }]);
    expect(s.topics.decisionsOfTopic('t')).toEqual([]);
    expect(s.topics.decisionsOfTopic('u').map((d) => d.id)).toEqual(['d1']);
    s.close();
  });
});

describe('the section index', () => {
  const TEXT =
    '# Queue\n\nIntro line about jobs.\n\n## What it does\nRuns background jobs with retries.\n\n## Everyday words\nthe backlog, the worker pool\n\n## Caveats\nNothing persists across restarts.';

  it('writes one row per ## section and replaces them on a second put', () => {
    const s = new Store(':memory:');
    const tree = new NoteTree(s);
    tree.put(note('queue', TEXT, { title: 'Job queue' }));
    const rows = sections(s, 'queue');
    expect(rows.map((r) => r.section)).toEqual(['What it does', 'Everyday words', 'Caveats']);
    expect(rows.every((r) => r.title === 'Job queue')).toBe(true);
    expect(rows.every((r) => r.aliases.includes('the backlog'))).toBe(true);
    expect(rows[0].body).toContain('background jobs');
    tree.put(note('queue', '## Only\nOne section now.', { title: 'Job queue' }));
    expect(sections(s, 'queue').map((r) => r.section)).toEqual(['Only']);
    s.close();
  });

  it('indexes a note with no ## heading as one section of its own', () => {
    const s = new Store(':memory:');
    new NoteTree(s).put(note('plain', 'Just text with the word zebra.', { title: 'Plain' }));
    const rows = sections(s, 'plain');
    expect(rows).toHaveLength(1);
    expect(rows[0].body).toContain('zebra');
    s.close();
  });

  it('remove and clear delete the rows', () => {
    const s = new Store(':memory:');
    const tree = new NoteTree(s);
    tree.put(note('a', '## One\nalpha text'));
    tree.put(note('b', '## One\nbeta text'));
    tree.remove('a');
    expect(sections(s, 'a')).toEqual([]);
    expect(sections(s, 'b')).toHaveLength(1);
    tree.clear();
    expect(sections(s, 'b')).toEqual([]);
    s.close();
  });

  it('removing a parent removes the section rows of its children', () => {
    const s = new Store(':memory:');
    const tree = new NoteTree(s);
    tree.put(note('p', '## One\nparent text', { kind: 'system' }));
    tree.attachChild('p', note('c', '## One\nchild text'));
    tree.remove('p');
    expect(sections(s, 'c')).toEqual([]);
    s.close();
  });

  it('searchSections finds a word from a body and from the everyday words', () => {
    const s = new Store(':memory:');
    const tree = new NoteTree(s);
    tree.put(note('queue', TEXT, { title: 'Job queue' }));
    tree.put(note('other', '## What it does\nSends email receipts.', { title: 'Mailer' }));
    const body = s.notes.searchSections('retries', 5);
    expect(body[0]).toMatchObject({ noteId: 'queue', section: 'What it does' });
    expect(typeof body[0].score).toBe('number');
    const alias = s.notes.searchSections('backlog', 5);
    expect(alias.map((h) => h.noteId)).toContain('queue');
    expect(s.notes.searchSections('receipts', 5).map((h) => h.noteId)).toEqual(['other']);
    s.close();
  });

  it('searchSections ranks a title hit and an everyday-words hit above a body hit', () => {
    const s = new Store(':memory:');
    const tree = new NoteTree(s);
    // Same column lengths on both sides, so only the column weights can tell them apart. The body hit is written first.
    tree.put(note('body', '## S\nzebra herd', { title: 'other words' }));
    tree.put(note('title', '## S\nother words', { title: 'zebra herd' }));
    expect(s.notes.searchSections('zebra', 5).map((h) => h.noteId)).toEqual(['title', 'body']);
    tree.put(note('bodytoo', '## S\ngiraffe herd\n\n## Everyday words\nother words', { title: 'plain one' }));
    tree.put(note('alias', '## S\nother words\n\n## Everyday words\ngiraffe herd', { title: 'plain two' }));
    const hits = s.notes.searchSections('giraffe', 5);
    expect(hits[0].noteId).toBe('alias');
    s.close();
  });

  it('searchSections takes any text safely and honours k', () => {
    const s = new Store(':memory:');
    const tree = new NoteTree(s);
    for (let i = 0; i < 4; i++) tree.put(note(`n${i}`, `## S\nshared word ${i}`));
    expect(s.notes.searchSections('"unbalanced AND ( NEAR * -', 5)).toEqual([]);
    expect(s.notes.searchSections('', 5)).toEqual([]);
    expect(s.notes.searchSections('shared', 2)).toHaveLength(2);
    s.close();
  });
});

describe('vocabularyOf', () => {
  it('reads Everyday words and Said in meetings', () => {
    expect(vocabularyOf('## Everyday words\nfoo bar\n\n## Other\nbaz')).toBe('foo bar');
    expect(vocabularyOf('## Said in meetings\nhello there\n\n## Other\nbaz')).toBe('hello there');
    expect(vocabularyOf('## Everyday words\nfoo\n\n## Said in meetings\nbar')).toBe('foo\nbar');
  });
});

describe("the map's aliases are in the search row of a page", () => {
  const topic = (id: string, aliases: string[], parent: string | null = null) => ({
    id,
    kind: 'functionality' as const,
    parent,
    title: id,
    summary: 's',
    importance: 3,
    aliases,
    depth: 1,
    status: 'written' as const,
    updatedAt: 0,
  });

  it('finds a new-shape page by the words of an alias in a section search and a page search, and stops when the alias goes', () => {
    const s = new Store(':memory:');
    s.topics.replaceMap([topic('ordering', ['getting a parcel sent out', 'courier dispatch'])], [], []);
    const tree = new NoteTree(s);
    tree.put(
      note(
        'ordering',
        'Lead of the page about nothing in particular.\n\n## How it goes\nA job is created and queued.',
        { kind: 'feature' },
      ),
    );
    expect([...new Set(s.notes.searchSections('who handles the courier dispatch', 3).map((h) => h.noteId))]).toEqual([
      'ordering',
    ]);
    s.topics.replaceMap([topic('ordering', [])], [], []);
    tree.put(
      note(
        'ordering',
        'Lead of the page about nothing in particular.\n\n## How it goes\nA job is created and queued.',
        { kind: 'feature' },
      ),
    );
    expect(s.notes.searchSections('courier dispatch', 3)).toEqual([]);
    s.close();
  });
});

describe('a row of a kind no build writes', () => {
  it('is ignored by the readers, not thrown on', () => {
    const s = new Store(':memory:');
    const tree = new NoteTree(s);
    tree.put(note('system', '## Purpose\noverview', { kind: 'system' }));
    tree.put(note('f1', '## A\nfeature', { kind: 'feature' }));
    // An index that holds rows of other kinds: written here with the kind the type no longer admits.
    for (const [id, kind] of [
      ['f2', 'flow'],
      ['f3', 'module'],
      ['f4', 'deep'],
    ] as const)
      tree.put(note(id, `## A\n${kind}`, { kind: kind as never }));
    expect(lookupNotes(s, 'anything').features.map((n) => n.id)).toEqual(['f1']);
    expect(selectKnowledge(s, 'anything').pages.map((n) => n.id)).toEqual(['f1']);
    expect(topicHits(s, 'feature').map((t) => t.id)).toEqual(['f1']);
    expect(() => tree.catalogue()).not.toThrow();
    s.close();
  });
});

describe('the starting points of a functionality', () => {
  it('stores the function names of an entry file and reads none for a file without any', () => {
    const s = new Store(':memory:');
    s.topics.replaceMap(
      [topic('a')],
      [
        { topicId: 'a', rel: 'src/job.ts', role: 'entry', starts: ['runNightly', 'collect'] },
        { topicId: 'a', rel: 'src/x.ts', role: 'core' },
      ],
      [],
    );
    expect(s.topics.topicFiles('a')).toEqual([
      { topicId: 'a', rel: 'src/job.ts', role: 'entry', starts: ['runNightly', 'collect'] },
      { topicId: 'a', rel: 'src/x.ts', role: 'core' },
    ]);
    s.topics.addTopicFiles([{ topicId: 'a', rel: 'src/y.ts', role: 'support' }]);
    expect(s.topics.topicFiles('a').find((f) => f.rel === 'src/y.ts')).toEqual({
      topicId: 'a',
      rel: 'src/y.ts',
      role: 'support',
    });
    s.close();
  });
});

describe('an index file from before the notes', () => {
  let dir = '';
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = '';
  });
  it('reads a map stored with the old kinds and without starts as functionalities with no starting names', () => {
    dir = tempDir('notes-old-');
    const path = join(dir, 'index.db');
    new Store(path).close();
    const db = new DatabaseSync(path);
    db.exec(
      "INSERT INTO topics (id, kind, title) VALUES ('w', 'workflow', 'A flow'), ('c', 'component', 'A part'), ('k', 'capability', 'A thing'), ('o', 'operation', 'A job')",
    );
    db.exec("INSERT INTO topic_files (topic_id, rel, role) VALUES ('w', 'src/a.ts', 'core')");
    db.close();
    const again = new Store(path);
    expect(again.topics.all().map((t) => t.kind)).toEqual([
      'functionality',
      'functionality',
      'functionality',
      'functionality',
    ]);
    expect(again.topics.topicFiles('w')).toEqual([{ topicId: 'w', rel: 'src/a.ts', role: 'core' }]);
    again.close();
  });
});

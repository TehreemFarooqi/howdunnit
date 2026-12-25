import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { ACTIVE_TOPIC_FLOOR, SECTION_BUDGET_CHARS, selectKnowledge } from '../../../../src/main/brain/retrieve/select';
import { sectionKey } from '../../../../src/main/brain/retrieve/semantic';
import type { Decision } from '../../../../src/main/brain/understand/decisions';
import type { Topic, TopicEdge } from '../../../../src/main/brain/model/topic';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import type { NewNote } from '../../../../src/main/brain/model/note';
import { decisionRecord } from '../../../helpers/decision-mining';

const base = { links: [], related: [], status: 'ok', model: 'm' };
const topic = (id: string, importance = 3): Topic => ({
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
const idOf = (i: number): string => `p${String(i).padStart(2, '0')}`;
const bigText = (words: string, lines = 99): string =>
  `## Summary\n${words}\n${Array.from({ length: lines }, () => 'y'.repeat(49)).join('\n')}`;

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
const map = (s: Store, ids: string[], edges: TopicEdge[] = []): void =>
  s.topics.replaceMap(
    ids.map((id) => topic(id)),
    [],
    edges,
  );

/** 14 pages of about 4,970 characters: 12 of them do not fit beside the overview. */
function bigNotes(
  words: (i: number) => string = (i) => `kw${String(i).padStart(2, '0')} shared`,
  edges: TopicEdge[] = [],
): { s: Store; t: NoteTree } {
  const b = fresh();
  overview(b.t, `## Purpose\n${'o'.repeat(1480)}`);
  for (let i = 0; i < 14; i++) page(b.t, idOf(i), bigText(words(i)));
  map(
    b.s,
    Array.from({ length: 14 }, (_, i) => idOf(i)),
    edges,
  );
  return b;
}

/** The same 14 pages, each a few words long: all the notes fit the budget and are sent whole. */
function fitNotes(
  words: (i: number) => string = (i) => `kw${String(i).padStart(2, '0')} shared`,
  edges: TopicEdge[] = [],
): { s: Store; t: NoteTree } {
  const b = fresh();
  overview(b.t);
  for (let i = 0; i < 14; i++) page(b.t, idOf(i), `## Summary\n${words(i)}`);
  map(
    b.s,
    Array.from({ length: 14 }, (_, i) => idOf(i)),
    edges,
  );
  return b;
}

/** Small notes: a queue topic and a billing topic. */
function smallNotes(queueText = '## Summary\nThe queue holds jobs.'): { s: Store; t: NoteTree } {
  const b = fresh();
  overview(b.t);
  page(b.t, 'queue', queueText);
  page(b.t, 'billing', '## Summary\nBilling makes invoices.');
  map(b.s, ['queue', 'billing']);
  return b;
}

const decision = (id: string, over: Partial<Decision> = {}): Decision =>
  decisionRecord({
    id,
    episode: `commit:${id}`,
    title: `Decision ${id}`,
    alternatives: [],
    anchors: [],
    evidence: [],
    status: 'implemented',
    decidedAt: 1000,
    ...over,
  });
const putDecisions = (s: Store, topicId: string, ds: Decision[]): void => {
  for (const d of ds) s.decisions.putDecisions({ id: d.episode, hash: 'h' }, [d]);
  s.topics.replaceDecisionTopics(ds.map((d) => ({ decisionId: d.id, topicId })));
};

describe('notes that fit the budget', () => {
  it('returns every page in id order, the same for two questions and two sets of active topics; only topicIds change', () => {
    const { s } = smallNotes();
    const a = selectKnowledge(s, 'how are invoices made', { activeTopics: ['queue'] });
    const b = selectKnowledge(s, 'zebra xylophone', { activeTopics: ['billing'] });
    expect(a.pages.map((n) => n.id)).toEqual(['billing', 'queue']);
    expect(JSON.stringify([a.system, a.pages])).toBe(JSON.stringify([b.system, b.pages]));
    expect(a.perQuestion).toBe(false);
    expect(a.topicIds).toEqual(['queue', 'billing']); // the active topic, then the weak text match
    expect(b.topicIds).toEqual(['billing']);
    expect(selectKnowledge(s, 'zebra xylophone', { activeTopics: ['queue'] }).topicIds).toEqual(['queue']);
  });
});

describe('the topic prior', () => {
  it('in large notes an active topic alone sends nothing: sections are chosen by what the question matches', () => {
    const { s } = bigNotes();
    const r = selectKnowledge(s, 'zebra xylophone quartz', { activeTopics: ['p05'] });
    expect(r.perQuestion).toBe(true);
    expect(r.pages).toEqual([]);
    expect(r.coverage).toBe('none');
  });

  it('in notes sent whole the active topic leads the topics when no text matches', () => {
    const { s } = fitNotes();
    const r = selectKnowledge(s, 'zebra xylophone quartz', { activeTopics: ['p05'] });
    expect(r.perQuestion).toBe(false);
    expect(r.topicIds).toEqual(['p05']);
  });

  it('ignores an active topic that has no usable page', () => {
    const { s, t } = bigNotes();
    t.setStatus('p05', 'failed');
    const r = selectKnowledge(s, 'zebra xylophone quartz', { activeTopics: ['p05', 'nope'] });
    expect(r.pages).toEqual([]);
    expect(r.topicIds).toEqual([]);
    // Nothing can be sent, so nothing is covered.
    expect(r.coverage).toBe('none');
    expect(r.reasons).toEqual(['no-match']);
  });

  it('ranks a neighbour of the active topic above an unrelated topic with the same text score (notes sent whole)', () => {
    const { s } = fitNotes(undefined, [{ src: 'p03', dst: 'p07', kind: 'related' }]);
    // Every page matches 'shared' alike; without the prior the order would be by id.
    expect(selectKnowledge(s, 'shared').topicIds).toEqual(['p00', 'p01', 'p02', 'p03', 'p04']);
    expect(selectKnowledge(s, 'shared', { activeTopics: ['p03'] }).topicIds.slice(0, 3)).toEqual(['p03', 'p07', 'p00']);
  });

  it('lets a text match that is more than twice as strong beat an active topic with no match (notes sent whole)', () => {
    const { s } = fitNotes((i) => (i === 9 ? 'alpha beta gamma delta epsilon' : `kw${String(i).padStart(2, '0')}`));
    const best = Math.max(...s.notes.searchSections('alpha beta gamma delta epsilon', 100).map((h) => -h.score));
    expect(best).toBeGreaterThan(2 * ACTIVE_TOPIC_FLOOR);
    const r = selectKnowledge(s, 'alpha beta gamma delta epsilon', { activeTopics: ['p01'] });
    expect(r.topicIds.slice(0, 2)).toEqual(['p09', 'p01']);
  });

  it('does not choose a topic with a zero score', () => {
    const { s } = bigNotes();
    // Only p04 matches; the other 13 topics have no text score and no prior, so they are not chosen.
    const r = selectKnowledge(s, 'kw04');
    expect(r.topicIds).toEqual(['p04']);
    expect(r.pages.map((n) => n.id)).toEqual(['p04']);
  });

  it('gives at most 5 topic ids', () => {
    const { s } = bigNotes();
    expect(selectKnowledge(s, 'shared').topicIds).toHaveLength(5);
  });
});

describe('the page is the unit', () => {
  const ids = (r: { pages: Array<{ id: string }> }): string[] => r.pages.map((n) => n.id);

  it('sends the page whose sections match, and no other', () => {
    const { s, t } = bigNotes();
    page(t, 'p04', '## How it goes\nThe wombat locks rows.');
    const r = selectKnowledge(s, 'wombat');
    expect(ids(r)).toEqual(['p04']);
    expect(r.topicIds).toEqual(['p04']);
    expect(r.coverage).not.toBe('none');
  });

  it('packs sections one by one: a section that does not fit is skipped while smaller ones after it are taken', () => {
    const { s, t } = bigNotes(); // 'shared' matches every page alike
    page(t, 'p99', ['## S', 'shared ' + 'd'.repeat(500)].join(String.fromCharCode(10)));
    expect(ids(selectKnowledge(s, 'shared'))).toContain('p99');
    // Three sections of 18,000 characters, matched best: two fit, the third cannot fit beside them and is skipped, and
    // smaller sections ranked after them still fill the room that is left.
    t.remove('p99');
    for (const id of ['x1', 'x2', 'x3'])
      page(t, id, ['## Big', 'shared shared shared ' + 'd'.repeat(18_000)].join(String.fromCharCode(10)));
    const over = selectKnowledge(s, 'shared');
    expect(ids(over)).toEqual(expect.arrayContaining(['x1', 'x2']));
    expect(ids(over)).not.toContain('x3');
    expect(over.pages.length).toBeGreaterThan(2);
    expect((over.system?.text.length ?? 0) + over.pages.reduce((a, n) => a + n.text.length, 0)).toBeLessThanOrEqual(
      SECTION_BUDGET_CHARS,
    );
    expect([...ids(over)].sort()).toEqual(ids(over));
  });

  it('sends what meaning found and nothing for an active topic alone', () => {
    const { s } = bigNotes();
    expect(ids(selectKnowledge(s, 'zebra xylophone quartz', { activeTopics: ['p05'] }))).toEqual([]);
    const withMeaning = selectKnowledge(s, 'zebra xylophone quartz', { activeTopics: ['p05'], semantic: ['p02'] });
    expect(ids(withMeaning)).toEqual(['p02']);
  });

  it('ignores an unusable page named as an active topic or by meaning', () => {
    const { s, t } = bigNotes();
    page(t, 'p98', '## S\nshared');
    t.setStatus('p98', 'failed');
    expect(ids(selectKnowledge(s, 'zebra xylophone quartz', { activeTopics: ['p98'] }))).toEqual([]);
    expect(ids(selectKnowledge(s, 'zebra xylophone quartz', { semantic: ['p98'] }))).toEqual([]);
  });

  it('orders the topics of the ranked pages by how well they match, at most 5', () => {
    const { s, t } = bigNotes();
    page(t, 'p07', '## S\nwombat wombat wombat wombat');
    page(t, 'p02', '## S\nwombat');
    const r = selectKnowledge(s, 'wombat');
    expect(r.topicIds).toEqual(['p07', 'p02']);
    expect(selectKnowledge(s, 'shared').topicIds).toHaveLength(5);
  });

  it('orders topics by meaning, keywords, then the active list, which does not change the sections sent', () => {
    const { s, t } = bigNotes();
    page(t, 'p04', '## S\nshared wombat');
    const a = selectKnowledge(s, 'shared wombat', { semantic: ['p09', 'p04'], activeTopics: ['p02'] });
    // p04: second by meaning and first by keywords; p02: first of the active list and fourth by keywords; p09: first by meaning only low by keywords; then the keyword ties by id.
    expect(a.topicIds).toEqual(['p04', 'p02', 'p09', 'p00', 'p01']);
    expect(selectKnowledge(s, 'shared wombat', { semantic: ['p09', 'p04'] }).pages).toEqual(a.pages);
  });
});

describe('a page scores by its best section', () => {
  it('does not let a page that repeats a word in many sections outrank a page with one strong section', () => {
    const b = fresh();
    overview(b.t);
    page(b.t, 'a', ['## S', 'quokka'].join(String.fromCharCode(10)), { title: 'Detail' }); // the same title, so the same row score
    page(
      b.t,
      'b',
      Array.from({ length: 5 }, () => ['## S', 'quokka'].join(String.fromCharCode(10))).join(String.fromCharCode(10)),
      { title: 'Detail' },
    );
    map(b.s, ['a', 'b']);
    // Equal best sections: the tie goes to the lower id, so page a comes first. Summed, page b would win.
    expect(selectKnowledge(b.s, 'quokka').topicIds).toEqual(['a', 'b']);
  });
});

describe('coverage is judged from the pages that are sent', () => {
  const lines = (n: number): string => Array.from({ length: n }, () => 'y'.repeat(49)).join(String.fromCharCode(10));
  const NLC = String.fromCharCode(10);
  /** A page with a Not covered line, and four pages that rank above it and use up the room. */
  function skewed(): { s: Store; t: NoteTree } {
    const b = fresh();
    overview(b.t);
    page(b.t, 'big', ['## Summary', 'wombat', 'Not covered here: wombat retries.', lines(250)].join(NLC));
    const section = (i: number): string => ['## S' + i, 'wombat wombat wombat', lines(18)].join(NLC);
    for (const n of [1, 2, 3, 4]) page(b.t, 'part-' + n, Array.from({ length: 14 }, (_, i) => section(i)).join(NLC));
    page(b.t, 'other', '## Summary' + NLC + 'Something else.');
    map(b.s, ['big', 'part-1', 'part-2', 'part-3', 'part-4', 'other']);
    return b;
  }

  it('does not read a page that was ranked and skipped for size, and judges from the pages that are sent', () => {
    const { s } = skewed();
    const r = selectKnowledge(s, 'wombat');
    expect(r.perQuestion).toBe(true);
    expect(r.topicIds).toContain('big');
    expect(r.pages.map((n) => n.id)).not.toContain('big');
    expect(r.pages.map((n) => n.id)).toEqual(expect.arrayContaining(['part-1', 'part-2']));
    expect(r.coverage).not.toBe('none');
    // The "Not covered here" line is on the skipped page only.
    expect(r.reasons).not.toContain('page-says-not-covered');
  });

  it('reads the Not covered line of a page that is sent', () => {
    const { s, t } = skewed();
    page(t, 'part-1', ['## S', 'wombat wombat', 'Not covered here: wombat retries.'].join(NLC));
    const r = selectKnowledge(s, 'wombat');
    expect(r.pages.map((n) => n.id)).toContain('part-1');
    expect(r.reasons).toContain('page-says-not-covered');
  });
});

describe('decisions for a why question', () => {
  it('orders records by status and leaves a superseded record out unless the question is about the past', () => {
    const { s } = smallNotes();
    putDecisions(s, 'queue', [
      decision('d-old', { status: 'superseded', decidedAt: 500 }),
      decision('d-new', { status: 'implemented', decidedAt: 900 }),
      decision('d-unk', { status: 'unknown', decidedAt: 800 }),
      decision('d-prop', { status: 'proposed', decidedAt: 950 }),
    ]);
    const r = selectKnowledge(s, 'why does the queue hold jobs');
    expect(r.decisions.map((d) => d.id)).toEqual(['d-new', 'd-unk', 'd-prop']);
    expect(selectKnowledge(s, 'what does the queue hold').decisions).toEqual([]);
  });

  it('never puts a record from another branch (status unknown) before an implemented one, however new', () => {
    const { s } = smallNotes();
    putDecisions(s, 'queue', [
      decision('d-impl', { status: 'implemented', decidedAt: 100 }),
      decision('d-branch', { status: 'unknown', decidedAt: 9_000 }),
    ]);
    s.docs.replaceSource('decisions', [
      {
        kind: 'decision',
        source: 'decisions',
        locator: 'd-branch',
        ts: 9_000,
        text: 'Decision (unknown, 2026-01-01): pelican storage\nOn branch feature/x, not in the code here.',
      },
    ]);
    const r = selectKnowledge(s, 'why pelican for the queue');
    expect(r.decisions.map((d) => d.id)).toEqual(['d-impl', 'd-branch']);
  });

  it('keeps a superseded record, last, when the question asks about the past', () => {
    const { s } = smallNotes();
    putDecisions(s, 'queue', [
      decision('d-old', { status: 'superseded' }),
      decision('d-new', { status: 'implemented' }),
    ]);
    const r = selectKnowledge(s, 'why did the queue used to hold jobs differently');
    expect(r.decisions.map((d) => d.id)).toEqual(['d-new', 'd-old']);
  });

  it('orders newest first inside a status', () => {
    const { s } = smallNotes();
    putDecisions(s, 'queue', [
      decision('d1', { decidedAt: 100 }),
      decision('d2', { decidedAt: 300 }),
      decision('d3', { decidedAt: 200 }),
    ]);
    expect(selectKnowledge(s, 'why does the queue hold jobs').decisions.map((d) => d.id)).toEqual(['d2', 'd3', 'd1']);
  });

  it('adds records found by the decision search, without repeats', () => {
    const { s } = smallNotes();
    putDecisions(s, 'queue', [decision('d-topic', { decidedAt: 100 })]);
    s.decisions.putDecisions({ id: 'commit:d-found', hash: 'h' }, [decision('d-found', { decidedAt: 900 })]);
    s.docs.replaceSource('decisions', [
      {
        kind: 'decision',
        source: 'decisions',
        locator: 'd-found',
        ts: 900,
        text: 'Decision (implemented, 2026-01-01): pelican storage choice',
      },
      {
        kind: 'decision',
        source: 'decisions',
        locator: 'd-topic',
        ts: 100,
        text: 'Decision (implemented, 2026-01-01): pelican storage choice, again',
      },
    ]);
    const r = selectKnowledge(s, 'why pelican for the queue');
    expect(r.decisions.map((d) => d.id).sort()).toEqual(['d-found', 'd-topic']);
    expect(r.decisions[0].id).toBe('d-found'); // same status: newest first, wherever the record came from
  });

  it('keeps at most 8 records', () => {
    const { s } = smallNotes();
    putDecisions(
      s,
      'queue',
      Array.from({ length: 10 }, (_, i) => decision(`d${i}`, { decidedAt: 100 + i })),
    );
    const r = selectKnowledge(s, 'why does the queue hold jobs');
    expect(r.decisions).toHaveLength(8);
    expect(r.decisions[0].id).toBe('d9');
  });

  it('reads the records of the first three topics only', () => {
    const { s, t } = smallNotes();
    for (const id of ['t1', 't2', 't3']) page(t, id, `## Summary\nqueue ${id}`);
    page(t, 't4', '## Summary\nqueue');
    map(s, ['queue', 'billing', 't1', 't2', 't3', 't4']);
    const spy = vi.spyOn(s.topics, 'decisionsOfTopic');
    const r = selectKnowledge(s, 'why does the queue hold jobs');
    expect(r.topicIds.length).toBeGreaterThan(3);
    expect(spy).toHaveBeenCalledTimes(3);
  });
});

describe('coverage', () => {
  it('is none with no match and no active topic', () => {
    const { s } = smallNotes();
    const r = selectKnowledge(s, 'zebra xylophone');
    expect(r.coverage).toBe('none');
    expect(r.reasons).toEqual(['no-match']);
    expect(r.topicIds).toEqual([]);
  });

  it('is none when a topic is active but nothing in the question matches the notes: the prior alone is not a match', () => {
    const { s } = smallNotes();
    const r = selectKnowledge(s, 'zebra xylophone', { activeTopics: ['queue'] });
    expect(r.topicIds).toEqual(['queue']); // the prior still chooses the page to send
    expect(r.coverage).toBe('none');
    expect(r.reasons).toEqual(['no-match']);
  });

  it('is not none when a topic is active and the question matches the notes', () => {
    const { s } = smallNotes();
    expect(selectKnowledge(s, 'what holds jobs', { activeTopics: ['queue'] }).coverage).not.toBe('none');
  });

  it('is covered only when at least one page was chosen', () => {
    // Notes with an overview and no topic page have nothing to send.
    const b = fresh();
    overview(b.t);
    expect(selectKnowledge(b.s, 'zebra xylophone')).toMatchObject({
      coverage: 'none',
      reasons: ['no-match'],
      pages: [],
      systemMatch: false,
    });
    // A section of the overview that matches the question is a match, though no page was chosen.
    expect(selectKnowledge(b.s, 'what holds jobs')).toMatchObject({ pages: [], systemMatch: true });
    // A section of the overview found by meaning alone is not a match: with vectors every section has a score, so it would match every question.
    expect(
      selectKnowledge(b.s, 'zebra xylophone', { semanticSections: [sectionKey('system', 'Purpose')] }),
    ).toMatchObject({ coverage: 'none', reasons: ['no-match'], systemMatch: false });
    // Over a range of questions and active topics, on small and large notes, covered always comes with a page.
    const { s } = smallNotes();
    const big = bigNotes();
    for (const st of [s, big.s]) {
      for (const q of [
        'what holds jobs',
        'zebra xylophone',
        'shared',
        'why does the queue hold jobs',
        'how does the queue work',
      ]) {
        for (const active of [[], ['queue'], ['p05']]) {
          const r = selectKnowledge(st, q, { activeTopics: active });
          if (r.coverage === 'covered') expect(r.pages.length > 0 || r.systemMatch).toBe(true);
        }
      }
    }
  });

  it('does not count a substring as covering a specific term: retrying does not cover retry', () => {
    const file: Parameters<Store['fileTable']['replaceFileIndex']>[0] = {
      path: 'D:/p/src/retry.ts',
      rel: 'src/retry.ts',
      lang: 'typescript',
      role: 'code',
      method: 'm',
      lines: 3,
      pathTokens: 'retry',
      symbolTokens: '',
      symbols: [],
      imports: [],
    };
    const { s } = smallNotes('## Summary\nThe queue holds jobs while retrying.');
    s.fileTable.replaceFileIndex(file);
    expect(selectKnowledge(s, 'what does retry do in the queue').reasons).toContain('uncovered-term');
    // The whole word retry does cover it, also inside a call or a path.
    const ok = smallNotes('## Summary\nThe queue holds jobs and calls retry() from src/retry.ts.');
    ok.s.fileTable.replaceFileIndex(file);
    expect(selectKnowledge(ok.s, 'what does retry do in the queue').reasons).not.toContain('uncovered-term');
  });

  it('is thin with uncovered-term when the question names a function the index has and the pages do not mention', () => {
    const { s } = smallNotes();
    s.fileTable.replaceFileIndex({
      path: 'D:/p/src/retry.ts',
      rel: 'src/retry.ts',
      lang: 'typescript',
      role: 'code',
      method: 'm',
      lines: 10,
      pathTokens: 'src retry',
      symbolTokens: 'retryBackoff',
      symbols: [{ name: 'retryBackoff', kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
      imports: [],
    });
    const r = selectKnowledge(s, 'what is retryBackoff in the queue');
    expect(r.coverage).toBe('thin');
    expect(r.reasons).toContain('uncovered-term');
    // The same question is covered once a chosen page mentions the function.
    const mention = smallNotes('## Summary\nThe queue holds jobs and calls retryBackoff.');
    mention.s.fileTable.replaceFileIndex({
      path: 'D:/p/src/retry.ts',
      rel: 'src/retry.ts',
      lang: 'typescript',
      role: 'code',
      method: 'm',
      lines: 10,
      pathTokens: 'src retry',
      symbolTokens: 'retryBackoff',
      symbols: [{ name: 'retryBackoff', kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
      imports: [],
    });
    expect(selectKnowledge(mention.s, 'what is retryBackoff in the queue')).toMatchObject({
      coverage: 'covered',
      reasons: [],
    });
  });

  it('counts a word with a digit as a specific term, and a file stem the index knows', () => {
    const { s } = smallNotes();
    const r = selectKnowledge(s, 'what is v2 in the queue');
    expect(r.reasons).toContain('uncovered-term');
    s.fileTable.replaceFileIndex({
      path: 'D:/p/src/scheduler.ts',
      rel: 'src/scheduler.ts',
      lang: 'typescript',
      role: 'code',
      method: 'm',
      lines: 3,
      pathTokens: 'scheduler',
      symbolTokens: '',
      symbols: [],
      imports: [],
    });
    expect(selectKnowledge(s, 'what is scheduler in the queue').reasons).toContain('uncovered-term');
  });

  it('is thin for a stale page', () => {
    const { s, t } = smallNotes();
    t.setStatus('queue', 'stale', Date.UTC(2026, 10, 5));
    const r = selectKnowledge(s, 'what holds jobs');
    expect(r.coverage).toBe('thin');
    expect(r.reasons).toEqual(['stale-page']);
  });

  it('is thin when a page ends with a Not covered line that shares a word with the question', () => {
    const { s } = smallNotes(
      '## Summary\nThe queue holds jobs.\n\n## Gaps\nNot covered here: retries and dead letters.',
    );
    const r = selectKnowledge(s, 'what about retries in the queue');
    expect(r.coverage).toBe('thin');
    expect(r.reasons).toEqual(['page-says-not-covered']);
    expect(selectKnowledge(s, 'what holds jobs')).toMatchObject({ coverage: 'covered', reasons: [] });
  });

  it('is thin for a why question that has no decision, and covered when one exists', () => {
    const { s } = smallNotes();
    const r = selectKnowledge(s, 'why does the queue hold jobs');
    expect(r.coverage).toBe('thin');
    expect(r.reasons).toEqual(['no-decision']);
    putDecisions(s, 'queue', [decision('d1')]);
    expect(selectKnowledge(s, 'why does the queue hold jobs')).toMatchObject({ coverage: 'covered', reasons: [] });
  });

  it('is thin for a steps question when the first topic page has no long How it goes section', () => {
    const { s } = smallNotes();
    const r = selectKnowledge(s, 'how does the queue work');
    expect(r.coverage).toBe('thin');
    expect(r.reasons).toEqual(['no-steps']);
    const flow = smallNotes(
      `## Summary\nThe queue holds jobs.\n\n## How it goes\n${'A job is taken, run and marked done. '.repeat(8)}`,
    );
    expect(selectKnowledge(flow.s, 'how does the queue work')).toMatchObject({ coverage: 'covered', reasons: [] });
  });

  it('does not take a section headed How it works for the steps section', () => {
    const flow = smallNotes(
      `## Summary\nThe queue holds jobs.\n\n## How it works\n${'A job is taken, run and marked done. '.repeat(8)}`,
    );
    expect(selectKnowledge(flow.s, 'how does the queue work')).toMatchObject({
      coverage: 'thin',
      reasons: ['no-steps'],
    });
  });

  it('wants a How it goes section of at least 200 characters, counting its heading: 199 is thin, 200 is covered', () => {
    const head = '## How it goes\n';
    const section = (len: number): string =>
      `## Summary\nThe queue holds jobs.\n\n${head}${'a'.repeat(len - head.length)}`;
    const short = smallNotes(section(199));
    const exact = smallNotes(section(200));
    expect(selectKnowledge(short.s, 'how does the queue work')).toMatchObject({
      coverage: 'thin',
      reasons: ['no-steps'],
    });
    expect(selectKnowledge(exact.s, 'how does the queue work')).toMatchObject({ coverage: 'covered', reasons: [] });
  });

  it('is covered otherwise', () => {
    const { s } = smallNotes();
    expect(selectKnowledge(s, 'what holds jobs')).toMatchObject({ coverage: 'covered', reasons: [] });
  });
});

describe('index queries', () => {
  it('makes a fixed number of index queries whatever the notes hold, and at most 12 term lookups in all', () => {
    const { s } = bigNotes(undefined, [{ src: 'p01', dst: 'p02', kind: 'related' }]);
    putDecisions(s, 'p01', [decision('d1')]);
    const spies = {
      sections: vi.spyOn(s.notes, 'searchSections'),
      docs: vi.spyOn(s.docs, 'search'),
      decision: vi.spyOn(s.decisions, 'get'),
      decisionsOfTopic: vi.spyOn(s.topics, 'decisionsOfTopic'),
      edges: vi.spyOn(s.topics, 'topicEdges'),
      topics: vi.spyOn(s.topics, 'all'),
      sym: vi.spyOn(s.symbols, 'symbolsByNorm'),
      file: vi.spyOn(s.fileTable, 'filesByStem'),
    };
    const q =
      'why did alphaone betatwo gammathree deltafour epsilonfive zetasix etaseven thetaeight iotanine kappaten lambdaeleven mutwelve nuthirteen xifourteen kw03';
    const r = selectKnowledge(s, q, { activeTopics: ['p01'] });
    expect(r.decisions.length).toBeGreaterThan(0);
    const n = (k: keyof typeof spies): number => spies[k].mock.calls.length;
    expect(n('sections')).toBe(1);
    expect(n('docs')).toBe(1);
    expect(n('topics')).toBe(1);
    expect(n('edges')).toBe(1); // one active topic
    expect(n('decisionsOfTopic')).toBeLessThanOrEqual(3);
    expect(n('decision')).toBeLessThanOrEqual(5);
    // Terms the index does not know: the symbol lookup finds nothing, so the file lookup follows, up to 12 lookups in all.
    expect(n('sym') + n('file')).toBeLessThanOrEqual(12);
    expect(n('sym')).toBeGreaterThan(0);
  });

  it('tries the file lookup for a term only when the symbol lookup found nothing', () => {
    const { s } = smallNotes();
    s.fileTable.replaceFileIndex({
      path: 'D:/p/src/retry.ts',
      rel: 'src/retry.ts',
      lang: 'typescript',
      role: 'code',
      method: 'm',
      lines: 10,
      pathTokens: 'retry',
      symbolTokens: 'retryBackoff',
      symbols: [{ name: 'retryBackoff', kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
      imports: [],
    });
    const file = vi.spyOn(s.fileTable, 'filesByStem');
    expect(selectKnowledge(s, 'what is retryBackoff in the queue').reasons).toContain('uncovered-term');
    expect(file.mock.calls.some((c) => String(c[0]).toLowerCase() === 'retrybackoff')).toBe(false);
  });
});

describe('large notes send their best sections, not whole pages', () => {
  const filler = (n: number): string => Array.from({ length: n }, () => 'y'.repeat(49)).join('\n');
  /** Eight pages of four sections of about 2,500 characters: about 80,000 characters, over the budget for sending the notes whole. */
  function sectioned(): { s: Store; t: NoteTree } {
    const b = fresh();
    overview(b.t);
    for (let i = 0; i < 8; i++) {
      const words = (sec: string): string =>
        i === 2 && sec === 'Three' ? 'zebra lanterns' : i === 5 && sec === 'One' ? 'quartz lanterns' : 'plain';
      page(
        b.t,
        idOf(i),
        ['One', 'Two', 'Three', 'Four'].map((sec) => `## ${sec}\n${words(sec)}\n${filler(50)}`).join('\n'),
      );
    }
    map(
      b.s,
      Array.from({ length: 8 }, (_, i) => idOf(i)),
    );
    return b;
  }

  it('sends the sections that match, not the rest of their page', () => {
    const { s } = sectioned();
    const r = selectKnowledge(s, 'zebra');
    expect(r.perQuestion).toBe(true);
    const p = r.pages.find((n) => n.id === 'p02')!;
    expect(p.text).toContain('## Three');
    expect(p.text).toContain('zebra');
    expect(p.text).not.toContain('## One');
    expect(r.pages.map((n) => n.id)).toEqual(['p02']);
  });

  it('takes sections from several pages, and the text sent stays within the budget beside the system page', () => {
    const { s } = sectioned();
    const r = selectKnowledge(s, 'lanterns');
    expect(r.pages.map((n) => n.id)).toEqual(['p02', 'p05']);
    expect(r.pages.find((n) => n.id === 'p05')!.text).toContain('## One');
    const wide = selectKnowledge(s, 'plain lanterns');
    const sent = (wide.system?.text.length ?? 0) + wide.pages.reduce((a, n) => a + n.text.length, 0);
    expect(sent).toBeLessThanOrEqual(SECTION_BUDGET_CHARS);
    expect(wide.pages.length).toBeGreaterThan(3);
  });

  it('sends a section found by meaning alone, fused with the keyword matches', () => {
    const { s } = sectioned();
    const r = selectKnowledge(s, 'zebra', { semanticSections: [sectionKey('p07', 'Two')] });
    expect(r.pages.map((n) => n.id)).toEqual(['p02', 'p07']);
    const p7 = r.pages.find((n) => n.id === 'p07')!;
    expect(p7.text).toContain('## Two');
    expect(p7.text).not.toContain('## One');
    expect(r.topicIds.slice(0, 2).sort()).toEqual(['p02', 'p07']);
  });

  it('a section key of a page or section that does not exist is ignored', () => {
    const { s } = sectioned();
    const plain = selectKnowledge(s, 'zebra');
    expect(
      selectKnowledge(s, 'zebra', { semanticSections: [sectionKey('nope', 'Two'), sectionKey('p07', 'Nine')] }),
    ).toEqual(plain);
  });

  it('notes within the budget are still sent whole', () => {
    const { s } = smallNotes();
    const r = selectKnowledge(s, 'queue', { semanticSections: [sectionKey('billing', 'Summary')] });
    expect(r.perQuestion).toBe(false);
    expect(r.pages.map((n) => n.id)).toEqual(['billing', 'queue']);
  });
});

describe('a long overview', () => {
  const sent = (overviewChars: number, pages = 14): { parts: number; perQuestion: boolean } => {
    const b = fresh();
    overview(b.t, `## Purpose\n${'o'.repeat(overviewChars)}`);
    for (let i = 0; i < pages; i++) page(b.t, idOf(i), bigText(`kw${i} shared`, 40));
    map(
      b.s,
      Array.from({ length: pages }, (_, i) => idOf(i)),
    );
    const r = selectKnowledge(b.s, 'shared');
    return { parts: r.pages.reduce((a, n) => a + n.text.length, 0), perQuestion: r.perQuestion };
  };

  it('takes no more of the parts’ room than what counts of it when sections are chosen for a question', () => {
    const long = sent(38_000, 30);
    expect(long).toEqual(sent(16_000, 30));
    expect(long.perQuestion).toBe(true);
    expect(long.parts).toBeGreaterThan(SECTION_BUDGET_CHARS / 2);
  });

  it('takes its own room, and leaves the parts theirs', () => {
    const long = sent(38_000);
    expect(long).toEqual(sent(16_000));
    expect(long.parts).toBeGreaterThan(SECTION_BUDGET_CHARS / 2);
    // The parts alone fit what may be sent whole beside an overview, however long it is.
    expect(long.perQuestion).toBe(false);
  });
});

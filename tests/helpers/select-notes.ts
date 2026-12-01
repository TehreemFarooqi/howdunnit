import { afterEach } from 'vitest';
import { Store } from '../../src/main/brain/index/store';
import { type SelectContext, type Selection } from '../../src/main/brain/retrieve/select';
import { sectionKey } from '../../src/main/brain/retrieve/semantic';
import type { Decision } from '../../src/main/brain/understand/decisions';
import type { Topic, TopicEdge } from '../../src/main/brain/model/topic';
import { pageRunKey } from '../../src/main/brain/understand/page-run';
import { NoteTree } from '../../src/main/brain/understand/tree';
import type { NewNote } from '../../src/main/brain/model/note';
import { decisionRecord } from './decision-mining';

export const base = { links: [], related: [], status: 'ok', model: 'm' };
export const topic = (id: string, title: string, importance: number, aliases: string[]): Topic => ({
  id,
  kind: 'functionality',
  parent: null,
  title,
  summary: 's',
  importance,
  aliases,
  depth: 1,
  status: 'written',
  updatedAt: 0,
});
export const decision = (id: string): Decision =>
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

export let open: Store[] = [];
afterEach(() => {
  for (const s of open) s.close();
  open = [];
});

export const IDS = ['queue', 'billing', 'auth', 'search'] as const;
export const TITLES = ['Job queue', 'Billing runs', 'Sign in', 'Search index'];
export const ALIASES = [['the backlog'], ['invoicing'], ['login'], ['finder']];

/** Four topic pages and a decision; `pad` makes each section that many lines long. Each page has a run record with a 35,000-character limit, so these long pages are sent as written. */
export function projectNotes(pad: number): Store {
  const s = new Store(':memory:');
  open.push(s);
  const t = new NoteTree(s);
  const put = (n: Partial<NewNote> & { id: string; text: string }): void =>
    t.put({ kind: 'feature', parent: 'system', title: n.id, ...base, ...n });
  const filler = (word: string): string =>
    Array.from({ length: pad }, (_, i) => `${word} line ${i} ${'y'.repeat(60)}`).join('\n');
  t.put({
    id: 'system',
    kind: 'system',
    parent: null,
    title: 'Overview',
    text: `## Purpose\nA job service for invoices.\n${filler('overview')}`,
    ...base,
  });
  put({
    id: 'queue',
    title: TITLES[0],
    text: `## Summary\nThe queue holds jobs and the backlog.\n${filler('queue')}\n\n## How it goes\nA job is added, then locked, then run, then marked done by the worker. ${'step '.repeat(50)}\n${filler('steps')}`,
  });
  put({
    id: 'billing',
    title: TITLES[1],
    text: `## Summary\nBilling makes invoices every month.\n${filler('billing')}\n\n## Not covered\nNot covered here: refunds`,
  });
  put({ id: 'auth', title: TITLES[2], text: `## Summary\nSign in uses a one time code.\n${filler('auth')}` });
  put({ id: 'search', title: TITLES[3], text: `## Summary\nThe search index lists files.\n${filler('search')}` });
  const edges: TopicEdge[] = [{ src: 'queue', dst: 'billing', kind: 'related' }];
  for (const id of IDS) s.meta.set(pageRunKey(id), JSON.stringify({ pageLimit: 35_000 }));
  s.topics.replaceMap(
    IDS.map((id, i) => topic(id, TITLES[i], 4 - i, ALIASES[i])),
    [],
    edges,
  );
  s.decisions.putDecisions({ id: 'commit:d1', hash: 'h' }, [decision('d1')]);
  s.topics.replaceDecisionTopics([{ decisionId: 'd1', topicId: 'queue' }]);
  return s;
}

export const summary = (s: Selection) => ({
  system: s.system?.id ?? null,
  pages: s.pages.map((p) => [p.id, p.text.length]),
  perQuestion: s.perQuestion,
  topicIds: s.topicIds,
  decisions: s.decisions.map((d) => d.id),
  coverage: s.coverage,
  reasons: s.reasons,
  systemMatch: s.systemMatch,
});

export const QUESTIONS = [
  'why is the queue stored in SQLite',
  'what are the steps to run a job',
  'how does the quokka flux capacitor work',
  'Billing runs',
  'how does invoicing work',
  'zebra xylophone',
];
export const contexts = (): SelectContext[] => [
  {},
  {
    semanticSections: [
      sectionKey('auth', 'Summary'),
      sectionKey('queue', 'How it goes'),
      sectionKey('nowhere', 'Summary'),
    ],
  },
  { activeTopics: ['billing', 'search', 'missing'] },
];

/** Each sent page with its length and the headings of the sections sent. */
export const sent = (s: Selection) => ({
  ...summary(s),
  pages: s.pages.map((p) => [p.id, p.text.length, [...p.text.matchAll(/^## (.+)$/gm)].map((m) => m[1])]),
});

/** Small notes whose system page has a steps section and whose topic pages have none. */
export function stepsNotes(): Store {
  const s = new Store(':memory:');
  open.push(s);
  const t = new NoteTree(s);
  t.put({
    id: 'system',
    kind: 'system',
    parent: null,
    title: 'Overview',
    text: `## Purpose\nA service that renders zorblat reports.\n\n## How it goes\nA zorblat request is read, then checked, then rendered, then stored. ${'step '.repeat(50)}`,
    ...base,
  });
  t.put({
    id: 'queue',
    kind: 'feature',
    parent: 'system',
    title: 'Job queue',
    text: '## Summary\nQueue holds jobs until workers take them.',
    ...base,
  });
  t.put({
    id: 'billing',
    kind: 'feature',
    parent: 'system',
    title: 'Billing runs',
    text: '## Summary\nBilling makes invoices every month.',
    ...base,
  });
  s.topics.replaceMap([topic('queue', 'Job queue', 4, []), topic('billing', 'Billing runs', 3, [])], [], []);
  return s;
}

/**
 * Notes over the budget with two very long sections that cannot both fit, and smaller sections ranked after them. Each page
 * has a run record with a 35,000-character limit, so the long pages are sent as written.
 */
export function overBudgetNotes(): Store {
  const s = new Store(':memory:');
  open.push(s);
  const t = new NoteTree(s);
  const put = (id: string, title: string, text: string): void =>
    t.put({ id, kind: 'feature', parent: 'system', title, text, ...base });
  const lines = (word: string, n: number): string =>
    Array.from({ length: n }, (_, i) => `${word} line ${i} ${'y'.repeat(60)}`).join('\n');
  t.put({
    id: 'system',
    kind: 'system',
    parent: null,
    title: 'Overview',
    text: '## Purpose\nA service that keeps accounts.',
    ...base,
  });
  put(
    'alpha',
    'Accounts',
    `## Huge\nThe ledger is kept in one table.\n${lines('huge', 560)}\n\n## Small\nThe ledger is backed up nightly.\n${lines('small', 25)}`,
  );
  put(
    'bravo',
    'Payments',
    `## Big\nPayments post to the ledger.\n${lines('big', 420)}\n\n## Tail\nRefunds post to the ledger too.\n${lines('tail', 20)}`,
  );
  put(
    'exports',
    'Exports',
    `## Export one\nExports read the ledger.\n${lines('old', 40)}\n\n## Export two\nExports are zipped.\n${lines('zip', 40)}`,
  );
  put('quiet', 'Settings', `## Options\nSettings hold the currency.\n${lines('opt', 30)}`);
  s.topics.replaceMap(
    [
      topic('alpha', 'Accounts', 4, []),
      topic('bravo', 'Payments', 3, []),
      topic('exports', 'Exports', 3, []),
      topic('quiet', 'Settings', 2, []),
    ],
    [],
    [{ src: 'alpha', dst: 'exports', kind: 'related' }],
  );
  for (const id of ['alpha', 'bravo', 'exports', 'quiet'])
    s.meta.set(pageRunKey(id), JSON.stringify({ pageLimit: 35_000 }));
  return s;
}

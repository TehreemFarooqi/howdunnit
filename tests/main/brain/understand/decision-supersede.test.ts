import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { emptyQuality, recomputeStatuses, type Decision } from '../../../../src/main/brain/understand/decisions';
import { OFF_BRANCH_NOTE } from '../../../../src/main/brain/index/commit-branch';
import { decisionRecord } from '../../../helpers/decision-mining';

// When a record that says it replaces another is allowed to retire it, and which of two records that name each other stands.
// Every case runs for the two ways a replacement finds its older record: by the older record's exact title, and by the words
// of `replaces` found in the older record's title and statement. The rules of each way alone (which candidate wins, the
// share of the words, identifiers and numbers) are in decision-content-replace.test.ts and decision-recall.test.ts.

const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const DAY = 86_400_000;
const WORDS = 'rounding the hour value to the nearest hour';

interface Way {
  name: 'by title' | 'by content';
  file: string;
  /** A name the code holds, and a path it does not. */
  present: string;
  gone: string;
  older(over?: Partial<Decision>): Decision;
  newer(over?: Partial<Decision>): Decision;
}

const byTitle: Way = {
  name: 'by title',
  file: 'src/queue.ts',
  present: 'claimJob',
  gone: 'src/gone.ts',
  older: (over = {}) =>
    decisionRecord({
      id: 'old',
      episode: 'commit:old',
      title: 'Use Redis for the queue',
      decidedAt: T - DAY,
      anchors: [],
      ...over,
    }),
  newer: (over = {}) =>
    decisionRecord({
      id: 'new',
      episode: 'commit:new',
      title: 'Use SQLite for the queue',
      anchors: [],
      replaces: 'Use Redis for the queue',
      replacesQuote: 'This replaces the Redis queue',
      replacesRef: 'commit:new0000',
      replacesAt: T,
      tentative: false,
      ...over,
    }),
};

const contentRec = (over: Partial<Decision>): Decision =>
  decisionRecord({
    id: 'd',
    episode: 'commit:d',
    title: 'Something',
    statement: 'Something was decided.',
    reason: '',
    alternatives: [],
    kind: 'behaviour',
    anchors: [],
    evidence: [{ ref: 'commit:a1b2c3d', quote: 'We decided something in this change' }],
    decidedAt: T - DAY,
    ...over,
  });
const byContent: Way = {
  name: 'by content',
  file: 'src/clock.ts',
  present: 'nowStamp',
  gone: 'nowhere.ts',
  older: (over = {}) =>
    contentRec({
      id: 'old',
      episode: 'commit:old',
      title: 'Round Now_stamp to nearest hour',
      statement: 'The value is rounded to the nearest hour.',
      ...over,
    }),
  newer: (over = {}) =>
    contentRec({
      id: 'new',
      episode: 'commit:new',
      title: 'Back to the exact hour',
      statement: 'The clock returns the exact time.',
      decidedAt: T,
      replaces: WORDS,
      replacesQuote: 'back to the exact time, no rounding',
      replacesRef: 'commit:new0000',
      replacesAt: T,
      tentative: false,
      ...over,
    }),
};
const WAYS = [byTitle, byContent];

function addFile(store: Store, rel: string, symbol: string, text: string): void {
  const path = `/p/${rel}`;
  store.fileTable.replaceFileIndex({
    path,
    rel,
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: rel,
    symbolTokens: symbol,
    symbols: [{ name: symbol, kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
    imports: [],
  });
  store.docs.replaceSource(path, [{ kind: 'code', source: path, locator: 'L1-10', ts: T, text }]);
}
function project(): Store {
  const store = new Store(':memory:');
  addFile(store, 'src/queue.ts', 'claimJob', 'export function claimJob() { return "visibility timeout"; }');
  addFile(store, 'src/clock.ts', 'nowStamp', 'export function nowStamp() { return 1; }');
  return store;
}
const put = (store: Store, d: Decision, files: string[]): void =>
  store.decisions.putDecisions({ id: d.episode, hash: `h-${d.id}`, files }, [d]);
const status = (store: Store, id: string): string | undefined => store.decisions.get(id)?.status;

interface Row {
  name: string;
  ways?: Way[];
  /** 'F' stands for the file of the way. */
  olderFiles?: string[];
  newerFiles?: string[];
  olderOver?: (w: Way) => Partial<Decision>;
  newerOver?: (w: Way) => Partial<Decision>;
  /** Both records in one episode, with these files. */
  sameEpisode?: string[];
  sameTopic?: boolean;
  /** Writes a commit that is on another branch than the checked-out one, and gives the newer record that commit. */
  offBranch?: boolean;
  /** The replacement is established: the older record is superseded by the newer. */
  retires: boolean;
  /** What the newer record's status is, when the case is about it. */
  newer?: { status?: string; statusNote?: string };
}

const ROWS: Row[] = [
  { name: 'a shared file', retires: true },
  { name: 'no shared file, topic, episode or anchor', olderFiles: ['other.ts'], retires: false },
  {
    name: 'a shared topic and no shared file',
    olderFiles: ['a.ts'],
    newerFiles: ['b.ts'],
    sameTopic: true,
    retires: true,
  },
  { name: 'a shared episode', ways: [byTitle], sameEpisode: [], retires: true },
  {
    name: 'only an anchor in common, trimmed and lower-cased',
    ways: [byContent],
    olderFiles: ['other.ts'],
    newerFiles: ['third.ts'],
    olderOver: () => ({ anchors: [' SRC/Clock.ts '] }),
    newerOver: () => ({ anchors: ['src/clock.ts'] }),
    retires: true,
  },
  {
    name: 'no verified quote',
    newerOver: () => ({ replacesQuote: null, replacesRef: null, replacesAt: null }),
    retires: false,
  },
  { name: 'a tentative replacement', newerOver: () => ({ tentative: true }), retires: false },
  {
    name: 'a proposed replacing record',
    newerOver: () => ({
      anchors: ['src/planned.ts'],
      evidence: [{ ref: 'exchange:s1#u0', quote: 'we should add a planner' }],
    }),
    newer: { status: 'proposed' },
    retires: false,
  },
  {
    name: 'a replacing record from a commit off the checked-out branch',
    offBranch: true,
    newer: { statusNote: 'off-branch' },
    retires: false,
  },
  {
    name: 'anchors of the older record in the code and none of the replacing record',
    olderFiles: ['F'],
    newerFiles: ['F', 'GONE'],
    olderOver: (w) => ({ anchors: [w.present] }),
    newerOver: (w) => ({ anchors: [w.gone] }),
    newer: { status: 'unknown', statusNote: 'code-gone' },
    retires: false,
  },
  {
    name: 'anchors of the older record in the code and a replacing record whose anchors are not in the code',
    olderOver: (w) => ({ anchors: [w.file] }),
    newerOver: () => ({ anchors: ['nowhere.ts'] }),
    retires: false,
  },
  {
    name: 'anchors of the older record in the code and a replacing record that names one of them',
    olderOver: (w) => ({ anchors: [w.present] }),
    newerOver: (w) => ({ anchors: [w.file] }),
    retires: true,
  },
  {
    name: 'anchors of the older record in the code and a replacing record that names none',
    olderOver: (w) => ({ anchors: [w.present] }),
    newerOver: () => ({ anchors: [] }),
    retires: true,
  },
];

describe('a replacement is established only on the evidence', () => {
  const cases = ROWS.flatMap((row) => (row.ways ?? WAYS).map((way) => [`${way.name}: ${row.name}`, row, way] as const));
  it.each(cases)('%s', async (_label, row, way) => {
    const store = project();
    const older = way.older(row.olderOver?.(way));
    const newer = way.newer(row.newerOver?.(way));
    const files = (xs: string[] | undefined): string[] =>
      (xs ?? ['F']).map((x) => (x === 'F' ? way.file : x === 'GONE' ? way.gone : x));
    if (row.sameEpisode) {
      const episode = 'commit:same';
      store.decisions.putDecisions({ id: episode, hash: 'h', files: files(row.sameEpisode) }, [
        { ...older, episode },
        { ...newer, episode },
      ]);
    } else {
      let n = newer;
      if (row.offBranch) {
        const full = 'b'.repeat(40);
        store.docs.replaceSource(
          'git',
          [
            {
              kind: 'commit',
              source: 'git',
              locator: full,
              ts: T,
              text: `Commit bbbbbbb (2026-01-10, on branch feature/x, ${OFF_BRANCH_NOTE}): a change`,
            },
          ],
          [{ sha: full, path: way.file }],
        );
        n = { ...newer, episode: `commit:${full}`, anchors: [way.file] };
      }
      put(store, older, files(row.olderFiles));
      put(store, n, files(row.newerFiles));
    }
    if (row.sameTopic) {
      store.topics.replaceDecisionTopics([
        { decisionId: 'old', topicId: 't1' },
        { decisionId: 'new', topicId: 't1' },
      ]);
    }
    const q = emptyQuality();
    await recomputeStatuses(store, { prune: false, quality: q });

    if (row.retires) {
      expect(store.decisions.get('old')).toMatchObject({ status: 'superseded', supersededBy: 'new' });
      expect(store.decisions.get('new')).toMatchObject({
        replaces: 'old',
        replacesQuote: newer.replacesQuote,
        tentative: false,
      });
      expect(q.replacementEstablished).toBe(1);
      expect(q.replacementNotEstablished).toBe(0);
      expect(q.replacementByContent).toBe(way.name === 'by content' ? 1 : 0);
    } else {
      expect(status(store, 'old')).not.toBe('superseded');
      expect(store.decisions.get('old')?.supersededBy).toBeNull();
      expect(store.decisions.get('new')?.replaces).toBe(newer.replaces); // the words stay as a note
      expect(q.replacementEstablished).toBe(0);
      expect(q.replacementNotEstablished).toBe(1);
      expect(q.replacementByContent).toBe(0);
    }
    if (row.newer) expect(store.decisions.get('new')).toMatchObject(row.newer);
  });
});

describe('records that name each other', () => {
  const pair = (way: Way, aAt: number | null, bAt: number | null): Decision[] => {
    const a = way.name === 'by title' ? 'Use Redis' : 'Round Now_stamp to nearest hour';
    const b = way.name === 'by title' ? 'Use SQLite' : 'Exact time of day';
    return way.name === 'by title'
      ? [
          byTitle.older({
            id: 'aaa',
            episode: 'commit:aaa',
            title: a,
            decidedAt: T,
            replaces: b,
            replacesQuote: 'switched back to Redis again',
            replacesRef: 'commit:aaa0000',
            replacesAt: aAt,
          }),
          byTitle.older({
            id: 'bbb',
            episode: 'commit:bbb',
            title: b,
            decidedAt: T,
            replaces: a,
            replacesQuote: 'moved from Redis to SQLite',
            replacesRef: 'commit:bbb0000',
            replacesAt: bAt,
          }),
        ]
      : [
          byContent.older({
            id: 'aaa',
            episode: 'commit:aaa',
            replaces: 'exact time of day, no rounding of the value',
            replacesQuote: 'we are going back to the exact time',
            replacesRef: 'commit:aaa0000',
            replacesAt: aAt,
          }),
          byContent.older({
            id: 'bbb',
            episode: 'commit:bbb',
            title: b,
            statement: 'The clock gives the exact time of day with no rounding of the value.',
            replaces: WORDS,
            replacesQuote: 'back to the exact time, no rounding',
            replacesRef: 'commit:bbb0000',
            replacesAt: bAt,
          }),
        ];
  };
  // [way, source time of a's words, source time of b's words, the record that stands, or null when neither is retired]
  const CASES: Array<[Way, string, number | null, number | null, 'aaa' | 'bbb' | null]> = [
    [byTitle, 'the later source time stands', T, T + DAY, 'bbb'],
    [byTitle, 'the later source time stands, the other way round', T + DAY, T, 'aaa'],
    [byTitle, 'equal times retire neither, whatever the ids', T, T, null],
    [byTitle, 'a missing time retires neither', null, T, null],
    [byContent, 'the later source time stands', T, T + DAY, 'bbb'],
  ];
  it.each(CASES.map(([way, name, ...rest]) => [`${way.name}: ${name}`, way, ...rest] as const))(
    '%s',
    async (_label, way, aAt, bAt, stands) => {
      const store = project();
      const records = pair(way, aAt, bAt);
      for (const d of records) put(store, d, [way.file]);
      for (let i = 0; i < 2; i++) {
        await recomputeStatuses(store, { prune: false });
        if (stands === null) {
          expect(store.decisions.get('aaa')).toMatchObject({ status: 'unknown', supersededBy: null });
          expect(store.decisions.get('bbb')).toMatchObject({ status: 'unknown', supersededBy: null });
        } else {
          const loser = stands === 'bbb' ? 'aaa' : 'bbb';
          const words = records.find((d) => d.id === loser)!.replaces;
          expect(store.decisions.get(loser)).toMatchObject({
            status: 'superseded',
            supersededBy: stands,
            replaces: words,
          });
          expect(store.decisions.get(stands)).toMatchObject({ status: 'unknown', supersededBy: null, replaces: loser });
        }
      }
    },
  );
});

import { describe, expect, it, vi } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import {
  DECISION_RULES_VERSION,
  NOT_FOUND_NOTE,
  STATUS_NOTES,
  emptyDrops,
  findQuote,
  quoteSpan,
  recomputeStatuses,
  renderDecision,
  statusNoteSentence,
  validateDecisions,
  type Decision,
  type RawDecision,
} from '../../../../src/main/brain/understand/decisions';
import type { Episode } from '../../../../src/main/brain/model/episode';
import { mineDecisions } from '../../../../src/main/services/notes/decision-mining';
import { OFF_BRANCH_NOTE } from '../../../../src/main/brain/index/commit-branch';
import { decisionRecord } from '../../../helpers/decision-mining';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const DAY = 86_400_000;
const REF = 'commit:a1b2c3d';
const noRedact = async (t: string[]): Promise<string[]> => t;

const episode = (refs: Record<string, string>, over: Partial<Episode> = {}): Episode => ({
  id: `commit:${SHA}`,
  kind: 'commit',
  ts: T,
  signal: 5,
  text: '',
  refs,
  hash: 'h',
  files: [],
  ...over,
});

const raw = (over: Partial<RawDecision> = {}): RawDecision => ({
  title: 'Keep retries in SQLite',
  statement: 'Retry jobs stay in SQLite.',
  reason: '',
  reasonQuote: undefined,
  alternatives: ['Redis'],
  kind: 'architecture',
  anchors: [],
  evidence: [{ ref: REF, quote: 'x' }],
  replaces: null,
  ...over,
});

const one = async (
  r: RawDecision,
  ep: Episode,
): Promise<{ d: Decision | undefined; drops: ReturnType<typeof emptyDrops> }> => {
  const drops = emptyDrops();
  const [d] = await validateDecisions([r], ep, 'm', noRedact, drops);
  return { d, drops };
};

function project(): Store {
  const store = new Store(':memory:');
  const path = '/p/src/queue.ts';
  store.fileTable.replaceFileIndex({
    path,
    rel: 'src/queue.ts',
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: 'src/queue.ts',
    symbolTokens: 'claimJob',
    symbols: [{ name: 'claimJob', kind: 'function', startLine: 1, endLine: 5, depth: 0 }],
    imports: [],
  });
  store.docs.replaceSource(path, [
    {
      kind: 'code',
      source: path,
      locator: 'L1-10',
      ts: T,
      text: 'export function claimJob() { return "visibility timeout"; }',
    },
  ]);
  return store;
}

const decision = (over: Partial<Decision> = {}): Decision => decisionRecord({ anchors: ['QUEUE_URL'], ...over });
const put = (store: Store, d: Decision, files: string[] = [], rules?: number): void =>
  store.decisions.putDecisions({ id: d.episode, hash: `h-${d.id}`, files, rules }, [d]);
const talk = [{ ref: 'exchange:s1#u0', quote: 'we should add a planner' }];

describe('a committed change that names nothing in the code is not a proposal', () => {
  it('is unknown with the note not-found when a commit is among its evidence and no anchor was ever a path', async () => {
    const store = project();
    put(store, decision());
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('d1')).toMatchObject({ status: 'unknown', statusNote: 'not-found' });
    expect(STATUS_NOTES).toContain('not-found');
  });

  it('stays proposed for a record whose evidence is only conversations or memory notes', async () => {
    const store = project();
    put(store, decision({ id: 'talk', episode: 'disc:s1:0', evidence: talk }));
    put(
      store,
      decision({
        id: 'note',
        episode: 'memory:n.md',
        evidence: [{ ref: 'memory:n.md', quote: 'we should add a planner' }],
      }),
    );
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('talk')).toMatchObject({ status: 'proposed', statusNote: null });
    expect(store.decisions.get('note')).toMatchObject({ status: 'proposed', statusNote: null });
  });

  it('counts one commit among conversations as enough', async () => {
    const store = project();
    put(store, decision({ evidence: [...talk, { ref: REF, quote: 'We chose SQLite instead of Redis' }] }));
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('d1')).toMatchObject({ status: 'unknown', statusNote: 'not-found' });
  });

  it('lets code-gone win when an anchor was a path, and is implemented when an anchor is in the code', async () => {
    const store = project();
    put(store, decision({ id: 'gone', episode: 'commit:gone', title: 'gone', anchors: ['src/gone.ts'] }), [
      'src/gone.ts',
    ]);
    put(store, decision({ id: 'here', episode: 'commit:here', title: 'here', anchors: ['claimJob'] }));
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('gone')).toMatchObject({ status: 'unknown', statusNote: 'code-gone' });
    expect(store.decisions.get('here')).toMatchObject({ status: 'implemented', statusNote: null });
  });

  it('lets off-branch win', async () => {
    const store = project();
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
      [{ sha: full, path: 'src/other.ts' }],
    );
    put(store, decision({ episode: `commit:${full}`, evidence: [{ ref: 'commit:bbbbbbb', quote: 'a change' }] }));
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('d1')).toMatchObject({ status: 'unknown', statusNote: 'off-branch' });
  });

  it('renders a record with no date as `no date`, not as 1970', () => {
    const text = renderDecision({ ...decision(), decidedAt: 0 } as Decision, () => null);
    expect(text).toContain('Decision (unknown, no date):');
    expect(text).not.toContain('1970');
  });

  it('says it in the fixed sentence, in the status line of the rendered record', async () => {
    expect(statusNoteSentence({ statusNote: 'not-found' })).toBe(NOT_FOUND_NOTE);
    const store = project();
    put(store, decision());
    await recomputeStatuses(store, { prune: false });
    const text = renderDecision(store.decisions.get('d1') as Decision, () => null);
    expect(text).toContain('Decision (unknown,');
    expect(text).toContain(NOT_FOUND_NOTE);
    expect(store.docs.docsByLocator('decisions', 'd1')[0].text).toContain(NOT_FOUND_NOTE);
  });
});

describe('a record from a group of short commits is tied to the files of the commits it cites', () => {
  const sha = (n: number): string => `${n}${n}`.repeat(20).slice(0, 40);
  it('stores only the files of the cited commits, not of every commit in the group', async () => {
    const store = new Store(':memory:');
    const shas = [sha(1), sha(2), sha(3)];
    const bodies = [
      'We chose SQLite instead of Redis for the queue.',
      'We keep the retry list in memory only.',
      'We never send the raw patch anywhere.',
    ];
    store.docs.replaceSource(
      'git',
      shas.map((s, i) => ({
        kind: 'commit' as const,
        source: 'git',
        locator: s,
        ts: T + i * DAY,
        text: `Commit ${s.slice(0, 7)} (2026-01-10): Change ${i}\n${bodies[i]}`,
      })),
      shas.map((s, i) => ({ sha: s, path: `src/file${i}.ts` })),
    );
    const cited = `commit:${shas[1].slice(0, 7)}`;
    const grounded = async (): Promise<{ text: string; costUsd: number | null }> => ({
      text: JSON.stringify({
        decisions: [
          {
            title: 'Keep retries in memory',
            statement: 'We keep the retry list in memory only.',
            reason: 'We keep the retry list in memory only.',
            reasonQuote: 'We keep the retry list in memory only',
            alternatives: [],
            kind: 'architecture',
            anchors: [],
            evidence: [{ ref: cited, quote: 'We keep the retry list in memory only' }],
            replaces: null,
          },
        ],
      }),
      costUsd: 0,
    });
    await mineDecisions({
      store,
      model: 'm',
      providerId: 'anthropic',
      shouldStop: () => false,
      call: grounded,
      redact: noRedact,
    });
    const kept = store.decisions.all();
    expect(kept).toHaveLength(1);
    expect(store.decisions.decisionFiles(kept[0].id)).toEqual(['src/file1.ts']);
  });
});

describe('an underscore is dropped only as an emphasis mark', () => {
  it('folds _because_ to because', () => {
    expect(
      findQuote('We chose SQLite _because_ it ships with Node.', 'chose SQLite because it ships with Node')?.rule,
    ).toBe('formatting');
    expect(
      findQuote('We chose SQLite because it ships with Node.', 'chose SQLite _because_ it ships with Node'),
    ).not.toBeNull();
  });

  it('does not let max_tokens match maxtokens, or a_b match ab, word for word', () => {
    const wordForWord = (source: string, quote: string): boolean =>
      ['exact', 'formatting'].includes(findQuote(source, quote)?.rule ?? '');
    expect(
      wordForWord('Set maxtokens to 4000 for every single call.', 'Set max_tokens to 4000 for every single call.'),
    ).toBe(false);
    expect(
      wordForWord('Set max_tokens to 4000 for every single call.', 'Set maxtokens to 4000 for every single call.'),
    ).toBe(false);
    expect(wordForWord('The pair ab is read first, always, here.', 'The pair a_b is read first, always, here.')).toBe(
      false,
    );
    expect(
      findQuote('The pair a_b is read first, always, here.', 'The pair a_b is read first, always, here.')?.rule,
    ).toBe('exact');
  });
});

describe('the context window starts where the trimmed quote starts', () => {
  it('moves the start past leading whitespace of the cut text, and ends the span at the quote length', () => {
    const source = 'abc   Stored in SQLite, not Redis.';
    const span = quoteSpan(source, { from: 3, to: source.length });
    expect(span.quote).toBe('Stored in SQLite, not Redis.');
    expect(source.slice(span.from, span.to)).toBe(span.quote);
  });
});

describe('a reason is looked for in every cited reference', () => {
  it('stores the reason a later cited reference supports when the first reference does not', async () => {
    const refs = {
      [REF]:
        'We chose SQLite instead of Redis. Payments reconcile nightly through batching. It was kept because it is simple.',
      'memory:n.md':
        'We chose SQLite instead of Redis. It was kept because it is simple and ships with Node, so nothing else is needed.',
    };
    const { d } = await one(
      raw({
        statement: 'We chose SQLite instead of Redis.',
        alternatives: [],
        reason: 'It is simple and ships with Node.',
        reasonQuote: 'It was kept because it is simple',
        evidence: [
          { ref: REF, quote: 'We chose SQLite instead of Redis' },
          { ref: 'memory:n.md', quote: 'We chose SQLite instead of Redis' },
        ],
      }),
      episode(refs),
    );
    expect(d?.reason).toBe('It is simple and ships with Node.');
  });
});

describe('supersededBy is set only on a superseded record', () => {
  it('leaves an off-branch older record with no supersededBy', async () => {
    const store = project();
    const full = 'b'.repeat(40);
    store.docs.replaceSource(
      'git',
      [
        {
          kind: 'commit',
          source: 'git',
          locator: full,
          ts: T - DAY,
          text: `Commit bbbbbbb (2026-01-09, on branch feature/x, ${OFF_BRANCH_NOTE}): a change`,
        },
      ],
      [{ sha: full, path: 'src/queue.ts' }],
    );
    put(
      store,
      decision({
        id: 'old',
        episode: `commit:${full}`,
        title: 'Use Redis for the queue',
        decidedAt: T - DAY,
        anchors: [],
        evidence: [{ ref: 'commit:bbbbbbb', quote: 'a change' }],
      }),
      ['src/queue.ts'],
    );
    put(
      store,
      decision({
        id: 'new',
        episode: 'commit:new',
        title: 'Use SQLite for the queue',
        anchors: [],
        replaces: 'Use Redis for the queue',
        replacesQuote: 'This replaces the Redis queue',
        replacesRef: 'commit:new0000',
        replacesAt: T,
        tentative: false,
      }),
      ['src/queue.ts'],
    );
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('old')).toMatchObject({
      status: 'unknown',
      statusNote: 'off-branch',
      supersededBy: null,
    });
    const text = store.docs.docsByLocator('decisions', 'old')[0].text;
    expect(text).not.toContain('Replaced by');
  });
});

describe('bounds on the search for a quote', () => {
  const words = ['the', 'cache', 'is', 'used', 'for', 'session', 'tokens', 'here'];
  const pick = (n: number, seed: number): string => {
    let x = seed;
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      out.push(words[x % words.length]);
    }
    return out.join(' ');
  };

  it('does a bounded amount of comparing for a 50,000 character source and a very long quote', () => {
    const source = pick(9000, 1).slice(0, 50_000);
    const quote = pick(300, 2);
    // The near-exact search fills one table of quote words by window words for each window it compares; the cells made are its work.
    // The search stops after three million comparisons however many windows the source has (about 9,000 here, 900 million cells in all).
    let cells = 0;
    class Counting extends Int16Array {
      constructor(length: number) {
        super(length);
        cells += length;
      }
    }
    vi.stubGlobal('Int16Array', Counting);
    try {
      findQuote(source, quote);
      findQuote(source, quote.slice(0, 400));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(cells).toBeGreaterThan(0);
    expect(cells).toBeLessThanOrEqual(2 * 4_000_000);
  });
});

describe('a repair never stores a passage that says the opposite', () => {
  it('does not near-match when the passage lacks a not the quote has', () => {
    expect(
      findQuote('we do use the cache for session tokens here', 'we do not use the cache for session tokens here'),
    ).toBeNull();
    expect(
      findQuote('we do not use the cache for session tokens here', 'we do not use the cache for session tokens here')
        ?.rule,
    ).toBe('exact');
  });

  it('does not take a paraphrase of a sentence that lacks the never', () => {
    expect(
      findQuote(
        'Cache session tokens in the store forever, because restarts are rare.',
        'never cache session tokens in the store, because restarts are rare',
      ),
    ).toBeNull();
  });

  it('still repairs a quote that keeps its negation', () => {
    const source = 'We decided not to use the cache for session tokens here, because restarts are common.';
    const hit = findQuote(
      source,
      'we decided not to use the cache for session tokens here, because restarts are very common',
    );
    expect(hit?.rule).toBe('nearExact');
  });

  it('drops a statement whose negation is not in the sentences around the quotes', async () => {
    const refs = { [REF]: 'Cache session tokens in the store forever, because restarts are rare.' };
    const ok = await one(
      raw({
        statement: 'Session tokens are cached in the store.',
        alternatives: [],
        reason: 'Restarts are rare.',
        reasonQuote: 'because restarts are rare',
        evidence: [{ ref: REF, quote: 'Cache session tokens in the store forever' }],
      }),
      episode(refs),
    );
    expect(ok.d).toBeDefined();
    const bad = await one(
      raw({
        statement: 'Session tokens are never cached in the store.',
        alternatives: [],
        reason: 'Restarts are rare.',
        reasonQuote: 'because restarts are rare',
        evidence: [{ ref: REF, quote: 'Cache session tokens in the store forever' }],
      }),
      episode(refs),
    );
    expect(bad.d).toBeUndefined();
    expect(bad.drops).toMatchObject({ negation: 1, notStated: 0 });
    const said = await one(
      raw({
        statement: 'Session tokens are never cached in the store.',
        alternatives: [],
        reason: 'Restarts are rare.',
        reasonQuote: 'because restarts are rare',
        evidence: [{ ref: REF, quote: 'Never cache session tokens in the store' }],
      }),
      episode({ [REF]: 'Never cache session tokens in the store, because restarts are rare.' }),
    );
    expect(said.d).toBeDefined();
  });
});

describe('the negation guard has its own drop reason', () => {
  const refs = { [REF]: 'Cache session tokens in the store forever, because restarts are rare.' };
  it('counts a record whose reason holds a negation the sentences around its quote lack, when nothing else grounds it', async () => {
    const { d, drops } = await one(
      raw({
        statement: 'Session tokens are cached in the store.',
        alternatives: [],
        reason: 'Session tokens are never cached.',
        reasonQuote: 'because restarts are rare',
        evidence: [{ ref: REF, quote: 'Cache session tokens in the store forever' }],
      }),
      episode(refs),
    );
    expect(d).toBeUndefined();
    expect(drops).toMatchObject({ negation: 1, noGround: 0, notStated: 0 });
    expect(Object.values(drops).reduce((a, b) => a + b, 0)).toBe(1);
  });
});

describe('a replacement quote says it replaced', () => {
  const refs = {
    [REF]:
      'Move the queue to SQLite. This replaces the Redis queue we had before. The tests run on every push to main.',
    'memory:other.md': 'A note nobody cited. This replaces the Redis queue we had before, as agreed.',
    'impl:src/queue.ts:3-4': 'The code switches the Redis queue over to SQLite entirely, replacing the old client.',
  };
  const base = (over: Partial<RawDecision> = {}): RawDecision =>
    raw({
      title: 'Use SQLite for the queue',
      statement: 'The queue moves to SQLite.',
      alternatives: [],
      reason: 'Move the queue to SQLite.',
      reasonQuote: 'Move the queue to SQLite',
      evidence: [{ ref: REF, quote: 'Move the queue to SQLite' }],
      replaces: 'Use Redis for the queue',
      ...over,
    });

  it('stores a sentence of a cited ref that names the older record or says it replaced it', async () => {
    const { d } = await one(base({ replacesQuote: 'This replaces the Redis queue we had before' }), episode(refs));
    expect(d).toMatchObject({ replacesQuote: 'This replaces the Redis queue we had before', replacesRef: REF });
  });

  it('stores no quote for a sentence that has nothing to do with the replacement', async () => {
    const { d } = await one(base({ replacesQuote: 'The tests run on every push to main' }), episode(refs));
    expect(d).toMatchObject({
      replaces: 'Use Redis for the queue',
      replacesQuote: null,
      replacesRef: null,
      replacesAt: null,
    });
  });

  it('looks only in the refs the record cites, and never in code text', async () => {
    const other = await one(base({ replacesQuote: 'as agreed' }), episode(refs));
    expect(other.d?.replacesQuote).toBeNull();
    const memoryOnly = {
      [REF]: 'Move the queue to SQLite.',
      'memory:other.md': 'A note nobody cited. This replaces the Redis queue we had before, as agreed.',
    };
    const notCited = await one(
      base({ replacesQuote: 'This replaces the Redis queue we had before' }),
      episode(memoryOnly),
    );
    expect(notCited.d?.replacesQuote).toBeNull();
    const code = await one(
      base({ replacesQuote: 'The code switches the Redis queue over to SQLite entirely' }),
      episode(refs),
    );
    expect(code.d?.replacesQuote).toBeNull();
  });

  it('leaves the older record current when the replacing sentence is unrelated', async () => {
    const store = project();
    const old = decision({
      id: 'old',
      episode: 'commit:same',
      title: 'Use Redis for the queue',
      decidedAt: T - DAY,
      anchors: ['claimJob'],
    });
    const [made] = await validateDecisions(
      [base({ replacesQuote: 'The tests run on every push to main' })],
      episode(refs, { id: 'commit:same' }),
      'm',
      noRedact,
    );
    store.decisions.putDecisions({ id: 'commit:same', hash: 'h', files: [] }, [old, { ...made, anchors: [] }]);
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('old')).toMatchObject({ status: 'implemented', supersededBy: null });
  });
});

describe('records made under older rules are not used', () => {
  const stale = DECISION_RULES_VERSION - 1;
  it('never replaces a current record, and does not make its title ambiguous', async () => {
    const store = project();
    put(
      store,
      decision({
        id: 'cur',
        episode: 'commit:cur',
        title: 'Use Redis for the queue',
        decidedAt: T - DAY,
        anchors: ['claimJob'],
      }),
      ['src/queue.ts'],
    );
    put(
      store,
      decision({
        id: 'old1',
        episode: 'commit:stale',
        title: 'Use SQLite for the queue',
        anchors: [],
        replaces: 'Use Redis for the queue',
        replacesQuote: 'This replaces the Redis queue',
        replacesRef: 'commit:stale00',
        replacesAt: T,
      }),
      ['src/queue.ts'],
      stale,
    );
    await recomputeStatuses(store, { prune: false });
    expect(
      store.decisions
        .all()
        .map((d) => d.id)
        .sort(),
    ).toEqual(['cur', 'old1']);
    expect(store.decisions.get('cur')).toMatchObject({ status: 'implemented', supersededBy: null });
    // A stale record with the same title as a current one does not make the title ambiguous.
    put(
      store,
      decision({
        id: 'twin',
        episode: 'commit:twin',
        title: 'Use Redis for the queue',
        decidedAt: T - DAY,
        anchors: [],
      }),
      ['src/queue.ts'],
      stale,
    );
    put(
      store,
      decision({
        id: 'new',
        episode: 'commit:new',
        title: 'Use SQLite for the queue',
        anchors: [],
        replaces: 'Use Redis for the queue',
        replacesQuote: 'This replaces the Redis queue',
        replacesRef: 'commit:new0000',
        replacesAt: T,
      }),
      ['src/queue.ts'],
    );
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('cur')).toMatchObject({ status: 'superseded', supersededBy: 'new' });
  });

  it('is not returned by decision(id), so no label, citation or refresh sees it', () => {
    const store = project();
    put(store, decision({ id: 'old1', episode: 'commit:stale' }), [], stale);
    put(store, decision({ id: 'cur', episode: 'commit:cur', title: 'Current one' }));
    expect(store.decisions.get('old1')).toBeUndefined();
    expect(store.decisions.get('cur')?.title).toBe('Current one');
    expect(
      store.decisions
        .all()
        .map((d) => d.id)
        .sort(),
    ).toEqual(['cur', 'old1']);
  });
});

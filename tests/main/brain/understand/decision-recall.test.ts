import { tempDir } from '../../../helpers/temp';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import {
  emptyDrops,
  emptyQuality,
  findQuote,
  recomputeStatuses,
  renderDecision,
  validateDecision,
  validateDecisions,
  type Decision,
  type RawDecision,
} from '../../../../src/main/brain/understand/decisions';
import type { Episode } from '../../../../src/main/brain/model/episode';
import { NO_REASON } from '../../../../src/main/brain/understand/decisions/render';
import { NEAR_EXACT_SHARE, PARAPHRASE_SHARE } from '../../../../src/main/brain/understand/decisions/quote-find';
import { contentWords } from '../../../../src/main/brain/understand/decisions/words';
import { decisionRecord as decision } from '../../../helpers/decision-mining';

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

// `n` distinct content words: none is a stop word, and none changes under stemming.
const wordList = (n: number): string[] =>
  Array.from(
    { length: n },
    (_, i) => `plum${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}z`,
  );

const one = async (
  r: RawDecision,
  ep: Episode,
): Promise<{ d: Decision | undefined; drops: ReturnType<typeof emptyDrops>; q: ReturnType<typeof emptyQuality> }> => {
  const drops = emptyDrops();
  const q = emptyQuality();
  const [d] = await validateDecisions([r], ep, 'm', noRedact, drops, q);
  return { d, drops, q };
};

describe('finding the source words for a quote', () => {
  const src =
    'The team decided to keep the retry list in SQLite because the Redis server needed extra care and nobody wanted to run it locally every day. Other text follows here.';

  it('accepts a quote that differs only by case, backticks or a line break, and stores the source text', async () => {
    const refs = { [REF]: 'We chose `SQLite`\ninstead of Redis because it ships with Node.' };
    const { d, q } = await one(
      raw({
        statement: 'We chose SQLite instead of Redis.',
        evidence: [{ ref: REF, quote: 'we chose sqlite instead of redis' }],
      }),
      episode(refs),
    );
    expect(d?.evidence).toEqual([{ ref: REF, quote: 'We chose `SQLite`\ninstead of Redis' }]);
    expect(q.quoteFormatting).toBe(1);
  });

  it('accepts an ellipsis quote whose parts are both present in order, stored as the source words between', async () => {
    const refs = {
      [REF]:
        'Switch the queue to SQLite. The old Redis setup needed a separate server process and care. We kept the jobs table small.',
    };
    const hit = findQuote(refs[REF], 'Switch the queue to SQLite ... We kept the jobs table small');
    expect(hit?.rule).toBe('ellipsis');
    expect(refs[REF].slice(hit!.from, hit!.to)).toBe(
      'Switch the queue to SQLite. The old Redis setup needed a separate server process and care. We kept the jobs table small',
    );
    const unicode = findQuote(refs[REF], 'Switch the queue to SQLite… We kept the jobs table small');
    expect(unicode?.rule).toBe('ellipsis');
  });

  it('rejects an ellipsis quote whose parts are out of order', () => {
    const text =
      'Switch the queue to SQLite. The old Redis setup needed a separate server process and care. Nothing more on this here. We kept the jobs table small.';
    expect(findQuote(text, 'We kept the jobs table small ... Switch the queue to SQLite')).toBeNull();
  });

  describe('a quote with some words wrong', () => {
    const N = 20;
    const needed = Math.ceil(NEAR_EXACT_SHARE * N - 1e-9);
    // The source holds N words; the quote has the first `right` of them, then words the source does not hold.
    const quoteWith = (right: number): { source: string; quote: string } => {
      const words = wordList(N);
      const wrong = Array.from({ length: N - right }, (_, i) => `off${String.fromCharCode(97 + i)}x`);
      return {
        source: `Switch the queue. ${words.join(' ')}. Other text follows here.`,
        quote: [...words.slice(0, right), ...wrong].join(' '),
      };
    };

    it.each([
      ['one word short of the share', -1, false],
      ['exactly the share', 0, true],
      ['one word over the share', 1, true],
    ] as const)('replaces by the source stretch only from the share of right words: %s', async (_name, over, kept) => {
      // `needed` is the least count of right words that meets the share.
      expect(needed / N).toBeGreaterThanOrEqual(NEAR_EXACT_SHARE);
      expect((needed - 1) / N).toBeLessThan(NEAR_EXACT_SHARE);
      const { source, quote } = quoteWith(needed + over);
      expect(findQuote(source, quote)?.rule === 'nearExact').toBe(kept);
      const { d, q } = await one(
        raw({
          statement: `${wordList(4).join(' ')}.`,
          alternatives: [wordList(1)[0]],
          evidence: [{ ref: REF, quote }],
        }),
        episode({ [REF]: source }),
      );
      expect(q.quoteNearExact).toBe(kept ? 1 : 0);
      if (kept) expect(source).toContain(d!.evidence[0].quote);
    });
  });

  it('does not near-match a quote under six words', () => {
    expect(findQuote(src, 'The group decided to keep')).toBeNull();
  });

  describe('a paraphrase of a sentence of the source', () => {
    const N = 20;
    const needed = Math.ceil(PARAPHRASE_SHARE * N - 1e-9);

    it.each([
      ['drops a quote that shares one word short of the share of its words with a sentence', -1, false],
      ['replaces a quote that shares exactly the share of its words with a sentence by the sentence', 0, true],
      ['replaces a quote that shares one word over the share of its words with a sentence by the sentence', 1, true],
    ] as const)('%s', async (_name, over, replaced) => {
      const wanted = wordList(N);
      // The words count as N content words, and `needed` is the least count that meets the share.
      expect(contentWords(wanted.join(' ')).size).toBe(N);
      expect(needed / N).toBeGreaterThanOrEqual(PARAPHRASE_SHARE);
      expect((needed - 1) / N).toBeLessThan(PARAPHRASE_SHARE);
      const held = wanted.slice(0, needed + over);
      const sentence = `${held.join(' ')} stay in the source.`;
      const text = `Switch the queue. ${sentence} Other text follows here.`;
      const { d, drops, q } = await one(
        raw({
          statement: `${held.slice(0, 4).join(' ')}.`,
          alternatives: [held[0]],
          evidence: [{ ref: REF, quote: wanted.join(' ') }],
        }),
        episode({ [REF]: text }),
      );
      if (replaced) {
        expect(d?.evidence[0].quote).toBe(sentence);
        expect(q.quoteParaphrase).toBe(1);
      } else {
        expect(d).toBeUndefined();
        expect(drops.quoteNotFound).toBe(1);
      }
    });
  });

  it('drops a paraphrase whose words are spread over distant parts of the ref', async () => {
    const text =
      'SQLite retry jobs stay. First filler sentence about nothing. Second filler sentence about nothing. Third filler sentence about nothing. Redis needs separate servers monitoring.';
    const { d } = await one(
      raw({ evidence: [{ ref: REF, quote: 'SQLite retry jobs stay Redis needs separate servers monitoring' }] }),
      episode({ [REF]: text }),
    );
    expect(d).toBeUndefined();
  });

  it('never stores the model version of a repaired quote', async () => {
    const text = 'Retry jobs stay in SQLite because Redis needs a separate server.';
    const { d } = await one(
      raw({ evidence: [{ ref: REF, quote: 'RETRY JOBS STAY IN SQLITE because redis needs a separate server' }] }),
      episode({ [REF]: text }),
    );
    expect(text).toContain(d!.evidence[0].quote);
  });
});

describe('the support check reads the sentences around a quote', () => {
  const reasonOf = {
    reason: 'Redis needs a separate server process.',
    reasonQuote: 'because Redis needs a separate server process',
  };

  it('passes when the statement words are in the sentence around a short quote', async () => {
    const refs = { [REF]: 'Stored in SQLite, not Redis, so payments reconcile nightly through batching.' };
    const { d } = await one(
      raw({
        statement: 'Payments reconcile nightly through batching.',
        evidence: [{ ref: REF, quote: 'Stored in SQLite, not Redis' }],
      }),
      episode(refs),
    );
    expect(d).toBeDefined();
  });

  it('fails when the statement words are nowhere near the quote', async () => {
    const refs = { [REF]: 'Stored in SQLite, not Redis. Invoices settle weekly through ledgers on Tuesdays.' };
    const { d, drops } = await one(
      raw({
        statement: 'Payments reconcile nightly through batching.',
        evidence: [{ ref: REF, quote: 'Stored in SQLite, not Redis' }],
      }),
      episode(refs),
    );
    expect(d).toBeUndefined();
    expect(drops.notStated).toBe(1);
  });

  it('keeps the record, with the quote grown to the neighbouring sentence, when only that sentence holds the statement words', async () => {
    const refs = { [REF]: 'Stored in SQLite, not Redis. Payments reconcile nightly through batching on Tuesdays.' };
    const { d, drops } = await one(
      raw({
        statement: 'Payments reconcile nightly through batching.',
        evidence: [{ ref: REF, quote: 'Stored in SQLite, not Redis' }],
      }),
      episode(refs),
    );
    expect(d?.evidence).toEqual([{ ref: REF, quote: refs[REF] }]);
    expect(drops.notStated).toBe(0);
  });

  it('splits a sentence at a line break, and a list line is its own sentence', async () => {
    const refs = { [REF]: 'Stored in SQLite, not Redis\nPayments reconcile nightly through batching on Tuesdays.' };
    const { d } = await one(
      raw({
        statement: 'Payments reconcile nightly through batching.',
        evidence: [{ ref: REF, quote: 'Stored in SQLite, not Redis' }],
      }),
      episode(refs),
    );
    // The line break ends the sentence, so the statement words on the next line are not in the quote's own sentence: the quote is grown to it.
    expect(d?.evidence).toEqual([{ ref: REF, quote: refs[REF] }]);
    const list = { [REF]: '- Stored in SQLite, not Redis. Payments reconcile nightly through batching on Tuesdays.' };
    const r = await one(
      raw({
        statement: 'Payments reconcile nightly through batching.',
        evidence: [{ ref: REF, quote: 'Stored in SQLite, not Redis' }],
      }),
      episode(list),
    );
    expect(r.d).toBeDefined();
  });

  it('compares words after light stemming, with identifiers split at underscores and case changes', async () => {
    const refs = { [REF]: 'The claimJob helper polls the retry_queue table, and stored rows are loading in batches.' };
    const { d } = await one(
      raw({
        statement: 'The helper claims retry rows and queues.',
        alternatives: ['claimJob'],
        evidence: [{ ref: REF, quote: 'The claimJob helper polls' }],
      }),
      episode(refs),
    );
    expect(d).toBeDefined();
  });

  it('reads at most 600 characters around a quote', async () => {
    const filler = 'filler '.repeat(120);
    const refs = { [REF]: `Stored in SQLite, not Redis ${filler} so payments reconcile nightly through batching.` };
    const { d } = await one(
      raw({
        statement: 'Payments reconcile nightly through batching.',
        evidence: [{ ref: REF, quote: 'Stored in SQLite, not Redis' }],
      }),
      episode(refs),
    );
    expect(d).toBeUndefined();
  });

  it('keeps the reason when its words are in the sentence around the reason quote', async () => {
    const refs = { [REF]: 'We chose SQLite instead of Redis because Redis needs a separate server process.' };
    const { d } = await one(
      raw({
        ...reasonOf,
        statement: 'We chose SQLite instead of Redis.',
        alternatives: [],
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
      episode(refs),
    );
    expect(d?.reason).toBe('Redis needs a separate server process.');
  });
});

describe('a reason is quoted or it is absent', () => {
  const refs = { [REF]: 'We chose SQLite instead of Redis. Nothing else was said about it here.' };

  it('stores an empty reason when no quote is findable and renders the fixed sentence', async () => {
    const { d, q } = await one(
      raw({
        statement: 'We chose SQLite instead of Redis.',
        reason: 'It ships with Node.',
        reasonQuote: 'because it ships with Node itself',
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
      episode(refs),
    );
    expect(d?.reason).toBe('');
    expect(q.reasonEmpty).toBe(1);
    expect(renderDecision(d!, () => null)).toContain(NO_REASON);
  });

  it('stores an empty reason when its words are not in the sentences around its quote', async () => {
    const text = {
      [REF]: 'We chose SQLite instead of Redis because it was simple. Payments reconcile nightly through batching.',
    };
    const { d } = await one(
      raw({
        statement: 'We chose SQLite instead of Redis.',
        reason: 'Invoices settle weekly through ledgers.',
        reasonQuote: 'because it was simple',
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
      episode(text),
    );
    expect(d?.reason).toBe('');
  });

  it('keeps a reason whose words are in the sentence next to its quote, by growing the reason quote', async () => {
    const text = {
      [REF]: 'We chose SQLite instead of Redis because it was simple. Payments reconcile nightly through batching.',
    };
    const { d, q } = await one(
      raw({
        statement: 'We chose SQLite instead of Redis.',
        reason: 'Payments reconcile nightly through batching.',
        reasonQuote: 'because it was simple',
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
      episode(text),
    );
    expect(d?.reason).toBe('Payments reconcile nightly through batching.');
    expect(q.reasonQuotesGrown).toBe(1);
  });

  it('drops a record with an empty reason and no other ground', async () => {
    const { d, drops } = await one(
      raw({
        statement: 'We chose SQLite instead of Redis.',
        alternatives: [],
        reason: 'It ships with Node.',
        reasonQuote: 'because it ships with Node itself',
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
      episode(refs),
    );
    expect(d).toBeUndefined();
    expect(drops.noGround).toBe(1);
  });
});

describe('counting', () => {
  it('counts each dropped record once, so the reasons add up to the number dropped', async () => {
    const refs = { [REF]: 'We chose SQLite instead of Redis because it was simple.' };
    const good = raw({
      statement: 'We chose SQLite instead of Redis.',
      evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
    });
    const raws: RawDecision[] = [
      good,
      raw({
        title: 'A',
        evidence: [
          { ref: 'commit:ffffff0', quote: 'We chose SQLite instead of Redis' },
          { ref: REF, quote: 'We picked Postgres for it' },
          { ref: REF, quote: 'SQLite i' },
        ],
      }),
      raw({ title: 'B', evidence: [] }),
      raw({
        title: 'C',
        statement: 'Payments reconcile nightly through batching.',
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
      raw({
        title: 'D',
        statement: 'We chose SQLite instead of Redis.',
        alternatives: [],
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
      raw({ title: 'E', statement: '', evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }] }),
    ];
    const drops = emptyDrops();
    const out = await validateDecisions(raws, episode(refs), 'm', noRedact, drops);
    const dropped = raws.length - out.length;
    expect(dropped).toBe(5);
    expect(Object.values(drops).reduce((a, b) => a + b, 0)).toBe(dropped);
    expect(drops).toMatchObject({ unknownRef: 1, noGround: 2, notStated: 2 });
  });

  it('counts the over-limit records among the dropped', async () => {
    const refs = { [REF]: 'We chose SQLite instead of Redis because it was simple.' };
    const many = Array.from({ length: 8 }, (_, i) =>
      raw({
        title: `Keep ${i}`,
        statement: 'We chose SQLite instead of Redis.',
        evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
      }),
    );
    const drops = emptyDrops();
    const out = await validateDecisions(many, episode(refs), 'm', noRedact, drops);
    expect(8 - out.length).toBe(2);
    expect(Object.values(drops).reduce((a, b) => a + b, 0)).toBe(2);
  });
});

describe('what a replacement stores', () => {
  const refs = {
    [REF]: 'Move the queue to SQLite. This replaces the Redis queue we had before, for now we run it as a trial.',
  };
  const base = (over: Partial<RawDecision> = {}): RawDecision =>
    raw({
      title: 'Use SQLite for the queue',
      statement: 'The queue moves to SQLite.',
      alternatives: [],
      evidence: [{ ref: REF, quote: 'Move the queue to SQLite' }],
      replaces: 'Use Redis for the queue',
      reasonQuote: 'This replaces the Redis queue we had before',
      reason: 'It replaces the Redis queue.',
      ...over,
    });

  it('stores the verified quote, its ref and the time of that ref, and the tentative flag', async () => {
    const ep = episode(refs, { refTimes: { [REF]: T - DAY } });
    const { d } = await one(base({ replacesQuote: 'This replaces the Redis queue we had before' }), ep);
    expect(d).toMatchObject({
      replaces: 'Use Redis for the queue',
      replacesQuote: 'This replaces the Redis queue we had before',
      replacesRef: REF,
      replacesAt: T - DAY,
      tentative: false,
    });
  });

  it('falls back to the episode time, and reads a trial wording as tentative', async () => {
    const { d } = await one(base({ replacesQuote: 'for now we run it as a trial' }), episode(refs));
    expect(d).toMatchObject({ replacesAt: T, tentative: true });
    const flagged = await one(
      base({ replacesQuote: 'This replaces the Redis queue we had before', tentative: true }),
      episode(refs),
    );
    expect(flagged.d?.tentative).toBe(true);
  });

  it('stores no quote when it is not in the source', async () => {
    const { d } = await one(base({ replacesQuote: 'Postgres took over from the old broker entirely' }), episode(refs));
    expect(d).toMatchObject({
      replaces: 'Use Redis for the queue',
      replacesQuote: null,
      replacesRef: null,
      replacesAt: null,
    });
  });

  it('can be validated directly with the same result', () => {
    const d = validateDecision(
      base({ replacesQuote: 'This replaces the Redis queue we had before' }),
      episode(refs),
      'm',
    );
    expect(d?.replacesQuote).toBe('This replaces the Redis queue we had before');
  });
});

// A project for the recompute tests.
function project(): Store {
  const store = new Store(':memory:');
  add(store, 'src/queue.ts', ['claimJob'], 'export function claimJob() { return "visibility timeout"; }');
  return store;
}
function add(store: Store, rel: string, symbols: string[], text: string): void {
  const path = `/p/${rel}`;
  store.fileTable.replaceFileIndex({
    path,
    rel,
    lang: 'ts',
    role: 'code',
    method: 'x',
    lines: 10,
    pathTokens: rel,
    symbolTokens: symbols.join(' '),
    symbols: symbols.map((name) => ({ name, kind: 'function', startLine: 1, endLine: 5, depth: 0 })),
    imports: [],
  });
  store.docs.replaceSource(path, [{ kind: 'code', source: path, locator: 'L1-10', ts: T, text }]);
}
const put = (store: Store, d: Decision, files: string[] = []): void =>
  store.decisions.putDecisions({ id: d.episode, hash: `h-${d.id}`, files }, [d]);
const older = (over: Partial<Decision> = {}): Decision =>
  decision({
    id: 'old',
    episode: 'commit:old',
    title: 'Use Redis for the queue',
    decidedAt: T - DAY,
    anchors: [],
    ...over,
  });
const newer = (over: Partial<Decision> = {}): Decision =>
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
    ...over,
  });
const state = (store: Store, id: string): string | undefined => store.decisions.get(id)?.status;

describe('a replacement is established only on the evidence', () => {
  it('resolves a title in the same episode before a record elsewhere', async () => {
    const store = project();
    put(store, older({ id: 'far', episode: 'commit:far' }), ['src/queue.ts']);
    store.decisions.putDecisions({ id: 'commit:same', hash: 'h', files: ['src/queue.ts'] }, [
      older({ id: 'near', episode: 'commit:same' }),
      newer({ episode: 'commit:same' }),
    ]);
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('near')?.supersededBy).toBe('new');
    expect(store.decisions.get('far')?.supersededBy).toBeNull();
  });

  it('does not let a later decidedAt win: a newer-dated record that does not point at the older one changes nothing', async () => {
    const store = project();
    put(store, older(), ['src/queue.ts']);
    put(
      store,
      decision({ id: 'later', episode: 'commit:later', title: 'Something else', anchors: [], decidedAt: T + DAY }),
      ['src/queue.ts'],
    );
    await recomputeStatuses(store, { prune: false });
    expect(state(store, 'old')).not.toBe('superseded');
  });
});

describe('a replacement whose older record is mined later', () => {
  it('keeps the note while the older record is missing and establishes it once the record arrives', async () => {
    const store = project();
    put(store, newer(), ['src/queue.ts']);
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('new')).toMatchObject({
      replaces: 'Use Redis for the queue',
      replacesQuote: 'This replaces the Redis queue',
    });
    put(store, older(), ['src/queue.ts']);
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('old')).toMatchObject({ status: 'superseded', supersededBy: 'new' });
    expect(store.decisions.get('new')?.replaces).toBe('old');
  });

  it('keeps the note when the title is ambiguous', async () => {
    const store = project();
    put(store, older({ id: 'o1', episode: 'commit:o1' }), ['src/queue.ts']);
    put(store, older({ id: 'o2', episode: 'commit:o2' }), ['src/queue.ts']);
    put(store, newer(), ['src/queue.ts']);
    await recomputeStatuses(store, { prune: false });
    expect(store.decisions.get('new')?.replaces).toBe('Use Redis for the queue');
    expect(state(store, 'o1')).not.toBe('superseded');
    expect(state(store, 'o2')).not.toBe('superseded');
  });
});

describe('a record stored without these columns', () => {
  it('reads with empty values', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const { join } = await import('node:path');
    const dir = tempDir('hd-old-');
    const file = join(dir, 'index.db');
    new Store(file).close();
    const db = new DatabaseSync(file);
    db.exec(
      "INSERT INTO decisions (id, episode, title, statement, reason, kind, decided_at, updated_at) VALUES ('x', 'commit:x', 't', 's', '', 'behaviour', 1, 1)",
    );
    db.close();
    const store = new Store(file);
    expect(store.decisions.get('x')).toMatchObject({
      replacesQuote: null,
      replacesRef: null,
      replacesAt: null,
      tentative: false,
    });
    store.close();
  });
});

describe('the date of a record is the date of what it cites', () => {
  const A = 'commit:aaaaaaa';
  const B = 'commit:bbbbbbb';
  // A group of short commits: the episode carries the last commit's time, each ref its own.
  const refs = { [A]: 'Add a job queue backed by Redis.', [B]: 'Deploy through one script.' };
  const group = episode(refs, { id: 'commits:aaaaaaa', ts: T, refTimes: { [A]: T - 35 * DAY, [B]: T } });

  it('takes the time of the one commit a record cites, not the time of the group', async () => {
    const { d } = await one(
      raw({
        title: 'Use a Redis list as the queue',
        statement: 'Add a job queue backed by Redis.',
        evidence: [{ ref: A, quote: 'Add a job queue backed by Redis' }],
      }),
      group,
    );
    expect(d?.decidedAt).toBe(T - 35 * DAY);
  });

  it('takes the earliest of the commits it cites', async () => {
    const both = raw({
      statement: 'Add a job queue backed by Redis.',
      evidence: [
        { ref: B, quote: 'Deploy through one script' },
        { ref: A, quote: 'Add a job queue backed by Redis' },
      ],
    });
    const { d } = await one(both, group);
    expect(d?.decidedAt).toBe(T - 35 * DAY);
  });

  it('keeps the episode time when the cited ref has no time of its own', async () => {
    const { d } = await one(
      raw({
        statement: 'Add a job queue backed by Redis.',
        evidence: [{ ref: A, quote: 'Add a job queue backed by Redis' }],
      }),
      episode(refs, { ts: T }),
    );
    expect(d?.decidedAt).toBe(T);
  });
});

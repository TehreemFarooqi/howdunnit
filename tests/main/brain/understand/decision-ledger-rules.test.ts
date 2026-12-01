import { describe, expect, it } from 'vitest';
import {
  EVIDENCE_MAX,
  GROWN_QUOTE_CHARS,
  emptyDrops,
  emptyQuality,
  keepWhileQuoted,
  mergeIntoExisting,
  validateDecision,
  type Decision,
  type RawDecision,
} from '../../../../src/main/brain/understand/decisions';
import type { Episode } from '../../../../src/main/brain/model/episode';
import { Store } from '../../../../src/main/brain/index/store';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const REF = 'commit:a1b2c3d';
const REF2 = 'commit:b2c3d4e';

/** An episode whose refs are the developer's own typed text, unless `parts` says otherwise. */
const episode = (refs: Record<string, string>, parts?: Episode['parts']): Episode => ({
  id: `commit:${SHA}`,
  kind: 'commit',
  ts: T,
  signal: 5,
  text: '',
  refs,
  parts: parts ?? Object.fromEntries(Object.entries(refs).map(([k, v]) => [k, { prompt: v, reply: '' }])),
  hash: 'h',
  files: [],
});

const raw = (over: Partial<RawDecision> = {}): RawDecision => ({
  title: 'Keep jobs durable',
  statement: 'x',
  reason: '',
  alternatives: [],
  kind: 'architecture',
  anchors: [],
  evidence: [],
  replaces: null,
  ...over,
});

const check = (
  r: RawDecision,
  ep: Episode,
): { d: Decision | null; drops: ReturnType<typeof emptyDrops>; q: ReturnType<typeof emptyQuality> } => {
  const drops = emptyDrops();
  const q = emptyQuality();
  return { d: validateDecision(r, ep, 'm', drops, q), drops, q };
};

/** A sentence of about `len` characters that starts with `lead`, with no full stop inside. */
const sentence = (lead: string, len: number): string => {
  let s = lead;
  while (s.length < len - 1) s += ' and careful handling of every case';
  return `${s}.`;
};

describe('the stored quote of a kept reason', () => {
  const S1 = 'We picked an embedded queue for retries.';
  const FILL = 'Nothing else was said about this in the review meeting. The rest was about naming.';
  const S3 = 'Embedded storage was kept because it ships with Node.';
  const text = `${S1} ${FILL} ${S3}`;
  const base = {
    statement: 'An embedded queue holds retries.',
    reason: 'Embedded storage was kept because it ships with Node.',
    reasonQuote: 'because it ships with Node',
    evidence: [{ ref: REF, quote: 'We picked an embedded queue' }],
  };

  it('is stored as an item of the record, word for word, when it does not touch an evidence quote', () => {
    const { d } = check(raw(base), episode({ [REF]: text }));
    expect(d?.reason).toBe(base.reason);
    expect(d?.evidence).toEqual([
      { ref: REF, quote: 'We picked an embedded queue' },
      // Stored as the whole sentence: a quote is first widened to the sentences that hold it.
      { ref: REF, quote: S3 },
    ]);
    expect(d!.evidence.every((e) => text.includes(e.quote))).toBe(true);
  });

  it('is found again by the look-up that reads stored quotes', async () => {
    const ep = episode({ [REF]: text });
    const { d } = check(raw(base), ep);
    const kept = await keepWhileQuoted([d!], ep, async (t) => t);
    expect(kept).toHaveLength(1);
  });

  it('is merged into an evidence item it touches', () => {
    const { d } = check(
      raw({
        ...base,
        statement: 'Embedded storage was kept.',
        evidence: [{ ref: REF, quote: 'Embedded storage was kept' }],
      }),
      episode({ [REF]: text }),
    );
    expect(d?.evidence).toEqual([{ ref: REF, quote: S3 }]);
  });

  it('is under its own ref, and may be the one item beyond the evidence maximum', () => {
    const lines = Array.from(
      { length: EVIDENCE_MAX },
      (_, i) => `Decision number ${i + 1} was settled by the team during planning.`,
    );
    const ep = episode({ [REF]: `${lines.join(' ')} ${FILL} ${S3}` });
    const { d } = check(
      raw({
        ...base,
        statement: 'Decision number 1 was settled by the team during planning.',
        evidence: lines.map((l) => ({ ref: REF, quote: l.slice(0, 30) })),
      }),
      ep,
    );
    expect(d?.evidence).toHaveLength(EVIDENCE_MAX + 1);
    expect(d?.evidence.at(-1)).toEqual({ ref: REF, quote: S3 });
  });

  it('adds nothing when the reason is stored empty', () => {
    const { d } = check(
      raw({ ...base, reason: 'It is cheaper to run in production clusters.' }),
      episode({ [REF]: text }),
    );
    expect(d?.reason).toBe('');
    expect(d?.evidence).toEqual([{ ref: REF, quote: 'We picked an embedded queue' }]);
  });

  it('keeps the sentence as the last evidence item', () => {
    const ep = episode({ [REF]: text });
    const { d } = check(raw(base), ep);
    expect(d?.evidence.at(-1)).toEqual({ ref: REF, quote: S3 });
  });

  it('counts like any other item when a record of another episode is looked for to merge into', () => {
    const { d: stored } = check(raw(base), episode({ [REF]: text }));
    expect(stored?.evidence.at(-1)?.quote).toBe(S3);
    const store = new Store(':memory:');
    store.decisions.putDecisions({ id: stored!.episode, hash: 'h', files: ['src/queue.ts'] }, [stored!]);
    // Its words are in the reason's item only: the first item holds one of the four.
    const fromComment: Decision = {
      ...(stored as Decision),
      id: 'from-comment',
      episode: 'code:src/queue.ts',
      title: 'Storage ships with Node',
      statement: 'Embedded storage ships with Node.',
      evidence: [{ ref: 'code:src/queue.ts:1-2', quote: 'Embedded storage was kept because it ships with Node.' }],
      anchors: [],
    };
    const left = mergeIntoExisting(store, [fromComment], { id: 'code:src/queue.ts', files: ['src/queue.ts'] });
    expect(left).toEqual([]);
    expect(store.decisions.get(stored!.id)?.evidence.map((e) => e.ref)).toContain('code:src/queue.ts:1-2');
  });
});

describe('merging grown items', () => {
  it('keeps two items apart when the merged span would be over the grown cap, and no stored quote is over it', () => {
    const X1 = sentence('Workers claim jobs transactionally using row locks', 290);
    const X2 = sentence('Retries follow the same path as the first attempt', 290);
    const Y = 'We settled on that approach instead of Redis for the queue.';
    expect(X1.length + X2.length + Y.length).toBeGreaterThan(GROWN_QUOTE_CHARS);
    const text = `${X1} ${X2} ${Y}`;
    const { d } = check(
      raw({
        statement: 'Workers claim jobs transactionally using row locks.',
        evidence: [
          { ref: REF, quote: 'Retries follow the same path' },
          { ref: REF, quote: 'We settled on that approach' },
        ],
      }),
      episode({ [REF]: text }),
    );
    expect(d).not.toBeNull();
    expect(d!.evidence).toHaveLength(2);
    expect(d!.evidence[0].quote).toBe(`${X1} ${X2}`);
    expect(d!.evidence[1].quote).toBe('We settled on that approach');
    for (const e of d!.evidence) {
      expect(e.quote.length).toBeLessThanOrEqual(GROWN_QUOTE_CHARS);
      expect(text.includes(e.quote)).toBe(true);
    }
  });
});

describe('growing toward a negation', () => {
  it('leaves an item exactly as found when no negation is within reach of it', () => {
    const far = sentence('Unrelated notes about naming conventions', 900);
    const A = 'Each worker gets a private cache for the service today.';
    const B = 'Sharing is not allowed across workers. Workers keep their own copies in memory.';
    const { d } = check(
      raw({
        statement: 'Each worker gets a private cache and sharing is not allowed across workers.',
        evidence: [
          { ref: REF, quote: 'Each worker gets a private cache' },
          { ref: REF2, quote: 'Workers keep their own copies in memory' },
        ],
      }),
      episode({ [REF]: `${A} ${far}`, [REF2]: B }),
    );
    expect(d).not.toBeNull();
    expect(d!.evidence[0].quote).toBe('Each worker gets a private cache');
    expect(d!.evidence[1].quote).toBe(B);
  });

  it('never widens an item for a negation when an item already holds one, even with a negation next to the first', () => {
    const A = 'Each worker gets a private cache for the service today. Caches are never shared between jobs.';
    const B = 'Sharing is not allowed across workers. Workers keep their own copies in memory.';
    const { d } = check(
      raw({
        statement: 'Each worker gets a private cache and sharing is not allowed across workers.',
        evidence: [
          { ref: REF, quote: 'Each worker gets a private cache' },
          { ref: REF2, quote: 'Sharing is not allowed across workers' },
        ],
      }),
      episode({ [REF]: A, [REF2]: B }),
    );
    expect(d).not.toBeNull();
    expect(d!.evidence.map((e) => e.quote)).toEqual([
      'Each worker gets a private cache',
      'Sharing is not allowed across workers',
    ]);
  });
});

describe('the ground rule reads the quote as it was found', () => {
  const P = 'Please keep the retry queue durable across restarts.';
  const R = 'The scheduler persists pending jobs durably inside embedded storage.';
  const parts = { [REF]: { prompt: P, reply: R } };

  it('keeps a quote from the developer prompt that grew into the reply', () => {
    const { d, drops } = check(
      raw({ statement: R, evidence: [{ ref: REF, quote: 'keep the retry queue durable' }] }),
      episode({ [REF]: `${P} ${R}` }, parts),
    );
    expect(d).not.toBeNull();
    expect(d!.evidence[0].quote).toBe(`${P} ${R}`);
    expect(drops.noGround).toBe(0);
  });

  it('gives no ground to a quote from the reply that had to grow into the prompt to carry the statement', () => {
    // The reply quote holds none of the statement's words, so the quote grows into the prompt sentence, which does.
    const reply = 'The scheduler persists pending jobs inside embedded storage.';
    const { d, drops } = check(
      raw({ statement: P, evidence: [{ ref: REF, quote: 'persists pending jobs inside embedded storage' }] }),
      episode({ [REF]: `${P} ${reply}` }, { [REF]: { prompt: P, reply } }),
    );
    // It was not dropped for failing to state the decision: the growth happened, and it still has no ground.
    expect(drops.notStated).toBe(0);
    expect(d).toBeNull();
    expect(drops.noGround).toBe(1);
  });
});

describe('the sentence that holds a replacement quote', () => {
  const evidence = [{ ref: REF, quote: 'The queue now keeps every retry in SQLite' }];
  const base = {
    statement: 'The queue now keeps every retry in SQLite.',
    evidence,
    replaces: 'Retry list kept in memory buffer',
  };
  const withQuote = (sentenceText: string, replaces = base.replaces): Decision | null =>
    check(
      raw({ ...base, replaces, replacesQuote: sentenceText }),
      episode({ [REF]: `The queue now keeps every retry in SQLite. ${sentenceText}` }),
    ).d;

  it('is kept with a replacement cue, including back to', () => {
    expect(withQuote('We went back to the plain buffer at some point, honestly.')?.replacesQuote).toBeTruthy();
    expect(withQuote('This replaces the old approach entirely for the team.')?.replacesQuote).toBeTruthy();
  });

  it('is kept with no cue when it holds two content words of what replaces names', () => {
    expect(withQuote('The retry list in memory had been slow for weeks.')?.replacesQuote).toBeTruthy();
  });

  it('is not kept with no cue and one shared word only', () => {
    expect(withQuote('The retry delay is also configurable by operators.')?.replacesQuote).toBeNull();
  });

  it('needs the one word when replaces names one content word only', () => {
    expect(withQuote('The retry delay is also configurable by operators.', 'Retry')?.replacesQuote).toBeTruthy();
    expect(withQuote('Nothing about this subject appears in this sentence.', 'Retry')?.replacesQuote).toBeNull();
  });
});

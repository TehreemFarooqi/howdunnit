import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { PASTE_MARK, type Exchange } from '../../../../src/main/brain/index/sources/exchanges';
import {
  DECISION_RULES_VERSION,
  capSentences,
  decisionsOutput,
  emptyDrops,
  MAX_DECISIONS_PER_EPISODE,
  parseDecisions,
  validateDecision,
  validateDecisions,
  type Decision,
  type RawDecision,
} from '../../../../src/main/brain/understand/decisions';
import { allEpisodes, buildEpisodes } from '../../../../src/main/brain/understand/episodes';
import type { Episode } from '../../../../src/main/brain/model/episode';
import { QUOTED_SHARE, contentWords } from '../../../../src/main/brain/understand/decisions/words';
import { mineDecisions, type MiningDeps } from '../../../../src/main/services/notes/decision-mining';
import { tempDir } from '../../../helpers/temp';

const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const MIN = 60_000;
const REF = 'commit:a1b2c3d';
// A body of at least 200 characters keeps a commit an episode of its own (shorter ones are read together).
const MESSAGE = `Switch the queue\n\nWe chose SQLite instead of Redis because it ships with Node.${' The earlier setup needed a separate server process, which made local work slow and hard to repeat.'.repeat(2)}`;
const noRedact = async (t: string[]): Promise<string[]> => t;

const episode = (refs: Record<string, string> = { [REF]: MESSAGE }, over: Partial<Episode> = {}): Episode => ({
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
  title: 'Use SQLite for the queue',
  statement: 'The queue uses SQLite instead of Redis.',
  reason: 'It ships with Node.',
  reasonQuote: 'because it ships with Node',
  alternatives: [],
  kind: 'architecture',
  anchors: [],
  evidence: [{ ref: REF, quote: 'We chose SQLite instead of Redis' }],
  replaces: null,
  ...over,
});

const run = async (
  raws: RawDecision[],
  ep: Episode = episode(),
): Promise<{ out: Decision[]; drops: ReturnType<typeof emptyDrops> }> => {
  const drops = emptyDrops();
  const out = await validateDecisions(raws, ep, 'm', noRedact, drops);
  return { out, drops };
};

describe('a record needs a ground', () => {
  it('keeps a reason whose reasonQuote is found word for word in one of its evidence refs', async () => {
    const { out, drops } = await run([raw()]);
    expect(out).toHaveLength(1);
    expect(out[0].reason).toBe('It ships with Node.');
    expect(drops).toEqual(emptyDrops());
  });

  it('finds the reasonQuote in a ref the record cites, not in any other ref of the episode', async () => {
    const refs = {
      [REF]: 'We chose SQLite instead of Redis.',
      'memory:n.md': 'It was kept because it ships with Node, as agreed.',
    };
    const { out, drops } = await run([raw({ reasonQuote: 'because it ships with Node' })], episode(refs));
    expect(out).toEqual([]);
    expect(drops.noGround).toBe(1);
  });

  it('clears a reason with no reasonQuote, and drops the record when nothing else grounds it', async () => {
    const { out, drops } = await run([raw({ reasonQuote: undefined })]);
    expect(out).toEqual([]);
    expect(drops.noGround).toBe(1);
  });

  it('clears a reason whose reasonQuote is not found, or is under 12 characters', async () => {
    for (const reasonQuote of ['because it is simple and small', 'because', '']) {
      const { out, drops } = await run([raw({ reasonQuote })]);
      expect(out, reasonQuote).toEqual([]);
      expect(drops.noGround, reasonQuote).toBe(1);
    }
  });

  it('keeps a record grounded by a rejected alternative whose key words are in its quotes, with the reason cleared', async () => {
    const { out } = await run([raw({ reasonQuote: 'invented words that are nowhere', alternatives: ['Redis'] })]);
    expect(out).toHaveLength(1);
    expect(out[0].reason).toBe('');
    expect(out[0].alternatives).toEqual(['Redis']);
  });

  it('does not count an alternative whose key words are not in the quotes, and does not store it', async () => {
    const { out, drops } = await run([raw({ reasonQuote: undefined, alternatives: ['MongoDB cluster'] })]);
    expect(out).toEqual([]);
    expect(drops.noGround).toBe(1);
    const kept = await run([raw({ alternatives: ['MongoDB cluster', 'Redis'] })]);
    expect(kept.out[0].alternatives).toEqual(['Redis']);
  });

  describe("the developer's own words", () => {
    const refs = { 'exchange:s#u1': 'Use SQLite for the retry list.\nOk, using SQLite for the retry list now.' };
    const parts = {
      'exchange:s#u1': { prompt: 'Use SQLite for the retry list.', reply: 'Ok, using SQLite for the retry list now.' },
    };
    const quote = (q: string): Partial<RawDecision> => ({
      reasonQuote: undefined,
      statement: 'The retry list uses SQLite.',
      evidence: [{ ref: 'exchange:s#u1', quote: q }],
    });

    it('grounds a record on a quote from the typed prompt', async () => {
      const { out } = await run([raw(quote('Use SQLite for the retry list'))], episode(refs, { parts }));
      expect(out).toHaveLength(1);
    });

    it('does not ground a record on a quote that is only in the reply', async () => {
      const { out, drops } = await run([raw(quote('using SQLite for the retry list now'))], episode(refs, { parts }));
      expect(out).toEqual([]);
      expect(drops.noGround).toBe(1);
    });

    it('does not ground a record on a quote that runs across the prompt and the reply', async () => {
      const { out } = await run([raw(quote('the retry list. Ok, using SQLite'))], episode(refs, { parts }));
      expect(out).toEqual([]);
    });

    it('has no developer ground for an episode that carries no parts', async () => {
      const { out } = await run([raw(quote('Use SQLite for the retry list'))], episode(refs));
      expect(out).toEqual([]);
    });
  });
});

describe('the statement must be supported by the quotes', () => {
  it("drops a record when fewer than half of the statement's content words are in the quotes", async () => {
    const { out, drops } = await run([raw({ statement: 'Payments reconcile nightly through batching.' })]);
    expect(out).toEqual([]);
    expect(drops.notStated).toBe(1);
  });

  it('counts words after lower-casing, dropping stop words and short words, and stripping s, es, ed and ing', async () => {
    // "SQLITES" and "NODES" match "SQLite" and "Node"; "the" is a stop word, "and" is under 4 letters.
    const ok = await run([raw({ statement: 'REDIS, SQLITES and the NODES' })]);
    expect(ok.out).toHaveLength(1);
    const ending = await run([raw({ statement: 'Shipping queues loading everything remotely' })]);
    expect(ending.out).toEqual([]);
  });

  it('counts the reasonQuote as one of the quotes', async () => {
    // The reason sits on its own line, so only its quote (not the sentence around the evidence quote) holds "ships with Node".
    const own = episode({
      [REF]: ['We chose SQLite instead of Redis.', 'It was kept because it ships with Node.'].join(
        String.fromCharCode(10),
      ),
    });
    const { out } = await run([raw({ statement: 'Node ships SQLite, not Redis.' })], own);
    expect(out).toHaveLength(1);
    // With the reason quote the stored quotes carry the statement as they are; without it the evidence quote must grow into the next line to carry it.
    const withReason = await run([raw({ statement: 'Node ships bundled modules' })], own);
    // The reason's quote is stored with the record, as an item of its own.
    expect(withReason.out[0].evidence).toEqual([
      { ref: REF, quote: 'We chose SQLite instead of Redis' },
      { ref: REF, quote: 'because it ships with Node' },
    ]);
    const without = await run(
      [raw({ statement: 'Node ships bundled modules', reasonQuote: undefined, alternatives: ['Redis'] })],
      own,
    );
    expect(without.drops.notStated).toBe(0);
    expect(without.out[0].evidence[0].quote).toContain('ships with Node');
    const far = await run(
      [
        raw({
          statement: 'Node ships bundled modules compiled natively everywhere',
          reasonQuote: undefined,
          alternatives: ['Redis'],
        }),
      ],
      own,
    );
    expect(far.drops.notStated).toBe(1);
  });
});

describe('at most six records per episode', () => {
  it('keeps the first six valid records and counts the rest', async () => {
    const many = Array.from({ length: 9 }, (_, i) => raw({ title: `Use SQLite for part ${i}` }));
    const { out, drops } = await run(many);
    expect(out.map((d) => d.title)).toEqual(many.slice(0, MAX_DECISIONS_PER_EPISODE).map((r) => r.title));
    expect(drops.overLimit).toBe(many.length - MAX_DECISIONS_PER_EPISODE);
  });

  it('does not count an invalid record toward the limit', async () => {
    const bad = Array.from({ length: 4 }, (_, i) =>
      raw({ title: `Bad ${i}`, evidence: [{ ref: REF, quote: 'a made up sentence here' }] }),
    );
    const good = Array.from({ length: 6 }, (_, i) => raw({ title: `Use SQLite for part ${i}` }));
    const { out, drops } = await run([...bad, ...good]);
    expect(out).toHaveLength(6);
    expect(drops.overLimit).toBe(0);
  });
});

describe('drop reasons are counted', () => {
  it('counts a record once, under the first evidence failure, when every item of its evidence fails', async () => {
    const bad = [
      { ref: 'commit:ffffff0', quote: 'We chose SQLite instead of Redis' },
      { ref: REF, quote: 'We picked Postgres for it' },
      { ref: REF, quote: 'SQLite i' },
    ];
    const { out, drops } = await run([raw({ evidence: bad })]);
    expect(out).toEqual([]);
    expect(drops).toEqual({ ...emptyDrops(), unknownRef: 1 });
    const second = await run([raw({ evidence: bad.slice(1) })]);
    expect(second.drops).toEqual({ ...emptyDrops(), quoteNotFound: 1 });
    const third = await run([raw({ evidence: bad.slice(2) })]);
    expect(third.drops).toEqual({ ...emptyDrops(), quoteTooShort: 1 });
  });

  it('counts nothing for an evidence item that fails in a record that is kept', async () => {
    const { out, drops } = await run([
      raw({
        evidence: [
          { ref: 'commit:ffffff0', quote: 'We chose SQLite instead of Redis' },
          { ref: REF, quote: 'We chose SQLite instead of Redis' },
        ],
      }),
    ]);
    expect(out).toHaveLength(1);
    expect(drops).toEqual(emptyDrops());
  });

  it('counts a record with no evidence at all as having no ground', async () => {
    const { drops } = await run([raw({ evidence: [] })]);
    expect(drops.noGround).toBe(1);
  });

  it('adds into the counts it is given, for the single-record check as well', () => {
    const drops = emptyDrops();
    expect(
      validateDecision(raw({ statement: 'Payments reconcile nightly through batching.' }), episode(), 'm', drops),
    ).toBeNull();
    expect(
      validateDecision(raw({ statement: 'Payments reconcile nightly through batching.' }), episode(), 'm', drops),
    ).toBeNull();
    expect(drops.notStated).toBe(2);
  });
});

describe('the schema and the parser', () => {
  it('reads reasonQuote, and a record without one still parses', () => {
    const body = { decisions: [raw(), { title: 't', statement: 's' }] };
    expect(decisionsOutput.safeParse(body).success).toBe(true);
    const parsed = parseDecisions(JSON.stringify(body));
    expect(parsed.records[0].reasonQuote).toBe('because it ships with Node');
    expect(parsed.records[1].reasonQuote).toBeUndefined();
  });
});

describe('redaction runs before validation for the new fields', () => {
  it('redacts the reasonQuote and the typed parts', async () => {
    const secret = ['sk-ant-api03-', 'a'.repeat(40), '-', 'b'.repeat(40)].join('');
    const refs = { [REF]: `We chose SQLite instead of Redis because the token ${secret} stays out.` };
    const seen: string[] = [];
    const spy = async (texts: string[]): Promise<string[]> => {
      seen.push(...texts);
      return texts.map((t) => t.replaceAll(secret, '[REDACTED]'));
    };
    const out = await validateDecisions(
      [raw({ reason: 'The token stays out.', reasonQuote: `because the token ${secret} stays out` })],
      episode(refs),
      'm',
      spy,
      emptyDrops(),
    );
    expect(seen.some((t) => t.includes(secret))).toBe(true);
    expect(JSON.stringify(out)).not.toContain('sk-ant');
    expect(out).toHaveLength(1);
  });
});

function exchange(seq: number, user: string, reply: string, flags: string[] = []): Exchange {
  return {
    seq,
    ts: T + seq * MIN,
    userLocator: `s1#u${seq}`,
    replyLocator: `s1#r${seq}`,
    userText: user,
    replyText: reply,
    progressText: '',
    flags,
  };
}
function addSession(store: Store, rows: Exchange[]): void {
  store.history.replaceExchanges('/h/s1.jsonl', 's1', rows);
  store.files.putFile({
    path: '/h/s1.jsonl',
    kind: 'session',
    size: 1,
    mtimeMs: 1,
    present: true,
    info: JSON.stringify({ sessionId: 's1', included: true, firstTs: T, lastTs: T + 5 * MIN }),
  });
}

describe('an exchange ref is available in two parts', () => {
  it("splits the prompt (the developer's typed words only) from the reply", () => {
    const store = new Store(':memory:');
    addSession(store, [
      exchange(0, 'We chose SQLite instead of Redis', 'Understood, switching.'),
      exchange(
        1,
        `Why this failure? ${PASTE_MARK}\nstack trace line one\nstack trace line two`,
        'It is the cache, because the key is stale.',
        ['pasted'],
      ),
    ]);
    const [ep] = buildEpisodes(store);
    expect(ep.parts?.['exchange:s1#u0']).toEqual({
      prompt: 'We chose SQLite instead of Redis',
      reply: 'Understood, switching.',
    });
    expect(ep.parts?.['exchange:s1#u1'].prompt).toBe('Why this failure?');
    expect(ep.parts?.['exchange:s1#u1'].prompt).not.toContain('stack trace');
    expect(ep.parts?.['exchange:s1#u1'].reply).toBe('It is the cache, because the key is stale.');
    // The text a quote may come from is unchanged.
    expect(ep.refs['exchange:s1#u0']).toBe('We chose SQLite instead of Redis\nUnderstood, switching.');
  });

  it('gives a commit or memory ref no parts', () => {
    const store = new Store(':memory:');
    store.docs.replaceSource(
      'git',
      [
        {
          kind: 'commit',
          source: 'git',
          locator: SHA,
          ts: T,
          text: `Commit ${SHA.slice(0, 7)} (2026-01-10): Use SQLite\nbody`,
        },
      ],
      [{ sha: SHA, path: 'a.ts' }],
    );
    const ep = allEpisodes(store).find((e) => e.kind === 'commit')!;
    expect(Object.keys(ep.parts ?? {})).toEqual([]);
  });
});

describe('the support check at its share', () => {
  // `n` distinct content words: none is a stop word, and none changes under stemming.
  const wordList = (n: number, tag: string): string[] =>
    Array.from(
      { length: n },
      (_, i) => `${tag}${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}z`,
    );
  const N = 20;
  const needed = Math.ceil(QUOTED_SHARE * N - 1e-9);

  it.each([
    ['drops a record with one word short of the share of its statement words in the quotes', -1, false],
    ['keeps a record with exactly the share of its statement words in the quotes', 0, true],
    ['keeps a record with one word over the share of its statement words in the quotes', 1, true],
  ] as const)('%s', async (_name, over, kept) => {
    const quoted = wordList(needed + over, 'plum');
    const statement = [...quoted, ...wordList(N - quoted.length, 'moss')];
    // The statement counts as N content words, and `needed` is the least count that meets the share.
    expect(contentWords(statement.join(' ')).size).toBe(N);
    expect(needed / N).toBeGreaterThanOrEqual(QUOTED_SHARE);
    expect((needed - 1) / N).toBeLessThan(QUOTED_SHARE);
    const quote = `${quoted.join(' ')} stay together`;
    const refs = { [REF]: `${quote} because failover mattered.` };
    const { out, drops } = await run(
      [
        raw({
          statement: `${statement.join(' ')}.`,
          reason: 'Failover mattered.',
          reasonQuote: 'because failover mattered',
          alternatives: [],
          evidence: [{ ref: REF, quote }],
        }),
      ],
      episode(refs),
    );
    expect(out).toHaveLength(kept ? 1 : 0);
    expect(drops.notStated).toBe(kept ? 0 : 1);
  });
});

describe("a choice or a plan approval is the developer's own words", () => {
  const grounded = async (user: string, flags: string[], quote: string, statement: string): Promise<Decision[]> => {
    const store = new Store(':memory:');
    addSession(store, [exchange(0, user, 'Done.', flags)]);
    const ep = buildEpisodes(store).find((e) => Object.keys(e.parts ?? {}).length > 0)!;
    expect(ep).toBeDefined();
    const ref = Object.keys(ep.parts!)[0];
    const out = await validateDecisions(
      [raw({ statement, reasonQuote: undefined, alternatives: [], evidence: [{ ref, quote }] })],
      ep,
      'm',
      noRedact,
      emptyDrops(),
    );
    store.close();
    return out;
  };

  it('grounds a record on a quote from a choice the developer made', async () => {
    const out = await grounded(
      'Chose: SQLite for the retry list',
      ['choice'],
      'Chose: SQLite for the retry list',
      'The retry list uses SQLite.',
    );
    expect(out).toHaveLength(1);
  });

  it('grounds a record on a quote from a plan approval', async () => {
    const out = await grounded('Approved the plan.', ['plan-approved'], 'Approved the plan', 'The plan was approved.');
    expect(out).toHaveLength(1);
  });

  it("does not ground a record on the assistant's reply to a choice", async () => {
    const store = new Store(':memory:');
    addSession(store, [
      exchange(0, 'Chose: SQLite for the retry list', 'Understood, using Postgres replication.', ['choice']),
    ]);
    const ep = buildEpisodes(store).find((e) => Object.keys(e.parts ?? {}).length > 0)!;
    const ref = Object.keys(ep.parts!)[0];
    const out = await validateDecisions(
      [
        raw({
          statement: 'Postgres replication is used.',
          reasonQuote: undefined,
          evidence: [{ ref, quote: 'using Postgres replication' }],
        }),
      ],
      ep,
      'm',
      noRedact,
      emptyDrops(),
    );
    expect(out).toEqual([]);
    store.close();
  });
});

function seedCommit(store: Store): void {
  store.docs.replaceSource(
    'git',
    [
      {
        kind: 'commit',
        source: 'git',
        locator: SHA,
        ts: T,
        text: `Commit ${SHA.slice(0, 7)} (2026-01-10): ${MESSAGE}`,
      },
    ],
    [{ sha: SHA, path: 'src/queue.ts' }],
  );
}
const reply = (...records: RawDecision[]): string => JSON.stringify({ decisions: records });
function deps(store: Store, answers: string[], over: Partial<MiningDeps> = {}): MiningDeps {
  let n = 0;
  return {
    store,
    call: async () => ({ text: answers[Math.min(n++, answers.length - 1)], costUsd: 0.001 }),
    model: 'claude-haiku-5-5',
    providerId: 'anthropic',
    shouldStop: () => false,
    redact: noRedact,
    ...over,
  };
}

describe('the mining pass carries the drop counts', () => {
  it('returns them in its result and in its progress', async () => {
    const store = new Store(':memory:');
    seedCommit(store);
    const progress: Array<Record<string, unknown>> = [];
    const bad = raw({ title: 'Payments', statement: 'Payments reconcile nightly through batching.' });
    const r = await mineDecisions(
      deps(store, [reply(raw(), bad)], { onProgress: (p) => progress.push(p as unknown as Record<string, unknown>) }),
    );
    expect(r).toMatchObject({ kept: 1, dropped: 1 });
    expect(r.drops).toEqual({ ...emptyDrops(), notStated: 1 });
    expect(progress.at(-1)?.drops).toEqual({ ...emptyDrops(), notStated: 1 });
    expect(Object.values(r.drops).every((n) => typeof n === 'number')).toBe(true);
  });
});

describe('records made under older rules are mined again', () => {
  it('mines an episode again when stored under older rules; an empty valid answer replaces its records', async () => {
    const store = new Store(':memory:');
    seedCommit(store);
    const [ep] = buildEpisodes(store);
    const old = validateDecision(raw(), ep, 'm')!;
    store.decisions.putDecisions({ id: ep.id, hash: ep.hash, files: ep.files, rules: DECISION_RULES_VERSION - 1 }, [
      old,
    ]);
    expect(store.decisions.all()).toHaveLength(1);
    expect(buildEpisodes(store).map((e) => e.id)).toEqual([ep.id]);
    // The new answer holds no valid record: the old quotes are still found, but they were kept under the old rules, so they do not stay.
    const r = await mineDecisions(
      deps(store, [reply(raw({ evidence: [{ ref: REF, quote: 'a made up sentence here' }] }))]),
    );
    expect(r.episodes).toBe(1);
    expect(store.decisions.all()).toEqual([]);
    expect(buildEpisodes(store)).toEqual([]);
  });

  it('does not mine an episode stored under current rules; a changed one answering empty keeps its records', async () => {
    const store = new Store(':memory:');
    seedCommit(store);
    const [ep] = buildEpisodes(store);
    store.decisions.putDecisions({ id: ep.id, hash: ep.hash, files: ep.files }, [validateDecision(raw(), ep, 'm')!]);
    expect(buildEpisodes(store)).toEqual([]);
    store.decisions.putDecisions({ id: ep.id, hash: 'older-hash', files: ep.files }, [
      validateDecision(raw(), ep, 'm')!,
    ]);
    expect(buildEpisodes(store)).toHaveLength(1);
    await mineDecisions(deps(store, [reply()]));
    expect(store.decisions.all()).toHaveLength(1);
  });

  it('stays inside the cap: only that many episodes are mined again in one pass', async () => {
    const store = new Store(':memory:');
    store.docs.replaceSource(
      'git',
      [1, 2, 3].map((i) => ({
        kind: 'commit' as const,
        source: 'git',
        locator: `${i}${SHA.slice(1)}`,
        ts: T + i,
        text: `Commit ${i}${SHA.slice(1, 7)} (2026-01-10): ${MESSAGE}`,
      })),
      [1, 2, 3].map((i) => ({ sha: `${i}${SHA.slice(1)}`, path: 'a.ts' })),
    );
    for (const ep of buildEpisodes(store)) store.decisions.putDecisions({ id: ep.id, hash: ep.hash, rules: 0 }, []);
    expect(buildEpisodes(store)).toHaveLength(3);
    const r = await mineDecisions(deps(store, [reply()], { maxEpisodes: 2 }));
    expect(r.episodes).toBe(2);
    expect(buildEpisodes(store)).toHaveLength(1);
  });

  it('counts an episode stored without a rules version as older', () => {
    const dir = tempDir('rules-');
    const path = join(dir, 'index.db');
    const first = new Store(path);
    seedCommit(first);
    const [ep] = buildEpisodes(first);
    first.close();
    const raw = new DatabaseSync(path);
    raw.prepare('INSERT INTO decision_episodes (episode_id, hash, mined_at) VALUES (?, ?, ?)').run(ep.id, ep.hash, 1);
    raw.close();
    const store = new Store(path);
    expect(store.decisions.minedEpisodes().get(ep.id)).toBe(ep.hash);
    expect(store.decisions.minedEpisodeRules().get(ep.id)).toBe(0);
    expect(buildEpisodes(store).map((e) => e.id)).toEqual([ep.id]);
    store.close();
  });
});

describe('a stored statement or reason is whole sentences', () => {
  it('keeps a text that fits as it is, and cuts a longer one after its last whole sentence', () => {
    expect(capSentences('One thing. Two things.', 50)).toBe('One thing. Two things.');
    expect(capSentences('First sentence here. Second sentence goes on and on', 30)).toBe('First sentence here.');
    expect(capSentences('First sentence here. Second one.', 31)).toBe('First sentence here.');
  });
  it('gives nothing when no sentence ends inside the limit, never a clipped clause', () => {
    expect(capSentences('a long clause that never ends ' + 'word '.repeat(20), 40)).toBe('');
    expect(capSentences('Version 1.5 is used by every job and more words follow', 12)).toBe('');
  });
  it('does not take a full stop inside a word or number as a sentence end', () => {
    expect(capSentences('It uses v2.5 of the parser and goes on for a while longer', 20)).toBe('');
  });
});

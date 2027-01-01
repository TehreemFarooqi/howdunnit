import { describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { buildEpisodes } from '../../../../src/main/brain/understand/episodes';
import {
  MINING_CONCURRENCY,
  miningMessage,
  mineDecisions,
  type MiningDeps,
} from '../../../../src/main/services/notes/decision-mining';
import {
  T,
  DAY,
  QUOTE1,
  record,
  reply,
  scriptedCall,
  noRedact,
  deps,
  seedMany,
  gatedCalls,
  tick,
  settle,
  until,
  finish,
} from '../../../helpers/decision-mining';
import { instantClock } from '../../../helpers/staged-agent';
import { CallLimit } from '../../../../src/main/services/temporary';

describe('mining bounds', () => {
  it('reads every piece of history in one pass, of every kind together, however many there are', async () => {
    const store = new Store(':memory:');
    seedMany(store, 700);
    const { call, calls } = scriptedCall([reply()], 0);
    const r = await mineDecisions(deps(store, call));
    expect(calls).toHaveLength(700);
    expect(r).toMatchObject({ episodes: 700, remaining: 0 });
    expect(store.decisions.minedEpisodes().size).toBe(700);
  });

  it('keeps to a limit its caller hands in, and opens more once the caller raises the top', async () => {
    const store = new Store(':memory:');
    seedMany(store, 40);
    const limit = new CallLimit(4);
    const g = gatedCalls();
    const pass = mineDecisions(deps(store, g.call, { limit }));
    await until(() => g.active() === 4);
    await settle();
    expect(g.active()).toBe(4);
    limit.raise(16);
    g.release();
    await until(() => g.active() === 16);
    await settle();
    expect(g.active()).toBe(16);
    await finish(pass, g.release);
  });

  it('has at most the limit of calls in flight at once, started in the order of the pieces', async () => {
    const total = 2 * MINING_CONCURRENCY + 4;
    const store = new Store(':memory:');
    seedMany(store, total);
    const order = buildEpisodes(store);
    const g = gatedCalls();
    const pass = mineDecisions(deps(store, g.call));
    await until(() => g.active() === MINING_CONCURRENCY);
    await settle();
    expect(g.active()).toBe(MINING_CONCURRENCY);
    expect(g.messages).toEqual(order.slice(0, MINING_CONCURRENCY).map(miningMessage));
    const r = await finish(pass, g.release);
    expect(g.peak()).toBe(MINING_CONCURRENCY);
    expect(r.episodes).toBe(total);
    expect(g.messages).toEqual(order.map(miningMessage));
  });

  it('starts no new call after a stop, and stores the calls that finish', async () => {
    const store = new Store(':memory:');
    seedMany(store, 10);
    let stop = false;
    const g = gatedCalls();
    const pass = mineDecisions(deps(store, g.call, { shouldStop: () => stop, concurrency: 4 }));
    await tick();
    expect(g.active()).toBe(4);
    stop = true;
    g.release();
    const r = await pass;
    expect(g.messages).toHaveLength(4);
    expect(r).toMatchObject({ episodes: 4, stopped: true, remaining: 6 });
    expect(store.decisions.minedEpisodes().size).toBe(4);
  });

  it('writes results one at a time, never two at once', async () => {
    const store = new Store(':memory:');
    seedMany(store, 8);
    let active = 0;
    let peak = 0;
    const redact = async (t: string[]): Promise<string[]> => {
      active += 1;
      peak = Math.max(peak, active);
      await tick();
      active -= 1;
      return t;
    };
    // Each piece gets a record that quotes its own commit, so each result reaches the redaction.
    const call: MiningDeps['call'] = async (_i, message) => {
      const sha7 = /\[commit:([0-9a-f]{7})\]/.exec(message)?.[1] ?? '';
      return { text: reply(record('Use SQLite for the queue', QUOTE1, `commit:${sha7}`)), costUsd: 0 };
    };
    const r = await mineDecisions(deps(store, call, { redact }));
    expect(r.episodes).toBe(8);
    expect(r.kept).toBeGreaterThan(0);
    expect(peak).toBe(1);
  });
});

describe('parallel calls and failures', () => {
  /** A call whose answer is chosen by the test: the reply for piece n is released when `settle(n, text)` is called. */
  function controlled() {
    const messages: string[] = [];
    const pending: Array<{ message: string; resolve: (text: string) => void }> = [];
    const call: MiningDeps['call'] = (_i, message) =>
      new Promise((resolve) => {
        messages.push(message);
        pending.push({ message, resolve: (text) => resolve({ text, costUsd: 0 }) });
      });
    return { call, messages, pending };
  }
  const shaRef = (message: string): string => `commit:${/\[commit:([0-9a-f]{7})\]/.exec(message)?.[1] ?? ''}`;

  it('starts no call after the third failure in a row, whatever finishes later, and keeps the calls already in flight', async () => {
    const store = new Store(':memory:');
    seedMany(store, 12);
    const c = controlled();
    const pass = mineDecisions(deps(store, c.call, { concurrency: 4, redact: noRedact }));
    await tick();
    expect(c.pending).toHaveLength(4);
    const [a, b, d, last] = c.pending;
    // The fourth call succeeds first (its result is on the way to the store), then three calls fail one after another.
    last.resolve(reply(record('Use SQLite for the queue', QUOTE1, shaRef(last.message))));
    a.resolve('not json');
    b.resolve('not json');
    d.resolve('not json');
    const r = await pass;
    expect(c.messages).toHaveLength(4);
    expect(r).toMatchObject({ episodes: 4, kept: 1, malformed: 3, stopped: true });
    expect(store.decisions.all()).toHaveLength(1);
  });

  it('counts the calls that finish in reverse order of their start, by tier and kind', async () => {
    const store = new Store(':memory:');
    seedMany(store, 4);
    const c = controlled();
    const pass = mineDecisions(deps(store, c.call, { concurrency: 4, redact: noRedact }));
    await tick();
    expect(c.pending).toHaveLength(4);
    const [first, second, third, fourth] = c.pending;
    // Released last to first: the fourth and third keep their record, the second has a quote that is nowhere, the first holds none.
    fourth.resolve(reply(record('Use SQLite for the queue', QUOTE1, shaRef(fourth.message))));
    await tick();
    third.resolve(reply(record('Use SQLite for the queue', QUOTE1, shaRef(third.message))));
    await tick();
    second.resolve(reply(record('Made up', 'a quote that is nowhere in the text at all', shaRef(second.message))));
    await tick();
    first.resolve(reply());
    const r = await pass;
    expect(r).toMatchObject({ episodes: 4, kept: 2, dropped: 1, malformed: 0, stopped: false, remaining: 0 });
    expect(r.byTier).toEqual({ mined: [0, 0, 4], remaining: [0, 0, 0] });
    expect(store.decisions.minedEpisodes().size).toBe(4);
    expect(store.decisions.all()).toHaveLength(2);
  });
});

describe('the calls in flight after a slowdown', () => {
  it('climb back to the limit with the answers, and never pass it', async () => {
    const store = new Store(':memory:');
    seedMany(store, 80);
    let waited = false;
    let open = 0;
    let peak = 0;
    let peakAfter = 0;
    let refusals = 3;
    const call: MiningDeps['call'] = async () => {
      open += 1;
      peak = Math.max(peak, open);
      if (waited) peakAfter = Math.max(peakAfter, open);
      const refuse = refusals > 0;
      if (refuse) refusals -= 1;
      await settle(3);
      open -= 1;
      if (refuse) throw Object.assign(new Error('too many requests'), { status: 429 });
      return { text: reply(), costUsd: 0 };
    };
    const clock = instantClock();
    const sleep = async (ms: number, signal: AbortSignal): Promise<void> => {
      waited = true;
      await clock.sleep(ms, signal);
    };
    const r = await mineDecisions(deps(store, call, { clock: { ...clock, sleep }, concurrency: 8 }));
    expect(r).toMatchObject({ episodes: 80, malformed: 0 });
    expect(peak).toBe(8);
    expect(peakAfter).toBe(8);
  });
});

/** A pass whose every call waits for the test to answer it, to fail it, or to leave it open. */
function heldPass(total: number, concurrency: number) {
  const store = new Store(':memory:');
  seedMany(store, total);
  const open: Array<{ answer(text?: string): void; fail(err: unknown): void }> = [];
  let calls = 0;
  const call: MiningDeps['call'] = () =>
    new Promise((resolve, reject) => {
      calls += 1;
      open.push({ answer: (text = reply()) => resolve({ text, costUsd: 0 }), fail: reject });
    });
  let over = false;
  const pass = mineDecisions(deps(store, call, { concurrency, clock: instantClock() }));
  void pass.then(
    () => (over = true),
    () => (over = true),
  );
  const drain = async (): Promise<void> => {
    while (!over) {
      for (const c of open.splice(0)) c.answer();
      await settle();
    }
    await pass;
  };
  return { open, calls: () => calls, drain };
}
const slowDown = (): Error => Object.assign(new Error('too many requests'), { status: 429 });

describe('answers to calls started before a slowdown', () => {
  it.each([
    [8, 4],
    [2, 1],
  ])('do not count: with %i open and one refused, %i are open afterwards', async (top, next) => {
    const h = heldPass(3 * top, top);
    await until(() => h.open.length === top);
    h.open.shift()!.fail(slowDown());
    for (const c of h.open.splice(0)) c.answer();
    await until(() => h.open.length > 0);
    await settle();
    expect(h.open).toHaveLength(next);
    await h.drain();
  });

  it('a malformed reply counts as an answer towards the climb', async () => {
    const h = heldPass(8, 2);
    await until(() => h.open.length === 2);
    h.open.shift()!.fail(slowDown());
    h.open.shift()!.answer();
    await until(() => h.open.length === 1);
    h.open.shift()!.answer('not json');
    await settle();
    expect(h.open).toHaveLength(2);
    await h.drain();
  });

  it('a call that ended with no reply does not count towards it', async () => {
    const h = heldPass(8, 2);
    await until(() => h.open.length === 2);
    h.open.shift()!.fail(slowDown());
    h.open.shift()!.answer();
    // The refused piece is tried again alone, and times out until it has had its retries.
    for (let i = 0; i < 3; i++) {
      await until(() => h.open.length === 1);
      h.open.shift()!.fail(Object.assign(new Error('timed out'), { name: 'TimeoutError' }));
    }
    await until(() => h.open.length > 0);
    await settle();
    expect(h.calls()).toBe(6);
    expect(h.open).toHaveLength(1);
    await h.drain();
  });
});

describe('resuming a pass', () => {
  it('leaves exactly the finished pieces marked when stopped, and the next pass starts with the next piece in the same order', async () => {
    const store = new Store(':memory:');
    seedMany(store, 10);
    const order = buildEpisodes(store);
    const first = scriptedCall([reply()]);
    const r1 = await mineDecisions(deps(store, first.call, { shouldStop: () => first.calls.length >= 3 }));
    expect(r1).toMatchObject({ episodes: 3, stopped: true, remaining: 7 });
    expect(store.decisions.minedEpisodes().size).toBe(3);
    expect([...store.decisions.minedEpisodes().keys()].sort()).toEqual(
      order
        .slice(0, 3)
        .map((e) => e.id)
        .sort(),
    );

    expect(buildEpisodes(store).map((e) => e.id)).toEqual(order.slice(3).map((e) => e.id));
    const second = scriptedCall([reply()]);
    const r2 = await mineDecisions(deps(store, second.call));
    expect(second.calls[0].message).toBe(miningMessage(order[3]));
    for (const e of order.slice(0, 3)) expect(second.calls.map((c) => c.message)).not.toContain(miningMessage(e));
    expect(second.calls).toHaveLength(7);
    expect(r2).toMatchObject({ episodes: 7, remaining: 0, stopped: false });
  });

  it('leaves exactly the finished pieces marked after three failures in a row', async () => {
    const store = new Store(':memory:');
    seedMany(store, 10);
    const { call, calls } = scriptedCall([reply(), 'nope', 'nope', 'nope', reply()], 0);
    const r = await mineDecisions(deps(store, call, { concurrency: 1 }));
    expect(calls).toHaveLength(4);
    expect(r).toMatchObject({ episodes: 4, malformed: 3, stopped: true, remaining: 9 });
    expect(store.decisions.minedEpisodes().size).toBe(1);
  });

  it('counts the pieces mined and left by tier, and together they are the pieces there were', async () => {
    const store = new Store(':memory:');
    for (const rel of ['src/pay.ts', 'src/misc.ts', 'src/none.ts']) {
      store.fileTable.replaceFileIndex({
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
    }
    const topic = (id: string, importance: number) => ({
      id,
      kind: 'functionality' as const,
      parent: null,
      title: id,
      summary: '',
      importance,
      aliases: [],
      depth: 0,
      status: 'planned' as const,
      updatedAt: 0,
    });
    store.topics.replaceMap(
      [topic('pay', 5), topic('misc', 2)],
      [
        { topicId: 'pay', rel: 'src/pay.ts', role: 'core' },
        { topicId: 'misc', rel: 'src/misc.ts', role: 'core' },
      ],
      [],
    );
    const files = ['src/none.ts', 'src/pay.ts', 'src/none.ts', 'src/misc.ts', 'src/pay.ts'];
    seedMany(store, 5, (i) => [files[i]]);
    const { call, calls } = scriptedCall([reply()], 0);
    const r = await mineDecisions(deps(store, call, { shouldStop: () => calls.length >= 3 }));
    // Tier 1 (two pay commits) and then tier 2 (the misc commit) are read; the two with no topic are left.
    expect(calls).toHaveLength(3);
    expect(r.byTier).toEqual({ mined: [2, 1, 0], remaining: [0, 0, 2] });
    expect(r.remaining).toBe(2);
    expect(r.byTier.mined.reduce((a, n) => a + n, 0) + r.remaining).toBe(5);
  });

  it('keeps every exchange, commit message and memory note stored and searchable whether or not its piece was mined', async () => {
    const store = new Store(':memory:');
    const addSession = (session: string, ts: number, word: string): void => {
      store.history.replaceExchanges(`/h/${session}.jsonl`, session, [
        {
          seq: 0,
          ts,
          userLocator: `${session}#u0`,
          replyLocator: `${session}#r0`,
          userText: `Which way for ${word}?`,
          replyText: 'Either one.',
          progressText: '',
          flags: ['choice'],
        },
      ]);
      store.files.putFile({
        path: `/h/${session}.jsonl`,
        kind: 'session',
        size: 1,
        mtimeMs: 1,
        present: true,
        info: JSON.stringify({ sessionId: session, included: true, firstTs: ts, lastTs: ts }),
      });
    };
    addSession('s1', T, 'zebrafish');
    addSession('s2', T + DAY, 'narwhal');
    store.docs.replaceSource('history', [
      { kind: 'message', source: 'history', locator: 's1#u0', ts: T, text: 'Which way for zebrafish?' },
      { kind: 'message', source: 'history', locator: 's2#u0', ts: T + DAY, text: 'Which way for narwhal?' },
    ]);
    const exchanges = (): number => store.history.exchangesOf('s1').length + store.history.exchangesOf('s2').length;
    const before = exchanges();
    const { call, calls } = scriptedCall([reply()], 0);
    const r = await mineDecisions(deps(store, call, { shouldStop: () => calls.length >= 1 }));
    expect(r).toMatchObject({ episodes: 1, remaining: 1 });
    expect(exchanges()).toBe(before);
    // The newer session was read first; the older one is not mined and is still found by a history search.
    expect(store.decisions.minedEpisodes().size).toBe(1);
    expect(store.docs.search('zebrafish', 5, ['message']).map((h) => h.locator)).toEqual(['s1#u0']);
    expect(store.docs.search('narwhal', 5, ['message']).map((h) => h.locator)).toEqual(['s2#u0']);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../../../../src/main/brain/index/store';
import { episodePlan } from '../../../../src/main/brain/understand/episodes';
import { DECISION_RULES_VERSION } from '../../../../src/main/brain/understand/decisions';
import { mineDecisions, type MiningDeps } from '../../../../src/main/services/notes/decision-mining';
import { TEMPORARY_GIVE_UP_MS, type Clock } from '../../../../src/main/services/temporary';

// The decision pass under rate limits and under history that keeps failing.

const T = Date.UTC(2026, 0, 10, 12, 0, 0);
const DAY = 86_400_000;
const QUOTE = 'We chose SQLite instead of Redis because it ships with Node.';
const PAD =
  ' The earlier setup needed a separate server process, which made local work slow and hard to repeat.'.repeat(2);
const EMPTY = '{"decisions": []}';
const sha = (n: number): string => n.toString(16).padStart(40, '0');

const stores: Store[] = [];
const fresh = (): Store => {
  const s = new Store(':memory:');
  stores.push(s);
  return s;
};
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
});

/** Commit n, newer for a higher n, each its own piece of history. `label` tells the model's script which one it was asked about. */
function commits(store: Store, list: Array<{ n: number; label?: string }>): void {
  const docs = list.map(({ n, label }) => ({
    kind: 'commit' as const,
    source: 'git',
    locator: sha(n),
    ts: T + n * DAY,
    text: `Commit ${sha(n).slice(0, 7)} (2026-01-10): Change ${n}${label ? ` ${label}` : ''}\n${QUOTE}${PAD}`,
  }));
  store.docs.replaceSource(
    'git',
    docs,
    list.map(({ n }) => ({ sha: sha(n), path: 'src/queue.ts' })),
  );
}

const asked = (message: string): number => Number(/Change (\d+)/.exec(message)?.[1]);
const rateLimit = (): Error => Object.assign(new Error('too many requests'), { status: 429 });

const overloaded = (): Error => Object.assign(new Error('high demand'), { statusCode: 503 });

/** A clock whose waits end at once and move the time forward by what was asked, so a ten-minute give-up takes no real time. */
function instantClock(): Clock & { t: number; slept: number[] } {
  const c = {
    t: 1_000_000,
    slept: [] as number[],
    now: () => c.t,
    random: () => 1,
    sleep: async (ms: number) => {
      c.slept.push(ms);
      c.t += ms;
    },
  };
  return c;
}

function deps(store: Store, call: MiningDeps['call'], over: Partial<MiningDeps> = {}): MiningDeps {
  return {
    store,
    call,
    model: 'claude-haiku-5-5',
    providerId: 'anthropic',
    shouldStop: () => false,
    concurrency: 1,
    redact: async (t) => t,
    clock: instantClock(),
    ...over,
  };
}

describe('a rate limit in the decision pass', () => {
  it('halves the calls in flight and tries the piece once more', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ n })),
    );
    let inFlight = 0;
    let limited = false;
    let first = true;
    const afterLimit: number[] = [];
    const seen: number[] = [];
    // Every call waits until the test lets it go, so no wait of a fixed length decides what overlaps.
    const held: Array<() => void> = [];
    const call: MiningDeps['call'] = async (_i, message) => {
      seen.push(asked(message));
      inFlight += 1;
      if (limited) afterLimit.push(inFlight);
      try {
        await new Promise<void>((release) => held.push(release));
        if (first) {
          first = false;
          limited = true;
          throw rateLimit();
        }
        return { text: EMPTY, costUsd: 0.001 };
      } finally {
        inFlight -= 1;
      }
    };
    const pass = mineDecisions(deps(store, call, { concurrency: 4 }));
    let over = false;
    void pass.then(
      () => (over = true),
      () => (over = true),
    );
    while (held.length < 4) await new Promise((r) => setImmediate(r)); // all four are in flight before the first one is let go
    while (!over) {
      const release = held.shift();
      if (release) release();
      else await new Promise((r) => setImmediate(r));
    }
    const r = await pass;
    expect(r.episodes).toBe(8); // every piece was read, the limited one on its second try
    expect(seen.filter((n) => n === seen[0])).toHaveLength(2); // the piece that was limited was asked twice
    expect(seen.slice(0, 4)).toEqual([8, 7, 6, 5]);
    expect(afterLimit.length).toBeGreaterThan(0);
    // Two at once after the slowdown, and three once two calls started after it are answered.
    expect(Math.max(...afterLimit)).toBe(3);
    expect(r.malformed).toBe(0);
    expect(store.decisions.minedEpisodes().size).toBe(8);
  });

  it('does not count a first rate limit toward three failures in a row', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3, 4].map((n) => ({ n })),
    );
    // rate limit, malformed, malformed, then good: counted as a failure it would be three in a row and the pass would stop.
    const answers: Array<string | Error> = [rateLimit(), 'not json', 'not json', EMPTY, EMPTY, EMPTY, EMPTY];
    let at = 0;
    const call: MiningDeps['call'] = async () => {
      const a = answers[at++];
      if (a instanceof Error) throw a;
      return { text: a, costUsd: 0.001 };
    };
    const r = await mineDecisions(deps(store, call));
    expect(at).toBeGreaterThanOrEqual(4);
    expect(r.stopped).toBe(false);
    expect(r.malformed).toBe(2);
    expect(store.decisions.minedEpisodes().size).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ['rate limit', rateLimit],
    ['overload', overloaded],
  ])(
    'goes through a burst of %s errors without counting them as failures, and reads every piece once calls succeed again',
    async (_name, fail) => {
      const store = fresh();
      commits(
        store,
        [1, 2, 3, 4].map((n) => ({ n })),
      );
      const clock = instantClock();
      let calls = 0;
      const call: MiningDeps['call'] = async () => {
        calls += 1;
        if (calls <= 12) throw fail(); // far more than three in a row, over every concurrent call
        return { text: EMPTY, costUsd: 0.001 };
      };
      const r = await mineDecisions(deps(store, call, { clock, concurrency: 4 }));
      expect(r.stopped).toBe(false);
      expect(r.gaveUp).toBeUndefined();
      expect(r.episodes).toBe(4);
      expect(r.malformed).toBe(0);
      expect(store.decisions.minedEpisodes().size).toBe(4);
      expect(store.decisions.failedEpisodes().size).toBe(0);
      expect(clock.slept.length).toBeGreaterThan(0);
    },
  );

  it('waits the retry-after, then doubles the wait up to a minute, and halves the calls once per burst', async () => {
    const store = fresh();
    commits(store, [{ n: 1 }]);
    const clock = instantClock();
    let calls = 0;
    const call: MiningDeps['call'] = async () => {
      calls += 1;
      if (calls === 1)
        throw Object.assign(new Error('x'), { statusCode: 429, responseHeaders: { 'retry-after': '12' } });
      if (calls <= 8) throw overloaded();
      return { text: EMPTY, costUsd: 0.001 };
    };
    await mineDecisions(deps(store, call, { clock }));
    // jitter is 1 in this clock, so each wait is the whole step: the provider's 12 s, then 5 s doubling to the cap of 60 s.
    expect(clock.slept).toEqual([12_000, 5000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000]);
  });

  it('gives up with the temporary reason after a long silence, leaving pieces unmined and no failed try', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3, 4].map((n) => ({ n })),
    );
    const clock = instantClock();
    const start = clock.t;
    const call: MiningDeps['call'] = async () => {
      throw overloaded();
    };
    const r = await mineDecisions(deps(store, call, { clock, concurrency: 2 }));
    expect(r.stopped).toBe(true);
    expect(r.gaveUp).toBe('overloaded');
    expect(clock.t - start).toBeGreaterThanOrEqual(TEMPORARY_GIVE_UP_MS);
    expect(clock.t - start).toBeLessThan(TEMPORARY_GIVE_UP_MS + 120_000);
    expect(store.decisions.failedEpisodes().size).toBe(0);
    expect(r.remaining).toBe(4);
  });

  it('checks for a stop at least every minute while it waits, even when the provider asks for five', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3].map((n) => ({ n })),
    );
    const clock = instantClock();
    const call: MiningDeps['call'] = async () => {
      throw Object.assign(new Error('x'), { statusCode: 429, responseHeaders: { 'retry-after': '300' } });
    };
    // History consent is withdrawn during the first pause.
    const r = await mineDecisions(deps(store, call, { clock, shouldStop: () => clock.slept.length >= 1 }));
    expect(r.stopped).toBe(true);
    expect(clock.slept).toEqual([60_000]);
  });

  it('starts the ten minutes again after every call that is answered', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3].map((n) => ({ n })),
    );
    const clock = instantClock();
    // Each piece meets trouble for nine minutes of waiting, then is answered: more than ten minutes in all, but never ten without an answer.
    let trouble = 0;
    const call: MiningDeps['call'] = async () => {
      if (trouble < 11) {
        trouble += 1;
        throw rateLimit();
      }
      trouble = 0;
      return { text: EMPTY, costUsd: 0.001 };
    };
    const r = await mineDecisions(deps(store, call, { clock }));
    expect(r.gaveUp).toBeUndefined();
    expect(r.episodes).toBe(3);
    expect(clock.t - 1_000_000).toBeGreaterThan(TEMPORARY_GIVE_UP_MS);
  });

  it('ends the wait at once when the pass is stopped during it', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3].map((n) => ({ n })),
    );
    const ctl = new AbortController();
    let sleeping = false;
    // A sleep that ends only on the stop, on a clock that tells the test when the pass is waiting.
    const clock: Clock = {
      now: () => Date.now(),
      random: () => 1,
      sleep: (_ms, signal) => {
        sleeping = true;
        // The wait ends only when the pass is stopped: if the stop did not end it, the test would hang instead of passing.
        return new Promise<void>((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener('abort', () => resolve(), { once: true });
        });
      },
    };
    const call: MiningDeps['call'] = async () => {
      throw overloaded();
    };
    const pass = mineDecisions(deps(store, call, { clock, signal: ctl.signal, shouldStop: () => ctl.signal.aborted }));
    while (!sleeping) await new Promise((r) => setImmediate(r));
    ctl.abort();
    const r = await pass;
    expect(r.stopped).toBe(true);
    expect(r.gaveUp).toBeUndefined();
    expect(store.decisions.failedEpisodes().size).toBe(0);
  });
});

describe('pieces of history that keep failing', () => {
  /** What the model is asked, in order, and a script that answers `bad` for the labels in `fails` and a good empty list otherwise. */
  function script(fails: Set<number>) {
    const order: number[] = [];
    const call: MiningDeps['call'] = async (_i, message) => {
      const n = asked(message);
      order.push(n);
      return { text: fails.has(n) ? 'this is not json' : EMPTY, costUsd: 0.001 };
    };
    return { order, call };
  }

  it('reads a piece that failed in an earlier pass after every untried piece, and leaves it out after two failed tries', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3, 4, 5, 6, 7].map((n) => ({ n })),
    );
    // Pass 1: three failures in a row, so it gives up before any second try.
    const p1 = script(new Set([5, 4, 3]));
    const r1 = await mineDecisions(deps(store, p1.call));
    expect(p1.order).toEqual([7, 6, 5, 4, 3]);
    expect(r1.malformed).toBe(3);
    expect([...store.decisions.failedEpisodes().keys()].sort()).toEqual(
      [3, 4, 5].map((n) => `commit:${sha(n)}`).sort(),
    );
    expect(store.decisions.minedEpisodes().size).toBe(2); // a failed piece is not marked as read

    // Between the passes: piece 3's text changes, and a new, older piece 0 appears.
    commits(
      store,
      [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ({ n, label: n === 3 ? 'revised' : undefined })),
    );
    const p2 = script(new Set([5, 4]));
    const r2 = await mineDecisions(deps(store, p2.call));
    // Untried first (3 changed, then 2, 1 and 0, newest first), then the pieces that failed once.
    expect(p2.order).toEqual([3, 2, 1, 0, 5, 4]);
    expect(r2.leftOut).toBe(2); // 5 and 4 have now failed twice
    expect(r2.remaining).toBe(0);

    const p3 = script(new Set());
    const r3 = await mineDecisions(deps(store, p3.call));
    expect(p3.order).toEqual([]); // the two are left out; every other piece is read
    expect(r3).toMatchObject({ episodes: 0, leftOut: 2, remaining: 0 });
  });

  it('makes a piece untried again when its text or the rules version changes', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2].map((n) => ({ n })),
    );
    const failing = script(new Set([1, 2]));
    await mineDecisions(deps(store, failing.call));
    await mineDecisions(deps(store, failing.call));
    expect(episodePlan(store)).toMatchObject({ leftOut: 2 });
    commits(store, [{ n: 1, label: 'edited' }, { n: 2 }]);
    expect(episodePlan(store).leftOut).toBe(1);
    expect(episodePlan(store).episodes.map((e) => asked(e.text))).toEqual([1]);
    // A failure recorded under another rules version is not held against the piece.
    const [id] = [...store.decisions.failedEpisodes().keys()];
    const hash = store.decisions.failedEpisodes().get(id)!.hash;
    store.decisions.recordEpisodeFailure(id, hash, DECISION_RULES_VERSION - 1);
    store.decisions.recordEpisodeFailure(id, hash, DECISION_RULES_VERSION - 1);
    expect(episodePlan(store).episodes.map((e) => e.id)).toContain(id);
  });

  it('does not let three failing pieces at the head of the order end every pass after three calls', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3, 4, 5, 6].map((n) => ({ n })),
    );
    const p1 = script(new Set([6, 5, 4]));
    await mineDecisions(deps(store, p1.call));
    expect(p1.order).toEqual([6, 5, 4]); // three in a row: the pass gives up
    const p2 = script(new Set([6, 5, 4]));
    await mineDecisions(deps(store, p2.call));
    expect(p2.order.slice(0, 3)).toEqual([3, 2, 1]); // the untried ones come first
    expect(store.decisions.minedEpisodes().size).toBe(3);
  });

  it('keeps a call that was cut short out of the failed tries', async () => {
    const store = fresh();
    commits(store, [{ n: 1 }]);
    const call: MiningDeps['call'] = async () => {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    };
    await mineDecisions(deps(store, call));
    expect(store.decisions.failedEpisodes().size).toBe(0);
  });

  it('does not count a reply cut short by an abort as malformed, as a failure in a row or as a failed try', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3, 4].map((n) => ({ n })),
    );
    const ctl = new AbortController();
    const call: MiningDeps['call'] = async () => {
      ctl.abort();
      return { text: '{"decisions": [{"title": "cut off', costUsd: 0.001 };
    };
    const r = await mineDecisions(deps(store, call, { signal: ctl.signal, shouldStop: () => ctl.signal.aborted }));
    expect(r.malformed).toBe(0);
    expect(store.decisions.failedEpisodes().size).toBe(0);
    expect(r.stopped).toBe(true);
    expect(r.leftOut).toBe(0);
  });

  it('records a failed try only for a malformed reply or provider error, not for key or connection failures', async () => {
    const providerError = (): Error => new Error('upstream exploded');
    const cases: Array<[string, () => Error | null, boolean]> = [
      ['provider error', providerError, true],
      ['malformed reply', () => null, true],
      ['auth', () => Object.assign(new Error('bad key'), { status: 401 }), false],
      ['network', () => Object.assign(new Error('down'), { code: 'ECONNRESET' }), false],
      ['timeout', () => Object.assign(new Error('slow'), { status: 408 }), false],
      ['rate limit', rateLimit, false],
      ['aborted', () => Object.assign(new Error('aborted'), { name: 'AbortError' }), false],
      ['no-tools', () => new Error('this model does not support tools'), false],
    ];
    for (const [category, fail, recorded] of cases) {
      const store = fresh();
      commits(store, [{ n: 1 }]);
      const call: MiningDeps['call'] = async () => {
        const err = fail();
        if (err) throw err;
        return { text: 'this is not json', costUsd: 0.001 };
      };
      await mineDecisions(deps(store, call));
      expect(store.decisions.failedEpisodes().size, category).toBe(recorded ? 1 : 0);
    }
  });

  it.each<[string, Record<string, unknown>]>([
    ['auth', { status: 401 }],
    ['no credit', { status: 402 }],
    ['spend limit', { status: 429, code: 'project_spend_limit_exceeded' }],
    ['model', { status: 404 }],
  ])('ends at once, with that reason, when no later piece can fare better: %s', async (category, fields) => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3].map((n) => ({ n })),
    );
    let calls = 0;
    const r = await mineDecisions(
      deps(store, async () => {
        calls++;
        throw Object.assign(new Error('x'), fields);
      }),
    );
    expect(r.refused).toBe(category);
    expect(calls).toBe(1);
    expect(store.decisions.failedEpisodes().size).toBe(0);
    expect(r.remaining).toBe(3);
  });

  it.each<[string, Record<string, unknown>]>([
    ['declined', { status: 400, code: 'content_policy_violation' }],
    ['too large', { status: 413 }],
    ['request refused', { status: 400 }],
  ])('counts a failed try of the piece alone, and reads on: %s', async (_category, fields) => {
    const store = fresh();
    commits(
      store,
      [1, 2].map((n) => ({ n })),
    );
    const r = await mineDecisions(
      deps(store, async (_i, message) => {
        if (asked(message) === 2) throw Object.assign(new Error('x'), fields);
        return { text: EMPTY, costUsd: 0.001 };
      }),
    );
    expect(r.refused).toBeUndefined();
    expect(r.episodes).toBe(2);
    expect(store.decisions.failedEpisodes().size).toBe(1);
  });

  it('leaves no piece out after repeated failures about the key or the connection, over several builds', async () => {
    const store = fresh();
    commits(
      store,
      [1, 2, 3].map((n) => ({ n })),
    );
    const call: MiningDeps['call'] = async () => {
      throw Object.assign(new Error('bad key'), { status: 401 });
    };
    for (let i = 0; i < 3; i++) await mineDecisions(deps(store, call));
    expect(store.decisions.failedEpisodes().size).toBe(0);
    expect(episodePlan(store)).toMatchObject({ leftOut: 0 });
    expect(episodePlan(store).episodes).toHaveLength(3);
  });

  it('clears the failed tries of a piece once it is read', async () => {
    const store = fresh();
    commits(store, [{ n: 1 }]);
    // The second try of the pass is the one that reads it.
    let tries = 0;
    await mineDecisions(deps(store, async () => ({ text: tries++ === 0 ? 'not json' : EMPTY, costUsd: 0 })));
    expect(tries).toBe(2);
    expect(store.decisions.failedEpisodes().size).toBe(0);
    expect(store.decisions.minedEpisodes().size).toBe(1);
  });
});

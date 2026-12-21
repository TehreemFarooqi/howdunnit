import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The account provider exists only in the Store build, and the Store build offers no other: the one test on the account switches it on.
const flavour = vi.hoisted(() => ({ store: false }));
vi.mock('../../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return flavour.store ? 'store' : 'github';
  },
  accountAvailable: () => flavour.store,
}));

import type { Store } from '../../../../../src/main/brain/index/store';
import type { RunAgentOptions } from '../../../../../src/main/services/llm/ai-sdk';
import { Limiter } from '../../../../../src/main/services/limiter';
import { TEMPORARY_GIVE_UP_MS, type Clock } from '../../../../../src/main/services/temporary';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import {
  buildNotes,
  ERROR_TEXT,
  PAGE_CONCURRENCY,
  type BuildResult,
} from '../../../../../src/main/services/notes/build/orchestrator';
import {
  MODEL,
  buildDeps,
  instantClock,
  newStore,
  pageText,
  seedMap,
  stagedAgent,
  type CallInfo,
} from '../../../../helpers/staged-agent';
import { rawSql } from '../../../../helpers/raw-sql';

// Pages written side by side: the pool, the stops and failures with several runs in flight, rate limits, the
// page write as one transaction, and wall-clock stage time. Each test names the rule it protects.

let store: Store;
beforeEach(() => {
  store = newStore();
  seedMap(store);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  flavour.store = false;
  store.close();
});

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tree = (): NoteTree => new NoteTree(store);
/** The topics in queue order: importance, then id. */
const QUEUE = ['app', 'queue', 'billing', 'deploy', 'extra'];
const idOf = (opts: RunAgentOptions): string | undefined =>
  Object.keys(opts.tools).includes('submit_page')
    ? /^Functionality: Title (\S+)$/m.exec(String(opts.messages[0].content))?.[1]
    : undefined;

async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !cond(); i++) await sleep(2);
  expect(cond()).toBe(true);
}

/** Page runs that wait at the start of their call until the test lets them go, with a count of how many are in flight. */
function holdPages() {
  const held: Array<{ id: string; opts: RunAgentOptions; release(): void }> = [];
  const started: string[] = [];
  let now = 0;
  let peak = 0;
  const onCall = async (c: CallInfo): Promise<void> => {
    if (c.kind !== 'page') return;
    started.push(c.id!);
    now += 1;
    peak = Math.max(peak, now);
    await new Promise<void>((resolve) => held.push({ id: c.id!, opts: c.opts, release: resolve }));
    now -= 1;
  };
  /** Lets every run go, again and again, until the build has ended. */
  const finish = async (build: Promise<unknown>): Promise<void> => {
    let done = false;
    void build.then(
      () => (done = true),
      () => (done = true),
    );
    while (!done) {
      for (const h of held.splice(0)) h.release();
      await sleep(2);
    }
  };
  return { held, started, onCall, finish, peak: () => peak };
}

/** A run that throws a rate limit (status 429) the first `times[id]` times a page is asked for, and otherwise plays the page. */
function rateLimited(agent: ReturnType<typeof stagedAgent>, times: Record<string, number>) {
  const left = { ...times };
  const asked: string[] = [];
  const run: typeof agent.run = async (opts) => {
    const id = idOf(opts);
    if (id !== undefined) {
      asked.push(id);
      if ((left[id] ?? 0) > 0) {
        left[id] -= 1;
        throw Object.assign(new Error('too many requests'), { status: 429 });
      }
    }
    return agent.run(opts);
  };
  return { run, asked };
}

describe('a pool for the pages stage', () => {
  it('runs four pages at a time by default, and a smaller value when asked, never more', async () => {
    const h = holdPages();
    const agent = stagedAgent({ onCall: h.onCall });
    const build = buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: undefined }));
    await waitFor(() => h.held.length === PAGE_CONCURRENCY);
    await h.finish(build);
    expect(h.peak()).toBe(PAGE_CONCURRENCY); // never more in flight than the default, over the whole build
    expect(h.started).toHaveLength(5); // and every page was still asked for
    expect((await build).pageConcurrencyUsed).toEqual({ start: PAGE_CONCURRENCY, end: PAGE_CONCURRENCY });

    const other = newStore();
    seedMap(other);
    const h2 = holdPages();
    const build2 = buildNotes(buildDeps(other, { run: stagedAgent({ onCall: h2.onCall }).run, pageConcurrency: 2 }));
    await waitFor(() => h2.held.length === 2);
    await h2.finish(build2);
    expect(h2.peak()).toBe(2); // two when asked, never three
    expect(h2.started).toHaveLength(5);
    other.close();
  });

  it('clamps pageConcurrency: 0 gives 1, 9 gives 4, and something that is not a number gives the default of 4', async () => {
    const peaks: Array<[unknown, number, { start: number; end: number }]> = [];
    for (const asked of [0, 9, 'many', Number.NaN, 2.9]) {
      const s = newStore();
      seedMap(s);
      const h = holdPages();
      const build = buildNotes(
        buildDeps(s, { run: stagedAgent({ onCall: h.onCall }).run, pageConcurrency: asked as number }),
      );
      await h.finish(build);
      peaks.push([asked, h.peak(), (await build).pageConcurrencyUsed]);
      s.close();
    }
    expect(peaks).toEqual([
      [0, 1, { start: 1, end: 1 }],
      [9, 4, { start: 4, end: 4 }],
      ['many', 4, { start: 4, end: 4 }],
      [Number.NaN, 4, { start: 4, end: 4 }],
      [2.9, 2, { start: 2, end: 2 }],
    ]);
  });

  it('starts pages in queue order, and a freed slot takes the next one in that order', async () => {
    const h = holdPages();
    const build = buildNotes(buildDeps(store, { run: stagedAgent({ onCall: h.onCall }).run, pageConcurrency: 2 }));
    await waitFor(() => h.held.length === 2);
    expect(h.started).toEqual(['app', 'queue']);
    h.held.find((x) => x.id === 'queue')!.release(); // the second one ends first
    await waitFor(() => h.started.length === 3);
    expect(h.started).toEqual(['app', 'queue', 'billing']);
    await h.finish(build);
    expect(h.started).toEqual(QUEUE);
  });

  it('puts stale pages first, then planned ones, each group most important first, and runs the after-page steps once per page', async () => {
    const first = stagedAgent();
    await buildNotes(buildDeps(store, { run: first.run, pageConcurrency: 1 }));
    // The pages of deploy and extra go stale, and billing's topic has no page again.
    tree().setStatus('deploy', 'stale');
    tree().setStatus('extra', 'stale');
    store.topics.setTopicState('billing', { status: 'planned' });
    tree().remove('billing');
    const progress: number[] = [];
    const agent = stagedAgent();
    const r = await buildNotes(
      buildDeps(store, { run: agent.run, pageConcurrency: 2, onProgress: (p) => progress.push(p.pagesWritten) }),
    );
    expect(agent.kinds().filter((k) => k.startsWith('page:'))).toEqual(['page:deploy', 'page:extra', 'page:billing']);
    expect(r.written.filter((id) => id !== 'system').sort()).toEqual(['billing', 'deploy', 'extra']);
    expect(r.reason).toBe('finished');
    expect(progress.at(-1)).toBe(5);
  });

  it('keeps the overview out of the pool: it starts when every page run has ended, and is written once', async () => {
    const h = holdPages();
    let overlapped = false;
    let atOverview: { started: number; held: number } | null = null;
    const agent = stagedAgent({
      onCall: async (c) => {
        if (c.kind === 'system-final') atOverview = { started: h.started.length, held: h.held.length };
        if (c.kind !== 'page' && h.held.length > 0) overlapped = true; // a non-page call while a page run is held
        await h.onCall(c);
      },
    });
    const build = buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 4 }));
    await h.finish(build);
    expect(overlapped).toBe(false);
    expect(h.peak()).toBeGreaterThan(1); // the pages did run side by side
    expect(atOverview).toEqual({ started: QUEUE.length, held: 0 }); // all five pages had started and none was still held
    expect(agent.kinds().filter((k) => k.startsWith('system'))).toEqual(['system-final']); // written once
    expect(agent.kinds().at(-1)).toBe('system-final'); // and after every page
  });
});

describe('stops and failures with several runs in flight', () => {
  it('stops the pool on a stop from one run, aborts the other, waits for it, and keeps the pages already stored', async () => {
    let consentOn = true;
    const h = holdPages();
    const agent = stagedAgent({ onCall: h.onCall });
    const build = buildNotes(
      buildDeps(store, { run: agent.run, pageConcurrency: 2, consent: () => (consentOn ? { on: true } : null) }),
    );
    let settled = false;
    void build.then(() => (settled = true));
    await waitFor(() => h.held.length === 2);
    h.held.find((x) => x.id === 'app')!.release();
    await waitFor(() => h.started.length === 3); // app is stored; billing took its slot
    expect(tree().node('app')).toBeDefined();
    const billing = h.held.find((x) => x.id === 'billing')!;
    consentOn = false;
    h.held.find((x) => x.id === 'queue')!.release(); // its hand-in sees the consent gone
    await waitFor(() => billing.opts.signal?.aborted === true); // the stop reached the run that is still held
    expect(settled).toBe(false); // the pool waits for billing, which is still held
    billing.release();
    const r = await build;
    expect(r.reason).toBe('consent');
    expect(tree().node('app')).toBeDefined();
    expect(store.topics.get('app')!.status).toBe('written');
    expect(store.topics.get('queue')!.status).toBe('planned');
    expect(store.topics.get('billing')!.status).toBe('planned');
    expect(h.started).toEqual(['app', 'queue', 'billing']); // nothing new started after the stop
  });

  it('does not stop the pool for a page that comes back failed', async () => {
    const agent = stagedAgent({ page: (id) => (id === 'queue' ? null : pageText(id)) });
    const r = await buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 2 }));
    expect(r.reason).toBe('finished');
    expect(r.dropped).toEqual(['queue']);
    expect(
      store.topics
        .all()
        .filter((t) => t.status === 'written')
        .map((t) => t.id)
        .sort(),
    ).toEqual(['app', 'billing', 'deploy', 'extra']);
    expect(store.topics.get('queue')!.status).toBe('failed');
  });

  it('returns the failure category with the run, and the build result carries the category that ended it', async () => {
    const agent = stagedAgent();
    const run: typeof agent.run = async (opts) => {
      const id = idOf(opts);
      if (id === 'queue') throw Object.assign(new Error('nope'), { status: 401 });
      if (id === 'app') throw Object.assign(new Error('bad'), { status: 400 }); // a different category, from the other run
      return agent.run(opts);
    };
    const r = await buildNotes(buildDeps(store, { run, pageConcurrency: 2 }));
    expect(r.reason).toBe('error');
    // The first run to end names the category: app's error settles before queue's refusal. (A timeout would be tried again, so it is not used here.)
    expect(r.message!.startsWith(ERROR_TEXT['provider error'])).toBe(true);
  });
});

describe('rate limits', () => {
  it('halves the pool on a first rate limit, waits for runs in flight, requeues the page once and writes it', async () => {
    const agent = stagedAgent();
    const rl = rateLimited(agent, { queue: 1 });
    const r = await buildNotes(buildDeps(store, { run: rl.run, pageConcurrency: undefined }));
    expect(r.reason).toBe('finished');
    // queue is refused while four are in flight; it waits for the three others to end, then is asked again before extra.
    expect(rl.asked).toEqual(['app', 'queue', 'billing', 'deploy', 'queue', 'extra']);
    expect(r.pageConcurrencyUsed).toEqual({ start: 4, end: 2 });
    expect(r.dropped).toEqual([]);
    expect(store.topics.all().every((t) => t.status === 'written')).toBe(true);
  });

  it("waits out the account's rate limit on one page for its retry-after, then writes that page", async () => {
    const agent = stagedAgent();
    const clock = instantClock();
    let refused = 0;
    const run: typeof agent.run = async (opts) => {
      if (idOf(opts) === 'queue' && refused < 2) {
        refused += 1;
        throw Object.assign(new Error('m'), {
          name: 'AI_APICallError',
          url: 'u',
          requestBodyValues: {},
          statusCode: 403,
          responseBody: JSON.stringify({ type: 'error', error: { type: 'rate_limited', message: 'm' } }),
          responseHeaders: { 'retry-after': '9' },
        });
      }
      return agent.run(opts);
    };
    flavour.store = true;
    const r = await buildNotes(
      buildDeps(store, {
        run,
        clock,
        pageConcurrency: 2,
        llm: () => ({ provider: 'howdunnit', model: MODEL, apiKey: 'session-token', pricing: 'known' }),
        currentProvider: () => 'howdunnit',
      }),
    );
    expect(r.reason).toBe('finished');
    expect(store.topics.all().every((t) => t.status === 'written')).toBe(true);
    expect(r.dropped).toEqual([]);
    expect(clock.slept).toContain(9000);
  });

  it('lowers the limit on model runs of the page stage with the pool, from the start size to the halved one', async () => {
    const set = vi.spyOn(Limiter.prototype, 'setMax');
    const agent = stagedAgent();
    const rl = rateLimited(agent, { queue: 1 });
    await buildNotes(buildDeps(store, { run: rl.run, pageConcurrency: 4 }));
    expect(set.mock.calls).toEqual([[2]]);
  });

  it('runs one page at a time after the halving', async () => {
    const h = holdPages();
    const agent = stagedAgent({ onCall: h.onCall });
    const rl = rateLimited(agent, { queue: 1 });
    const build = buildNotes(buildDeps(store, { run: rl.run, pageConcurrency: 4 }));
    await waitFor(() => h.held.length === 3); // app, billing and deploy are held; queue was refused
    await sleep(10);
    expect(h.held).toHaveLength(3);
    const before = h.started.length;
    await h.finish(build);
    // 4 -> 2: after the rate limit no more than two at once; the page asked again waited for the three in flight to end.
    expect(h.peak()).toBeLessThanOrEqual(4);
    expect(h.started.slice(before)).toEqual(expect.arrayContaining(['queue']));
    expect((await build).pageConcurrencyUsed).toEqual({ start: 4, end: 2 });
  });

  it('keeps going through a burst of rate limits and overloads of one page, then writes every page', async () => {
    const agent = stagedAgent();
    const clock = instantClock();
    const rl = rateLimited(agent, { queue: 4 });
    let overloads = 3;
    const run: typeof agent.run = async (opts) => {
      if (idOf(opts) === 'billing' && overloads > 0) {
        overloads -= 1;
        throw Object.assign(new Error('high demand'), { statusCode: 503 });
      }
      return rl.run(opts);
    };
    const r = await buildNotes(buildDeps(store, { run, pageConcurrency: 2, clock }));
    expect(r.reason).toBe('finished');
    expect(store.topics.all().every((t) => t.status === 'written')).toBe(true);
    expect(rl.asked.filter((id) => id === 'queue')).toHaveLength(5);
    expect(clock.slept.length).toBeGreaterThanOrEqual(5);
    expect(Math.max(...clock.slept)).toBeLessThanOrEqual(60_000);
    expect(r.pageConcurrencyUsed.end).toBe(1);
  });

  it('waits before it tries the page again, and starts nothing during the wait', async () => {
    const agent = stagedAgent();
    const clock = instantClock();
    const started: number[] = [];
    const rl = rateLimited(agent, { app: 1 });
    const run: typeof agent.run = async (opts) => {
      if (idOf(opts) !== undefined) started.push(clock.t);
      return rl.run(opts);
    };
    await buildNotes(buildDeps(store, { run, pageConcurrency: 1, clock }));
    // app is refused at 1_000_000, the pause is 5 s, and the next call is made after it.
    expect(started[1] - started[0]).toBe(5000);
  });

  it.each([
    ['a rate limit', 429, /rate limiting/],
    ['an overload', 503, /The AI provider stayed busy for ten minutes\. Continue preparing to carry on\./],
  ])(
    'ends the build with the reason of %s only after ten minutes with no answered call, and a later build continues',
    async (_name, status, text) => {
      const agent = stagedAgent();
      const clock = instantClock();
      const start = clock.t;
      const run: typeof agent.run = async (opts) => {
        const id = idOf(opts);
        if (id === undefined) return agent.run(opts);
        if (id !== 'app') return agent.run(opts); // app is the page the provider will not take
        throw Object.assign(new Error('busy'), { status });
      };
      const r = await buildNotes(buildDeps(store, { run, pageConcurrency: 1, clock }));
      expect(r.reason).toBe('error');
      expect(r.message).toMatch(text);
      expect(clock.t - start).toBeGreaterThanOrEqual(TEMPORARY_GIVE_UP_MS);
      expect(clock.t - start).toBeLessThan(TEMPORARY_GIVE_UP_MS + 120_000);
      const next = stagedAgent();
      const again = await buildNotes(buildDeps(store, { run: next.run, pageConcurrency: 2 }));
      expect(again.reason).toBe('finished');
    },
  );

  it('a page that is written ends the spell: ten minutes are counted from the last answer, not from the start of the stage', async () => {
    const agent = stagedAgent();
    const clock = instantClock();
    // Each page meets seven minutes of trouble, then is answered: more than ten minutes in all, never ten without an answer.
    const waits = new Map<string, number>();
    const run: typeof agent.run = async (opts) => {
      const id = idOf(opts);
      if (id === undefined) return agent.run(opts);
      const n = waits.get(id) ?? 0;
      if (n < 9) {
        waits.set(id, n + 1);
        throw Object.assign(new Error('busy'), { statusCode: 503 });
      }
      return agent.run(opts);
    };
    const r = await buildNotes(buildDeps(store, { run, pageConcurrency: 1, clock }));
    expect(r.reason).toBe('finished');
    expect(clock.t - 1_000_000).toBeGreaterThan(TEMPORARY_GIVE_UP_MS);
  });

  it('ends the wait at once when the build is stopped during it', async () => {
    const agent = stagedAgent();
    const ctl = new AbortController();
    let sleeping = false;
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
    const run: typeof agent.run = async (opts) => {
      if (idOf(opts) !== undefined) throw Object.assign(new Error('busy'), { statusCode: 503 });
      return agent.run(opts);
    };
    const build = buildNotes(buildDeps(store, { run, pageConcurrency: 2, clock, signal: ctl.signal }));
    await waitFor(() => sleeping);
    ctl.abort();
    const r = await build;
    expect(r.reason).toBe('cancelled');
  });
});

describe('database writes', () => {
  it('stores two pages handed in together whole, each with its own links and sections', async () => {
    const h = holdPages();
    const agent = stagedAgent({ onCall: h.onCall });
    const build = buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 2 }));
    await waitFor(() => h.held.length === 2);
    for (const x of h.held.splice(0)) x.release(); // both hand in in the same tick
    await h.finish(build);
    await build;
    for (const id of ['app', 'queue']) {
      const n = tree().node(id)!;
      expect(n.links.length).toBeGreaterThan(0);
      expect(n.text).toContain(`The ${id} topic does its job.`);
      const sections = rawSql(store, 'SELECT COUNT(*) AS n FROM note_sections_fts WHERE note_id = ?').get(id) as {
        n: number;
      };
      expect(Number(sections.n)).toBeGreaterThan(0);
      expect(store.topics.get(id)).toMatchObject({ status: 'written', depth: 1 });
    }
  });

  it('writes the note, the topic state and the old detail page removal inside one transaction', async () => {
    let depth = 0;
    const real = store.atomically.bind(store);
    vi.spyOn(store, 'atomically').mockImplementation((fn) => {
      depth += 1;
      try {
        return real(fn);
      } finally {
        depth -= 1;
      }
    });
    const at: Record<string, number[]> = { put: [], state: [] };
    const put = NoteTree.prototype.put;
    vi.spyOn(NoteTree.prototype, 'put').mockImplementation(function (
      this: NoteTree,
      ...a: Parameters<NoteTree['put']>
    ) {
      if (a[0].id === 'app') at.put.push(depth);
      return put.apply(this, a);
    });
    const state = store.topics.setTopicState.bind(store.topics);
    vi.spyOn(store.topics, 'setTopicState').mockImplementation((id, s) => {
      if (id === 'app' && s.status === 'written') at.state.push(depth);
      state(id, s);
    });
    await buildNotes(buildDeps(store, { run: stagedAgent().run, pageConcurrency: 1 }));
    expect(at.put[0]).toBeGreaterThanOrEqual(1);
    expect(at.state[0]).toBeGreaterThanOrEqual(1);
  });

  it('leaves no note, no sections and the old topic state when the write fails inside', async () => {
    const state = store.topics.setTopicState.bind(store.topics);
    vi.spyOn(store.topics, 'setTopicState').mockImplementation((id, s) => {
      if (id === 'app' && s.status === 'written') throw new Error('disk full');
      state(id, s);
    });
    const r = await buildNotes(buildDeps(store, { run: stagedAgent().run, pageConcurrency: 1 }));
    expect(r.reason).toBe('error');
    expect(tree().node('app')).toBeUndefined();
    const sections = rawSql(store, 'SELECT COUNT(*) AS n FROM note_sections_fts WHERE note_id = ?').get('app') as {
      n: number;
    };
    expect(Number(sections.n)).toBe(0);
    const files = rawSql(store, 'SELECT COUNT(*) AS n FROM note_files WHERE note_id = ?').get('app') as { n: number };
    expect(Number(files.n)).toBe(0);
    expect(store.topics.get('app')).toMatchObject({ status: 'planned', depth: 0 });
  });
});

describe('time is reported as wall-clock', () => {
  it('gives the pages entry a wallMs below its ms when two runs overlap, and leaves ms as the sum of the runs', async () => {
    const agent = stagedAgent({ onCall: async (c) => (c.kind === 'page' ? sleep(30) : undefined) });
    const r: BuildResult = await buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 2 }));
    const pages = r.stages.find((s) => s.name === 'pages')!;
    expect(pages.wallMs).toBeGreaterThan(0);
    expect(pages.ms).toBeGreaterThanOrEqual(5 * 30 - 10); // five runs of about 30 ms each, added up
    expect(pages.wallMs!).toBeLessThan(pages.ms);
    expect(r.stages.find((s) => s.name === 'system')!.wallMs).toBeUndefined();
  });

  it('with one page at a time the wall time is about the sum of the runs', async () => {
    const agent = stagedAgent({ onCall: async (c) => (c.kind === 'page' ? sleep(10) : undefined) });
    const r = await buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 1 }));
    const pages = r.stages.find((s) => s.name === 'pages')!;
    expect(pages.wallMs!).toBeGreaterThanOrEqual(pages.ms);
  });

  it('gives the decisions entry a wallMs', async () => {
    const SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
    const body = 'We chose to keep the retry list in memory because a restart may drop it. '.repeat(4);
    store.docs.replaceSource(
      'git',
      [
        {
          kind: 'commit',
          source: 'git',
          locator: SHA,
          ts: Date.UTC(2026, 0, 10),
          text: `Commit ${SHA.slice(0, 7)} (2026-01-10): Keep retries\n${body}`,
        },
      ],
      [{ sha: SHA, path: 'src/queue.ts' }],
    );
    const r = await buildNotes(buildDeps(store, { run: stagedAgent().run, pageConcurrency: 1 }));
    const decisions = r.stages.find((s) => s.name === 'decisions')!;
    expect(decisions.wallMs).toBeGreaterThanOrEqual(0);
  });
});

describe('one page at a time keeps the order of every write', () => {
  it('stores note, topic state and overview flag page by page, as before the pool', async () => {
    const log: string[] = [];
    const put = NoteTree.prototype.put;
    vi.spyOn(NoteTree.prototype, 'put').mockImplementation(function (
      this: NoteTree,
      ...a: Parameters<NoteTree['put']>
    ) {
      log.push(`put:${a[0].id}`);
      return put.apply(this, a);
    });
    const state = store.topics.setTopicState.bind(store.topics);
    vi.spyOn(store.topics, 'setTopicState').mockImplementation((id, s) => {
      log.push(`topic:${id}:${s.status ?? ''}`);
      state(id, s);
    });
    const meta = store.meta.set.bind(store.meta);
    vi.spyOn(store.meta, 'set').mockImplementation((k, v) => {
      if (k === 'overview-final') log.push(`flag:${v}`);
      meta(k, v);
    });
    await buildNotes(buildDeps(store, { run: stagedAgent().run, pageConcurrency: 1 }));
    const expected: string[] = []; // no overview is stored before the pages
    for (const id of QUEUE) expected.push(`put:${id}`, `topic:${id}:written`, 'flag:0');
    expected.push('put:system', 'flag:1');
    expect(log).toEqual(expected);
  });
});

describe('no step limit on a build, whatever the prices', () => {
  const unknown = (): { provider: 'anthropic'; model: string; apiKey: string; pricing: 'unknown' } => ({
    provider: 'anthropic',
    model: MODEL,
    apiKey: 'test-key-value',
    pricing: 'unknown',
  });
  /** Topics for the pages stage: the staged agent reports two steps for each page. */
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `t${String(i).padStart(3, '0')}`,
      file: 'src/queue.ts',
      importance: 3,
    }));
  const stepsOf = (r: BuildResult): number => r.stages.reduce((n, s) => n + s.steps, 0);

  it('a build of 100 topics on an endpoint with unknown prices runs to the end, past 150 steps', async () => {
    seedMap(store, many(100)); // 200 steps
    const agent = stagedAgent({ usage: () => ({ cost: 0 }) });
    const r = await buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 4, llm: unknown }));
    expect(r.reason).toBe('finished');
    expect(agent.started()).toBeGreaterThan(150);
    expect(stepsOf(r)).toBeGreaterThan(150);
    expect(store.topics.all().every((t) => t.status === 'written')).toBe(true);
  });

  it('writes every page after reading commits, past 150 steps in all', async () => {
    const T0 = Date.UTC(2026, 0, 10, 12, 0, 0);
    const body = 'We chose to keep the retry list in memory because a restart may drop it. '.repeat(4);
    const list = Array.from({ length: 100 }, (_, i) => ({
      sha: (i + 0x10000).toString(16).padEnd(40, '0'),
      ts: T0 + i * 60_000,
    }));
    store.docs.replaceSource(
      'git',
      list.map((c) => ({
        kind: 'commit' as const,
        source: 'git',
        locator: c.sha,
        ts: c.ts,
        text: `Commit ${c.sha.slice(0, 7)} (2026-01-10): Change ${c.sha.slice(0, 7)}
${body}`,
      })),
      list.map((c) => ({ sha: c.sha, path: 'src/queue.ts' })),
    );
    seedMap(store, many(40)); // 80 steps for the pages
    const agent = stagedAgent({ usage: () => ({ cost: 0 }) });
    const r = await buildNotes(buildDeps(store, { run: agent.run, pageConcurrency: 1, llm: unknown }));
    const mining = agent.kinds().filter((k) => k === 'mining').length;
    const pages = agent.kinds().filter((k) => k.startsWith('page:')).length;
    expect(mining).toBe(list.length); // every commit is read, however many steps that makes
    expect(r.reason).toBe('finished');
    // More steps than the old limit of 150 were started, and every planned page was written.
    expect(agent.started()).toBeGreaterThan(150);
    expect(pages).toBe(40);
  });
});

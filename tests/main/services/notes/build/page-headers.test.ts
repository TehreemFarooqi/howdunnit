import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentOptions } from '../../../../../src/main/services/llm/ai-sdk';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { PAGE_HEADER } from '../../../../../src/main/services/notes/build/page-key';
import { buildDeps, MODEL } from '../../../../helpers/staged-agent';
import { PARTS, codeStore, guideAgent, largeCodeStore, partText } from '../../../../helpers/guide-agent';
import { outOfDate } from '../../../../helpers/changed';
import { countedParts } from '../../../../../src/main/brain/understand/guide/kept';
import type { Store } from '../../../../../src/main/brain/index/store';
import { AccountRefusal, type AccountReason } from '../../../../../src/shared/account-reasons';

// The account provider exists only in the Store build, and the Store build offers no other.
const flavour = vi.hoisted(() => ({ store: false }));
vi.mock('../../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return flavour.store ? 'store' : 'github';
  },
  accountAvailable: () => flavour.store,
}));

const KEY = /^(new|update):[0-9a-f]{32}$/;

/** A call that writes parts names a key for each of them. */
const keysOf = (o: RunAgentOptions): string[] => o.headers?.[PAGE_HEADER]?.split(',') ?? [];

function depsFor(store: Store, run: NonNullable<ReturnType<typeof guideAgent>['run']>, provider: string) {
  return buildDeps(store, {
    run,
    llm: () => ({ provider, model: MODEL, apiKey: 'test-key-value', pricing: 'known' }) as never,
    currentProvider: () => provider as never,
  });
}

async function build(provider: 'howdunnit' | 'anthropic', store = codeStore()) {
  flavour.store = provider === 'howdunnit';
  const agent = guideAgent();
  const deps = depsFor(store, agent.run, provider);
  await buildNotes(deps);
  return { store, agent, deps };
}

const buckets = (agent: ReturnType<typeof guideAgent>): string[] => [
  ...new Set(agent.calls.flatMap((c) => keysOf(c.opts).map((k) => k.split(':')[0]))),
];

describe('the page header', () => {
  afterEach(() => {
    flavour.store = false;
  });

  it('rides on every request that writes parts and on nothing else, in the account provider', async () => {
    const { agent } = await build('howdunnit');
    expect(agent.of('parts').length).toBeGreaterThan(0);
    for (const c of agent.calls) {
      const keys = keysOf(c.opts);
      expect(keys.length, c.kind).toBe(c.kind === 'parts' ? c.titles.length : 0);
      for (const k of keys) expect(k).toMatch(KEY);
    }
  });

  it('each part has its own key, and a part asked for again keeps it', async () => {
    flavour.store = true;
    const byPart = new Map<string, Set<string>>();
    const store = codeStore();
    let cut = true;
    const agent = guideAgent({
      // The first reply leaves out one part, which is then asked for again.
      reply: (c) => {
        if (c.kind !== 'parts') return undefined;
        const keys = keysOf(c.opts);
        c.titles.forEach((t, i) => byPart.set(t, (byPart.get(t) ?? new Set()).add(keys[i])));
        if (!cut || !c.titles.includes('Queue')) return undefined;
        cut = false;
        return c.titles
          .filter((t) => t !== 'Queue')
          .map((t) => partText(t))
          .join('\n\n');
      },
    });
    await buildNotes(depsFor(store, agent.run, 'howdunnit'));
    expect(agent.of('parts').filter((c) => c.titles.includes('Queue'))).toHaveLength(2);
    expect(byPart.size).toBe(PARTS.length);
    for (const keys of byPart.values()) expect(keys.size).toBe(1);
    expect(new Set([...byPart.values()].map((k) => [...k][0])).size).toBe(byPart.size);
  });

  it('an own-key provider sends no page header at all', async () => {
    const { agent } = await build('anthropic');
    expect(agent.calls.length).toBeGreaterThan(0);
    for (const c of agent.calls) expect(c.opts.headers).toBeUndefined();
  });

  it('a page that already has a stored page is an update, a page without one is new', async () => {
    const first = await build('howdunnit');
    expect(buckets(first.agent)).toEqual(['new']);
    outOfDate(first.store, 'queue');
    const second = await build('howdunnit', first.store);
    expect(buckets(second.agent)).toEqual(['update']);
  });

  it('a planned topic that still has a live page is an update', async () => {
    const first = await build('howdunnit');
    for (const t of first.store.topics.all()) first.store.topics.setTopicState(t.id, { status: 'planned' });
    const second = await build('howdunnit', first.store);
    expect(buckets(second.agent)).toEqual(['update']);
  });

  const THIRTY = Array.from({ length: 30 }, (_, i) => ({ title: `Part ${i + 1}`, file: 'src/app.ts' }));

  /**
   * One preparation against a stand-in for the account's count of pages: a key is counted when its call is admitted, and
   * a key counted before is admitted again for nothing. `refuse` turns a parts call down before it is counted and
   * `offline` keeps it from reaching the account at all; `breaks` lets it through and then answers with an error, and
   * `cut` lets it through, begins the reply and loses the connection.
   */
  async function prepare(
    store: Store,
    counted: Set<string>,
    plan: number,
    how: { breaks?: boolean; refuse?: AccountReason; offline?: boolean; cut?: boolean; parts?: typeof THIRTY } = {},
  ) {
    flavour.store = true;
    const sent: string[] = [];
    const titles: string[] = [];
    const agent = guideAgent({
      parts: how.parts ?? THIRTY,
      onCall: (c) => {
        if (c.kind !== 'parts') return;
        const lost = () => Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' });
        if (how.refuse) throw new AccountRefusal(how.refuse);
        if (how.offline) throw lost();
        titles.push(...c.titles);
        for (const k of keysOf(c.opts)) {
          sent.push(k);
          counted.add(k);
        }
        if (how.breaks) throw Object.assign(new Error('broke off'), { statusCode: 400 });
        if (how.cut) {
          c.opts.onReply?.();
          throw lost();
        }
      },
    });
    const res = await buildNotes({
      ...depsFor(store, agent.run, 'howdunnit'),
      pageRoom: async () => ({ newPages: Math.max(0, plan - counted.size), pageUpdates: 0 }),
      // Both calls of the parts are out at once, as the app sends them.
      pageConcurrency: 3,
    });
    return { res, sent: [...new Set(sent)].sort(), titles };
  }

  it('a part whose call broke off needs no room of the plan, and is asked for again with the same key', async () => {
    const store = codeStore();
    const counted = new Set<string>();
    const first = await prepare(store, counted, 30, { breaks: true });
    expect(counted.size).toBe(30);
    const next = await prepare(store, counted, 30);
    expect(next.titles).toHaveLength(30);
    expect(next.sent).toEqual(first.sent);
    expect(next.res.reason).toBe('finished');
  });

  it('a part whose reply had begun when the connection was lost needs no room of the plan', async () => {
    const store = codeStore();
    const counted = new Set<string>();
    await prepare(store, counted, 30, { cut: true });
    const next = await prepare(store, counted, 30);
    expect(next.titles).toHaveLength(30);
    expect(next.res.reason).toBe('finished');
  });

  it('a part whose call never reached the account needs room like a new one, and keeps its key', async () => {
    const store = codeStore();
    const counted = new Set<string>();
    const parts = Array.from({ length: 45 }, (_, i) => ({ title: `Part ${i + 1}`, file: 'src/app.ts' }));
    const first = await prepare(store, counted, 30, { offline: true, parts });
    expect(counted.size).toBe(0);
    const onRecord = store.meta.get('guide-keys')!;
    const next = await prepare(store, counted, 30, { parts });
    expect(next.titles).toHaveLength(30);
    expect(next.res.reason).toBe('plan-pages');
    for (const key of next.sent) expect(onRecord).toContain(key);
    expect(first.res.reason).not.toBe('finished');
  });

  it('a part keeps its key when the opening is written again, so its page is not counted twice', async () => {
    flavour.store = true;
    // Large enough that a refused call is asked again with less, and the other parts are written meanwhile.
    const store = largeCodeStore();
    const keyOf = new Map<string, string[]>();
    const run = async (failing: boolean) => {
      const agent = guideAgent({
        onCall: (c) => {
          if (c.kind !== 'parts') return;
          const keys = keysOf(c.opts);
          c.titles.forEach((t, i) => keyOf.set(t, [...(keyOf.get(t) ?? []), keys[i]]));
          if (failing && c.titles.includes('Queue')) throw Object.assign(new Error('broke off'), { statusCode: 400 });
        },
      });
      await buildNotes(depsFor(store, agent.run, 'howdunnit'));
      return agent;
    };
    await run(true);
    expect(store.notes.get('queue')).toBeFalsy();
    // Most of what is stored is out of date, so the next run writes the opening anew.
    outOfDate(
      store,
      'system',
      'settings',
      ...PARTS.map((p) => p.title.toLowerCase()).filter((id) => store.notes.get(id)),
    );
    const second = await run(false);
    expect(second.of('opening')).toHaveLength(1);
    expect(new Set(keyOf.get('Queue')).size).toBe(1);
  });

  it.each([
    ['an error the account answers with', (): void => {}],
    ['a lost connection after the reply began', (o: RunAgentOptions): void => o.onReply?.()],
  ])('a refresh that ends with %s puts its key on record as counted', async (how, begin) => {
    const { store } = await build('howdunnit');
    const refresh = async (fail: (o: RunAgentOptions) => never) => {
      outOfDate(store, 'queue');
      const agent = guideAgent({
        onCall: (c) => {
          if (c.kind === 'refresh') fail(c.opts);
        },
      });
      await buildNotes(depsFor(store, agent.run, 'howdunnit'));
      expect(agent.of('refresh').length).toBeGreaterThan(0);
    };
    await refresh((o) => {
      begin(o);
      throw how.startsWith('an error')
        ? Object.assign(new Error('broke off'), { statusCode: 400 })
        : Object.assign(new Error('fetch failed'), { code: 'ECONNRESET' });
    });
    expect([...countedParts(store)]).toEqual(['queue']);
    // The account's page limit shows that the record was wrong.
    await refresh(() => {
      throw new AccountRefusal('new_pages_used');
    });
    expect([...countedParts(store)]).toEqual([]);
  });

  it('a call the account refused counted nothing, so its parts need room when the preparation goes on', async () => {
    const store = codeStore();
    const counted = new Set<string>();
    await prepare(store, counted, 30, { refuse: 'allowance_used' });
    const next = await prepare(store, counted, 10);
    expect(next.titles).toHaveLength(10);
    expect(next.res.reason).toBe('plan-pages');
  });

  it('a page limit refusal forgets the keys of its call, so the next preparation fits them to the room', async () => {
    const store = codeStore();
    await prepare(store, new Set(), 30, { breaks: true });
    // An account that never counted them. A run that goes on sends one call alone, so it is that call the account refuses.
    await prepare(store, new Set(), 30, { refuse: 'new_pages_used' });
    const next = await prepare(store, new Set(), 10);
    // The 15 parts of the call that did not go are still on record; the 15 of the refused one need room again, and 10 fit.
    expect(next.titles).toHaveLength(15 + 10);
  });
});

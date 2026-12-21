import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunAgentOptions } from '../../../../../src/main/services/llm/ai-sdk';
import { buildNotes, rebuildPage } from '../../../../../src/main/services/notes/build/orchestrator';
import { PAGE_HEADER } from '../../../../../src/main/services/notes/build/page-key';
import { buildDeps, newStore, seedMap, stagedAgent, MODEL } from '../../../../helpers/staged-agent';
import { kindOf } from '../../../../helpers/build-scenarios';

// The account provider exists only in the Store build, and the Store build offers no other.
const flavour = vi.hoisted(() => ({ store: false }));
vi.mock('../../../../../src/shared/flavour', () => ({
  get FLAVOUR() {
    return flavour.store ? 'store' : 'github';
  },
  accountAvailable: () => flavour.store,
}));

const HEADER = /^(new|update):[0-9a-f]{32}$/;

/** The staged agent, plus every request it was given (its own list leaves out the page tracing runs). */
function recording() {
  const agent = stagedAgent();
  const seen: RunAgentOptions[] = [];
  const run: typeof agent.run = (o) => {
    seen.push(o);
    return agent.run(o);
  };
  return { run, seen, agent };
}

function depsFor(store: ReturnType<typeof newStore>, run: ReturnType<typeof stagedAgent>['run'], provider: string) {
  return buildDeps(store, {
    run,
    llm: () => ({ provider, model: MODEL, apiKey: 'test-key-value', pricing: 'known' }) as never,
    currentProvider: () => provider as never,
  });
}

async function build(provider: 'howdunnit' | 'anthropic') {
  flavour.store = provider === 'howdunnit';
  const store = newStore();
  seedMap(store);
  const agent = recording();
  const deps = depsFor(store, agent.run, provider);
  await buildNotes(deps);
  return { store, agent, deps };
}

describe('the page header', () => {
  afterEach(() => {
    flavour.store = false;
  });

  it('rides on every request of a topic-page write and on nothing else, in the account provider', async () => {
    const { agent } = await build('howdunnit');
    const withHeader = agent.seen.filter((o) => o.headers?.[PAGE_HEADER] !== undefined);
    const without = agent.seen.filter((o) => o.headers?.[PAGE_HEADER] === undefined);
    expect(withHeader.length).toBeGreaterThan(0);
    for (const o of withHeader) {
      expect(['trace', 'page-write', 'page-single']).toContain(kindOf(o));
      expect(o.headers![PAGE_HEADER]).toMatch(HEADER);
    }
    for (const o of without)
      expect(['planner', 'settings-trace', 'settings-write', 'system', 'mining']).toContain(kindOf(o));
  });

  it('every request of one page carries one key, and each page has its own', async () => {
    const { agent } = await build('howdunnit');
    const byPage = new Map<string, Set<string>>();
    for (const o of agent.seen) {
      const h = o.headers?.[PAGE_HEADER];
      const title = /^Functionality: (.+)$/m.exec(String(o.messages[0].content))?.[1];
      if (h === undefined || title === undefined) continue;
      byPage.set(title, (byPage.get(title) ?? new Set()).add(h));
    }
    expect(byPage.size).toBeGreaterThan(1);
    for (const keys of byPage.values()) expect(keys.size).toBe(1);
    expect(new Set([...byPage.values()].map((k) => [...k][0])).size).toBe(byPage.size);
  });

  it('an own-key provider sends no page header at all', async () => {
    const { agent } = await build('anthropic');
    expect(agent.seen.length).toBeGreaterThan(0);
    for (const o of agent.seen) expect(o.headers).toBeUndefined();
  });

  it('a page that already has a stored page is an update, a page without one is new', async () => {
    const first = await build('howdunnit');
    const bucketsOf = (seen: RunAgentOptions[]) => [
      ...new Set(seen.map((o) => o.headers?.[PAGE_HEADER]?.split(':')[0]).filter((b) => b !== undefined)),
    ];
    expect(bucketsOf(first.agent.seen)).toEqual(['new']);
    for (const t of first.store.topics.all()) {
      if (t.kind === 'functionality') first.store.topics.setTopicState(t.id, { status: 'stale' });
    }
    const second = recording();
    await buildNotes(depsFor(first.store, second.run, 'howdunnit'));
    expect(bucketsOf(second.seen)).toEqual(['update']);
  });

  it('a planned topic that still has a live page is an update', async () => {
    const first = await build('howdunnit');
    for (const t of first.store.topics.all()) first.store.topics.setTopicState(t.id, { status: 'planned' });
    const second = recording();
    await buildNotes(depsFor(first.store, second.run, 'howdunnit'));
    const buckets = new Set(second.seen.map((o) => o.headers?.[PAGE_HEADER]?.split(':')[0]).filter((b) => b));
    expect([...buckets]).toEqual(['update']);
  });

  it('a page written again alone (rebuildPage) carries its own key', async () => {
    const { deps } = await build('howdunnit');
    const again = recording();
    await rebuildPage({ ...deps, run: again.run }, 'billing');
    const keys = again.seen.map((o) => o.headers?.[PAGE_HEADER]);
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toMatch(HEADER);
  });
});

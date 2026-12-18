import { describe, expect, it } from 'vitest';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { buildDeps, giveText, newStore, rawMap, stagedAgent, TOPICS } from '../../../../helpers/staged-agent';
import { kindOf, withSettings } from '../../../../helpers/build-scenarios';

const pagesWritten = (agent: ReturnType<typeof stagedAgent>) =>
  new Set(
    agent.calls
      .filter((c) => c.kind === 'page')
      .map((c) => c.id)
      .filter((x): x is string => !!x),
  );

describe('a build with limited room', () => {
  it('writes only the pages that fit, in queue order, and ends with the plan-pages stop', async () => {
    const store = newStore();
    const agent = stagedAgent({ map: rawMap(TOPICS) });
    const res = await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => ({ newPages: 2, pageUpdates: 0 }),
    });
    expect(res.reason).toBe('plan-pages');
    expect(pagesWritten(agent).size).toBe(2);
    const waiting = store.topics.all().filter((t) => t.status === 'planned' || t.status === 'failed');
    expect(waiting.length).toBe(TOPICS.length - 2);
    expect(res.message).toContain(String(TOPICS.length - 2));
    expect(res.message).toContain('Continue preparing');
  });

  it('still writes the Settings page and the system page when pages are cut', async () => {
    const store = newStore();
    giveText(store);
    const agent = stagedAgent({ map: withSettings });
    await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => ({ newPages: 1, pageUpdates: 0 }),
    });
    const kinds = new Set(agent.calls.map((c) => kindOf(c.opts)));
    expect(kinds.has('system')).toBe(true);
    expect(kinds.has('settings-write')).toBe(true);
  });

  it('writes stale pages against the update room and new pages against the new-page room', async () => {
    const store = newStore();
    const first = stagedAgent({ map: rawMap(TOPICS) });
    await buildNotes(buildDeps(store, { run: first.run }));
    const [a, b] = store.topics.all().map((t) => t.id);
    store.topics.setTopicState(a!, { status: 'stale' });
    store.topics.setTopicState(b!, { status: 'stale' });
    const again = stagedAgent({ map: rawMap(TOPICS) });
    const res = await buildNotes({
      ...buildDeps(store, { run: again.run }),
      pageRoom: async () => ({ newPages: 0, pageUpdates: 1 }),
    });
    expect(pagesWritten(again).size).toBe(1);
    expect(res.reason).toBe('plan-pages');
    expect(store.topics.get(pagesWritten(again).has(a!) ? b! : a!)!.status).toBe('stale');
  });

  it('a planned topic that still has a live page counts as an update in the fit', async () => {
    const store = newStore();
    await buildNotes(buildDeps(store, { run: stagedAgent({ map: rawMap(TOPICS) }).run }));
    const id = store.topics.all()[0]!.id;
    store.topics.setTopicState(id, { status: 'planned' });
    const again = stagedAgent({ map: rawMap(TOPICS) });
    const res = await buildNotes({
      ...buildDeps(store, { run: again.run }),
      pageRoom: async () => ({ newPages: 0, pageUpdates: 1 }),
    });
    expect(pagesWritten(again)).toEqual(new Set([id]));
    expect(res.reason).toBe('finished');
  });

  it('no room information means nothing is cut', async () => {
    const store = newStore();
    const agent = stagedAgent({ map: rawMap(TOPICS) });
    const res = await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => null,
    });
    expect(res.reason).not.toBe('plan-pages');
    expect(pagesWritten(agent).size).toBe(TOPICS.length);
  });

  it('a build with room for everything is unchanged', async () => {
    const store = newStore();
    const agent = stagedAgent({ map: rawMap(TOPICS) });
    const res = await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => ({ newPages: 99, pageUpdates: 99 }),
    });
    expect(res.reason).toBe('finished');
  });
});

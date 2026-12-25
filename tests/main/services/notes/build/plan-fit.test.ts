import { describe, expect, it } from 'vitest';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { fitQueue } from '../../../../../src/main/services/notes/build/plan-fit';
import type { PageJob } from '../../../../../src/main/services/notes/build/page-pool';
import { buildDeps } from '../../../../helpers/staged-agent';
import { PARTS, codeStore, guideAgent } from '../../../../helpers/guide-agent';
import { outOfDate } from '../../../../helpers/changed';

/** The ids of the parts a run asked for. */
const pagesWritten = (agent: ReturnType<typeof guideAgent>): Set<string> =>
  new Set([...agent.of('parts'), ...agent.of('refresh')].flatMap((c) => c.titles).map((t) => t.toLowerCase()));

describe('a build with limited room', () => {
  it('writes no new page when the room is short of what is missing, and ends with the plan-pages stop', async () => {
    const store = codeStore();
    const agent = guideAgent();
    const res = await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => ({ newPages: PARTS.length - 1, pageUpdates: 0 }),
    });
    expect(res.reason).toBe('plan-pages');
    expect(pagesWritten(agent).size).toBe(0);
    const waiting = store.topics.all().filter((t) => t.status === 'planned' || t.status === 'failed');
    expect(waiting.length).toBe(PARTS.length);
    expect(res.message).toContain(String(PARTS.length));
    expect(res.message).toContain('Continue preparing');
  });

  it('writes eight of ten pages with room for eight, and the Settings page and the system page', async () => {
    const store = codeStore();
    const parts = Array.from({ length: 10 }, (_, i) => ({ title: `Part ${i + 1}`, file: 'src/queue.ts' }));
    const agent = guideAgent({ parts });
    await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => ({ newPages: 8, pageUpdates: 0 }),
    });
    expect(pagesWritten(agent).size).toBe(8);
    expect(store.notes.get('system')).toBeDefined();
    expect(store.notes.get('settings')).toBeDefined();
  });

  it('writes stale pages against the update room and new pages against the new-page room', async () => {
    const store = codeStore();
    const first = guideAgent();
    await buildNotes(buildDeps(store, { run: first.run }));
    const [a, b] = store.topics.all().map((t) => t.id);
    // As a re-read of the folder marks them.
    const tree = new NoteTree(store);
    outOfDate(store, a!, b!);
    const again = guideAgent();
    const res = await buildNotes({
      ...buildDeps(store, { run: again.run }),
      pageRoom: async () => ({ newPages: 0, pageUpdates: 1 }),
    });
    expect(pagesWritten(again).size).toBe(1);
    expect(res.reason).toBe('plan-pages');
    expect(tree.node(pagesWritten(again).has(a!) ? b! : a!)!.status).toBe('stale');
  });

  it('a planned topic that still has a live page counts as an update in the fit', async () => {
    const store = codeStore();
    await buildNotes(buildDeps(store, { run: guideAgent().run }));
    const id = store.topics.all()[0]!.id;
    store.topics.setTopicState(id, { status: 'planned' });
    const again = guideAgent();
    const res = await buildNotes({
      ...buildDeps(store, { run: again.run }),
      pageRoom: async () => ({ newPages: 0, pageUpdates: 1 }),
    });
    expect(pagesWritten(again)).toEqual(new Set([id]));
    expect(res.reason).toBe('finished');
  });

  it('no room information means nothing is cut', async () => {
    const store = codeStore();
    const agent = guideAgent();
    const res = await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => null,
    });
    expect(res.reason).not.toBe('plan-pages');
    expect(pagesWritten(agent).size).toBe(PARTS.length);
  });

  it('a build with room for everything is unchanged', async () => {
    const store = codeStore();
    const agent = guideAgent();
    const res = await buildNotes({
      ...buildDeps(store, { run: agent.run }),
      pageRoom: async () => ({ newPages: 99, pageUpdates: 99 }),
    });
    expect(res.reason).toBe('finished');
  });
});

describe('the pages kept of a long queue', () => {
  const jobs = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, topic: { id: `p${i}` } }) as PageJob);
  const kept = (newPages: number): number =>
    fitQueue(new NoteTree(codeStore()), jobs, { newPages, pageUpdates: 0 }).kept.length;

  it('are as many as the room, from eight up, and none under it', () => {
    expect([kept(7), kept(8), kept(10), kept(99)]).toEqual([0, 8, 10, 12]);
  });
});

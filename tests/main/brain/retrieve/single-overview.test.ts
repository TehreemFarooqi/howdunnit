import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Store } from '../../../../src/main/brain/index/store';
import { selectKnowledge } from '../../../../src/main/brain/retrieve/select';
import { NoteTree } from '../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../src/main/services/notes/build/orchestrator';
import type { BuildProgress } from '../../../../src/main/services/notes/build/types';
import { TOPICS, buildDeps, newStore, seedMap, stagedAgent } from '../../../helpers/staged-agent';

// One overview, written from the pages at the end: there is no first overview, no system page while pages are written, and
// nothing that reads the notes may need one.

let store: Store;
beforeEach(() => {
  store = newStore();
});
afterEach(() => store.close());

const tree = (): NoteTree => new NoteTree(store);
const PAGES = ['page:app', 'page:queue', 'page:billing', 'page:deploy', 'page:extra'];

describe('a first build', () => {
  it('runs the stages in the new order and writes the overview once, after the pages', async () => {
    const seenSystem: boolean[] = [];
    const agent = stagedAgent({
      onCall: (c) => c.kind === 'page' && seenSystem.push(tree().node('system') !== undefined),
    });
    const seen: BuildProgress[] = [];
    const r = await buildNotes(buildDeps(store, { run: agent.run, onProgress: (p) => seen.push(p) }));
    expect(r.reason).toBe('finished');
    expect(agent.kinds()).toEqual(['planner', ...PAGES, 'system-final']);
    expect(agent.kinds().filter((k) => k.startsWith('system'))).toHaveLength(1);
    expect(seenSystem).toEqual([false, false, false, false, false]); // no system page while pages are written
    expect(r.stages.map((s) => s.name)).toEqual(['map', 'pages', 'system']);
    expect(seen.map((p) => p.stage).filter((s, i, a) => a.indexOf(s) === i)).toEqual([
      'map',
      'decisions',
      'pages',
      'system',
      'history',
    ]);
    expect(tree().node('system')).toMatchObject({ kind: 'system', status: 'ok' });
    expect(tree().node('system')!.text).toContain('(final)');
    expect(r.written.sort()).toEqual(['app', 'billing', 'deploy', 'extra', 'queue', 'system']);
  });

  it('reports ready at the end of the overview stage', async () => {
    const r = await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    expect(r.msUntilReady).toBeLessThanOrEqual(r.msTotal);
    expect(r.stages.map((s) => s.name)).not.toContain('first-overview');
  });

  it('adds up the progress counts without the removed stage: the plan is the pages and the overview', async () => {
    const seen: BuildProgress[] = [];
    await buildNotes(buildDeps(store, { run: stagedAgent().run, onProgress: (p) => seen.push(p) }));
    for (const p of seen) {
      expect(p.planned === 0 || p.planned === p.pagesPlanned + 1).toBe(true);
      expect(p.written).toBeLessThanOrEqual(p.planned);
      expect(p.stage).not.toBe('first-overview' as never);
    }
    // Before the overview, every stored note is a page: no system page is counted.
    const duringPages = seen.filter((p) => p.stage === 'pages');
    expect(duringPages.length).toBeGreaterThan(0);
    for (const p of duringPages) expect(p.written).toBe(p.pagesWritten);
    expect(seen.at(-1)).toMatchObject({ pagesWritten: 5, pagesPlanned: 5, written: 6, planned: 6 });
  });
});

describe('a build that ends before the overview', () => {
  it('a stop during the pages stores them without a system page; the next build writes only the overview', async () => {
    const first = stagedAgent();
    const r1 = await buildNotes(buildDeps(store, { run: first.run, meetingActive: () => first.completed() >= 4 }));
    expect(r1.reason).toBe('meeting');
    expect(first.kinds()).toEqual(['planner', 'page:app', 'page:queue', 'page:billing']);
    expect(tree().node('system')).toBeUndefined();
    expect(r1.written).not.toContain('system');
    const kept = ['app', 'queue', 'billing'].map((id) => tree().node(id)!);
    expect(kept.every((n) => n !== undefined)).toBe(true);

    const second = stagedAgent();
    const r2 = await buildNotes(buildDeps(store, { run: second.run }));
    expect(r2.reason).toBe('finished');
    expect(second.kinds()).toEqual(['page:deploy', 'page:extra', 'system-final']);
    expect(['app', 'queue', 'billing'].map((id) => tree().node(id))).toEqual(kept);
    expect(tree().node('system')).toMatchObject({ status: 'ok' });
  });
});

describe('answers on an index with pages and no system page', () => {
  it('selects the pages, sends no overview, and the coverage verdict does not count the missing overview against a topic', async () => {
    const agent = stagedAgent();
    await buildNotes(buildDeps(store, { run: agent.run, meetingActive: () => agent.completed() >= 4 }));
    expect(tree().node('system')).toBeUndefined();
    const sel = selectKnowledge(store, 'What does the queue do?');
    expect(sel.system).toBeNull();
    expect(sel.pages.map((n) => n.id)).toContain('queue');
    expect(sel.topicIds).toContain('queue');
    expect(sel.coverage).toBe('covered');
    expect(sel.reasons).toEqual([]);

    // The same question on the finished notes, with its overview, gets the same verdict.
    await buildNotes(buildDeps(store, { run: stagedAgent().run }));
    const done = selectKnowledge(store, 'What does the queue do?');
    expect(done.system).not.toBeNull();
    expect(done.coverage).toBe(sel.coverage);
  });
});

describe('an index that holds a first overview from an earlier version', () => {
  it('keeps it while the pages are written and ends with a final overview, with no first-overview stage', async () => {
    seedMap(store, TOPICS);
    tree().put(
      {
        id: 'system',
        kind: 'system',
        parent: null,
        title: 'Old',
        text: 'An old first overview. [src/app.ts:1-3]',
        links: [{ path: 'src/app.ts', start: 1, end: 3, section: '' }],
        related: TOPICS.map((t) => t.id),
        status: 'ok',
        model: 'm',
      },
      1000,
    );
    const seenSystem: string[] = [];
    const agent = stagedAgent({ onCall: (c) => c.kind === 'page' && seenSystem.push(tree().node('system')!.title) });
    const r = await buildNotes(buildDeps(store, { run: agent.run }));
    expect(r.reason).toBe('finished');
    expect(seenSystem).toEqual(['Old', 'Old', 'Old', 'Old', 'Old']); // kept until the final overview replaces it
    expect(agent.kinds()).toEqual([...PAGES, 'system-final']);
    expect(r.stages.map((s) => s.name)).toEqual(['pages', 'system']);
    expect(tree().node('system')!.text).toContain('(final)');
    expect(tree().node('system')!.title).toBe('example');
  });
});

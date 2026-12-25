import { describe, expect, it } from 'vitest';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import { buildNotes } from '../../../../../src/main/services/notes/build/orchestrator';
import { buildDeps } from '../../../../helpers/staged-agent';
import { onStore } from '../../../../helpers/build-scenarios';
import { codeStore, anewReply, guideAgent } from '../../../../helpers/guide-agent';
import { outOfDate } from '../../../../helpers/changed';

const kinds = (agent: ReturnType<typeof guideAgent>): string[] => agent.kinds().filter((k) => k !== 'files');

describe('preparing a project with a scripted model', () => {
  it('a fresh preparation completes and stores the pages and the page on how the system works', async () => {
    const model = guideAgent();
    await onStore(codeStore(), async (s) => {
      const result = await buildNotes(buildDeps(s, { run: model.run }));
      expect(result.reason).toBe('finished');
      expect(result.pages).toEqual({ written: 5, planned: 5 });
      expect(result.written).toEqual(expect.arrayContaining(['system']));
      const tree = new NoteTree(s);
      for (const id of ['queue', 'billing', 'system', 'settings']) {
        const node = tree.node(id);
        expect(node?.status, id).toBe('ok');
        expect(node?.text.length ?? 0, id).toBeGreaterThan(0);
      }
      // The opening was asked for once, and every part.
      expect(model.of('opening')).toHaveLength(1);
      expect(
        model
          .of('parts')
          .flatMap((c) => c.titles)
          .sort(),
      ).toEqual(['App', 'Billing', 'Deploy', 'Extra', 'Queue']);
      expect(model.of('chapters')).toHaveLength(1);
    });
  });

  it('a second preparation with nothing changed makes no model call', async () => {
    await onStore(codeStore(), async (s) => {
      await buildNotes(buildDeps(s, { run: guideAgent().run }));
      const model = guideAgent();
      const again = await buildNotes(buildDeps(s, { run: model.run }));
      expect(again.reason).toBe('nothing-to-do');
      expect(again.steps).toBe(0);
      expect(again.written).toEqual([]);
      expect(again.pages).toEqual({ written: 5, planned: 5 });
      expect(model.calls).toEqual([]);
    });
  });

  it('a page marked stale because its files changed is written again, and the page that did not change is not', async () => {
    await onStore(codeStore(), async (s) => {
      await buildNotes(buildDeps(s, { run: guideAgent().run }));
      const tree = new NoteTree(s);
      const billingBefore = tree.node('billing')!;
      outOfDate(s, 'queue');
      const model = guideAgent({ reply: (c) => (c.kind === 'refresh' ? anewReply(c.message) : undefined) });
      const refreshed = await buildNotes(buildDeps(s, { run: model.run }));
      expect(refreshed.reason).toBe('finished');
      expect(refreshed.written).toEqual(['queue']);
      expect(tree.node('queue')?.status).toBe('ok');
      // Only the paragraphs of the stale part were asked for: not the opening, which stays.
      expect(kinds(model)).toEqual(['refresh']);
      expect(model.of('refresh')[0].titles).toEqual(['Queue']);
      expect(tree.node('billing')?.text).toBe(billingBefore.text);
      expect(tree.node('billing')?.updatedAt).toBe(billingBefore.updatedAt);
    });
  });
});

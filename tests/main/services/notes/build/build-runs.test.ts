import { describe, expect, it } from 'vitest';
import { NoteTree } from '../../../../../src/main/brain/understand/tree';
import type { RunAgentOptions, RunAgentResult } from '../../../../../src/main/services/llm/ai-sdk';
import {
  buildNotes,
  rebuildPage,
  rebuildSettingsPage,
} from '../../../../../src/main/services/notes/build/orchestrator';
import { scriptedNotesRun } from '../../../../e2e/app/notes-scripted';
import { buildDeps, giveText, newStore, stagedAgent } from '../../../../helpers/staged-agent';
import { kindOf, onNotes, onStore } from '../../../../helpers/build-scenarios';

// Whole preparations against the scripted agent: the real tools, validation and storage run; only the model is scripted.

/** Wraps a run so each call is kept with its kind and the functionality (or system) it was for. */
function counting(inner: (o: RunAgentOptions) => Promise<RunAgentResult>) {
  const calls: Array<{ kind: string; about: string }> = [];
  const run = async (o: RunAgentOptions): Promise<RunAgentResult> => {
    const message = String(o.messages[0].content);
    calls.push({ kind: kindOf(o), about: /^Functionality: (.+)$/m.exec(message)?.[1] ?? '' });
    return inner(o);
  };
  return { run, calls, reset: () => calls.splice(0) };
}

describe('preparing a project with a scripted model', () => {
  it('a fresh preparation completes and stores the pages and the page on how the system works', async () => {
    const store = newStore();
    giveText(store);
    const model = counting(scriptedNotesRun(0));
    await onStore(store, async (s) => {
      const result = await buildNotes(buildDeps(s, { run: model.run }));
      expect(result.reason).toBe('finished');
      expect(result.pages).toEqual({ written: 2, planned: 2 });
      expect(result.written).toEqual(expect.arrayContaining(['system']));
      // The topic of the map that named no indexed file is reported as left out, not stored.
      expect(result.mapDropped).toEqual([{ id: 'release-notes', reason: 'unknown-files' }]);
      const tree = new NoteTree(s);
      for (const id of ['job-queue', 'billing', 'system']) {
        const node = tree.node(id);
        expect(node?.status, id).toBe('ok');
        expect(node?.text.length ?? 0, id).toBeGreaterThan(0);
      }
      expect(tree.node('release-notes')).toBeUndefined();
      // The planner ran once, and every functionality page was asked for.
      expect(model.calls.filter((c) => c.kind === 'planner')).toHaveLength(1);
      expect(
        model.calls
          .filter((c) => c.kind === 'page-write')
          .map((c) => c.about)
          .sort(),
      ).toEqual(['Billing', 'Job queue']);
      expect(model.calls.filter((c) => c.kind === 'system')).toHaveLength(1);
    });
  });

  it('a second preparation with nothing changed makes no model call', async () => {
    const store = newStore();
    giveText(store);
    const model = counting(scriptedNotesRun(0));
    await onStore(store, async (s) => {
      await buildNotes(buildDeps(s, { run: model.run }));
      model.reset();
      const again = await buildNotes(buildDeps(s, { run: model.run }));
      expect(again.reason).toBe('nothing-to-do');
      expect(again.steps).toBe(0);
      expect(again.written).toEqual([]);
      expect(again.pages).toEqual({ written: 2, planned: 2 });
      expect(model.calls).toEqual([]);
    });
  });

  it('a page marked stale because its files changed is written again, and the page that did not change is not', async () => {
    const store = newStore();
    giveText(store);
    const model = counting(scriptedNotesRun(0));
    await onStore(store, async (s) => {
      await buildNotes(buildDeps(s, { run: model.run }));
      const tree = new NoteTree(s);
      const billingBefore = tree.node('billing')!;
      tree.setStatus('job-queue', 'stale');
      model.reset();
      const refreshed = await buildNotes(buildDeps(s, { run: model.run }));
      expect(refreshed.reason).toBe('finished');
      expect(refreshed.written).toEqual(expect.arrayContaining(['job-queue']));
      expect(refreshed.written).not.toContain('billing');
      expect(tree.node('job-queue')?.status).toBe('ok');
      // Only the stale page was traced and written; the system page, which sits over it, is written again; the planner did not run.
      expect(model.calls.filter((c) => c.kind === 'trace' || c.kind === 'page-write').map((c) => c.about)).toEqual([
        'Job queue',
        'Job queue',
      ]);
      expect(model.calls.some((c) => c.kind === 'planner')).toBe(false);
      expect(model.calls.some((c) => c.kind === 'system')).toBe(true);
      expect(tree.node('billing')?.text).toBe(billingBefore.text);
      expect(tree.node('billing')?.updatedAt).toBe(billingBefore.updatedAt);
    });
  });

  it('the settings page and a single page are rewritten on their own, each with its own kind of run', async () => {
    const settings = counting(stagedAgent().run);
    await onNotes(async (s) => {
      const before = new NoteTree(s).count();
      await rebuildSettingsPage(buildDeps(s, { run: settings.run }));
      expect(settings.calls.map((c) => c.kind)).toEqual(['settings-trace', 'settings-write']);
      expect(new NoteTree(s).count()).toBe(before);
    });
    const one = counting(stagedAgent().run);
    await onNotes(async (s) => {
      const r = await rebuildPage(buildDeps(s, { run: one.run }), 'billing');
      expect(r.written).toEqual(['billing']);
      expect(new Set(one.calls.map((c) => c.about)).has('Title billing')).toBe(true);
      expect(one.calls.some((c) => c.kind === 'planner' || c.kind === 'system')).toBe(false);
    });
  });
});

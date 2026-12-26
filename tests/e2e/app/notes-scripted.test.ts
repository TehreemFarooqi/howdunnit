import { describe, expect, it } from 'vitest';
import { chunkFile } from '../../../src/main/brain/index/chunks';
import { buildNotes } from '../../../src/main/services/notes/build/orchestrator';
import { NoteTree } from '../../../src/main/brain/understand/tree';
import { codeStore } from '../../helpers/guide-agent';
import { seed } from '../../helpers/decision-mining';
import { buildDeps } from '../../helpers/staged-agent';
import { scriptedNotesRun } from './notes-scripted';

// Playwright runs the app on the scripted run, where a reply in the wrong form shows only as a flow that cannot prepare.
// This runs a whole preparation on it, with the real readers and storage.
describe('scriptedNotesRun', () => {
  it.each([
    [
      'the fixture project',
      ['src/queue.ts', 'src/billing.ts', 'src/notes.ts'],
      ['billing', 'job-queue', 'release-notes'],
    ],
    ['any other project', ['src/sender.ts', 'src/inbox.ts'], ['inbox', 'sender']],
  ])('prepares %s in full', async (_name, files, parts) => {
    const store = codeStore(':memory:', files);
    try {
      // The code as the index keeps it for the writer to read.
      for (const rel of files)
        store.docs.replaceSource(`/p/${rel}`, chunkFile(rel, 'export const value = 1;\n', `/p/${rel}`, 1));
      seed(store, 1);
      const run = scriptedNotesRun(0);
      const out = await buildNotes(buildDeps(store, { run }));
      expect(out.reason).toBe('finished');
      expect(out.dropped).toEqual([]);
      expect(
        store.topics
          .all()
          .filter((t) => t.status === 'written')
          .map((t) => t.id)
          .sort(),
      ).toEqual(parts);
      const tree = new NoteTree(store);
      for (const id of ['system', 'settings', ...parts]) expect(tree.node(id)?.status).toBe('ok');
      // Every file has its sentence: nothing is left to ask for.
      expect(store.entries.unreadCount()).toBe(0);
      expect((await buildNotes(buildDeps(store, { run }))).reason).toBe('nothing-to-do');
    } finally {
      store.close();
    }
  });
});

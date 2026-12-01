import { Store } from '../../src/main/brain/index/store';
import { NoteTree } from '../../src/main/brain/understand/tree';

/**
 * Makes an index look like a prepared project: the agreement is on and one overview page is written (main's rule, `notesInUse`).
 * A question is answered only for such a project. The page says nothing about the fixture's code, so retrieval is not steered by it.
 */
export function markPrepared(dbPath: string): void {
  const s = new Store(dbPath);
  try {
    s.meta.set('notes-consent', JSON.stringify({ on: true, history: true }));
    new NoteTree(s).put(
      {
        id: 'system',
        kind: 'system',
        parent: null,
        title: 'Overview',
        text: '## What it is\nA billing job service.',
        links: [],
        related: [],
        status: 'ok',
        model: 'm',
      },
      Date.UTC(2026, 10, 1),
    );
  } finally {
    s.close();
  }
}

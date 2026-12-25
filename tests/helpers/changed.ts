import type { Store } from '../../src/main/brain/index/store';
import { NoteTree } from '../../src/main/brain/understand/tree';
import { rawSql } from './raw-sql';

// As if files had had other content when the guide was written: what a change of the code leaves behind.

/** The paragraphs that rest on these files were written from other content. */
export function writtenBefore(store: Store, ...rels: string[]): void {
  for (const rel of rels) rawSql(store, "UPDATE guide_anchors SET hash = 'before' WHERE rel = ?").run(rel);
}

/** These notes are out of date, every paragraph of each. */
export function outOfDate(store: Store, ...ids: string[]): void {
  const tree = new NoteTree(store);
  for (const id of ids) {
    tree.setStatus(id, 'stale', 5000);
    rawSql(store, "UPDATE guide_anchors SET hash = 'before' WHERE note_id = ?").run(id);
  }
}

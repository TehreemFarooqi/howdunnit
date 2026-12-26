import { randomUUID } from 'node:crypto';
import type { StoreCore } from './core';

export const LOOKUP_STAMP_KEY = 'lookup-stamp';

/**
 * Says that something a lookup is loaded from has changed: every repository that writes pieces, entries, facts, notes,
 * call edges, vectors, line commits or anchors calls it, inside its own transaction. A lookup in memory is current while the
 * value is the one it was loaded at. The files of each commit are written anew by every sync and leave no mark: a new commit
 * nearly always comes with changed files, and a longer history than the one read changed nothing in what was found.
 */
export function touchLookup(core: StoreCore): void {
  core
    .st('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(LOOKUP_STAMP_KEY, randomUUID());
}

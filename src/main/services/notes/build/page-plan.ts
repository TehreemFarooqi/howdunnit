import type { Store } from '../../../brain/index/store';
import { isTopicPage, settingsFilesOf } from '../../../brain/understand/map';
import { ownAndSplit } from '../../../brain/understand/split';
import { pageReads } from '../../../brain/understand/page-reads';
import { codeSignature, flowCode, saveCodeSignature, storedCodeSignature } from '../../../brain/understand/flow-code';
import { changedPaths, clearStaleReasons, loadStaleReasons, saveStaleReasons } from '../../../brain/understand/refresh';
import type { NoteTree } from '../../../brain/understand/tree';
import { hasPage, live } from './stored-notes';
import type { BuildRun } from './build-run';
import { SYSTEM_FINAL_KEY } from './context';
import type { PageJob } from './page-pool';
import { writeSettingsPageRun } from './stage-settings';
import { writeTopicPageRun } from './stage-page';

/** Reasons for a stale page when none were saved: its linked files whose hash differs from the snapshot taken when it was written. */
function changedFromSnapshot(store: Store, tree: NoteTree, id: string): string[] {
  const out: string[] = [];
  for (const { rel, hash } of tree.snapshot(id)) {
    const now = store.files.fileHash(rel);
    if (now === null) out.push(`${rel} deleted`);
    else if (now !== hash) out.push(`${rel} changed`);
  }
  return out;
}

/** The runs of the pages stage. */
export interface PagePlan {
  queue: PageJob[];
}

/**
 * Everything between the map and the pages stage, with no model call: every file of code owned and split, the pages whose code changed
 * marked stale, the pages of dropped topics removed, the refresh figures set, and the queue of page runs. Null when no live topic is left.
 */
export function planPages(run: BuildRun): PagePlan | null {
  const bc = run.ctx!;
  const { store, tree } = run;
  // Every file of code that is not a test belongs to a topic before any page is written (a no-op when all are owned).
  const markChanged = (id: string, rels: string[]): void => {
    tree.setStatus(id, 'stale');
    saveStaleReasons(store, {
      stale: [{ id, because: rels.slice(0, 10).map((rel) => `${rel} added`) }],
      dropped: [],
      uncovered: [],
    });
  };
  // A functionality whose code is larger than a writer is then divided by folder by the app (no model call), before any page is written.
  const placed = ownAndSplit(store);
  // A topic whose page is written and whose code is no longer what the page was written from has its page written again.
  const added = new Map<string, string[]>();
  for (const f of placed) added.set(f.topicId, [...(added.get(f.topicId) ?? []), f.rel]);
  for (const t of live(store)) {
    const node = tree.node(t.id);
    if (t.status !== 'written' || !node || node.status !== 'ok') continue;
    const code = flowCode(store, t.id);
    const now = codeSignature(store, code);
    const was = storedCodeSignature(store, t.id);
    if (was === now) continue;
    if (was === undefined) {
      // A page with no signature: changed only when what its writer was handed holds a file the record of what the writer read does not list.
      const listed = new Set(pageReads(store, t.id).flatMap((r) => (r.file !== undefined ? [r.file] : [])));
      const unlisted = [...new Set(code.handed.map((h) => h.file))].filter((rel) => !listed.has(rel));
      if (listed.size === 0 || unlisted.length === 0) {
        saveCodeSignature(store, t.id, now);
        continue;
      }
      markChanged(t.id, unlisted);
    } else markChanged(t.id, added.get(t.id) ?? code.handed.map((h) => h.file));
  }

  // A page is stale when its note is; a page whose note is gone is planned again.
  for (const t of live(store)) {
    if (!hasPage(t)) continue;
    const n = tree.node(t.id);
    if (!n || n.status === 'dropped') store.topics.setTopicState(t.id, { status: 'planned', depth: 0 });
    else if (n.status === 'stale' && t.status === 'written') store.topics.setTopicState(t.id, { status: 'stale' });
  }
  // A topic whose files have all left the project takes its pages with it, and the system page is rewritten without it.
  for (const t of store.topics.all()) {
    if (t.status !== 'dropped' || !tree.node(t.id)) continue;
    // Removing a note removes the notes under it; the pages of a topic's parts hang under it, so such a page is only marked.
    if (tree.children(t.id).length > 0) {
      tree.setStatus(t.id, 'dropped');
      continue;
    }
    tree.remove(t.id);
    clearStaleReasons(store, t.id);
    store.meta.set(SYSTEM_FINAL_KEY, '0');
  }
  // A page exists only for a topic. A new full map discards the rows of the topics that left the project (replaceMap), so their pages are found here by having no row.
  for (const c of tree.catalogue()) {
    if (!isTopicPage(c.kind) || c.id === 'settings' || store.topics.get(c.id) || !tree.node(c.id)) continue;
    tree.remove(c.id);
    clearStaleReasons(store, c.id);
    store.meta.set(SYSTEM_FINAL_KEY, '0');
  }
  const system = tree.node('system');
  if (system?.status === 'stale') store.meta.set(SYSTEM_FINAL_KEY, '0');
  if (live(store).length === 0) return null;

  const staleIds = live(store)
    .filter((t) => t.status === 'stale')
    .map((t) => t.id);
  if (staleIds.length > 0 || system?.status === 'stale') {
    const reasons = loadStaleReasons(store);
    const files = new Set<string>();
    for (const id of staleIds)
      for (const f of changedPaths(reasons[id]?.length ? reasons[id] : changedFromSnapshot(store, tree, id)))
        files.add(f);
    run.refresh = { done: 0, total: staleIds.length, files: [...files].slice(0, 10) };
  }

  // The functionality pages: stale ones first, then the planned and failed ones, each group most important first. The settings
  // page, when the map named settings files and it is missing or stale, is one more run of the same pool, queued after them.
  const settingsNode = tree.node('settings');
  const indexed = new Set(store.fileTable.fileIndexRows().map((r) => r.rel));
  const needSettings = settingsFilesOf(store).some((rel) => indexed.has(rel)) && settingsNode?.status !== 'ok';
  const queue: PageJob[] = [
    ...live(store).filter((t) => t.status === 'stale'),
    ...live(store).filter((t) => t.status === 'planned' || t.status === 'failed'),
  ].map((t) => ({
    id: t.id,
    topic: t,
    run: () => writeTopicPageRun(bc, t.id),
  }));
  if (needSettings) {
    queue.push({
      id: 'settings',
      topic: null,
      run: () => writeSettingsPageRun(bc),
    });
  }
  return { queue };
}

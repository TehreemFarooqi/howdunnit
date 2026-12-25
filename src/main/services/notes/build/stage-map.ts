import type { Store } from '../../../brain/index/store';
import type { MapDigest } from '../../../brain/understand/map-digest';

// Which important files of a project the map has not looked at: the reason a catch-up is started for new files.

const readJsonList = (store: Store, key: string): string[] => {
  try {
    const v = JSON.parse(store.meta.get(key) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/**
 * What the stored map says about this build, without changing anything: the topics that stay, whether a map of functionalities already
 * exists (so only new important files are planned) and those new files.
 */
function mapState(
  store: Store,
  digest: MapDigest,
  present: Set<string>,
): { live: ReturnType<Store['topics']['all']>; update: boolean; newFiles: string[] } {
  const live = store.topics.all().filter((t) => {
    if (t.status === 'dropped') return false;
    const files = store.topics.topicFiles(t.id);
    return !(files.length > 0 && files.every((f) => !present.has(f.rel)));
  });
  const update = live.length > 0;
  let newFiles: string[] = [];
  if (update) {
    const seen = new Set(readJsonList(store, 'map-seen'));
    const claimed = new Set(live.flatMap((t) => store.topics.topicFiles(t.id).map((f) => f.rel)));
    newFiles = digest.important.filter((rel) => !seen.has(rel) && !claimed.has(rel));
  }
  return { live, update, newFiles };
}

/**
 * The important files the planner has not looked at yet: none while there is no map (the first build is the user's to start). A file
 * the planner was offered is in `map-seen` whether or not it was given a functionality, so it is not reported again. This is the build's
 * own rule for calling the planner, so a build started because of these files always ends the reason for it.
 */
export function newImportantFiles(store: Store, digest: MapDigest): string[] {
  return mapState(store, digest, new Set(store.fileTable.fileIndexRows().map((r) => r.rel))).newFiles;
}

/** These files left the project with what was said of them: one that comes back is new. */
export function forgetImportant(store: Store, rels: ReadonlySet<string>): void {
  if (rels.size > 0)
    store.meta.set('map-seen', JSON.stringify(readJsonList(store, 'map-seen').filter((rel) => !rels.has(rel))));
}

/** Notes that these files have been looked at, so that they are no reason to build again. */
export function seeImportant(store: Store, rels: readonly string[]): void {
  if (rels.length > 0)
    store.meta.set('map-seen', JSON.stringify([...new Set([...readJsonList(store, 'map-seen'), ...rels])]));
}

import type { Store } from '../index/store';
import { MAX_TOPICS, splitChildrenOf } from './map';
import type { Topic, TopicFile } from '../model/topic';
import { dirOf, isTestPath } from '../model/paths';

// Every indexed file of code that is not a test belongs to a functionality, so that a writer is handed all of it (see flow-code.ts).
// Configuration files are placed only when the planner named them (in a functionality, or as settings files, which a page of their own
// is written from); this file never places one. Generated, vendored, minified and lockfile paths are never indexed (see
// index/file-policy.ts), so none reaches this rule. The map the planner hands in covers the important files; the rest is placed here,
// by the app, with no model call, in this order: the topic that owns the most files in the same folder; else in the nearest parent folder (the folders below it
// count, the project root does not, since it would take every file); else the topic of a file that imports it or that it imports;
// else a topic named "Other code". Test files stay outside: a writer may open them with its tools, and they are never handed over.

export const OTHER_CODE_ID = 'other-code';
const OTHER_CODE_TITLE = 'Other code';
const OTHER_CODE_SUMMARY = 'Files of code that no other functionality covers.';

export interface OwnableFile {
  rel: string;
  role: string;
}

/** The id with the highest count; a tie goes to the lower id, so the result does not depend on order. */
function best(counts: Map<string, number>): string | undefined {
  let top: string | undefined;
  for (const [id, n] of counts) {
    if (top === undefined || n > counts.get(top)! || (n === counts.get(top) && id < top)) top = id;
  }
  return top;
}

/**
 * The files to add to topics: every non-test file of role code that no topic owns, with the topic it goes to. The role of a
 * file given to an existing topic is `support`; a file given to Other code is `core` (a topic needs one entry or core file).
 * `imports` are edges between files, as paths. With `canMakeOther` false (the map already has the most topics it may have) a file
 * nothing places goes to the topic that owns the most files. Running it again with its own result added gives nothing.
 */
export function assignUnownedFiles(
  files: OwnableFile[],
  owned: TopicFile[],
  imports: Array<{ src: string; dst: string }>,
  o: { canMakeOther: boolean },
): TopicFile[] {
  const ownedRels = new Set<string>();
  const total = new Map<string, number>();
  for (const f of owned) {
    ownedRels.add(f.rel);
    total.set(f.topicId, (total.get(f.topicId) ?? 0) + 1);
  }
  /** Topic counts of the owned files directly in a folder, and in a folder with everything below it. */
  const direct = new Map<string, Map<string, number>>();
  const below = new Map<string, Map<string, number>>();
  const bump = (m: Map<string, Map<string, number>>, key: string, topicId: string): void => {
    const c = m.get(key) ?? new Map<string, number>();
    c.set(topicId, (c.get(topicId) ?? 0) + 1);
    m.set(key, c);
  };
  for (const f of owned) {
    const d = dirOf(f.rel);
    bump(direct, d, f.topicId);
    for (let at = d; at !== ''; at = dirOf(at)) bump(below, at, f.topicId);
  }

  const neighbours = new Map<string, Set<string>>();
  for (const e of imports) {
    if (e.src === e.dst) continue;
    (neighbours.get(e.src) ?? neighbours.set(e.src, new Set()).get(e.src)!).add(e.dst);
    (neighbours.get(e.dst) ?? neighbours.set(e.dst, new Set()).get(e.dst)!).add(e.src);
  }

  const todo = files
    .filter((f) => f.role === 'code' && !isTestPath(f.rel) && !ownedRels.has(f.rel))
    .map((f) => f.rel)
    .sort();
  const assigned = new Map<string, string>();

  const byFolder = (rel: string): string | undefined => {
    const d = dirOf(rel);
    const same = best(direct.get(d) ?? new Map());
    if (same !== undefined) return same;
    for (let at = dirOf(d); at !== ''; at = dirOf(at)) {
      const found = best(below.get(at) ?? new Map());
      if (found !== undefined) return found;
    }
    return undefined;
  };
  const topicOfOwned = new Map<string, string>();
  for (const f of owned)
    if (!topicOfOwned.has(f.rel) || f.topicId < topicOfOwned.get(f.rel)!) topicOfOwned.set(f.rel, f.topicId);
  const byImport = (rel: string): string | undefined => {
    const counts = new Map<string, number>();
    for (const n of neighbours.get(rel) ?? []) {
      const t = topicOfOwned.get(n) ?? assigned.get(n);
      if (t !== undefined) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return best(counts);
  };

  // First pass: folders, then imports of files that were already owned. Later passes: imports through files just placed.
  for (const rel of todo) {
    const t = byFolder(rel) ?? byImport(rel);
    if (t !== undefined) assigned.set(rel, t);
  }
  for (let again = true; again;) {
    again = false;
    for (const rel of todo) {
      if (assigned.has(rel)) continue;
      const t = byImport(rel);
      if (t !== undefined) {
        assigned.set(rel, t);
        again = true;
      }
    }
  }

  const biggest = best(total);
  return todo.flatMap((rel): TopicFile[] => {
    const t = assigned.get(rel);
    if (t !== undefined) return [{ topicId: t, rel, role: 'support' }];
    if (o.canMakeOther || biggest === undefined) return [{ topicId: OTHER_CODE_ID, rel, role: 'core' }];
    return [{ topicId: biggest, rel, role: 'support' }];
  });
}

/**
 * Gives every unowned file of code to a topic of the stored map, and stores the rows. Makes the Other code topic when
 * a file needs it and the map has room for one more topic. Returns the rows it placed; a second call places none.
 */
export function placeUnownedFiles(store: Store): TopicFile[] {
  const topics = store.topics.all().filter((t) => t.status !== 'dropped');
  if (topics.length === 0) return [];
  const owned = topics.flatMap((t) => store.topics.topicFiles(t.id));
  const rows = store.fileTable.fileIndexRows();
  const relOf = new Map(rows.map((r) => [r.id, r.rel] as const));
  const imports = store.imports.importEdges().flatMap((e) => {
    const src = relOf.get(Number(e.src));
    const dst = relOf.get(Number(e.dst));
    return src !== undefined && dst !== undefined ? [{ src, dst }] : [];
  });
  const hasOther = topics.some((t) => t.id === OTHER_CODE_ID);
  // The functionalities the app made by dividing a large one are not counted: the limit is on what the planner made.
  const made = splitChildrenOf(store);
  const add = assignUnownedFiles(rows, owned, imports, {
    canMakeOther: hasOther || topics.filter((t) => !made.has(t.id)).length < MAX_TOPICS,
  });
  if (add.length === 0) return [];
  const makes = !hasOther && add.some((f) => f.topicId === OTHER_CODE_ID);
  const other: Topic | undefined = makes
    ? {
        id: OTHER_CODE_ID,
        kind: 'functionality',
        parent: null,
        title: OTHER_CODE_TITLE,
        summary: OTHER_CODE_SUMMARY,
        importance: 2,
        aliases: [],
        depth: 0,
        status: 'planned',
        updatedAt: Date.now(),
      }
    : undefined;
  store.topics.addTopicFiles(add, other);
  return add;
}

/** placeUnownedFiles, as the number of files it placed. */
export const ownUnownedFiles = (store: Store): number => placeUnownedFiles(store).length;

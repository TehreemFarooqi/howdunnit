import type { Store } from '../../../brain/index/store';
import type { Topic, TopicEdge, TopicFile } from '../../../brain/model/topic';
import type { RefIndex } from '../../../brain/understand/page-text';
import { SYSTEM_FINAL_KEY } from './context';

// What the stages read back from the stored notes. One place, so a stage and the run that reports on it agree on what a topic with a page is.

/** The topics of the map that are not dropped. */
export const live = (store: Store): Topic[] => store.topics.all().filter((t) => t.status !== 'dropped');

/** The live topics as the map a writer is shown: id, title and summary. */
export const liveMap = (store: Store): Array<{ id: string; title: string; summary: string }> =>
  live(store).map((t) => ({ id: t.id, title: t.title, summary: t.summary }));

/** A topic whose page is stored, current or not. */
export const hasPage = (t: Topic): boolean => t.status === 'written' || t.status === 'stale';

/**
 * True when the system page still has to be written: some topic has a page and the system page is not final (never written, written
 * before a page changed, or tried and not handed in). The one rule the system stage writes by and the project's status reports by, so a
 * card cannot read Ready while the stage would still write.
 */
export const systemPagePending = (store: Store): boolean =>
  live(store).some(hasPage) && store.meta.get(SYSTEM_FINAL_KEY) !== '1';

export function coverageOf(store: Store): { claimed: number; total: number } | null {
  try {
    const v = JSON.parse(store.meta.get('map-coverage') ?? 'null') as { claimed?: unknown; total?: unknown } | null;
    return v && typeof v.claimed === 'number' && typeof v.total === 'number'
      ? { claimed: v.claimed, total: v.total }
      : null;
  } catch {
    return null;
  }
}

/** Everything stored for the map: topics (dropped ones included), their files and their edges. */
export function readMap(store: Store): { topics: Topic[]; files: TopicFile[]; edges: TopicEdge[] } {
  const topics = store.topics.all();
  const files = topics.flatMap((t) => store.topics.topicFiles(t.id));
  const seen = new Set<string>();
  const edges: TopicEdge[] = [];
  for (const t of topics) {
    for (const e of store.topics.topicEdges(t.id)) {
      const key = `${e.src}|${e.dst}|${e.kind}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push(e);
    }
  }
  return { topics, files, edges };
}

/** The indexed files and their line counts, and the lookup a page's sources are checked against. */
export function fileIndexOf(store: Store): { fileLines: Map<string, number>; index: RefIndex } {
  const fileLines = new Map(store.fileTable.fileIndexRows().map((r) => [r.rel, r.lines]));
  return { fileLines, index: { lines: (rel) => fileLines.get(rel), rels: () => fileLines.keys() } };
}

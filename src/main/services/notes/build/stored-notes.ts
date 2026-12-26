import type { Store } from '../../../brain/index/store';
import type { Topic, TopicEdge, TopicFile } from '../../../brain/model/topic';
import { SYSTEM_FINAL_KEY } from './context';

// What the stages read back from the stored notes. One place, so a stage and the run that reports on it agree on what a topic with a page is.

/** The topics of the map that are not dropped. */
export const live = (store: Store): Topic[] => store.topics.all().filter((t) => t.status !== 'dropped');

/** A topic whose page is stored, current or not. */
export const hasPage = (t: Topic): boolean => t.status === 'written' || t.status === 'stale';

/**
 * True while a preparation has something left to do that no page shows: a part of the guide or a chapter that never came, or
 * files that have no sentences or vectors for their present content. The preparation records it and the project's status
 * reports by it, so a card cannot read Ready while a continued preparation would still ask for something.
 */
export const systemPagePending = (store: Store): boolean =>
  live(store).some(hasPage) && (store.meta.get(SYSTEM_FINAL_KEY) !== '1' || store.entries.someUnread());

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

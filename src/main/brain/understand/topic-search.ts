import type { Store } from '../index/store';
import { fuseRanks } from '../retrieve/semantic';
import { NOTE_MATCH_FLOOR } from '../retrieve/notes';
import { isTopicPage } from './map';
import { NoteTree } from './tree';
import type { NoteNode } from '../model/note';

const SECTION_HITS = 100;
const MAX_TOPICS = 2;
const DEFAULT_IMPORTANCE = 3;

const usable = (n: NoteNode | undefined): n is NoteNode =>
  n !== undefined && n.status !== 'failed' && n.status !== 'dropped';

/**
 * The topic pages for a text, best first (`topicHits` is the first 2). The section matches of a topic's page are summed, as
 * `selectKnowledge` does for an answer, then weighted by the topic's importance (1 to 5, over 5), so a long side page
 * does not win on incidental words and a central topic is not outscored by an archive. May throw; callers decide what that means.
 */
export function topicRanking(store: Store, text: string): Array<{ id: string; title: string }> {
  const tree = new NoteTree(store);

  const owners = new Map<string, NoteNode | null>();
  const ownerOf = (noteId: string): NoteNode | null => {
    const cached = owners.get(noteId);
    if (cached !== undefined) return cached;
    const n = tree.node(noteId);
    const owner = usable(n) && isTopicPage(n.kind) ? n : null;
    owners.set(noteId, owner);
    return owner;
  };

  const sums = new Map<string, number>();
  const topicOf = new Map<string, NoteNode>();
  for (const h of store.notes.searchSections(text, SECTION_HITS)) {
    const owner = ownerOf(h.noteId);
    if (owner === null) continue;
    topicOf.set(owner.id, owner);
    sums.set(owner.id, (sums.get(owner.id) ?? 0) + Math.max(0, -h.score));
  }

  const importance = new Map(store.topics.all().map((t) => [t.id, t.importance] as const));
  const imp = (id: string): number => importance.get(id) ?? DEFAULT_IMPORTANCE;
  const scored = [...sums]
    .map(([id, sum]) => ({ id, weighted: (sum * imp(id)) / 5 }))
    .filter((s) => s.weighted > 0 && s.weighted >= NOTE_MATCH_FLOOR)
    .sort((a, b) => b.weighted - a.weighted || imp(b.id) - imp(a.id) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return scored.map((s) => ({ id: s.id, title: topicOf.get(s.id)!.title }));
}

/** The best 2 topic pages for a text, by keywords. See `topicRanking`. */
export function topicHits(store: Store, text: string): Array<{ id: string; title: string }> {
  return topicRanking(store, text).slice(0, MAX_TOPICS);
}

/**
 * The tracker's search with meaning: the keyword ranking and the ranking by meaning of the same text, fused by rank,
 * first 2. `semantic` is the result of `semanticTopics` for this text (ids, best first) or null; with null or an empty
 * list this is exactly `topicHits`. Ties in the fusion go to the higher importance, then id. An id in `semantic` that is
 * not a usable topic page is ignored. Titles come from the topic pages.
 */
export function fusedTopicHits(
  store: Store,
  text: string,
  semantic: readonly string[] | null,
): Array<{ id: string; title: string }> {
  if (semantic === null || semantic.length === 0) return topicHits(store, text);
  const titles = new Map<string, string>();
  for (const e of new NoteTree(store).catalogue())
    if (isTopicPage(e.kind) && e.status !== 'failed' && e.status !== 'dropped') titles.set(e.id, e.title);
  const semanticIds = semantic.filter((id) => titles.has(id));
  if (semanticIds.length === 0) return topicHits(store, text);
  const keyword = topicRanking(store, text);
  const importance = new Map(store.topics.all().map((t) => [t.id, t.importance] as const));
  const imp = (id: string): number => importance.get(id) ?? DEFAULT_IMPORTANCE;
  const tie = (a: string, b: string): number => imp(b) - imp(a) || (a < b ? -1 : a > b ? 1 : 0);
  return fuseRanks([semanticIds, keyword.map((k) => k.id)], tie)
    .slice(0, MAX_TOPICS)
    .map((id) => ({ id, title: titles.get(id)! }));
}

import type { Embedder } from '../embed/embedder';
import type { Store } from '../index/store';
import { sectionVectors, sectionVectorsComplete, sectionVectorsNamed } from '../understand/section-vectors';

export const RRF_K = 60;

/** One section of the notes as a single id: its page id and its section name, joined by a character no id or name holds. */
export const sectionKey = (noteId: string, section: string): string => `${noteId}\u0000${section}`;
/** The page id and the section name of a section key. */
export const splitSectionKey = (key: string): [string, string] => {
  const at = key.indexOf('\u0000');
  return at < 0 ? [key, ''] : [key.slice(0, at), key.slice(at + 1)];
};
const TIE_EPSILON = 1e-12;

const DEFAULT_IMPORTANCE = 3;
const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Reciprocal rank fusion. Each list is ids, best first. An id's score is the sum over the lists of 1 / (RRF_K + its
 * 1-based position); an id missing from a list gets nothing from it. Result: ids by score, highest first; equal scores
 * are ordered by `tieBreak` (default: id ascending). Duplicate ids inside one list count once, at their first position.
 */
export function fuseRanks(
  lists: ReadonlyArray<readonly string[]>,
  tieBreak: (a: string, b: string) => number = byId,
): string[] {
  const score = new Map<string, number>();
  for (const list of lists) {
    const seen = new Set<string>();
    let position = 0;
    for (const id of list) {
      if (seen.has(id)) continue;
      seen.add(id);
      position++;
      score.set(id, (score.get(id) ?? 0) + 1 / (RRF_K + position));
    }
  }
  // Scores that differ by less than this are equal: the same positions in different lists add up in a different order.
  return [...score.keys()].sort((a, b) => {
    const d = score.get(b)! - score.get(a)!;
    return Math.abs(d) < TIE_EPSILON ? tieBreak(a, b) : d;
  });
}

function dot(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) sum += a[i] * b[i];
  return sum;
}

/**
 * Topics by meaning, best first. For each query vector, a topic's score is the highest dot product between that vector
 * and any section vector the topic owns; with several query vectors a topic keeps its highest score over all of them.
 * Topics with a score > 0 only, highest first; equal scores by importance (higher first, default 3), then id.
 * `vectors` are the section vectors already decoded (from `sectionVectors`); absent, they are read here.
 */
export function denseTopicOrder(
  store: Store,
  model: string,
  queries: readonly Float32Array[],
  vectors?: ReadonlyArray<{ ownerId: string; vec: Float32Array }>,
): string[] {
  return denseOrder(
    store,
    queries,
    (vectors ?? sectionVectors(store, model)).map((s) => ({ unit: s.ownerId, topic: s.ownerId, vec: s.vec })),
  );
}

/** Units (a topic, or a page) by the best dot product of any of their vectors with any query; ties by the importance of the unit's topic, then id. */
function denseOrder(
  store: Store,
  queries: readonly Float32Array[],
  vectors: ReadonlyArray<{ unit: string; topic: string; vec: Float32Array }>,
): string[] {
  const best = new Map<string, number>();
  const topicOf = new Map<string, string>();
  for (const s of vectors) {
    topicOf.set(s.unit, s.topic);
    for (const q of queries) {
      const d = dot(q, s.vec);
      if (d > (best.get(s.unit) ?? -Infinity)) best.set(s.unit, d);
    }
  }
  const importance = new Map(store.topics.all().map((t) => [t.id, t.importance] as const));
  const imp = (unit: string): number => importance.get(topicOf.get(unit) ?? unit) ?? DEFAULT_IMPORTANCE;
  return [...best]
    .filter(([, score]) => score > 0)
    .sort((a, b) => b[1] - a[1] || imp(b[0]) - imp(a[0]) || byId(a[0], b[0]))
    .map(([unit]) => unit);
}

async function ranked(
  store: Store,
  embedder: Embedder,
  texts: readonly string[],
  order: (queries: Float32Array[]) => string[],
): Promise<string[] | null> {
  try {
    const withLetters = texts.filter((t) => /\p{L}/u.test(t));
    if (withLetters.length === 0 || !sectionVectorsComplete(store, embedder.model)) return null;
    const queries: Float32Array[] = [];
    for (const t of withLetters) queries.push(await embedder.embed(t, 'query'));
    // The vectors are decoded once, after the await, and ranked from that.
    return order(queries);
  } catch {
    return null;
  }
}

/**
 * The topics for these texts by meaning, best first, or null when it cannot be used: no text has letters, the vectors
 * are not complete for this index (`sectionVectorsComplete` false), or embedding fails. Each text is embedded as a
 * 'query'. Never throws. It awaits the embedder and then reads the store, so the caller keeps the store open across the await.
 * Used by the meeting's topic tracker; the answer path ranks sections (`semanticSections`).
 */
export function semanticTopics(store: Store, embedder: Embedder, texts: readonly string[]): Promise<string[] | null> {
  return ranked(store, embedder, texts, (queries) =>
    denseTopicOrder(store, embedder.model, queries, sectionVectors(store, embedder.model)),
  );
}

/**
 * The sections of the notes for these texts by meaning, best first, as `sectionKey`s: each section by its own vector (the
 * highest score over the texts), scores of 0 or less left out, equal scores by key. Null in the same cases as `semanticTopics`.
 * The answer path chooses sections from this list (`selectKnowledge`'s `semanticSections`).
 */
export function semanticSections(store: Store, embedder: Embedder, texts: readonly string[]): Promise<string[] | null> {
  return ranked(store, embedder, texts, (queries) => {
    const scored: Array<[string, number]> = [];
    for (const s of sectionVectorsNamed(store, embedder.model)) {
      let best = -Infinity;
      for (const q of queries) best = Math.max(best, dot(q, s.vec));
      if (best > 0) scored.push([sectionKey(s.noteId, s.section), best]);
    }
    return scored.sort((a, b) => b[1] - a[1] || byId(a[0], b[0])).map(([key]) => key);
  });
}

/** The pages of a list of section keys, each once, in the order of their first section: a page ranks by its best section. */
export function pagesOfSections(keys: readonly string[]): string[] {
  return [...new Set(keys.map((k) => splitSectionKey(k)[0]))];
}

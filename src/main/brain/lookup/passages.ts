import type { GuidePassage } from '../model/guide';
import { dot, idf } from './rank';
import { terms } from './words';

// The passages of the guide that go with a question: four orders (its words, its meaning, what was said before, the names of
// the pieces found for it) by rank, as many as the room holds, given in the guide's order.

/** The most characters of passages one question gets. */
export const PASSAGE_CHARS = 10_000;
/** Less room than this is not filled with a passage that happens to be short enough. */
const LEAST_ROOM = 300;
const WEIGHTS = { words: 1, meaning: 1, talk: 0.3, names: 0.6 };
const RANK_CONSTANT = 20;

/** What is embedded and counted for a passage: its heading and its text. */
export const passageText = (head: string, text: string): string => `${head}. ${text}`;

export interface Counted {
  words: ReadonlyMap<string, number>;
  length: number;
}

export function countWords(text: string): Counted {
  const words = new Map<string, number>();
  let length = 0;
  for (const w of terms(text)) {
    words.set(w, (words.get(w) ?? 0) + 1);
    length++;
  }
  return { words, length };
}

export interface PassageIndex {
  /** In guide order. */
  passages: ReadonlyArray<GuidePassage & Counted>;
  /** How many passages hold each word. */
  holding: ReadonlyMap<string, number>;
  average: number;
  /** One vector a passage, one after another; all zeros for one that has none. */
  vectors: Float32Array;
}

export function passageIndex(passages: ReadonlyArray<GuidePassage & Counted>, vectors: Float32Array): PassageIndex {
  const holding = new Map<string, number>();
  for (const p of passages) for (const w of p.words.keys()) holding.set(w, (holding.get(w) ?? 0) + 1);
  const average = passages.reduce((n, p) => n + p.length, 0) / (passages.length || 1);
  return { passages, holding, average, vectors };
}

export interface PassageQuery {
  question: string;
  vector: Float32Array | null;
  talkVector: Float32Array | null;
  /** Names of the pieces found for the question, the most telling first. */
  names: readonly string[];
  /** False for a passage that must not be given; asked only of those about to take room. */
  keep?(passage: number): boolean;
}

export function pickPassages(index: PassageIndex, q: PassageQuery, budget = PASSAGE_CHARS): number[] {
  const { passages, holding, average, vectors } = index;
  const scores = new Map<number, number>();
  const list = (of: (i: number) => number, weight: number): void => {
    passages
      .map((_, i) => [i, of(i)] as const)
      .filter(([, value]) => value > 0)
      .sort((x, y) => y[1] - x[1])
      .forEach(([i], rank) => scores.set(i, (scores.get(i) ?? 0) + weight / (RANK_CONSTANT + rank)));
  };
  const words = [...new Set(terms(q.question))];
  list((i) => {
    const p = passages[i];
    return words.reduce((n, w) => {
      const tf = p.words.get(w) ?? 0;
      if (tf === 0) return n;
      return (
        n + idf(passages.length, holding.get(w)!) * ((tf * 2.2) / (tf + 1.2 * (0.25 + (0.75 * p.length) / average)))
      );
    }, 0);
  }, WEIGHTS.words);
  const near = (vector: Float32Array, weight: number): void =>
    list((i) => dot(vector, vectors, i * vector.length), weight);
  if (q.vector) near(q.vector, WEIGHTS.meaning);
  if (q.talkVector) near(q.talkVector, WEIGHTS.talk);
  list((i) => q.names.reduce((n, x, at) => n + (passages[i].text.includes(x) ? 1 / (3 + at) : 0), 0), WEIGHTS.names);

  const out: number[] = [];
  let used = 0;
  for (const [i] of [...scores].sort((x, y) => y[1] - x[1])) {
    if (q.keep && !q.keep(i)) continue;
    const length = passages[i].text.length;
    if (used + length > budget) {
      if (budget - used < LEAST_ROOM) break;
      continue;
    }
    used += length;
    out.push(i);
  }
  return out.sort((x, y) => x - y);
}

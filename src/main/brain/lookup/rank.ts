// The order of the pieces for a question: by its words over several fields, by the meaning of what was written about them and
// of their own text, the three ranks fused; then a little for the other good pieces of the same file.

export const DIM = 384;
/** How much a match in each field counts: the text, its names, its path, what it stands in, what is said and asked about it. */
export const FIELD_WEIGHTS = [1, 1.5, 1.2, 1.5, 1.5, 1.5];
export const FIELDS = FIELD_WEIGHTS.length;
const SATURATION = 1.2;
const LENGTH_SHARE = 0.65;
/** The weights of the three orders: words, sentences and questions, the text's own meaning. */
const RANK_WEIGHTS = [1, 1, 0.7];
const RANK_CONSTANT = 60;
const RANKED = 1000;
const FILE_BOOST = 0.35;

/**
 * For each word the pieces that hold it and how strongly each does (saturated, between 0 and 1), all words in the same
 * two arrays: those of the word numbered `w` stand from `start[w]` to before `start[w + 1]`.
 */
export interface Postings {
  words: ReadonlyMap<string, number>;
  start: Int32Array;
  ids: Int32Array;
  weight: Float32Array;
}

/** What the ranking reads. A vector that is not there is all zeros and ranks nothing. */
export interface RankIndex {
  size: number;
  files: number;
  fileOf: Int32Array;
  post: Postings;
  /** One vector a piece, one after another. */
  textVectors: Float32Array;
  /** One vector a sentence or question, and the pieces each is about. */
  keyVectors: Float32Array;
  keyPieces: ReadonlyArray<readonly number[]>;
}

/**
 * The weight of a word in one piece: how often it stands in each field, against the field's length there and on average.
 * `counts` and `lengths` hold one number a field, from `at` on.
 */
export function wordWeight(
  counts: ArrayLike<number>,
  at: number,
  lengths: ArrayLike<number>,
  from: number,
  average: readonly number[],
): number {
  let x = 0;
  for (let f = 0; f < FIELDS; f++)
    if (counts[at + f] > 0)
      x += (FIELD_WEIGHTS[f] * counts[at + f]) / (1 - LENGTH_SHARE + (LENGTH_SHARE * lengths[from + f]) / average[f]);
  return x / (x + SATURATION);
}

export const idf = (pieces: number, holding: number): number =>
  Math.log(1 + (pieces - holding + 0.5) / (holding + 0.5));

export function dot(a: Float32Array, b: Float32Array, from: number): number {
  let s = 0;
  for (let i = 0; i < DIM; i++) s += a[i] * b[from + i];
  return s;
}

/** Each piece's score by the words alone. A word of the question counts at most twice. */
function byWords(index: RankIndex, words: readonly string[]): Float32Array {
  const counted = new Map<string, number>();
  for (const w of words) counted.set(w, (counted.get(w) ?? 0) + 1);
  const out = new Float32Array(index.size);
  for (const [word, times] of counted) {
    const posting = index.post.words.get(word);
    if (posting === undefined) continue;
    // A pair of words weighs as much as a word (the measured weight of pairs is 1).
    const [from, to] = [index.post.start[posting], index.post.start[posting + 1]];
    const weight = idf(index.size, to - from) * Math.min(2, times);
    for (let k = from; k < to; k++) out[index.post.ids[k]] += weight * index.post.weight[k];
  }
  return out;
}

/** The ids with a value above nothing, best first; equal values stay in the order of the ids, which is path then line. */
export function best(values: ArrayLike<number>, limit: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < values.length; i++) if (values[i] > 0) out.push(i);
  return out.sort((x, y) => values[y] - values[x] || x - y).slice(0, limit);
}

/** How near each sentence and question stands to a vector. In full precision: these numbers decide an order. */
export function keyScores(index: RankIndex, vector: Float32Array): Float64Array {
  const out = new Float64Array(index.keyPieces.length);
  for (let k = 0; k < out.length; k++) out[k] = dot(vector, index.keyVectors, k * DIM);
  return out;
}

/**
 * Every piece's score for a question: its words, and its vector when there is one. `keys` are the `keyScores` of that
 * vector, when at hand.
 */
export function score(
  index: RankIndex,
  words: readonly string[],
  vector: Float32Array | null,
  keys?: Float64Array,
): Float32Array {
  const lists: ArrayLike<number>[] = [byWords(index, words)];
  if (vector) {
    const said = new Float32Array(index.size).fill(-1);
    const near = keys ?? keyScores(index, vector);
    for (let k = 0; k < index.keyPieces.length; k++) {
      const s = near[k];
      for (const i of index.keyPieces[k]) if (s > said[i]) said[i] = s;
    }
    const own = new Float64Array(index.size);
    for (let i = 0; i < index.size; i++) own[i] = dot(vector, index.textVectors, i * DIM);
    lists.push(said, own);
  }
  const out = new Float32Array(index.size);
  lists.forEach((list, at) => {
    best(list, RANKED).forEach((i, rank) => {
      out[i] += RANK_WEIGHTS[at] / (RANK_CONSTANT + rank);
    });
  });
  let top = 1e-6;
  for (const s of out) if (s > top) top = s;
  for (let i = 0; i < out.length; i++) out[i] *= 3 / top;

  // The three best pieces of a file say something about all of it.
  const firsts = new Float64Array(index.files * 3);
  for (let i = 0; i < out.length; i++) {
    const at = index.fileOf[i] * 3;
    const s = out[i];
    if (s > firsts[at]) {
      firsts[at + 2] = firsts[at + 1];
      firsts[at + 1] = firsts[at];
      firsts[at] = s;
    } else if (s > firsts[at + 1]) {
      firsts[at + 2] = firsts[at + 1];
      firsts[at + 1] = s;
    } else if (s > firsts[at + 2]) firsts[at + 2] = s;
  }
  for (let i = 0; i < out.length; i++) {
    const at = index.fileOf[i] * 3;
    out[i] += (FILE_BOOST * (firsts[at] + firsts[at + 1] + firsts[at + 2])) / 3;
  }
  return out;
}

export interface Ranked {
  id: number;
  score: number;
  why: 'direct' | 'linked';
}

/** Every fourth place goes to a linked piece, so that links never push out a direct match; a piece stands once. */
export function interleave(direct: readonly Ranked[], linked: readonly Ranked[]): Ranked[] {
  const out: Ranked[] = [];
  const seen = new Set<number>();
  let a = 0;
  let z = 0;
  while (a < direct.length || z < linked.length) {
    const turn = (out.length + 1) % 4 === 0 && z < linked.length;
    const next = turn ? linked[z++] : a < direct.length ? direct[a++] : linked[z++];
    if (!seen.has(next.id)) {
      seen.add(next.id);
      out.push(next);
    }
  }
  return out;
}

const BLENDED = 700;

/** Several ranked lists as one: each has its share of the places, so that none can push another out. */
export function blend(lists: ReadonlyArray<readonly [readonly Ranked[], number]>): Ranked[] {
  const out: Ranked[] = [];
  const seen = new Set<number>();
  const at = lists.map(() => 0);
  const got = lists.map(() => 0);
  for (let n = 1; n < BLENDED; n++) {
    let chosen = -1;
    let most = -Infinity;
    lists.forEach(([list, share], i) => {
      if (at[i] < list.length && share > 0 && share * n - got[i] > most) {
        most = share * n - got[i];
        chosen = i;
      }
    });
    if (chosen < 0) break;
    got[chosen]++;
    const list = lists[chosen][0];
    let next = list[at[chosen]++];
    while (seen.has(next.id) && at[chosen] < list.length) next = list[at[chosen]++];
    if (!seen.has(next.id)) {
      seen.add(next.id);
      out.push(next);
    }
  }
  return out;
}

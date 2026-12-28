import type { Store } from '../index/store';
import type { GuidePassage } from '../model/guide';
import { behindOf, type Span, type Told } from './behind';
import { countsOf } from './counts';
import { LINK_KINDS } from './links';
import { loadProject, type Loaded, type LoadedPiece } from './load';
import { pickPassages } from './passages';
import { best, blend, DIM, dot, interleave, keyScores, score, type Ranked } from './rank';
import { Slicer } from './slicer';
import { wordsAndPairs } from './words';

// One project held in memory to be asked: a question in, the pieces, the passages of the guide and other places out. No
// model runs here, and finding pieces and passages reads nothing from the index or the disk after it is loaded; what is said
// about the history is read from the index when it is asked for.

/** A piece found for a question, the best first. */
export interface Hit extends LoadedPiece {
  score: number;
  /** Matched itself, or reached by a link from one that did. */
  why: 'direct' | 'linked';
}

/** A place whose sentence means something near the question, told by that sentence. */
export interface Place {
  rel: string;
  l0: number;
  l1: number;
  says: string;
}

export interface Question {
  question: string;
  /** The vector of the question; without one the lookup goes by words. */
  vector: Float32Array | null;
  /** What was said just before, the question's own words included: the last turns, joined. */
  talk?: { text: string; vector: Float32Array | null } | null;
}

/** How much of the answer's places what was said before gets; the question gets the rest. */
const TALK_SHARE = 0.2;
/** The most characters of the talk that are looked up, its end. */
export const TALK_CHARS = 900;
const DIRECT = 400;
/** The best direct pieces, which the links start from. */
const SEEDS = 12;
/** How much the pull of the links counts beside a linked piece's own score. */
const LINK_WEIGHT = 0.5;
/** The pieces whose names say which passages go with them. */
export const NAMING = 8;
const NAMES = 40;
const PLACES = 60;

export class Lookup {
  /** The `keyScores` of the vectors asked with: ranking the pieces and telling other places need the same ones. */
  private readonly near = new WeakMap<Float32Array, Float64Array>();
  /** True when at least one vector (piece, key or guide passage) is non-zero in this loaded project. */
  private readonly hasVectors: boolean;

  private constructor(
    private readonly loaded: Loaded,
    /** What the index said it was when this was loaded; another value means it changed since. */
    readonly stamp: string,
  ) {
    this.hasVectors =
      anyNonZero(loaded.rank.keyVectors) || anyNonZero(loaded.rank.textVectors) || anyNonZero(loaded.guide.vectors);
  }

  /** Loads a project's index into memory, giving the event loop back between turns of a few milliseconds. */
  static async load(store: Store, opts: { signal?: AbortSignal } = {}): Promise<Lookup> {
    opts.signal?.throwIfAborted();
    // Read first: a write while this loads leaves it with a stamp that is already old.
    const stamp = store.lookup.stamp();
    return new Lookup(await loadProject(store, new Slicer(opts.signal)), stamp);
  }

  /** The number of pieces that can be found. */
  get size(): number {
    return this.loaded.pieces.length;
  }

  private nearness(vector: Float32Array): Float64Array {
    let out = this.near.get(vector);
    if (!out) this.near.set(vector, (out = keyScores(this.loaded.rank, vector)));
    return out;
  }

  private rank(text: string, vector: Float32Array | null): Ranked[] {
    const { rank: index, links } = this.loaded;
    const both = wordsAndPairs(text);
    const words = [...both.words, ...both.pairs];
    const scores = score(index, words, vector, vector ? this.nearness(vector) : undefined);
    const direct: Ranked[] = best(scores, DIRECT).map((id) => ({ id, score: scores[id], why: 'direct' }));

    const seeds = direct.slice(0, SEEDS);
    const pull = new Map<number, number>();
    for (const kind of LINK_KINDS) {
      const found = links.step(kind, seeds, scores);
      let most = 1e-6;
      for (const w of found.values()) if (w > most) most = w;
      for (const [id, w] of found) pull.set(id, (pull.get(id) ?? 0) + (seeds[0].score * w) / most);
    }
    const started = new Set(seeds.map((s) => s.id));
    const linked: Ranked[] = [...pull]
      .filter(([id]) => !started.has(id))
      .map(([id, w]): Ranked => ({ id, score: w * LINK_WEIGHT + scores[id], why: 'linked' }))
      .sort((x, y) => y.score - x.score || x.id - y.id);
    return interleave(direct, linked);
  }

  find(q: Question): Hit[] {
    return this.withTalk(this.rank(q.question, q.vector), q);
  }

  /** `find` in two turns, the question's and the talk's, with the event loop given back between: for the main process. */
  async findInTurns(q: Question, slicer: Slicer): Promise<Hit[]> {
    const own = this.rank(q.question, q.vector);
    await slicer.pause();
    return this.withTalk(own, q);
  }

  private withTalk(found: Ranked[], q: Question): Hit[] {
    const talk = q.talk?.text.slice(-TALK_CHARS);
    if (talk)
      found = blend([
        [found, 1 - TALK_SHARE],
        [this.rank(talk, q.talk!.vector), TALK_SHARE],
      ]);
    return found.map((r) => ({ ...this.loaded.pieces[r.id], score: r.score, why: r.why }));
  }

  /** The passages of the guide for a question, in the guide's order. `hits` is what `find` gave for it, when at hand. */
  passages(
    q: Question,
    hits: readonly Hit[] = this.find(q),
    keep: (passage: GuidePassage) => boolean = () => true,
  ): GuidePassage[] {
    const names = new Set<string>();
    for (const h of hits.slice(0, NAMING)) {
      const file = h.rel.slice(h.rel.lastIndexOf('/') + 1).replace(/\.[a-z0-9]+$/i, '');
      for (const name of [file, ...h.names.join(' ').split(/[\s,]+/)]) if (name.length > 5) names.add(name);
    }
    const { guide } = this.loaded;
    return pickPassages(guide, {
      question: q.question,
      vector: q.vector,
      talkVector: q.talk?.text ? q.talk.vector : null,
      names: [...names].slice(0, NAMES),
      keep: (i) => keep(guide.passages[i]),
    }).map((i) => {
      const { noteId, chapter, head, text, order, files } = guide.passages[i];
      return { noteId, chapter, head, text, order, files };
    });
  }

  /**
   * Where the question's own words stand, in code, settings, tests and history. `store` is the index this was loaded from.
   */
  counts(store: Store, question: string, held: (rel: string) => boolean = () => true): string {
    return countsOf(this.loaded, store, question, held);
  }

  /** What was changed and decided about these lines, such as those of the pieces shown. */
  behind(store: Store, question: string, shown: readonly Span[]): Told[] {
    return behindOf(this.loaded, store, question, shown);
  }

  /**
   * The highest cosine similarity of `vector` against any loaded key, piece or guide passage vector, or null when this
   * project has no vectors loaded (callers then treat relevance as unknown rather than unrelated).
   */
  relevance(vector: Float32Array): number | null {
    if (!this.hasVectors) return null;
    let top = -1;
    const near = this.nearness(vector);
    for (let i = 0; i < near.length; i++) if (near[i] > top) top = near[i];
    const { rank, guide } = this.loaded;
    for (let i = 0; i < rank.size; i++) {
      const s = dot(vector, rank.textVectors, i * DIM);
      if (s > top) top = s;
    }
    for (let i = 0; i < guide.passages.length; i++) {
      const s = dot(vector, guide.vectors, i * DIM);
      if (s > top) top = s;
    }
    return top;
  }

  /** The places whose sentence or questions mean nearly the same as what was asked, best first, each place once. */
  places(q: Question): Place[] {
    const { vector } = q;
    if (!vector) return [];
    const { keys } = this.loaded;
    const near = this.nearness(vector);
    const found = new Map<string, Place & { score: number }>();
    keys.forEach((k, i) => {
      if (!k.vector) return;
      const s = near[i];
      const id = `${k.rel}:${k.l0}`;
      if (s > (found.get(id)?.score ?? -1)) found.set(id, { rel: k.rel, l0: k.l0, l1: k.l1, says: k.says, score: s });
    });
    return [...found.values()]
      .sort((x, y) => y.score - x.score || (x.rel < y.rel ? -1 : x.rel > y.rel ? 1 : x.l0 - y.l0))
      .slice(0, PLACES)
      .map(({ rel, l0, l1, says }) => ({ rel, l0, l1, says }));
  }
}

function anyNonZero(a: Float32Array): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== 0) return true;
  return false;
}

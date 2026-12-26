import { namedHits } from './named';
import { queryTerms, toFtsQuery } from './query';
import { PAST } from './select';
import { isWhyQuestion } from './why';
import { docHash } from '../index/store';
import { idf } from '../lookup/rank';
import { terms as termsOf } from '../lookup/words';
import type { RankedDoc } from '../index/store/lookup-rows';
import type { Store } from '../index/store';
import type { DocKind, SearchHit } from '../types';

// Ranking code and history together lets one crowd out the other; searching them separately and alternating finds the
// evidence for more questions (44 of 65 against 40 of 65 when it was measured).
// History (conversations, commits, memory notes) fills the lane of a "why" question; any other question gets the
// project lane alone, with the whole budget, plus a small supplement of its own (historySupplement). Every kind belongs to a lane, so a new kind can't silently drop out of answers.
const LANE: Record<DocKind, 'history' | 'project'> = {
  message: 'history',
  action: 'history',
  summary: 'history',
  title: 'history',
  commit: 'history',
  memory: 'history',
  decision: 'history',
  code: 'project',
  doc: 'project',
};
/** Decision records that lead the history lane of a "why" question. */
const MAX_DECISIONS = 5;
/**
 * A question that is not a "why" question also gets a small history supplement, in slots of its own (see historySupplement):
 * at most this many decision records and this many raw history hits (commits, conversations, memory notes).
 * Measured offline on 35 questions from 2 projects: the needed evidence was in the documents for 17 without these slots
 * and 25 with them, no question losing any, and answers that were weak without them got better.
 */
export const SUPPLEMENT_DECISIONS = 3;
export const SUPPLEMENT_HISTORY_HITS = 4;
// Decision hits asked of the search so that superseded records dropped for a present-tense question leave enough.
const SUPPLEMENT_DECISION_POOL = 8;
/** The history texts asked of each query, from which the slots are filled. */
const CANDIDATES = 40;
/** A question's words that are counted, and the most of a history text that is read for them. */
const ASKED = 32;
const READ_CHARS = 8_000;
/** How fast a word that stands again in a text stops counting. */
const REPEAT = 0.5;
const kinds = (lane: 'history' | 'project'): DocKind[] =>
  (Object.keys(LANE) as DocKind[]).filter((k) => LANE[k] === lane);

/** One of the two searches of the history a question makes: these kinds, and the most hits taken from them. */
interface HistoryAsk {
  kinds: DocKind[];
  k: number;
}

/** The first `k` of these documents that do not repeat the text of one before. */
function distinct(store: Store, ranked: readonly RankedDoc[], k: number): SearchHit[] {
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const row of ranked) {
    const hit = store.lookup.hit(row);
    if (!hit || seen.has(hit.hash)) continue;
    seen.add(hit.hash);
    out.push(hit);
    if (out.length === k) break;
  }
  return out;
}

/**
 * History documents for a question, ranked by the share of the question's word weight each holds, rare words weighing most.
 * One query of all words, ranked over texts of very different lengths, puts many short texts of the common words before the
 * one text of the rare word: so the candidates come from that query and from each of the two rarest words alone.
 *
 * The decision records and the rest of the history are searched apart, each with weights of its own. Both are served by the
 * same reads: a word is counted once, and the whole query is run over the history once.
 */
function searchHistory(store: Store, question: string, match: string, asks: readonly HistoryAsk[]): SearchHit[][] {
  const out: SearchHit[][] = asks.map(() => []);
  const totals = store.lookup.docsByKind();
  const sum = (counts: ReadonlyMap<string, number>, wanted: readonly DocKind[]): number =>
    wanted.reduce((n, kind) => n + (counts.get(kind) ?? 0), 0);
  if (asks.every((a) => sum(totals, a.kinds) === 0)) return out;
  const terms = queryTerms(question);
  const counted = terms.slice(0, ASKED).map((term) => ({ term, byKind: store.lookup.matchingByKind(`"${term}"`) }));
  const groups = asks.map((ask, at) => {
    const size = sum(totals, ask.kinds);
    // A word too common to be counted stands, for all that is known, in every text of these kinds.
    const held = counted
      .map((w) => ({ term: w.term, n: w.byKind ? sum(w.byKind, ask.kinds) : size }))
      .filter((w) => w.n > 0);
    const rarest = [...held].sort((a, b) => a.n - b.n).slice(0, 2);
    // With every word counted, none held means that nothing matches.
    const any = size > 0 && (held.length > 0 || terms.length > ASKED);
    return { ...ask, at, size, held, rarest, any, pool: Math.max(CANDIDATES, ask.k * 3) };
  });
  const wanted = groups.filter((g) => g.any);
  if (wanted.length === 0) return out;

  const ofGroup = (found: ReturnType<typeof store.lookup.ranked>, g: (typeof groups)[number]): RankedDoc[] =>
    g.kinds.includes('decision') ? found.decisions : found.others;
  const whole = store.lookup.ranked(
    match,
    wanted.flatMap((g) => g.kinds),
    Math.max(...wanted.map((g) => g.pool)) * 3,
  );
  // A word that both searches take for rare is searched once for both.
  const alone = new Map<string, ReturnType<typeof store.lookup.ranked>>();
  for (const term of new Set(wanted.flatMap((g) => g.rarest.map((w) => w.term)))) {
    const asking = wanted.filter((g) => g.rarest.some((w) => w.term === term));
    alone.set(
      term,
      store.lookup.ranked(
        `"${term}"`,
        asking.flatMap((g) => g.kinds),
        Math.max(...asking.map((g) => g.pool)),
      ),
    );
  }

  for (const g of wanted) {
    const found = new Map<string, SearchHit>();
    const first = distinct(store, ofGroup(whole, g).slice(0, g.pool * 3), g.pool);
    const single = g.rarest.flatMap((w) =>
      ofGroup(alone.get(w.term)!, g)
        .slice(0, g.pool)
        .flatMap((row) => store.lookup.hit(row) ?? []),
    );
    for (const hit of [...first, ...single]) {
      const hash = docHash(hit.text);
      const before = found.get(hash);
      if (!before || hit.ts > before.ts) found.set(hash, hit);
    }

    const weights = new Map<string, number>();
    for (const { term, n } of g.held)
      for (const word of termsOf(term)) weights.set(word, Math.max(weights.get(word) ?? 0, idf(g.size, n)));
    let total = 0;
    for (const w of weights.values()) total += w;
    const share = (text: string): number => {
      const counts = new Map<string, number>();
      for (const word of termsOf(text.slice(0, READ_CHARS)))
        if (weights.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
      let part = 0;
      for (const [word, n] of counts) part += (weights.get(word)! * n) / (n + REPEAT);
      return total > 0 ? part / total : 0;
    };
    // Texts that hold as much stay in the order of the search.
    out[g.at] = [...found.values()]
      .map((hit) => ({ hit, share: share(hit.text) }))
      .sort((a, b) => b.share - a.share)
      .slice(0, g.k)
      .map(({ hit: { id, kind, source, locator, ts, text, score } }) => ({
        id,
        kind,
        source,
        locator,
        ts,
        text,
        score,
      }));
  }
  return out;
}

/**
 * The best k documents for a question: session history and project files are ranked separately, then alternated.
 * A question that is not a "why" question searches project files only (see isWhyQuestion).
 * Text found in both lanes appears once, as its newest copy (as Store.search keeps duplicates).
 * `opts.kinds` limits the search to kinds the caller can use, so unusable hits never take a slot.
 * When the question names a file or a function that the project index holds (current file index only), that file's
 * chunks lead the list (at most three files) and the lookup below follows; `opts.named: false` gives the lookup alone.
 */
export function retrieve(
  store: Store,
  question: string,
  k: number,
  opts: { kinds?: ReadonlySet<DocKind>; named?: boolean } = {},
): SearchHit[] {
  const base = lookup(store, question, k, opts.kinds);
  if (opts.named === false || !store.fileTable.hasCurrentFileIndex()) return base;
  const lead = namedHits(store, question).filter((h) => !opts.kinds || opts.kinds.has(h.kind));
  if (lead.length === 0) return base;
  const out: SearchHit[] = [];
  const seen = new Set<string>();
  for (const hit of [...lead, ...base]) {
    const hash = docHash(hit.text);
    if (seen.has(hash)) continue;
    seen.add(hash);
    out.push(hit);
    if (out.length === k) break;
  }
  return out;
}

function lookup(store: Store, question: string, k: number, allowed: ReadonlySet<DocKind> | undefined): SearchHit[] {
  const match = toFtsQuery(question);
  if (!match) return [];
  const why = isWhyQuestion(question);
  const lanes = (['history', 'project'] as const).map((lane) => {
    if (lane === 'history' && !why) return [];
    const wanted = allowed ? kinds(lane).filter((kind) => allowed.has(kind)) : kinds(lane);
    if (wanted.length === 0) return [];
    if (lane === 'project') return store.docs.search(match, k, wanted);
    // For a "why" question the decision records that match lead the history lane, ahead of conversations and commits.
    const rest = wanted.filter((kind) => kind !== 'decision');
    return searchHistory(store, question, match, [
      { kinds: rest.length < wanted.length ? ['decision'] : [], k: MAX_DECISIONS },
      { kinds: rest, k },
    ]).flat();
  });
  const out: SearchHit[] = [];
  const at = new Map<string, number>();
  for (let i = 0; out.length < k && lanes.some((l) => i < l.length); i++) {
    for (const lane of lanes) {
      const hit = lane[i];
      if (!hit || out.length === k) continue;
      const hash = docHash(hit.text);
      const seen = at.get(hash);
      if (seen === undefined) {
        at.set(hash, out.length);
        out.push(hit);
      } else if (hit.ts > out[seen].ts) out[seen] = hit;
    }
  }
  return out;
}

/**
 * History for a question that is not a "why" question: up to SUPPLEMENT_DECISIONS decision records, then up to
 * SUPPLEMENT_HISTORY_HITS raw history hits, best first (searchHistory, nothing else). A superseded decision record
 * is included only when the question is about the past (PAST). Empty for a "why" question, whose history lane is
 * `retrieve`'s own. These hits never take a slot of the project lane: the caller packs them within their own budget.
 */
export function historySupplement(store: Store, question: string, allowed?: ReadonlySet<DocKind>): SearchHit[] {
  if (isWhyQuestion(question)) return [];
  const match = toFtsQuery(question);
  if (!match) return [];
  const wanted = kinds('history').filter((kind) => !allowed || allowed.has(kind));
  const rest = wanted.filter((kind) => kind !== 'decision');
  const past = PAST.test(question);
  const [found, raw] = searchHistory(store, question, match, [
    { kinds: wanted.includes('decision') ? ['decision'] : [], k: SUPPLEMENT_DECISION_POOL },
    { kinds: rest, k: SUPPLEMENT_HISTORY_HITS },
  ]);
  const decisions = found
    .filter((h) => past || store.decisions.get(h.locator)?.status !== 'superseded')
    .slice(0, SUPPLEMENT_DECISIONS);
  return [...decisions, ...raw];
}

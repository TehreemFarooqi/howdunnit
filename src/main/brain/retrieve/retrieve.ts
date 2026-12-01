import { namedHits } from './named';
import { toFtsQuery } from './query';
import { PAST } from './select';
import { isWhyQuestion } from './why';
import { docHash } from '../index/store';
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
const kinds = (lane: 'history' | 'project'): DocKind[] =>
  (Object.keys(LANE) as DocKind[]).filter((k) => LANE[k] === lane);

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
    return [
      ...(rest.length < wanted.length ? store.docs.search(match, MAX_DECISIONS, ['decision']) : []),
      ...(rest.length > 0 ? store.docs.search(match, k, rest) : []),
    ];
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
 * SUPPLEMENT_HISTORY_HITS raw history hits, best first (two FTS queries, nothing else). A superseded decision record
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
  const decisions = wanted.includes('decision')
    ? store.docs
        .search(match, SUPPLEMENT_DECISION_POOL, ['decision'])
        .filter((h) => past || store.decisions.get(h.locator)?.status !== 'superseded')
        .slice(0, SUPPLEMENT_DECISIONS)
    : [];
  const raw = rest.length > 0 ? store.docs.search(match, SUPPLEMENT_HISTORY_HITS, rest) : [];
  return [...decisions, ...raw];
}

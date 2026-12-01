import type { Episode } from '../../model/episode';
import { QUOTE_CHARS } from '../../model/decision';
import { normaliseQuote } from './parse';
import { contentWords } from './words';

// ---- Finding the source's own words for a quote ----

export type QuoteRule = 'exact' | 'formatting' | 'ellipsis' | 'nearExact' | 'paraphrase';
/** Where in the source text the words for a quote are, and which rule found them. */
export interface QuoteHit {
  from: number;
  to: number;
  rule: QuoteRule;
}

/** A text folded for comparison, with the span of the original text each folded character came from. */
interface Folded {
  s: string;
  start: number[];
  end: number[];
}

const FOLD_DROPPED = new Set(['*', '`']);
const WORD_CHAR = /[\p{L}\p{N}]/u;

/** Case folded; emphasis marks and backticks removed; whitespace runs and line breaks as one space; curly quotes and long dashes plain. An underscore goes only as an emphasis mark around a word, never inside an identifier. */
function fold(text: string): Folded {
  let s = '';
  const start: number[] = [];
  const end: number[] = [];
  let at = 0;
  for (const ch of text) {
    const from = at;
    at += ch.length;
    if (FOLD_DROPPED.has(ch)) continue;
    if (ch === '_') {
      const before = from > 0 ? [...text.slice(Math.max(0, from - 2), from)].pop() : undefined;
      const after = text[at] === undefined ? undefined : String.fromCodePoint(text.codePointAt(at) as number);
      const inside = before !== undefined && after !== undefined && WORD_CHAR.test(before) && WORD_CHAR.test(after);
      if (!inside) continue;
    }
    let out: string;
    if (/\s/u.test(ch)) {
      if (s.length === 0) continue;
      if (s.endsWith(' ')) {
        end[end.length - 1] = at;
        continue;
      }
      out = ' ';
    } else if ('‘’‚‛'.includes(ch)) out = "'";
    else if ('“”„‟'.includes(ch)) out = '"';
    else if ('–—―‒'.includes(ch)) out = '-';
    else out = ch.toLowerCase();
    s += out;
    for (let k = 0; k < out.length; k++) {
      start.push(from);
      end.push(at);
    }
  }
  return { s, start, end };
}

const foldedNeedle = (quote: string): string => fold(quote).s.trim();

interface Sentence {
  from: number;
  to: number;
}

/** A line that is code or a list item, which is one sentence whatever it holds. */
const codeOrList = (line: string): boolean =>
  /^(?:\t| {4})/.test(line) || /^\s*(?:[-*+]|\d+[.)])\s/.test(line) || /^\s*```/.test(line);

/** Sentences of a text: split at ".", "!" or "?" followed by whitespace and at line breaks; a code or list line is its own sentence. */
function sentencesOf(text: string): Sentence[] {
  const out: Sentence[] = [];
  for (const m of text.matchAll(/[^\r\n]+/g)) {
    const line = m[0];
    const body = line.trim();
    if (!body) continue;
    const base = (m.index ?? 0) + (line.length - line.trimStart().length);
    if (codeOrList(line)) {
      out.push({ from: base, to: base + body.length });
      continue;
    }
    let s = 0;
    for (const p of body.matchAll(/[.!?]+(?=\s)/g)) {
      const e = (p.index ?? 0) + p[0].length;
      if (e <= s) continue;
      out.push({ from: base + s, to: base + e });
      s = e;
      while (s < body.length && /\s/.test(body[s])) s++;
    }
    if (s < body.length) out.push({ from: base + s, to: base + body.length });
  }
  return out;
}

/** What is worked out once for one ref's source text. */
export interface Source {
  text: string;
  folded: Folded;
  normal: string;
  sentences: Sentence[];
  words: Array<Set<string>>;
}
const sourceOf = (text: string): Source => {
  const sentences = sentencesOf(text);
  return {
    text,
    folded: fold(text),
    normal: normaliseQuote(text),
    sentences,
    words: sentences.map((s) => contentWords(text.slice(s.from, s.to))),
  };
};

const ELLIPSIS = /\.{3,}|…/;
const ELLIPSIS_PART_MIN = 12;
const NEAR_EXACT_MIN_WORDS = 6;
export const NEAR_EXACT_SHARE = 0.9;
export const PARAPHRASE_SHARE = 0.6;
export const PARAPHRASE_MIN_WORDS = 4;
/** The most DP cells one near-exact search may fill: a bound on the time a long quote and a long source can take. */
const NEAR_EXACT_WORK = 3_000_000;

const NEGATION_WORDS = new Set([
  'not',
  'no',
  'never',
  'cannot',
  'nor',
  'neither',
  'none',
  'nothing',
  'nobody',
  'nowhere',
  'without',
  'instead',
  'rather',
]);

/** True when a text holds a negation or contrast word: not, no, never, cannot, nor, neither, none, nothing, nobody, nowhere, without, instead, rather, or any word ending in n't. */
export function hasNegation(text: string): boolean {
  for (const t of text
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .match(/[\p{L}\p{N}']+/gu) ?? [])
    if (NEGATION_WORDS.has(t) || t.endsWith("n't")) return true;
  return false;
}

/** False when `claim` holds a negation or contrast word and `passage` holds none: the passage could say the opposite. */
export function keepsNegation(claim: string, passage: string): boolean {
  return !hasNegation(claim) || hasNegation(passage);
}

/** Words (letters and digits) of a folded text with the span each covers in it. */
function wordSpans(s: string): Array<{ w: string; from: number; to: number }> {
  return [...s.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    w: m[0],
    from: m.index ?? 0,
    to: (m.index ?? 0) + m[0].length,
  }));
}

const originalSpan = (f: Folded, from: number, to: number): { from: number; to: number } => ({
  from: f.start[from],
  to: f.end[to - 1],
});

/** Every part of the quote around "..." or "…" that is at least 12 characters, found in order. */
function ellipsisHit(src: Source, quote: string): { from: number; to: number } | null {
  if (!ELLIPSIS.test(quote)) return null;
  const parts = quote
    .split(/\.{3,}|…/)
    .map(foldedNeedle)
    .filter((p) => p.length >= ELLIPSIS_PART_MIN);
  if (parts.length === 0) return null;
  let at = 0;
  let first: { from: number; to: number } | undefined;
  let last: { from: number; to: number } | undefined;
  for (const p of parts) {
    const i = src.folded.s.indexOf(p, at);
    if (i < 0) return null;
    last = originalSpan(src.folded, i, i + p.length);
    first ??= last;
    at = i + p.length;
  }
  if (!first || !last) return null;
  const span = { from: first.from, to: last.to };
  // A span too long to store is cut to its first part: still the source's own words.
  return span.to - span.from <= QUOTE_CHARS ? span : first;
}

/** The stretch of source words that holds at least 90% of the quote's words in the same order, for a quote of six words or more. */
function nearExactHit(src: Source, quote: string): { from: number; to: number } | null {
  // A quote longer than the cap cannot be stored whole, so only its first QUOTE_CHARS are searched for.
  const cut = quote.slice(0, QUOTE_CHARS);
  const q = wordSpans(foldedNeedle(cut)).map((x) => x.w);
  const n = q.length;
  if (n < NEAR_EXACT_MIN_WORDS) return null;
  const need = Math.ceil(n * NEAR_EXACT_SHARE - 1e-9);
  const slack = n - need;
  const width = n + slack + 2;
  const starts = new Set(q.slice(0, slack + 1));
  const bag = new Map<string, number>();
  for (const w of q) bag.set(w, (bag.get(w) ?? 0) + 1);
  const negated = hasNegation(cut);
  const words = wordSpans(src.folded.s);
  let best: { total: number; from: number; to: number } | null = null;
  let work = 0;
  for (let i = 0; i < words.length; i++) {
    if (!starts.has(words[i].w)) continue;
    const win = words.slice(i, i + width);
    // Cheap test first: the window must hold enough of the quote's words at all, in any order.
    const left = new Map(bag);
    let shared = 0;
    for (const x of win) {
      const c = left.get(x.w);
      if (c) {
        left.set(x.w, c - 1);
        shared++;
      }
    }
    if (shared < need) continue;
    work += n * win.length;
    if (work > NEAR_EXACT_WORK) break;
    // Longest common subsequence of the quote's words and this window's.
    const table: Int16Array[] = Array.from({ length: n + 1 }, () => new Int16Array(win.length + 1));
    for (let a = 1; a <= n; a++) {
      for (let b = 1; b <= win.length; b++) {
        table[a][b] = q[a - 1] === win[b - 1].w ? table[a - 1][b - 1] + 1 : Math.max(table[a - 1][b], table[a][b - 1]);
      }
    }
    const total = table[n][win.length];
    if (total < need || (best && total <= best.total)) continue;
    let b = 1;
    while (table[n][b] < total) b++;
    // A stretch that lacks a "not" (or "never", "without", "instead") the quote has can say the opposite.
    if (negated) {
      const span = originalSpan(src.folded, words[i].from, words[i + b - 1].to);
      if (!hasNegation(src.text.slice(span.from, span.to))) continue;
    }
    best = { total, from: i, to: i + b };
  }
  if (!best) return null;
  return originalSpan(src.folded, words[best.from].from, words[best.to - 1].to);
}

/** The sentence, or two consecutive sentences, of the source that hold the most of the quote's content words (at least 60%, and at least 4). */
function paraphraseHit(src: Source, quote: string): { from: number; to: number } | null {
  // Prose only: a single run of letters such as a joined identifier is not a paraphrase of anything.
  const cut = quote.slice(0, QUOTE_CHARS);
  if (cut.trim().split(/\s+/).length < PARAPHRASE_MIN_WORDS) return null;
  const q = contentWords(cut);
  if (q.size < PARAPHRASE_MIN_WORDS) return null;
  const negated = hasNegation(cut);
  const found: { share: number; matched: number; from: number; to: number }[] = [];
  const consider = (from: number, to: number, words: Array<Set<string>>): void => {
    if (to - from > QUOTE_CHARS) return;
    // A sentence that lacks a "not" (or "never", "without", "instead") the quote has can say the opposite.
    if (negated && !hasNegation(src.text.slice(from, to))) return;
    const have = new Set<string>();
    for (const w of words) for (const x of w) have.add(x);
    let matched = 0;
    for (const w of q) if (have.has(w)) matched++;
    const share = matched / q.size;
    const best = found[0];
    if (!best || share > best.share || (share === best.share && to - from < best.to - best.from))
      found[0] = { share, matched, from, to };
  };
  for (let i = 0; i < src.sentences.length; i++) {
    consider(src.sentences[i].from, src.sentences[i].to, [src.words[i]]);
    if (i + 1 < src.sentences.length)
      consider(src.sentences[i].from, src.sentences[i + 1].to, [src.words[i], src.words[i + 1]]);
  }
  const best = found[0];
  return best && best.share >= PARAPHRASE_SHARE && best.matched >= PARAPHRASE_MIN_WORDS
    ? { from: best.from, to: best.to }
    : null;
}

export function findIn(src: Source, quote: string): QuoteHit | null {
  const needle = foldedNeedle(quote);
  if (needle.length === 0) return null;
  const i = src.folded.s.indexOf(needle);
  if (i >= 0) {
    const span = originalSpan(src.folded, i, i + needle.length);
    return { ...span, rule: src.normal.includes(normaliseQuote(quote)) ? 'exact' : 'formatting' };
  }
  const ellipsis = ellipsisHit(src, quote);
  if (ellipsis) return { ...ellipsis, rule: 'ellipsis' };
  const near = nearExactHit(src, quote);
  if (near) return { ...near, rule: 'nearExact' };
  const para = paraphraseHit(src, quote);
  return para ? { ...para, rule: 'paraphrase' } : null;
}

/**
 * Where the source's own words for a quote are, trying in order: the quote word for word after folding case, emphasis
 * marks, backticks, whitespace, curly quotes and long dashes; its parts around an ellipsis, in order; the stretch of
 * source words sharing 90% of its words in order (six words or more); the sentence or two sentences holding 60% of its
 * content words (at least 4). Null when none finds it. What is stored is always cut from `source` at the span returned.
 */
export function findQuote(source: string, quote: string): QuoteHit | null {
  return findIn(sourceOf(source), quote);
}

const sourceCache = new WeakMap<object, Map<string, Source>>();
/** The prepared source text of one ref, worked out once per episode. */
export function sourceFor(episode: Episode, ref: string): Source {
  let byRef = sourceCache.get(episode.refs);
  if (!byRef) {
    byRef = new Map();
    sourceCache.set(episode.refs, byRef);
  }
  let src = byRef.get(ref);
  if (!src) {
    src = sourceOf(episode.refs[ref]);
    byRef.set(ref, src);
  }
  return src;
}

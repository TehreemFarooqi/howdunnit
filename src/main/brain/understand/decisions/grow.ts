import { hasNegation, type Source } from './quote-find';

/** The most characters of source read around one quote when judging a replacement. */
export const CONTEXT_CHARS = 600;
/** The most characters of a passage: the sentences around a quote that its stored quote may grow into. */
export const PASSAGE_CHARS = 800;
/** The most characters a grown quote may have. */
export const GROWN_QUOTE_CHARS = 600;

/** The first and last sentence (by index) that hold the span, or null for a source without sentences. */
function sentenceRange(src: Source, from: number, to: number): { a: number; b: number } | null {
  const s = src.sentences;
  if (s.length === 0) return null;
  let a = 0;
  while (a + 1 < s.length && s[a + 1].from <= from) a++;
  let b = a;
  while (b + 1 < s.length && s[b + 1].from < to) b++;
  return { a, b };
}

/** The sentence or sentences of the source that hold the span, from the previous sentence end to the next, at most 600 characters. */
function contextRange(src: Source, from: number, to: number): { start: number; stop: number } {
  const r = sentenceRange(src, from, to);
  if (!r) return { start: from, stop: to };
  const s = src.sentences;
  let start = s[r.a].from;
  let stop = s[r.b].to;
  if (stop - start > CONTEXT_CHARS) {
    const extra = Math.max(0, CONTEXT_CHARS - (to - from));
    start = Math.max(start, from - Math.floor(extra / 2));
    stop = Math.min(stop, start + CONTEXT_CHARS);
    start = Math.max(s[r.a].from, stop - CONTEXT_CHARS);
  }
  return { start, stop };
}

export const contextOf = (src: Source, from: number, to: number): string => {
  const c = contextRange(src, from, to);
  return src.text.slice(c.start, c.stop);
};

/**
 * The passage of a span: the sentences that hold it, then whole neighbouring sentences added one at a time (the previous
 * first, then the next, alternating) while the whole stays within PASSAGE_CHARS. A side that has no sentence left or
 * whose next sentence does not fit is left out and the other side goes on. When the sentences holding the span are
 * already longer than that, the passage is the context cut.
 */
function passageOf(src: Source, from: number, to: number): { start: number; stop: number } {
  const r = sentenceRange(src, from, to);
  if (!r) return { start: from, stop: to };
  const s = src.sentences;
  if (s[r.b].to - s[r.a].from > PASSAGE_CHARS) return contextRange(src, from, to);
  let lo = r.a;
  let hi = r.b;
  let blockedPrev = false;
  let blockedNext = false;
  let turnPrev = true;
  while (!(blockedPrev && blockedNext)) {
    if (turnPrev && !blockedPrev) {
      if (lo > 0 && s[hi].to - s[lo - 1].from <= PASSAGE_CHARS) lo--;
      else blockedPrev = true;
    } else if (!turnPrev && !blockedNext) {
      if (hi + 1 < s.length && s[hi + 1].to - s[lo].from <= PASSAGE_CHARS) hi++;
      else blockedNext = true;
    }
    turnPrev = !turnPrev;
  }
  return { start: s[lo].from, stop: s[hi].to };
}

/** A stored quote that can be widened: a span of one ref's source, cut from it, and the passage it may grow into. */
export interface Piece {
  ref: string;
  src: Source;
  from: number;
  to: number;
  quote: string;
  grown: boolean;
  /** The passage of the original quote, computed once. */
  passage: { start: number; stop: number };
  /** The sentences holding the original quote; -1 for a source without sentences. */
  lo: number;
  hi: number;
  snapped: boolean;
  /** The quote as it was found, before any growth. */
  found: string;
}

export function pieceOf(ref: string, src: Source, span: { quote: string; from: number; to: number }): Piece {
  const r = sentenceRange(src, span.from, span.to);
  return {
    ref,
    src,
    ...span,
    grown: false,
    passage: passageOf(src, span.from, span.to),
    lo: r?.a ?? -1,
    hi: r?.b ?? -1,
    snapped: false,
    found: span.quote,
  };
}

function setSpan(p: Piece, from: number, to: number): void {
  p.from = from;
  p.to = to;
  p.quote = p.src.text.slice(from, to);
  p.grown = true;
}

/** The span the item would have widened to the whole sentences that hold it, or null when that does not fit the passage and the grown cap. Changes nothing. */
function snapSpan(p: Piece): { from: number; to: number } | null {
  if (p.lo < 0) return null;
  const s = p.src.sentences;
  const from = Math.min(p.from, s[p.lo].from);
  const to = Math.max(p.to, s[p.hi].to);
  if (from < p.passage.start || to > p.passage.stop || to - from > GROWN_QUOTE_CHARS) return null;
  return { from, to };
}

/** Widens the span to the whole sentences that hold it. False when that does not fit the passage and the grown cap: the quote then cannot grow at all. */
function snap(p: Piece): boolean {
  if (p.snapped) return true;
  const span = snapSpan(p);
  if (!span) return false;
  p.snapped = true;
  if (span.from !== p.from || span.to !== p.to) setSpan(p, span.from, span.to);
  return true;
}

const canGrowPrev = (p: Piece): boolean =>
  p.lo > 0 &&
  p.src.sentences[p.lo - 1].from >= p.passage.start &&
  p.to - p.src.sentences[p.lo - 1].from <= GROWN_QUOTE_CHARS;
const canGrowNext = (p: Piece): boolean =>
  p.hi + 1 < p.src.sentences.length &&
  p.src.sentences[p.hi + 1].to <= p.passage.stop &&
  p.src.sentences[p.hi + 1].to - p.from <= GROWN_QUOTE_CHARS;
const takePrev = (p: Piece): void => {
  p.lo--;
  setSpan(p, p.src.sentences[p.lo].from, p.to);
};
const takeNext = (p: Piece): void => {
  p.hi++;
  setSpan(p, p.from, p.src.sentences[p.hi].to);
};

/**
 * Widens a quote one whole neighbouring sentence at a time, inside its passage and the grown cap, always on the side whose
 * sentence adds more of the wanted words (`gain`; the previous sentence on a tie), until `done()`. It first widens the
 * quote to the whole sentences that hold it. Stops when neither side adds a wanted word. True when `done()` holds.
 */
export function growPiece(p: Piece, gain: (sentenceWords: Set<string>) => number, done: () => boolean): boolean {
  if (done()) return true;
  if (!snap(p)) return false;
  if (done()) return true;
  for (;;) {
    const gp = canGrowPrev(p) ? gain(p.src.words[p.lo - 1]) : -1;
    const gn = canGrowNext(p) ? gain(p.src.words[p.hi + 1]) : -1;
    if (gp <= 0 && gn <= 0) return false;
    if (gp >= gn) takePrev(p);
    else takeNext(p);
    if (done()) return true;
  }
}

/**
 * Widens a quote towards the nearest neighbouring sentence that holds a negation word (the nearer side first, the previous
 * on a tie), inside the passage and the grown cap, taking the sentences in between. True when `done()` holds.
 */
export function growToNegation(p: Piece, done: () => boolean): boolean {
  if (done()) return true;
  const span = snapSpan(p);
  if (!span) return false;
  const s = p.src.sentences;
  const negated = (i: number): boolean => hasNegation(p.src.text.slice(s[i].from, s[i].to));
  // Whether a negation is within reach is found first, from where the item would stand once snapped; the item is not touched until it is.
  const ownGain = (span.from !== p.from || span.to !== p.to) && hasNegation(p.src.text.slice(span.from, span.to));
  let prev = -1;
  for (let k = p.lo - 1; k >= 0 && s[k].from >= p.passage.start && span.to - s[k].from <= GROWN_QUOTE_CHARS; k--) {
    if (negated(k)) {
      prev = k;
      break;
    }
  }
  let next = -1;
  for (let k = p.hi + 1; k < s.length && s[k].to <= p.passage.stop && s[k].to - span.from <= GROWN_QUOTE_CHARS; k++) {
    if (negated(k)) {
      next = k;
      break;
    }
  }
  if (!ownGain && prev < 0 && next < 0) return false;
  snap(p);
  if (done()) return true;
  if (prev < 0 && next < 0) return false;
  if (next < 0 || (prev >= 0 && p.lo - prev <= next - p.hi)) {
    while (p.lo > prev) takePrev(p);
  } else {
    while (p.hi < next) takeNext(p);
  }
  return done();
}

/** How many of the wanted words a sentence holds that the text so far does not. */
export const gainOf =
  (wanted: Set<string>, held: () => Set<string>) =>
  (sentenceWords: Set<string>): number => {
    const have = held();
    let n = 0;
    for (const w of wanted) if (sentenceWords.has(w) && !have.has(w)) n++;
    return n;
  };

/**
 * Items of one ref whose spans overlap or touch (only whitespace between), when one of them was grown (or is the reason's
 * quote), become one item cut from the source, but only when the merged span is at most GROWN_QUOTE_CHARS: otherwise both stay.
 */
export function mergeGrown(pieces: Piece[], reason?: Piece): Piece[] {
  const out = [...pieces];
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < out.length && !changed; i++) {
      for (let j = i + 1; j < out.length && !changed; j++) {
        const a = out[i];
        const b = out[j];
        if (a.ref !== b.ref || !(a.grown || b.grown || a === reason || b === reason)) continue;
        const [first, second] = a.from <= b.from ? [a, b] : [b, a];
        if (second.from > first.to && a.src.text.slice(first.to, second.from).trim() !== '') continue;
        if (Math.max(a.to, b.to) - Math.min(a.from, b.from) > GROWN_QUOTE_CHARS) continue;
        setSpan(a, Math.min(a.from, b.from), Math.max(a.to, b.to));
        out.splice(j, 1);
        changed = true;
      }
    }
  }
  return out;
}

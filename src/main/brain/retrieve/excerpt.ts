import { splitCamel } from '../model/text';

/** The mark on a line of its own where text was left out before or after an excerpt. */
export const CUT_MARK = '[...]';
const MARK_COST = 2 * (CUT_MARK.length + 1);
const MIN_WINDOW = 20;

interface Token {
  start: number;
  end: number;
  terms: string[];
}

/** Words of the text that are one of the question's terms, or contain one as an identifier part, with the terms they match. */
function matchingTokens(text: string, terms: ReadonlySet<string>): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(/[A-Za-z0-9_]+/g)) {
    const word = m[0];
    const found = new Set<string>();
    for (const part of [word, ...word.split('_'), ...splitCamel(word)]) {
      const t = part.toLowerCase();
      if (terms.has(t)) found.add(t);
    }
    if (found.size > 0) out.push({ start: m.index, end: m.index + word.length, terms: [...found] });
  }
  return out;
}

/**
 * The part of `text` that bears on the question, at most `maxChars` long with its marks. The window is the one holding
 * the most distinct question terms (ties go to the earlier window; no match at all gives the start), moved back to the start
 * of its line or sentence and cut at the end of a line, sentence or word, with CUT_MARK on a line of its own where text is
 * left out. Deterministic: no model, no embedding. A text that fits is returned as it is.
 */
export function excerptAround(text: string, terms: readonly string[], maxChars: number): string {
  if (text.length <= maxChars) return text;
  const w = Math.max(maxChars - MARK_COST, MIN_WINDOW);
  const tokens = matchingTokens(text, new Set(terms));
  const snapStart = (c: number): number => {
    if (c <= 0) return 0;
    const line = text.lastIndexOf('\n', c - 1) + 1;
    if (c - line <= w / 3) return line;
    const from = Math.max(0, c - Math.floor(w / 3));
    const dot = text.lastIndexOf('. ', c - 1);
    return dot >= from && dot + 2 <= c ? dot + 2 : c;
  };
  const snapEnd = (s: number): number => {
    const hard = s + w;
    if (hard >= text.length) return text.length;
    const half = s + Math.floor(w / 2);
    const nl = text.lastIndexOf('\n', hard);
    if (nl > half) return nl;
    const dot = text.lastIndexOf('. ', hard - 1);
    if (dot >= half && dot + 1 <= hard) return dot + 1;
    const sp = text.lastIndexOf(' ', hard);
    return sp > half ? sp : hard;
  };
  let best = { s: 0, e: snapEnd(0), score: -1 };
  for (const c of [0, ...tokens.map((t) => t.start)]) {
    const s = snapStart(c);
    const e = snapEnd(s);
    const seen = new Set<string>();
    for (const t of tokens) if (t.start >= s && t.end <= e) for (const x of t.terms) seen.add(x);
    if (seen.size > best.score) best = { s, e, score: seen.size };
  }
  return `${best.s > 0 ? `${CUT_MARK}\n` : ''}${text.slice(best.s, best.e)}${best.e < text.length ? `\n${CUT_MARK}` : ''}`;
}

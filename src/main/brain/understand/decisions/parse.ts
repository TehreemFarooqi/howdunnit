import { z } from 'zod';
import { clipWords } from '../../index/sources/exchanges';

const rawDecision = z.object({
  title: z.string(),
  statement: z.string(),
  reason: z.string().default(''),
  /** A quote from one of the record's evidence refs that states the reason; at least 12 characters. */
  reasonQuote: z.string().optional(),
  alternatives: z.array(z.string()).default([]),
  kind: z.string().default('behaviour'),
  anchors: z.array(z.string()).default([]),
  evidence: z.array(z.object({ ref: z.string(), quote: z.string() })).default([]),
  /** The title of an older record this one replaces. */
  replaces: z.string().nullable().default(null),
  /** The words of the text that say this choice replaced, reverted or changed the earlier one. */
  replacesQuote: z.string().optional(),
  /** True when the text presents the choice as a trial. */
  tentative: z.boolean().optional(),
  /** Code episodes only: the lines under the comment that carry the choice out, copied from the code shown. */
  codeQuote: z.string().optional(),
});
export type RawDecision = z.output<typeof rawDecision>;
export const decisionsOutput: z.ZodType<{ decisions: RawDecision[] }> = z.object({ decisions: z.array(rawDecision) });

const MAX_MODEL_TEXT = 400_000;
const MAX_OBJECT_STARTS = 200;

/** The end index (exclusive) of the balanced JSON object that starts at `start`, or -1. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * The decisions in a model's reply: a JSON object anywhere in the text (a fenced block or bare), with any text around
 * it ignored. An item that does not fit the shape is skipped; `malformed` is true when no object with a `decisions`
 * list parses. Never throws.
 */
export function parseDecisions(modelText: string): { records: RawDecision[]; malformed: boolean } {
  const text = modelText.slice(0, MAX_MODEL_TEXT);
  let tries = 0;
  for (let at = text.indexOf('{'); at >= 0 && tries < MAX_OBJECT_STARTS; at = text.indexOf('{', at + 1)) {
    tries++;
    const end = objectEnd(text, at);
    if (end < 0) continue;
    let value: unknown;
    try {
      value = JSON.parse(text.slice(at, end));
    } catch {
      continue;
    }
    const list = (value as { decisions?: unknown } | null)?.decisions;
    if (!Array.isArray(list)) {
      at = end - 1;
      continue;
    }
    const records: RawDecision[] = [];
    for (const item of list) {
      const r = rawDecision.safeParse(item);
      if (r.success) records.push(r.data);
    }
    return { records, malformed: false };
  }
  return { records: [], malformed: true };
}

/** Whitespace runs to one space, curly quotes to straight. Nothing else changes, so unrelated text cannot match. */
export function normaliseQuote(s: string): string {
  return s
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export const cap = (s: string, n: number): string => clipWords(s.trim(), n);

/**
 * A text of at most `n` characters made of whole sentences: one that fits is kept as it is; a longer one is cut after the last sentence
 * end inside the limit, and is empty when there is none. A clipped clause is never stored, because it is shown to readers as it stands.
 */
export function capSentences(s: string, n: number): string {
  const text = s.trim();
  if (text.length <= n) return text;
  let end = -1;
  for (const m of text.slice(0, n).matchAll(/[.!?]+(?=\s|$)/g)) end = m.index + m[0].length;
  // A mark at the very limit may be followed by more text: the cut must fall on a sentence end of the full text.
  if (end === n && !/\s/.test(text[n] ?? ' ')) end = -1;
  return end > 0 ? text.slice(0, end).trim() : '';
}

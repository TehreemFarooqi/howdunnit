import type { AnswerDone } from '../../../shared/types';
import type { Evidence } from '../retrieve/evidence';

// Both are tested against the first non-empty line only, with optional `**` or backtick decoration.
const NOT_FOUND = /^[*`]*NOT_FOUND[*`]*[ \t]*(?::[*`]*[ \t]*(.*?))?[*`]*$/i;
const SKIP = /^[*`]*SKIP[*`]*[ \t]*[.!]?[*`]*$/i;
// One optional space before the label goes with it. Not preceded by `[` and not followed by `]`, so `[[S1]]` is no label.
// Ids written together (`[S1, S2]`, `[S1,S2]`, `[S1; S2]`) are one label.
const LABEL = /([ \t]?)(?<!\[)\[(S\d{1,4}(?:[,;][ \t]?S\d{1,4})*)\](?!\])/g;
const MAX_UNDERSTOOD = 300;

/**
 * The question as the model understood it, when the reply is NOT_FOUND (or a SKIP, which a typed question never
 * allows); otherwise null. Only the first non-empty line counts, and NOT_FOUND only when followed by `:` or the end of the line.
 */
export function parseNotFound(raw: string, question: string): string | null {
  const line = raw
    .split(/\r?\n/)
    .find((l) => l.trim() !== '')
    ?.trim();
  if (line === undefined) return null;
  if (SKIP.test(line)) return question;
  const m = NOT_FOUND.exec(line);
  if (!m) return null;
  return (
    resolveLabels(m[1] ?? '', new Set<string>())
      .text.trim()
      .slice(0, MAX_UNDERSTOOD) || question
  );
}

/**
 * Removes every `[S#]` label (with the one space before each, or the one space after it when it starts a line) and lists the
 * ids the app supplied, in order of appearance. A label is for the app, never for the reader. Text away from a removed
 * label is left untouched. Labels are resolved wherever they occur, code fences included.
 */
export function resolveLabels(text: string, supplied: ReadonlySet<string>): { text: string; ids: string[] } {
  const ids: string[] = [];
  let out = '';
  let last = 0;
  for (const m of text.matchAll(LABEL)) {
    const [all, matchedSpace, id] = m;
    const overlaps = m.index < last; // the space before this label was just taken by the removed label before it
    const space = overlaps ? '' : matchedSpace;
    if (!overlaps) out += text.slice(last, m.index);
    last = m.index + all.length;
    for (const one of id.split(/[,;]/)) {
      const wanted = one.trim();
      if (supplied.has(wanted) && !ids.includes(wanted)) ids.push(wanted);
    }
    if (space === '' && (out === '' || out.endsWith('\n')) && (text[last] === ' ' || text[last] === '\t')) {
      last += 1; // a removed label at the start of a line takes the one space after it, so the line does not start with a space
    }
  }
  out += text.slice(last);
  return { text: out, ids };
}

// The end of a streamed text that could still become a label: `[`, `[[`, `[S`, `[S12`, `[S12,`, `[S12, S`, `[S12]` (a second `]` would make it no label),
// with every space and tab before it. Spaces are held too: a space already sent could turn out to belong to a label,
// which takes it with it, and what was sent must stay a prefix of every later result.
const HELD_TAIL = /[ \t]*(?:\[\[?(?:S\d{0,4}(?:[,;][ \t]?(?:S\d{0,4})?)*)?\]?)?$/;

/**
 * The part of a streamed answer that can be shown: all labels removed, and a possible label still being written (and the
 * space before it) held back until the next delta settles it. Each result is a prefix of the next one, so the caller sends
 * only the new part. Once the text ends, `resolveLabels` of the whole text is the final form.
 */
export function visibleText(raw: string): string {
  const held = HELD_TAIL.exec(raw)?.[0].length ?? 0;
  return resolveLabels(raw.slice(0, raw.length - held), new Set<string>()).text;
}

/**
 * The final answer state. References are always entries of `evidence.references`: an id the app did not supply
 * resolves to nothing. With native citations only the ids the provider reported count; otherwise the references are the
 * labels found in the text. In both cases every `[S#]` label is removed from the text that is shown.
 * An empty answer, or one with nothing but labels, is NOT_FOUND: a typed question never skips.
 */
export function finalizeAnswer(o: {
  raw: string;
  question: string;
  citedIds: string[];
  evidence: Evidence;
  nativeCitations: boolean;
}): Pick<AnswerDone, 'text' | 'notFound' | 'references'> {
  const notFound = parseNotFound(o.raw, o.question);
  if (notFound !== null) return { text: '', notFound, references: [] };
  const supplied = new Set(Object.keys(o.evidence.references)); // own keys only
  const labelled = resolveLabels(o.raw, o.nativeCitations ? new Set<string>() : supplied);
  const text = labelled.text.trim();
  if (text.replace(LABEL, '').trim() === '') return { text: '', notFound: o.question, references: [] };
  const ids = [...new Set(o.nativeCitations ? o.citedIds : labelled.ids)].filter((id) => supplied.has(id));
  return { text, notFound: null, references: ids.map((id) => o.evidence.references[id]) };
}

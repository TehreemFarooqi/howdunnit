import { splitCamel } from '../model/text';

// Words that carry no meaning for search. Questions arrive spoken, so filler is common.
const STOP = new Set(
  `a about above after again against all am an and any are as at be because been before being below between both but by
  can could did do does doing done down during each few for from further had has have having he her here hers him his how
  i if in into is it its itself just me more most my no nor not now of off on once only or other our ours out over own
  same she should so some such than that the their them then there these they this those through to too under until up
  us very was we were what when where which while who whom why will with would you your yours tell explain know show give
  get got make made use used using way ways thing things happen happens happened work works`.split(/\s+/),
);

/**
 * Turn a spoken or typed question into a safe FTS5 query: content words and identifier parts, quoted and OR-ed.
 * Returns null when nothing searchable is left. Only [A-Za-z0-9_] reaches the query, so FTS syntax can't leak in.
 */
export function toFtsQuery(question: string): string | null {
  const terms = queryTerms(question);
  return terms.length ? terms.map((t) => `"${t}"`).join(' OR ') : null;
}

/** The lower-case content words and identifier parts of a question, in order of first appearance: the terms `toFtsQuery` searches for. */
export function queryTerms(question: string): string[] {
  const terms = new Set<string>();
  for (const word of question.match(/[A-Za-z0-9_]+/g) ?? []) {
    for (const part of [word, ...word.split('_'), ...splitCamel(word)]) {
      const t = part.toLowerCase();
      if (t.length < 2 || STOP.has(t)) continue;
      terms.add(t);
    }
  }
  return [...terms];
}

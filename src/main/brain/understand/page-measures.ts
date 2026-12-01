// What a stored page is measured for. The numbers describe a build and are kept in the page's record (page-run.ts) and printed in the
// build report: nothing is sent back to a writer and nothing in a page is changed because of them. They count, in the text the writer
// handed in (without the section the app adds):
//  - markup: tool markup (tags a tool call is written in) and raw structured data (an object written out as `"name": value` pairs);
//  - readingSentences: sentences about the writer's own work: a first-person pronoun, the name of a reading tool, "was given" or
//    "not included in";
//  - identifiers: words shaped like code (a call such as name(), camelCase, PascalCase, snake_case) that the page does not also give
//    inside a file path or in quotation marks, where such a word is the name of a setting, a table or a file;
//  - chars and overTarget: the length of the text against its target.

export interface PageMeasures {
  markup: number;
  readingSentences: number;
  identifiers: number;
  chars: number;
  /** True when the text is longer than its target. */
  overTarget: boolean;
}

const TOOL_TAG =
  /<\/?(?:antml:[a-z_]+|function_calls|invoke|parameter|tool_use|tool_call|tool_result|result)\b[^>]*>/gi;
const DATA_PAIR = /"[A-Za-z_][\w-]*"\s*:\s*(?:"|\[|\{|-?\d|true|false|null)/;
const FIRST_PERSON = /\b(?:I|me|my|we|our)\b/;
const READING = /\b(?:list_tree|read_range|find_symbol|the tools?|was given|were given|not included in)\b/i;
const CALL = /\b[A-Za-z_$][\w$]*\(\)?/g;
const CAMEL = /\b[a-z]+(?:[A-Z][a-z0-9]*)+\b/g;
const PASCAL = /\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b/g;
const SNAKE = /\b[a-z0-9]+(?:_[a-z0-9]+)+\b/g;
const PATHLIKE = /[\w.@-]*[/\\][\w./\\@-]*/g;

/** The measures of one text against its length target (in characters). */
export function measureText(text: string, target: { chars: number }): PageMeasures {
  const tags = text.match(TOOL_TAG)?.length ?? 0;
  const markup = tags + (DATA_PAIR.test(text) ? 1 : 0);

  const sentences = text.split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim() !== '');
  const readingSentences = sentences.filter((s) => FIRST_PERSON.test(s) || READING.test(s)).length;

  // A name inside a path, or between quotation marks, is a name the page gives on purpose.
  const given = new Set<string>();
  for (const p of text.match(PATHLIKE) ?? []) for (const w of p.match(/[A-Za-z0-9_$]+/g) ?? []) given.add(w);
  for (const q of text.matchAll(/"([^"\n]{1,120})"/g))
    for (const w of q[1].match(/[A-Za-z0-9_$]+/g) ?? []) given.add(w);
  let identifiers = 0;
  const seen = new Set<number>();
  for (const re of [CALL, CAMEL, PASCAL, SNAKE]) {
    for (const hit of text.matchAll(re)) {
      const start = hit.index ?? 0;
      // A word that two shapes match (such as a camelCase call) is one identifier.
      const word = hit[0].replace(/\(\)?$/, '');
      if (seen.has(start) || given.has(word)) continue;
      seen.add(start);
      identifiers += 1;
    }
  }
  return { markup, readingSentences, identifiers, chars: text.length, overTarget: text.length > target.chars };
}

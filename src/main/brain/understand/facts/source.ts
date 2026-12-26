import type { Fact, FactKind } from '../../model/fact';

/** One file as the programs read it: its stored, redacted text. */
export interface FileText {
  /** Forward-slash path relative to the project root. */
  rel: string;
  text: string;
}

export interface Source extends FileText {
  /** The last part of the path, and its suffix with the dot ('' for none, and for a dot file without a second dot). */
  base: string;
  suffix: string;
  lines: string[];
  /** A line was longer than what is kept of one. */
  cut: boolean;
  /** Not a test and not written by a tool: a name standing here is in use. */
  inUse: boolean;
  /** In use, and a file the index cuts into pieces: what it says is read out. */
  product: boolean;
  /** The 1-based line a position of `text` is on. */
  lineAt: (at: number) => number;
}

/** The kinds a limit kept something out of: an absence in such a list says nothing. */
export type Missed = Set<FactKind>;

/** A fact before the list is put in order; the place is the file and line it was read from. */
export type Row = Fact;

export const suffixOf = (base: string): string => {
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1 ? base.slice(dot) : '';
};

/** On one line, without outer spaces, at most `most` characters. */
export const one = (text: string, most = 160): string => text.replace(/\s+/g, ' ').trim().slice(0, most);

export function lineCounter(text: string): (at: number) => number {
  const breaks: number[] = [];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) breaks.push(i);
  return (at) => {
    let low = 0;
    let high = breaks.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (breaks[mid] < at) low = mid + 1;
      else high = mid;
    }
    return low + 1;
  };
}

/** The number of the first line that passes `test`, or 1. */
export const lineWith = (file: Source, test: (line: string) => boolean): number =>
  Math.max(file.lines.findIndex(test), 0) + 1;

/** The numbers (from 0) of the lines that `keys` finds each key in, so that a name is not looked for through a whole file. */
export function lineIndex(lines: readonly string[], keys: (line: string) => string[]): Map<string, number[]> {
  const index = new Map<string, number[]>();
  lines.forEach((line, i) => {
    for (const key of keys(line)) {
      const at = index.get(key);
      if (!at) index.set(key, [i]);
      else if (at[at.length - 1] !== i) at.push(i);
    }
  });
  return index;
}

/** The most a fact's text is kept at. */
export const FACT_CHARS = 520;

/** The most an unused name is kept at. */
const NAME_CHARS = 200;

/** A copy lets go of the long string that a cut or a match would still point into. */
const copy = (text: string): string => Buffer.from(text).toString();

/** A row at its final length, so that no longer text is kept while the other files are read. */
export const row = (fact: Row): Row => ({
  ...fact,
  text: copy(one(fact.text, FACT_CHARS)),
  ...(fact.name === undefined ? {} : { name: copy(fact.name.slice(0, NAME_CHARS)) }),
});

export const joinedOnce = (items: readonly string[]): string[] => [...new Set(items)];

import type { Fact, FactKind } from '../../model/fact';
import { MAX_LINE_CHARS } from '../../index/chunks';
import { roleOf } from '../../index/facts';
import { isChangeLog, isTestFile, pieceKind } from '../../index/pieces/product';
import { environment } from './environment';
import { fieldDefaults } from './fields';
import { flags } from './flags';
import { imagesAndVersions } from './images';
import { jobs } from './jobs';
import { noEffect } from './no-effect';
import { offered } from './offered';
import { FACT_KINDS } from './render';
import { schedules, timers } from './schedules';
import { settings } from './settings';
import { lineCounter, suffixOf, type FileText, type Missed, type Row, type Source } from './source';
import { switches } from './switches';
import { unused } from './unused';

export type { FileText };

/** The facts in the order they are listed, and the kinds whose lists are not complete. */
export interface ReadFacts {
  facts: Fact[];
  incomplete: FactKind[];
}

/** Above this a file is data. */
const MAX_BYTES = 1_500_000;

// Test helpers that the pieces' rules for tests do not name; what only they use is used by tests.
const TEST_HELPERS = /(^|\/)(testenv|conformance)(\/|$)|(^|\/)testutils?\.(go|py)$/i;
// A file a tool wrote.
const GENERATED = /code generated|do not edit|@generated|auto-?generated/i;
/** A `.` in an expression stops at these; in a stored line they are blanks like any other. */
const NOT_DOT = /[\r\u2028\u2029]/g;

/** File names as a folder lists them: a folder's own files first, then each folder under it, names without regard to case. */
function byFolder(a: string, b: string): number {
  const x = a.toUpperCase().split('/');
  const y = b.toUpperCase().split('/');
  for (let i = 0; ; i++) {
    const xFile = i === x.length - 1;
    const yFile = i === y.length - 1;
    if (xFile !== yFile) return xFile ? -1 : 1;
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
    if (xFile) return 0;
  }
}

/** Not a test, not written by a tool and not a change log, told by the path and the first characters. */
const isInUse = (rel: string, text: string): boolean =>
  !isTestFile(rel) && !TEST_HELPERS.test(rel) && !GENERATED.test(text.slice(0, 600)) && !isChangeLog(rel);

export function sourceOf({ rel, text: raw }: FileText): Source {
  let cut = false;
  const lines = raw.split('\n').map((l) => {
    const line = (l.endsWith('\r') ? l.slice(0, -1) : l).replace(NOT_DOT, ' ');
    if (line.length <= MAX_LINE_CHARS) return line;
    // The index keeps no more of a line than this and marks what it cut: the rest of the line is not known.
    cut = true;
    return line.slice(0, MAX_LINE_CHARS);
  });
  const text = lines.join('\n');
  const base = rel.slice(rel.lastIndexOf('/') + 1);
  const inUse = isInUse(rel, text);
  const kind = inUse ? pieceKind(rel, roleOf(rel), text) : null;
  return {
    rel,
    text,
    lines,
    cut,
    base,
    suffix: suffixOf(base),
    inUse,
    product: kind !== null && kind !== 'test',
    lineAt: lineCounter(text),
  };
}

/** The joined pieces of a text written over several strings in the code, put together. */
const unjoined = (text: string): string =>
  // eslint-disable-next-line regexp/no-super-linear-backtracking -- A letter must stand before the quote, so a run of blanks is tried once.
  text.replace(/([\p{L}\p{N}_][.,]?)\s*"\s*\+?\s*"/gu, '$1 ').replace(/\s+/g, ' ');

/**
 * What programs can read out of a project's files without guessing, with no model: a fact is listed only when a file says
 * it. `files` are the stored texts of the project's code and settings, `leftOut` the paths of the code files that have
 * none. A change log gives nothing.
 */
export function readFacts(files: readonly FileText[], leftOut: readonly string[] = []): ReadFacts {
  const missed: Missed = new Set();
  // A name may be used in a file too large to read, so nothing is then said to be used nowhere. A code name is asked for
  // among the files in use; an environment name among all of them.
  const large = files.filter((f) => f.text.length > MAX_BYTES && !isChangeLog(f.rel));
  if (large.length) missed.add('environment');
  if (large.some((f) => isInUse(f.rel, f.text))) missed.add('unused');
  const sources = files
    .filter((f) => f.text.length <= MAX_BYTES && !isChangeLog(f.rel))
    .map(sourceOf)
    .sort((a, b) => byFolder(a.rel, b.rel));
  const product = sources.filter((f) => f.product);
  const read: Row[] = [
    ...flags(product),
    ...switches(product),
    ...fieldDefaults(product),
    ...settings(product),
    ...imagesAndVersions(product),
    ...jobs(product, missed),
    ...schedules(product, missed),
    ...environment(sources, missed),
  ].map((fact) => ({ ...fact, text: unjoined(fact.text) }));
  const scheduled = new Set(read.filter((r) => r.kind === 'schedule').map((r) => r.rel));
  const rows = [
    ...unused(sources, missed, leftOut),
    ...offered(sources),
    ...noEffect(sources, missed),
    ...read,
    ...timers(sources, scheduled, missed),
  ];
  return {
    facts: FACT_KINDS.flatMap((kind) => rows.filter((r) => r.kind === kind)),
    incomplete: FACT_KINDS.filter((kind) => missed.has(kind)),
  };
}

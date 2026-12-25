// The files of a project as the model that reads them is sent them: numbered lines, in batches of one size.

export interface BatchFile {
  /** Forward-slash path relative to the project root. */
  rel: string;
  kind: 'code' | 'config';
  /** The stored, redacted text, line for line as the file has it. */
  text: string;
}

export interface Batch {
  /** The files in the order of the numbers they are given in `text`. A long file is split between batches at its lines. */
  files: string[];
  text: string;
  /**
   * For each of `files`, the numbers of the first and last of its lines that `text` shows. The empty lines and closing
   * brackets left out behind a line count as shown with it: a reader takes a function to end with its bracket.
   */
  shown: Array<{ first: number; last: number }>;
}

/** A batch's size, in UTF-8 bytes as the request is counted where it is received. */
export const BATCH_CHARS = 60_000;

/** Folders that keep what no longer runs, and boards drawn by a tool. */
const PASSED_FOLDER = /(^|\/)(archive|archived|old|legacy|playground|dashboards)(\/|$)/i;
/** A JSON schema describes a format, not the project. */
const SCHEMA_NAME = /schema[^/]*\.json$/i;
/** Settings files of one name that come back more often than this, and are this long together, are written by a tool. */
const MANY_ALIKE = 30;
const MANY_ALIKE_CHARS = 60_000;
const SHOWN_ALIKE = 3;
/** A settings file longer than this is data. */
const LONG_SETTINGS_CHARS = 90_000;
const LINE_CHARS = 400;
const CLOSING = /^\s*[)}\]]+[,;]?$/;

/** What ends a line for the reader of a call, and so would let a path write a heading of its own. */
export const LINE_ENDS = /[\p{Cc}\p{Zl}\p{Zp}]+/gu;
export const breaksLine = (rel: string): boolean => rel.search(LINE_ENDS) >= 0;

/** What stands before the lines of a file; the number is its place in the batch, from 1. */
const heading = (n: number, rel: string): string => `\n=== file ${n}: ${rel}\n`;

/** One batch per file of a batch: the text of each as it stood, under the number 1. */
export function splitBatch(batch: Batch): Batch[] {
  // A numbered line of a file begins with its number, so only a heading begins like this.
  const parts = batch.text.split(/(?=\n=== file \d+: )/);
  return batch.files.map((rel, i) => ({
    files: [rel],
    text: heading(1, rel) + parts[i].slice(heading(i + 1, rel).length),
    shown: [batch.shown[i]],
  }));
}

const nameOf = (rel: string): string => rel.slice(rel.lastIndexOf('/') + 1);

/** The lines that say something, each behind the number it has in its file. */
const numbered = (text: string): string[] =>
  text.split('\n').flatMap((raw, i) => {
    const line = raw.trimEnd();
    return line.trim() === '' || CLOSING.test(line)
      ? []
      : [`${i + 1} ${line.replace(/\t/g, ' ').slice(0, LINE_CHARS)}`];
  });

/** How many files are taken in between two pauses of `batching`. */
const SLICE_FILES = 500;

export function makeBatches(files: readonly BatchFile[], size = BATCH_CHARS): { batches: Batch[]; passed: string[] } {
  const steps = batching(files, size);
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

/**
 * Every file is in the batches once, or in `passed`: the files that are not worth a model's reading, or hold nothing to
 * number. It pauses every few hundred files, so that a large project's can be made in slices.
 */
export function* batching(
  files: readonly BatchFile[],
  size = BATCH_CHARS,
): Generator<void, { batches: Batch[]; passed: string[] }> {
  const batches: Batch[] = [];
  const passed: string[] = [];
  let names: string[] = [];
  let shown: Batch['shown'] = [];
  let text = '';
  /** The bytes of `text`. */
  let used = 0;
  const add = (more: string): void => {
    text += more;
    used += Buffer.byteLength(more);
  };
  const flush = (): void => {
    if (names.length > 0) batches.push({ files: names, text, shown });
    names = [];
    shown = [];
    text = '';
    used = 0;
  };
  const alike = new Map<string, { count: number; chars: number; shown: number }>();
  for (const f of files) {
    if (f.kind !== 'config') continue;
    const k = alike.get(nameOf(f.rel)) ?? { count: 0, chars: 0, shown: 0 };
    k.count++;
    k.chars += f.text.length;
    alike.set(nameOf(f.rel), k);
  }
  /** Whether this is one more of a settings file a tool writes by the dozen: the first few show what they look like. */
  const oneTooMany = (f: BatchFile): boolean => {
    const k = f.kind === 'config' ? alike.get(nameOf(f.rel))! : null;
    return k !== null && k.count > MANY_ALIKE && k.chars > MANY_ALIKE_CHARS && ++k.shown > SHOWN_ALIKE;
  };
  for (const [i, f] of files.entries()) {
    if (i > 0 && i % SLICE_FILES === 0) yield;
    const left =
      breaksLine(f.rel) ||
      PASSED_FOLDER.test(f.rel) ||
      oneTooMany(f) ||
      (SCHEMA_NAME.test(f.rel) && f.text.slice(0, 600).includes('"$schema"')) ||
      (f.kind === 'config' && f.text.length > LONG_SETTINGS_CHARS);
    const lines = left ? [] : numbered(f.text);
    if (lines.length === 0) {
      passed.push(f.rel);
      continue;
    }
    for (let at = 0; at < lines.length;) {
      if (used > size * 0.92) flush();
      names.push(f.rel);
      add(heading(names.length, f.rel));
      const room = Math.max(4000, size - used);
      const from = at;
      let chars = 0;
      while (at < lines.length && (at === from || chars + Buffer.byteLength(lines[at]) + 1 <= room))
        chars += Buffer.byteLength(lines[at++]) + 1;
      const last = at < lines.length ? parseInt(lines[at], 10) - 1 : f.text.trimEnd().split('\n').length;
      shown.push({ first: parseInt(lines[from], 10), last });
      add(lines.slice(from, at).join('\n'));
      if (at < lines.length) flush();
    }
  }
  flush();
  return { batches, passed };
}

import { citationsOf, type ProjectIndex } from './citations';

// Which files each paragraph of the guide rests on, so that a change to the code marks only the paragraphs it touches. A
// paragraph is what stands between blank lines; a list and the line that says what it lists are one, though never across a
// heading; headings are left out.

const MAX_FILES_PER_PARAGRAPH = 30;
const ITEM = /^(?:[-*]|\d+[.)])\s/;

/** The paragraphs of a text's lines, each as the numbers of the lines it is made of. */
export function paragraphLines(lines: readonly string[]): number[][] {
  const out: number[][] = [];
  let block: number[] = [];
  /** How many paragraphs stood before the last heading: none of them takes another line. */
  let closed = 0;
  const end = (): void => {
    if (!block.length) return;
    const last = out[out.length - 1];
    if (out.length > closed && lines[last[last.length - 1]].trim().endsWith(':') && ITEM.test(lines[block[0]].trim()))
      for (const i of block) last.push(i);
    else out.push(block);
    block = [];
  };
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      end();
      if (line !== '') closed = out.length;
    } else block.push(i);
  }
  end();
  return out;
}

export function paragraphsOf(text: string): string[] {
  const lines = text.split('\n');
  return paragraphLines(lines).map((block) => block.map((i) => lines[i].trim()).join('\n'));
}

/** A file a paragraph rests on, with the content hash it had when the paragraph was written. */
export interface Resting {
  rel: string;
  hash: string;
}

// A paragraph whose files one call does not hold is asked about in several. Until all were answered, a file not yet read
// carries before its hash what the calls so far said: such a file counts as changed until it is read.

/** They all said to drop the paragraph. */
export const SAID_DROP = 'drop:';
/** One of them kept it, so no later "drop" removes it. */
export const SAID_KEEP = 'keep:';

const isMarked = (hash: string): boolean => hash.startsWith(SAID_DROP) || hash.startsWith(SAID_KEEP);

/** The hash a file had when its paragraph was written, without what was said since. */
export const writtenHash = (hash: string): string => (isMarked(hash) ? hash.slice(hash.indexOf(':') + 1) : hash);

/** No file has this hash: a file that carries it is read again, whether it is there or gone. */
const UNREAD = '-';

/**
 * What a paragraph rests on, with what calls said of it only while that still holds. A mark says what a call thought of the
 * paragraph with the files it held, as they were then: when one of those has other content or is gone, the marks go and every
 * file of the paragraph is to be read again. A file a call held carries its hash of then and no mark.
 */
export function standing(rests: readonly Resting[], hash: (rel: string, was: string) => string): Resting[] {
  const holds =
    !rests.some((r) => isMarked(r.hash)) || rests.every((r) => isMarked(r.hash) || r.hash === hash(r.rel, r.hash));
  return holds ? [...rests] : rests.map((r) => ({ rel: r.rel, hash: UNREAD }));
}

/** True when a file the paragraph rests on has other content now, or is gone. `hash` gives '' for a file that is gone. */
export const isStale = (rests: readonly Resting[], hash: (rel: string, was: string) => string): boolean =>
  rests.some((r) => hash(r.rel, r.hash) !== r.hash);

/** The files the citations of a text stand for, at most as many as one paragraph keeps. */
function collected(text: string, of: (cited: string) => string[]): string[] {
  const out = new Set<string>();
  for (const c of citationsOf(text)) {
    for (const f of of(c)) out.add(f);
    if (out.size >= MAX_FILES_PER_PARAGRAPH) break;
  }
  return [...out].slice(0, MAX_FILES_PER_PARAGRAPH).sort();
}

/** The files a text names, as they are shown to a reader. */
export const namedFiles = (text: string, index: Pick<ProjectIndex, 'files'>): string[] =>
  collected(text, (c) => index.files(c));

/**
 * The files each paragraph rests on; one that cites none rests on `fallback`, its part's files. With `given`, the files
 * the writer had, no other file is one a paragraph rests on.
 */
export const anchorsOf = (
  paragraphs: readonly string[],
  index: ProjectIndex,
  fallback: readonly string[],
  given?: ReadonlySet<string>,
): string[][] => {
  const had = (rel: string): boolean => !given || given.has(rel);
  return paragraphs.map((p) => {
    const files = collected(p, (c) => index.restsOn(c).filter(had));
    return files.length ? files : fallback.filter(had).slice(0, MAX_FILES_PER_PARAGRAPH);
  });
};

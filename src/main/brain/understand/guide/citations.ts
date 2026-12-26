import { Slicer } from '../../lookup/slicer';
import { isTestFile } from '../../index/pieces/product';
import type { Store } from '../../index/store';

// What a text of the guide cites, and which of it the project has. A citation is a name or path in code marks, or a word that
// is written like a file path. The text is model output: the citations read out of it are capped, and the project is gone
// through once for all of them, so the work does not grow with the number of citations times the size of the project.

/** The most different citations read out of the texts of one call; the longest real reply had a few hundred. */
const MAX_CITED = 2_000;
const CITED_CHARS = 160;
/** A path ending held for more files than this names no file in particular. */
const MAX_HITS = 3;
/** For what a paragraph rests on: a bare file name held for more files, or a folder with more under it, is left. */
const MAX_HELD = 3;
const MAX_FOLDER = 12;
/** A name declared in more files than this says nothing about which one is meant. */
const MAX_DECLARED = 2;

const FILE_ENDING =
  /\.(py|go|swift|kts?|java|[cm]?[jt]sx?|cs|rb|php|rs|exs?|erl|c|cc|cpp|h|hpp|sh|ps1|sql|proto|lua|scala|ya?ml|json5?|toml|xml|ini|conf|cfg|properties|gradle|mod|md|tf|env|tpl|html|css)$/i;

/** Text in code marks. Every pair is matched, however short, so that a name of one letter does not shift the marks after it. */
export const MARKED = /`([^`\n]*)`/g;

/** The citations in a text, in the order they stand. */
export function citationsOf(text: string): string[] {
  const out = new Set<string>();
  const add = (s: string): void => {
    const t = s.trim();
    if (t.length >= 2 && t.length <= CITED_CHARS && out.size < MAX_CITED) out.add(t);
  };
  for (const m of text.matchAll(MARKED)) add(m[1]);
  for (const m of text.matchAll(/[\w./-]+/g)) if (isFileWord(m[0])) add(trimmed(m[0]));
  return [...out];
}

/** A bare word that is a citation: it ends like a file's name. */
export const isFileWord = (word: string): boolean => word.length <= CITED_CHARS && FILE_ENDING.test(trimmed(word));

/** A citation without the marks around it: a leading "./" or "/", a closing dot, a line number. */
function trimmed(s: string): string {
  let a = 0;
  let b = Math.min(s.length, CITED_CHARS);
  while (a < b && '/ *…'.includes(s[a])) a++;
  while (b > a && '/ .*…'.includes(s[b - 1])) b--;
  return s
    .slice(a, b)
    .replace(/^\.\//, '')
    .replace(/:\d{1,7}(-\d{1,7})?$/, '');
}

/** What can be judged: one name, path or call. A pattern, a template, a list or a phrase is left as the writer put it. */
const ONE_NAME = /^[\w./\\:@()-]+$/;

const wordsOf = (s: string): string[] => s.toLowerCase().match(/[a-z_][a-z0-9_]{2,}/g) ?? [];
/** The names a citation may be declared under: its last two words. */
const namesIn = (s: string): string[] => (s.match(/[A-Za-z_]\w{3,}/g) ?? []).slice(-2);

/** Adds a file under every ending of its path that starts at a folder; an ending keeps one file more than names a few. */
export function addEndings(endings: Map<string, string[]>, rel: string): void {
  const segments = rel.split('/');
  for (let s = 0; s < segments.length; s++) {
    const ending = segments.slice(s).join('/');
    const list = endings.get(ending);
    if (!list) endings.set(ending, [rel]);
    else if (list.length <= MAX_HITS) list.push(rel);
  }
}

/** Adds a file under a name it declares; a name keeps one file more than says which is meant. */
export function addDeclared(declared: Map<string, Set<string>>, name: string, rel: string): void {
  const list = declared.get(name) ?? new Set<string>();
  if (list.size <= MAX_DECLARED) list.add(rel);
  declared.set(name, list);
}

/** The files a citation stands for, by its path or else by a name it goes by; none when it names no file of its own. */
export function fileFinder(
  rels: ReadonlySet<string>,
  endings: ReadonlyMap<string, readonly string[]>,
  declared: ReadonlyMap<string, ReadonlySet<string>>,
): (cited: string) => string[] {
  return (cited) => {
    const path = trimmed(cited);
    if (rels.has(path)) return [path];
    const hits = endings.get(path) ?? [];
    // A bare file name must be the only one; a longer ending may stand for a few.
    if (hits.length && hits.length <= (path.includes('/') ? MAX_HITS : 1)) return [...hits];
    const out = new Set<string>();
    for (const n of namesIn(path)) {
      const files = declared.get(n);
      if (files && files.size <= MAX_DECLARED) for (const f of files) out.add(f);
    }
    return [...out];
  };
}

/** The index's own spelling of a path: the file under exactly this path, else one that differs from it in case only. */
export function heldPath(rels: Iterable<string>): (path: string) => string | undefined {
  const exact = new Set(rels);
  const lower = new Map([...exact].map((rel) => [rel.toLowerCase(), rel] as const));
  return (path) => (exact.has(path) ? path : lower.get(path.toLowerCase()));
}

export interface ProjectIndex {
  /** The index's own spelling of a path, or undefined for a file it does not hold. */
  held(path: string): string | undefined;
  /** How many lines a file of the project has, at least 1. */
  lines(path: string): number;
  /** The files a citation stands for; none when it names no file of its own. */
  files(cited: string): string[];
  /**
   * The files a paragraph that cites this rests on: as `files`, and also all of a name held for a few files and all of a
   * small folder. These only mark what a change touches; what is shown to a reader names single files.
   */
  restsOn(cited: string): string[];
  /** False when a citation is neither a path nor a folder of the project and one of its words stands nowhere in it. */
  exists(cited: string): boolean;
}

const breathe = (): Promise<void> => new Promise((done) => setImmediate(done));

/** What the project holds of the citations in `texts`. */
export async function projectIndex(store: Store, texts: readonly string[]): Promise<ProjectIndex> {
  const cited = new Set<string>();
  for (const text of texts) for (const c of citationsOf(text)) cited.add(c);
  const wanted = new Set<string>();
  const names = new Set<string>();
  for (const c of cited) {
    for (const w of wordsOf(c)) wanted.add(w);
    for (const n of namesIn(c)) names.add(n);
  }

  // Replies of calls that end together are not read in one turn.
  await breathe();
  const rels = new Set<string>();
  const lineCounts = new Map<string, number>();
  /** Every ending of every path that starts at a folder, with the first files that have it. */
  const endings = new Map<string, string[]>();
  /** Each folder with the first files under it, one more than a paragraph takes. */
  const folders = new Map<string, string[]>();
  const found = new Set<string>();
  const see = (text: string): void => {
    for (const m of text.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
      if (m[0].length < 3 || m[0].length > CITED_CHARS) continue;
      const w = m[0].toLowerCase();
      if (wanted.has(w)) found.add(w);
    }
  };
  const declared = new Map<string, Set<string>>();
  const slicer = new Slicer();
  for (const row of store.fileTable.eachFileIndexRow()) {
    await slicer.pause();
    rels.add(row.rel);
    lineCounts.set(row.rel, Math.max(1, row.lines));
    addEndings(endings, row.rel);
    const segments = row.rel.split('/');
    for (let s = 1; s < segments.length; s++) {
      const folder = segments.slice(0, s).join('/');
      const under = folders.get(folder);
      if (!under) folders.set(folder, [row.rel]);
      else if (under.length <= MAX_FOLDER) under.push(row.rel);
    }
    see(row.rel);
    for (const chunk of store.docs.chunksOf(row.path)) see(chunk.text);
    // File by file, so that the symbols of a large project are not read in one go.
    if (!names.size || isTestFile(row.rel)) continue;
    for (const symbol of store.symbols.symbolsOfFile(row.id)) {
      if (names.has(symbol.name)) addDeclared(declared, symbol.name, row.rel);
    }
  }

  const held = heldPath(rels);
  const finder = fileFinder(rels, endings, declared);
  const byName = (path: string): string[] => {
    const out = new Set<string>();
    for (const n of namesIn(path)) {
      const files = declared.get(n);
      if (files && files.size <= MAX_DECLARED) for (const f of files) out.add(f);
    }
    return [...out];
  };
  return {
    held,
    lines: (path) => lineCounts.get(path) ?? 1,
    files: finder,
    restsOn(c) {
      const path = trimmed(c);
      if (rels.has(path)) return [path];
      const hits = endings.get(path) ?? [];
      if (hits.length > 0 && hits.length <= (path.includes('/') ? MAX_HITS : MAX_HELD)) return hits;
      const under = path.includes('/') ? folders.get(path) : undefined;
      return under && under.length <= MAX_FOLDER ? under : byName(path);
    },
    exists(c) {
      if (!ONE_NAME.test(c)) return true;
      const path = trimmed(c);
      // A path written with a gap ("core/.../Meter.kt") is asked for by what stands after the gap.
      const tail = path.includes('...') ? path.slice(path.lastIndexOf('...') + 3).replace(/^\//, '') : path;
      if (rels.has(path) || endings.has(tail) || folders.has(path)) return true;
      // A word that starts or ends with "_" is a part of a name.
      return wordsOf(path).every((w) => w.startsWith('_') || w.endsWith('_') || found.has(w) || !wanted.has(w));
    },
  };
}

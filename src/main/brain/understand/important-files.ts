import type { FileIndexRow, Store } from '../index/store';
import { isSeedClass } from './seed-files';
import { isTestPath } from '../model/paths';

// Which files of a project matter most, from what the index already holds: where things start (seed files and import
// roots), the top share of the code by rank, and the files changed often. Each table is read once and joined in memory.

const MIN_ROOT_IMPORTS = 3;
const MAX_SEEDS = 150;
const MAX_ROOTS = 50;
/** Entry points are put first while their paths, a line each, fit in this many characters. */
const ENTRY_CHARS = 8_920;
export const IMPORTANT_SHARE = 0.15;
export const IMPORTANT_MIN = 10;
export const IMPORTANT_MAX = 150;
const OFTEN_CHANGED = 5;

/** The code files that are not tests, highest rank first, then by path: the order the important files are picked in. */
export function rankedCodeFiles(rows: FileIndexRow[]): FileIndexRow[] {
  return rows
    .filter((r) => r.role === 'code' && !isTestPath(r.rel))
    .sort((a, b) => b.rank - a.rank || a.rel.localeCompare(b.rel));
}

/** Entry points first, then the rest of the important files by rank. Relative paths, never a test. */
export function importantFiles(store: Store): string[] {
  const rows = store.fileTable.fileIndexRows();
  const byId = new Map(rows.map((r) => [r.id, r] as const));
  const isTest = new Map(rows.map((r) => [r.rel, isTestPath(r.rel)] as const));
  const nonTest = rows.filter((r) => !isTest.get(r.rel));

  // Import roots: import at least 3 indexed files, imported by none (an import from a test does not count as being used).
  const importsOut = new Map<number, Set<number>>();
  const importedBy = new Set<number>();
  for (const e of store.imports.importEdges()) {
    const src = Number(e.src);
    const dst = Number(e.dst);
    if (src === dst) continue;
    const set = importsOut.get(src) ?? new Set<number>();
    set.add(dst);
    importsOut.set(src, set);
    const srcRow = byId.get(src);
    if (srcRow && !isTest.get(srcRow.rel)) importedBy.add(dst);
  }
  const seeds = nonTest
    .filter((r) => isSeedClass(r.rel))
    .sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || a.rel.localeCompare(b.rel))
    .slice(0, MAX_SEEDS);
  const seedSet = new Set(seeds.map((r) => r.rel));
  const roots = nonTest
    .filter(
      (r) =>
        r.role === 'code' &&
        !seedSet.has(r.rel) &&
        (importsOut.get(r.id)?.size ?? 0) >= MIN_ROOT_IMPORTS &&
        !importedBy.has(r.id),
    )
    .sort((a, b) => (importsOut.get(b.id)?.size ?? 0) - (importsOut.get(a.id)?.size ?? 0) || a.rel.localeCompare(b.rel))
    .slice(0, MAX_ROOTS);
  const entries: string[] = [];
  let entryChars = 0;
  for (const r of [...seeds, ...roots]) {
    if (entryChars + r.rel.length + 1 > ENTRY_CHARS) break;
    entries.push(r.rel);
    entryChars += r.rel.length + 1;
  }

  const commitCount = new Map<string, number>();
  for (const c of store.docs.commitFileRows()) {
    const path = String(c.path);
    commitCount.set(path, (commitCount.get(path) ?? 0) + 1);
  }

  // Important files: entry points, the top share of code files by rank, files changed often. Never a test.
  const ranked = rankedCodeFiles(rows);
  const top = Math.min(IMPORTANT_MAX, Math.max(IMPORTANT_MIN, Math.ceil(ranked.length * IMPORTANT_SHARE)));
  const important = new Set(entries);
  for (const r of ranked.slice(0, top)) important.add(r.rel);
  for (const r of nonTest) if ((commitCount.get(r.rel) ?? 0) >= OFTEN_CHANGED) important.add(r.rel);
  const rowByRel = new Map(rows.map((r) => [r.rel, r] as const));
  const entrySet = new Set(entries);
  const rest = [...important]
    .filter((rel) => !entrySet.has(rel))
    .map((rel) => rowByRel.get(rel)!)
    .sort((a, b) => b.rank - a.rank || a.rel.localeCompare(b.rel));
  return [...entries, ...rest.map((r) => r.rel)];
}

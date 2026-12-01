import { posix } from 'node:path';
import { LANGUAGES } from './lang/registry';
import type { GrammarId } from './parse/runtime';
import { goPackageFiles, pathIndex, type PathIndex } from './import-resolve';
import { priorityScores, type Links } from './rank';
import type { Store } from './store';

export { goPackageFiles, pathIndex, type PathIndex };

/** The languages whose imports `resolveImport` turns into edges. For every other language the index holds no import edges. */
export const IMPORT_RESOLUTION_LANGS: ReadonlySet<string> = new Set(
  (Object.keys(LANGUAGES) as GrammarId[]).filter((g) => LANGUAGES[g].resolveImport),
);

/** Project files a raw import spec points at. Best effort per language: unsure means no edge. */
export function resolveImport(lang: string, fromRel: string, spec: string, ix: PathIndex): string[] {
  return Object.hasOwn(LANGUAGES, lang) ? (LANGUAGES[lang as GrammarId].resolveImport?.(fromRel, spec, ix) ?? []) : [];
}

/** A configuration file a code file names, when exactly one configuration file matches. */
export function resolveConfig(spec: string, ix: PathIndex, configs: ReadonlySet<string>): string[] {
  const norm = posix.normalize(spec).replace(/^\.\//, '');
  const found = (ix.byBase.get(posix.basename(norm).toLowerCase()) ?? []).filter(
    (f) => configs.has(f) && (f === norm || f.toLowerCase().endsWith(`/${norm.toLowerCase()}`)),
  );
  return found.length === 1 ? found : [];
}

/** Resolves every stored import into edges, then recomputes every file's rank from the import edges. */
export function rebuildGraph(store: Store): { edges: number; files: number } {
  const rows = store.fileTable.fileIndexRows();
  const ix = pathIndex(rows.map((r) => r.rel));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const byRel = new Map(rows.map((r) => [r.rel, r]));
  const configs = new Set(rows.filter((r) => r.role === 'config').map((r) => r.rel));
  const edges = new Map<string, { src: number; dst: number; kind: 'import' | 'config' }>();
  for (const imp of store.imports.allImports()) {
    const from = byId.get(imp.fileId);
    if (!from) continue;
    const targets =
      imp.kind === 'config' ? resolveConfig(imp.spec, ix, configs) : resolveImport(from.lang, from.rel, imp.spec, ix);
    for (const t of targets) {
      const to = byRel.get(t);
      if (to && to.id !== from.id)
        edges.set(`${from.id}>${to.id}>${imp.kind}`, { src: from.id, dst: to.id, kind: imp.kind });
    }
  }
  store.imports.replaceEdges([...edges.values()]);

  const link: Links = new Map(rows.map((r) => [r.rel, { uses: [], usedBy: [] }]));
  for (const e of edges.values()) {
    if (e.kind !== 'import') continue;
    const a = byId.get(e.src) as (typeof rows)[number];
    const b = byId.get(e.dst) as (typeof rows)[number];
    link.get(a.rel)?.uses.push(b.rel);
    link.get(b.rel)?.usedBy.push(a.rel);
  }
  const scores = priorityScores(
    rows.map((r) => r.rel),
    link,
  );
  store.fileTable.setRanks(new Map(rows.map((r) => [r.id, scores.get(r.rel) ?? 0])));
  return { edges: edges.size, files: rows.length };
}

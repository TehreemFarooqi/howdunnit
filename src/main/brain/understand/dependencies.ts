import type { Store } from '../index/store';
import { IMPORT_RESOLUTION_LANGS } from '../index/graph';
import { isTestPath } from '../model/paths';
import { settingsFilesOf } from './map';
import { clean } from '../model/text';

// The dependency table of a page: what the rest of the system takes from the files of one functionality, and what those files take from
// the rest. A writer sees only its own files, and cannot tell from them who relies on them or what they rely on; the table gives it that,
// without a model call and without a second index: it is read from the import edges the index already holds and from the map's idea of
// which functionality owns which file. It is given to the writer as data, before the code.
//
// Used by: for each file of the functionality, the other functionalities whose files import it, most files first, and whether tests use
// it too. Only resolved edges are reported: the index resolves imports for some languages and not others, and a file the index found no
// importer for is not thereby unused (entry files are never imported, and some languages resolve few or no imports), so such a file has
// no line. A functionality whose files are mostly in languages without import resolution gets no table, and the message says nothing about it.
// Uses: the files outside the functionality that its files import, the most imported first, each with the functionality that owns it.
// The table is bounded and ordered by how many references each entry has, then by path, so the same index gives the same table.

/** The most characters of one table. */
export const MAX_DEPENDENCY_CHARS = 6_000;
/** The share of the table the "used by" part may take; the rest goes to "uses". */
const USED_BY_CHARS = 3_600;
/** The most functionalities named on one line. The rest are counted. */
const MAX_NAMED = 6;
const NO_OWNER = 'not part of any functionality';

export interface DependencyInput {
  /** The files of the functionality (or of the settings page). */
  own: readonly string[];
  /** The files `rel` imports, as the index resolved them. */
  importsOf(rel: string): readonly string[];
  /** The files that import `rel`. */
  importedBy(rel: string): readonly string[];
  /** The functionalities (ids) whose files include `rel`. Empty: no functionality. */
  ownersOf(rel: string): readonly string[];
  titleOf(id: string): string;
  isTest(rel: string): boolean;
  /** True when the index resolves imports for the language of `rel`. */
  resolves(rel: string): boolean;
}

/** The first line of every table: what it is, and that it is not the whole picture. */
export const DEPENDENCY_CAVEAT =
  'This table lists the imports the index could resolve and may be incomplete, so read the code for the rest.';

const oneLine = (s: string): string => clean(s);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Lines in order until `room` is used; the rest are counted in a last line. */
function fit(lines: string[], room: number): string[] {
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const rest = lines.length - i;
    const tail = `... and ${rest} more not listed`;
    // A line is kept when it fits and, unless it is the last, a line saying how many are left still fits after it.
    if (used + lines[i].length + 1 + (rest > 1 ? tail.length + 1 : 0) > room) {
      out.push(tail);
      return out;
    }
    out.push(lines[i]);
    used += lines[i].length + 1;
  }
  return out;
}

/**
 * The table for `own`, a functionality's files, written for the functionality `self` (whose own files are never reported as users of
 * themselves). Plain lines; empty when `own` is empty.
 */
export function dependencyTable(i: DependencyInput, self: string): string {
  const own = [...new Set(i.own)].sort();
  if (own.length === 0) return '';
  const inside = new Set(own);
  // Most files in languages whose imports the index does not resolve: there is no table, and the writer is told nothing about it.
  if (own.filter((f) => i.resolves(f)).length * 2 < own.length) return '';

  const usedBy: Array<{ count: number; rel: string; line: string }> = [];
  for (const rel of own) {
    const importers = [...new Set(i.importedBy(rel))].filter((f) => f !== rel);
    const tests = importers.filter((f) => i.isTest(f));
    const code = importers.filter((f) => !i.isTest(f));
    const byOwner = new Map<string, Set<string>>();
    for (const f of code) {
      if (inside.has(f) || i.ownersOf(f).includes(self)) continue;
      const owners = i.ownersOf(f);
      for (const o of owners.length > 0 ? owners : ['']) byOwner.set(o, (byOwner.get(o) ?? new Set()).add(f));
    }
    if (byOwner.size > 0) {
      const named = [...byOwner]
        .map(([o, files]) => ({
          name: o === '' ? 'files outside any functionality' : oneLine(i.titleOf(o)),
          n: files.size,
          loose: o === '',
        }))
        .sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
      const shown = named
        .slice(0, MAX_NAMED)
        .map((x) => (x.loose ? `${x.name} (${x.n})` : `${x.name} (${plural(x.n, 'file', 'files')})`));
      const more = named.length > MAX_NAMED ? `, and ${named.length - MAX_NAMED} more` : '';
      const count = named.reduce((a, x) => a + x.n, 0);
      usedBy.push({
        count,
        rel,
        line: `- ${oneLine(rel)}: used by ${shown.join(', ')}${more}${tests.length > 0 ? '; tests use it too' : ''}`,
      });
    }
  }
  usedBy.sort((a, b) => b.count - a.count || a.rel.localeCompare(b.rel));

  const uses = new Map<string, Set<string>>();
  for (const rel of own) {
    for (const target of new Set(i.importsOf(rel))) {
      if (inside.has(target) || i.isTest(target)) continue;
      uses.set(target, (uses.get(target) ?? new Set()).add(rel));
    }
  }
  const usesLines = [...uses]
    .map(([target, from]) => {
      const owners = i
        .ownersOf(target)
        .filter((o) => o !== self)
        .map((o) => oneLine(i.titleOf(o)));
      const owner = owners.length > 0 ? owners.slice(0, MAX_NAMED).join(', ') : NO_OWNER;
      return {
        count: from.size,
        target,
        line: `- ${oneLine(target)} (${owner}), imported by ${plural(from.size, 'file', 'files')} of this one`,
      };
    })
    .sort((a, b) => b.count - a.count || a.target.localeCompare(b.target));

  const parts: string[] = [];
  const first = fit(
    usedBy.map((u) => u.line),
    USED_BY_CHARS,
  );
  if (first.length > 0)
    parts.push('Used by (the other functionalities whose files import each file of this one):', ...first);
  const header2 = 'Uses (the files outside this one that its files import, with the functionality that owns each):';
  if (usesLines.length > 0) {
    const used = DEPENDENCY_CAVEAT.length + 2 + parts.join('\n').length + (parts.length > 0 ? 2 : 0);
    const room = MAX_DEPENDENCY_CHARS - used - header2.length - 1;
    if (parts.length > 0) parts.push('');
    parts.push(
      header2,
      ...fit(
        usesLines.map((u) => u.line),
        Math.max(0, room),
      ),
    );
  }
  return parts.length > 0 ? [DEPENDENCY_CAVEAT, '', ...parts].join('\n') : '';
}

/** The files and the edges of the index, in the shape `dependencyTable` reads. */
function inputOf(store: Store, own: string[]): DependencyInput {
  const rows = store.fileTable.fileIndexRows();
  const relOf = new Map(rows.map((r) => [r.id, r.rel] as const));
  const langOf = new Map(rows.map((r) => [r.rel, r.lang] as const));
  const imports = new Map<string, string[]>();
  const importers = new Map<string, string[]>();
  const edges = store.imports.importEdges();
  for (const e of edges) {
    const from = relOf.get(Number(e.src));
    const to = relOf.get(Number(e.dst));
    if (from === undefined || to === undefined || from === to) continue;
    imports.set(from, [...(imports.get(from) ?? []), to]);
    importers.set(to, [...(importers.get(to) ?? []), from]);
  }
  const live = store.topics.all().filter((t) => t.status !== 'dropped');
  const owners = new Map<string, string[]>();
  for (const t of live)
    for (const f of store.topics.topicFiles(t.id)) owners.set(f.rel, [...(owners.get(f.rel) ?? []), t.id]);
  const titles = new Map(live.map((t) => [t.id, t.title] as const));
  return {
    own,
    importsOf: (rel) => imports.get(rel) ?? [],
    importedBy: (rel) => importers.get(rel) ?? [],
    ownersOf: (rel) => owners.get(rel) ?? [],
    titleOf: (id) => titles.get(id) ?? 'another functionality',
    isTest: isTestPath,
    resolves: (rel) => IMPORT_RESOLUTION_LANGS.has(langOf.get(rel) ?? ''),
  };
}

/** The table of one functionality, from the index and the map. Empty when it has no file the index holds. */
export function dependencyTableOf(store: Store, topicId: string): string {
  const held = new Set(store.fileTable.fileIndexRows().map((r) => r.rel));
  return dependencyTable(
    inputOf(
      store,
      store.topics
        .topicFiles(topicId)
        .map((f) => f.rel)
        .filter((r) => held.has(r)),
    ),
    topicId,
  );
}

/** The table of the settings page: for the files the map named as defining settings. */
export function settingsDependencyTable(store: Store): string {
  const held = new Set(store.fileTable.fileIndexRows().map((r) => r.rel));
  return dependencyTable(
    inputOf(
      store,
      settingsFilesOf(store).filter((r) => held.has(r)),
    ),
    'settings',
  );
}

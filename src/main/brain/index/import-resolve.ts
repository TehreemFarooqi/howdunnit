import { posix } from 'node:path';

export interface PathIndex {
  files: ReadonlySet<string>;
  /** Lower-case base name to the paths that have it. */
  byBase: ReadonlyMap<string, string[]>;
  /** Folder to the files directly in it. */
  byDir: ReadonlyMap<string, string[]>;
  /** Lower-case last folder name to the folders that end with it. */
  byDirLast: ReadonlyMap<string, string[]>;
}

export function pathIndex(rels: string[]): PathIndex {
  const byBase = new Map<string, string[]>();
  const byDir = new Map<string, string[]>();
  const push = (m: Map<string, string[]>, k: string, v: string): void => {
    const a = m.get(k);
    if (a) a.push(v);
    else m.set(k, [v]);
  };
  for (const r of rels) {
    push(byBase, posix.basename(r).toLowerCase(), r);
    push(byDir, posix.dirname(r), r);
  }
  const byDirLast = new Map<string, string[]>();
  for (const d of byDir.keys()) push(byDirLast, posix.basename(d).toLowerCase(), d);
  return { files: new Set(rels), byBase, byDir, byDirLast };
}

const shortest = (a: string, b: string): number => a.length - b.length || (a < b ? -1 : 1);
const join = (...parts: string[]): string => posix.normalize(parts.filter((p) => p && p !== '.').join('/'));
const first = (ix: PathIndex, cands: string[]): string[] => {
  const hit = cands.find((c) => ix.files.has(c));
  return hit ? [hit] : [];
};
const endsWith = (ix: PathIndex, base: string, tail: string): string[] =>
  (ix.byBase.get(base.toLowerCase()) ?? [])
    .filter((f) => f === tail || f.toLowerCase().endsWith(`/${tail.toLowerCase()}`))
    .sort(shortest);

const ECMA_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

export function ecmaImport(from: string, spec: string, ix: PathIndex): string[] {
  if (!spec.startsWith('.')) return [];
  const base = join(posix.dirname(from), spec);
  if (base.startsWith('..')) return [];
  const bare = base.replace(/\.(js|jsx|mjs|cjs)$/, '');
  return first(ix, [
    base,
    ...ECMA_EXT.map((e) => base + e),
    ...ECMA_EXT.map((e) => bare + e),
    ...ECMA_EXT.map((e) => `${base}/index${e}`),
  ]);
}

export function pythonImport(from: string, spec: string, ix: PathIndex): string[] {
  const m = /^(\.*)(.*)$/.exec(spec) as RegExpExecArray;
  const dots = m[1].length;
  const parts = m[2] ? m[2].split('.') : [];
  const mod = (p: string): string[] => first(ix, [`${p}.py`, `${p}/__init__.py`]);
  if (dots > 0) {
    let dir = posix.dirname(from);
    for (let i = 1; i < dots; i++) dir = posix.dirname(dir);
    const p = join(dir === '.' ? '' : dir, ...parts);
    return p === '.' || p === '' ? first(ix, ['__init__.py']) : mod(p);
  }
  if (parts.length === 0) return [];
  const tail = parts.join('/');
  const last = parts[parts.length - 1];
  return [...endsWith(ix, `${last}.py`, `${tail}.py`), ...endsWith(ix, '__init__.py', `${tail}/__init__.py`)]
    .sort(shortest)
    .slice(0, 2);
}

function goDirs(spec: string, ix: PathIndex): string[] {
  if (!spec.split('/')[0].includes('.')) return []; // the standard library has no dotted host
  const segs = spec.split('/');
  const suffix = segs.slice(-2).join('/');
  return (ix.byDirLast.get(segs[segs.length - 1].toLowerCase()) ?? []).filter(
    (d) => d === suffix || d.endsWith(`/${suffix}`) || d === segs[segs.length - 1],
  );
}

export function goImport(_from: string, spec: string, ix: PathIndex): string[] {
  return goDirs(spec, ix)
    .flatMap((d) => (ix.byDir.get(d) ?? []).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')))
    .sort(shortest)
    .slice(0, 3);
}

/**
 * Every non-test file of the Go package an import path names, for resolving a call through it. When several folders end the same
 * way, the longest folder path that the import path itself ends with is the package (a module nested in a command's folder keeps
 * its own `internal/config`); none of them ending the import path, the one nearest the root.
 */
export function goPackageFiles(spec: string, ix: PathIndex): string[] {
  const depth = (d: string): number => d.split('/').length;
  const dirs = goDirs(spec, ix);
  const ends = dirs.filter((d) => spec === d || spec.endsWith(`/${d}`));
  const pick =
    ends.length > 0
      ? ends.sort((a, b) => depth(b) - depth(a))
      : dirs.sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));
  const best = pick.filter((d) => depth(d) === depth(pick[0]));
  return best
    .flatMap((d) => (ix.byDir.get(d) ?? []).filter((f) => f.endsWith('.go') && !f.endsWith('_test.go')))
    .sort(shortest);
}

export function rustImport(from: string, spec: string, ix: PathIndex): string[] {
  const dir = posix.dirname(from);
  if (spec.startsWith('mod:')) return first(ix, [join(dir, `${spec.slice(4)}.rs`), join(dir, spec.slice(4), 'mod.rs')]);
  const segs = spec.replace(/\{.*$/, '').split('::').filter(Boolean);
  const parts = from.split('/');
  const src = parts.lastIndexOf('src');
  const bases: Record<string, string> = {
    crate: src >= 0 ? parts.slice(0, src + 1).join('/') : '',
    super: posix.dirname(dir),
    self: dir,
  };
  if (!Object.hasOwn(bases, segs[0])) return [];
  const base = bases[segs[0]] === '.' ? '' : bases[segs[0]];
  const rest = segs.slice(1);
  for (let n = rest.length; n > 0; n--) {
    const p = join(base, ...rest.slice(0, n));
    const hit = first(ix, [`${p}.rs`, `${p}/mod.rs`]);
    if (hit.length) return hit;
  }
  return [];
}

export function javaImport(_from: string, spec: string, ix: PathIndex): string[] {
  if (spec.endsWith('.*')) return [];
  const parts = spec.split('.');
  for (const n of [parts.length, parts.length - 1]) {
    if (n < 1) continue;
    const found = endsWith(ix, `${parts[n - 1]}.java`, `${parts.slice(0, n).join('/')}.java`);
    if (found.length) return found.slice(0, 1);
  }
  return [];
}

export function cppImport(from: string, spec: string, ix: PathIndex): string[] {
  const near = first(ix, [join(posix.dirname(from), spec)]);
  if (near.length) return near;
  const same = ix.byBase.get(posix.basename(spec).toLowerCase()) ?? [];
  return same.length === 1 ? same : []; // two headers with one name: no edge rather than a wrong one
}

export function rubyImport(from: string, spec: string, ix: PathIndex): string[] {
  const name = spec.endsWith('.rb') ? spec : `${spec}.rb`;
  if (spec.startsWith('.')) return first(ix, [join(posix.dirname(from), name)]);
  const found = endsWith(ix, posix.basename(name), name);
  return found.length === 1 ? found : [];
}

export function phpImport(from: string, spec: string, ix: PathIndex): string[] {
  if (!/\.php$/i.test(spec)) return [];
  const near = first(ix, [join(posix.dirname(from), spec), spec]);
  if (near.length) return near;
  const found = endsWith(ix, posix.basename(spec), spec);
  return found.length === 1 ? found : [];
}

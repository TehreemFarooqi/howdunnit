import { posix } from 'node:path';
import { goPackageFiles, pathIndex, resolveImport, type PathIndex } from './graph';
import { SPECS } from './lang';
import { lastPart } from './lang/uses';
import type { GrammarId } from './parse/runtime';
import type { CallEdge, CallTier, RawUse, Store, SymbolKind } from './store';
import { isTestPath } from '../model/paths';

/** At most this many definitions of one name are kept as a call's possible targets; more means the name is too common to say. */
export const MAX_AMBIGUOUS = 5;
const MIN_VALUE_NAME = 3;

const CALL_KINDS: ReadonlySet<SymbolKind> = new Set(['function', 'method', 'class', 'struct', 'type', 'macro']);
const VALUE_KINDS: ReadonlySet<SymbolKind> = new Set(['function', 'method']);
const SCAN_KINDS: ReadonlySet<SymbolKind> = new Set([
  'function',
  'method',
  'class',
  'struct',
  'type',
  'interface',
  'enum',
  'trait',
]);
/** The kinds a receiver's declared type can be: what a method belongs to. */
const TYPE_KINDS: ReadonlySet<SymbolKind> = new Set(['class', 'struct', 'type', 'interface', 'enum', 'trait']);
/** What a token-scanned call calls its own object. */
const SCAN_SELF: ReadonlySet<string> = new Set(['self', 'this', 'Self', 'super']);

interface Def {
  id: number;
  fileId: number;
  rel: string;
  dir: string;
  name: string;
  kind: SymbolKind;
  owner: string;
  isMethod: boolean;
  isTest: boolean;
}

/** The definitions of one name that a use may mean, grouped once by file, folder and owner so a use never scans the whole name. */
class Pool {
  readonly byFile = new Map<number, Def[]>();
  readonly byDir = new Map<string, Def[]>();
  private owners?: Map<string, Def[]>;
  private methodPool?: Pool;
  private plainPool?: Pool;
  constructor(readonly list: readonly Def[]) {
    for (const d of list) {
      push(this.byFile, d.fileId, d);
      push(this.byDir, d.dir, d);
    }
  }
  get methods(): Pool {
    return (this.methodPool ??= new Pool(this.list.filter((d) => d.isMethod)));
  }
  get plain(): Pool {
    return (this.plainPool ??= new Pool(this.list.filter((d) => !d.isMethod)));
  }
  ownedBy(owner: string): readonly Def[] {
    if (!this.owners) {
      this.owners = new Map();
      for (const d of this.list) if (d.owner !== '') push(this.owners, d.owner, d);
    }
    return this.owners.get(owner) ?? [];
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const l = m.get(k);
  if (l) l.push(v);
  else m.set(k, [v]);
}

interface FileCtx {
  fileId: number;
  rel: string;
  dir: string;
  lang: string;
  selfNames: ReadonlySet<string>;
  implicitSelf: boolean;
  /** Local name to the import specs it may stand for (explicit renames, the last part of every import, a Go package clause). */
  names: Map<string, string[]>;
  /** Names taken out of a module (`{ a as b }`): local name to where it comes from. */
  members: Map<string, { spec: string; name: string }[]>;
}

/** The names an import spec is usually called by in code: its last part (`api/v1` is `v1` and `api`). */
export function implicitNames(spec: string): string[] {
  const s = spec
    .replace(/^mod:/, '')
    .replace(/\.\*$/, '')
    .replace(/\{.*$/s, '')
    .replace(/\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|rb|php|h|hpp|hh|cpp|cc|cxx|c)$/i, '');
  const parts = s.split(/[/\\:.]+/).filter(Boolean);
  if (parts.length === 0) return [];
  const last = parts[parts.length - 1];
  return /^v\d+$/.test(last) && parts.length > 1 ? [last, parts[parts.length - 2]] : [last];
}

/**
 * Resolves every raw use of every function to the definitions it names, with how sure the match is, and stores the call
 * edges (replacing all earlier ones). Order of tiers, the first that matches decides:
 * own object's method (certain), a qualifier that is an import alias, with the name defined in what the import resolves to
 * (certain), the same file (certain), the same folder (probable), defined once in the project (probable), two to five places
 * (ambiguous, each kept), otherwise outside and dropped. A call on another object looks only among methods, from the folder on.
 * A use in code that is not a test never sees a definition in a test file.
 */
export function resolveCalls(store: Store): { edges: number; uses: number; ms: number } {
  const t0 = performance.now();
  const rows = store.fileTable.fileIndexRows();
  const ix = pathIndex(rows.map((r) => r.rel));
  const fileInfo = new Map(rows.map((r) => [r.id, r]));
  const idOfRel = new Map(rows.map((r) => [r.rel, r.id]));
  const packages = store.calls.allPackages();

  const fnInfo = new Map<string, string>();
  const receiverOf = new Map<string, string>();
  for (const i of store.calls.allFnInfo()) {
    fnInfo.set(`${i.fileId}:${i.startLine}:${i.name}`, i.owner);
    receiverOf.set(`${i.fileId}:${i.startLine}:${i.name}`, i.receiver);
  }
  const testFile = new Map<number, boolean>(rows.map((r) => [r.id, isTestPath(r.rel)]));
  const defs = new Map<string, Def[]>();
  const callers = new Map<string, Def>();
  for (const s of store.symbols.allSymbolRefs()) {
    const row = fileInfo.get(s.fileId);
    if (!row || (!SCAN_KINDS.has(s.kind) && s.kind !== 'macro')) continue;
    const cut = s.name.lastIndexOf('::');
    const base = cut >= 0 ? s.name.slice(cut + 2) : s.name;
    if (!base) continue;
    const owner =
      fnInfo.get(`${s.fileId}:${s.startLine}:${s.name}`) ??
      (cut > 0 ? (s.name.slice(0, cut).split('::').pop() ?? '') : '');
    const d: Def = {
      id: s.id,
      fileId: s.fileId,
      rel: row.rel,
      dir: posix.dirname(row.rel),
      name: base,
      kind: s.kind,
      owner,
      isMethod: s.kind === 'method' || owner !== '',
      isTest: testFile.get(s.fileId) === true,
    };
    push(defs, base, d);
    if (s.kind === 'function' || s.kind === 'method') callers.set(`${s.fileId}:${s.startLine}:${s.name}`, d);
  }

  // The types the project defines, by name: a receiver whose declared type is not one of these is from outside the project.
  const typeDefs = new Map<string, Def[]>();
  for (const list of defs.values()) for (const d of list) if (TYPE_KINDS.has(d.kind)) push(typeDefs, d.name, d);
  const typeDefsOf = (name: string, withTests: boolean): readonly Def[] =>
    (typeDefs.get(name) ?? []).filter((d) => withTests || !d.isTest);

  // The type each struct field is declared with, by owner and name; a field declared twice with different types has none.
  const fieldTypes = new Map<string, { type: string; fileId: number }>();
  for (const f of store.calls.allFields()) {
    const k = `${f.owner}|${f.name}`;
    const prev = fieldTypes.get(k);
    fieldTypes.set(
      k,
      prev === undefined || prev.type === f.type ? { type: f.type, fileId: f.fileId } : { type: '', fileId: f.fileId },
    );
  }
  // The type is written as the declaring file writes it, so a package name in it is read with that file's imports.
  const fieldType = (owner: string, name: string): { type: string; ctx: FileCtx } | undefined => {
    const f = fieldTypes.get(`${owner}|${name}`);
    const c = f && f.type !== '' ? ctxOf(f.fileId) : undefined;
    return f && c ? { type: f.type, ctx: c } : undefined;
  };

  const pools = new Map<string, Pool>();
  const kindIds = new Map<ReadonlySet<SymbolKind>, string>([
    [CALL_KINDS, 'c'],
    [VALUE_KINDS, 'v'],
    [SCAN_KINDS, 's'],
  ]);
  const poolOf = (name: string, kinds: ReadonlySet<SymbolKind>, withTests: boolean): Pool => {
    const key = `${kindIds.get(kinds)}${withTests ? 't' : 'p'}|${name}`;
    let p = pools.get(key);
    if (!p) {
      p = new Pool((defs.get(name) ?? []).filter((d) => kinds.has(d.kind) && (withTests || !d.isTest)));
      pools.set(key, p);
    }
    return p;
  };

  const explicit = new Map<number, { alias: string; spec: string; member: boolean; name: string }[]>();
  for (const a of store.calls.allAliases()) push(explicit, a.fileId, a);
  const importsOf = new Map<number, string[]>();
  for (const i of store.imports.allImports()) if (i.kind === 'import') push(importsOf, i.fileId, i.spec);

  const fileCache = new Map<string, Set<number>>();
  /** The ids of the files an import spec names, seen from one file. */
  const filesOf = (ctx: FileCtx, spec: string): Set<number> => {
    // A Go package resolves the same from every file; the others depend on where the importing file is.
    const key = ctx.lang === 'go' ? `go|${spec}` : `${ctx.fileId}|${spec}`;
    let s = fileCache.get(key);
    if (!s) {
      const rels =
        ctx.lang === 'go'
          ? goPackageFiles(spec, ix as PathIndex)
          : resolveImport(ctx.lang, ctx.rel, spec, ix as PathIndex);
      s = new Set(rels.flatMap((r) => (idOfRel.has(r) ? [idOfRel.get(r) as number] : [])));
      fileCache.set(key, s);
    }
    return s;
  };

  const ctxOf = (fileId: number): FileCtx | undefined => {
    const row = fileInfo.get(fileId);
    if (!row) return undefined;
    const spec = SPECS[row.lang as GrammarId]?.uses;
    const ctx: FileCtx = {
      fileId,
      rel: row.rel,
      dir: posix.dirname(row.rel),
      lang: row.lang,
      selfNames: spec?.selfNames ?? new Set(),
      implicitSelf: spec?.implicitSelf === true,
      names: new Map(),
      members: new Map(),
    };
    const add = (alias: string, s: string): void => {
      const l = ctx.names.get(alias);
      if (l) {
        if (!l.includes(s)) l.push(s);
      } else ctx.names.set(alias, [s]);
    };
    for (const s of importsOf.get(fileId) ?? []) {
      for (const n of implicitNames(s)) add(n, s);
      if (row.lang === 'go')
        for (const f of filesOf(ctx, s)) {
          const p = packages.get(f);
          if (p) add(p, s); // a package is called by the name its clause gives, which can differ from its folder
        }
    }
    for (const a of explicit.get(fileId) ?? []) {
      add(a.alias, a.spec);
      if (a.member) push(ctx.members, a.alias, { spec: a.spec, name: a.name });
    }
    return ctx;
  };

  const edges = new Map<string, CallEdge>();
  const rank: Record<CallTier, number> = { certain: 0, probable: 1, ambiguous: 2 };
  let usesRead = 0;
  let curFile = -1;
  let ctx: FileCtx | undefined;
  for (const { fileId, use } of store.calls.allUses()) {
    usesRead++;
    if (fileId !== curFile) {
      curFile = fileId;
      ctx = ctxOf(fileId);
    }
    if (!ctx) continue;
    const key = `${fileId}:${use.callerLine}:${use.callerName}`;
    const caller = callers.get(key);
    if (!caller) continue;
    const env: Env = { ctx, caller, receiver: receiverOf.get(key) ?? '', poolOf, filesOf, typeDefsOf, fieldType };
    for (const hit of resolveUse(use, env)) {
      if (hit.id === caller.id) continue;
      const k = `${caller.id}>${hit.id}>${use.kind}`;
      const prev = edges.get(k);
      if (!prev || rank[hit.tier] < rank[prev.tier])
        edges.set(k, {
          src: caller.id,
          dst: hit.id,
          kind: use.kind,
          tier: hit.tier,
          line: prev ? Math.min(prev.line, use.line) : use.line,
          scan: prev ? prev.scan && use.scan : use.scan,
          via: hit.via ?? '',
        });
      else if (use.line < prev.line) prev.line = use.line;
    }
  }
  store.calls.replaceCallEdges([...edges.values()]);
  return { edges: edges.size, uses: usesRead, ms: performance.now() - t0 };
}

interface Hit {
  id: number;
  tier: CallTier;
  /** The receiver type the match was decided by. */
  via?: string;
}

interface Env {
  ctx: FileCtx;
  caller: Def;
  receiver: string;
  poolOf: (name: string, kinds: ReadonlySet<SymbolKind>, withTests: boolean) => Pool;
  filesOf: (ctx: FileCtx, spec: string) => Set<number>;
  typeDefsOf: (name: string, withTests: boolean) => readonly Def[];
  fieldType: (owner: string, name: string) => { type: string; ctx: FileCtx } | undefined;
}

const hits = (ds: readonly Def[], tier: CallTier, via?: string): Hit[] => ds.map((d) => ({ id: d.id, tier, via }));

/** The same matches with no more certainty than a set of alternatives: the receiver's type is not known. */
const ambiguous = (hs: Hit[], via?: string): Hit[] =>
  hs.map((h) => ({ id: h.id, tier: 'ambiguous' as const, via: via ?? h.via }));

/** A receiver type as written (`target.Item`, `Repo`, `a::B`): the type's name and the package or path before it. */
function splitType(t: string): { name: string; pkg: string } {
  const name = lastPart(t);
  return { name, pkg: t.slice(0, Math.max(0, t.length - name.length)).replace(/[.:]+$/, '') };
}

/** Tiers 3 to 7 over a pool of candidates: same file, same folder, unique in the project, two to five, otherwise outside. */
function byLocality(pool: Pool, caller: Def, from: 3 | 4, skip?: number): Hit[] {
  /** The list without the definition `skip`, when that can change the answer: a list over the limit stays over it with one fewer. */
  const without = (list: readonly Def[]): readonly Def[] =>
    skip === undefined || list.length > MAX_AMBIGUOUS + 1 ? list : list.filter((d) => d.id !== skip);
  if (from <= 3) {
    const same = without(pool.byFile.get(caller.fileId) ?? []);
    if (same.length > 0 && same.length <= MAX_AMBIGUOUS) return hits(same, 'certain');
  }
  const near = without(pool.byDir.get(caller.dir) ?? []);
  if (near.length > 0 && near.length <= MAX_AMBIGUOUS) return hits(near, 'probable');
  const all = without(pool.list);
  if (all.length === 1) return hits(all, 'probable');
  if (all.length >= 2 && all.length <= MAX_AMBIGUOUS) return hits(all, 'ambiguous');
  return [];
}

const nearOwn = (defs: readonly Def[], caller: Def): Def[] =>
  defs.filter((d) => d.isMethod && (d.fileId === caller.fileId || d.dir === caller.dir));

function resolveUse(u: RawUse, env: Env): Hit[] {
  const { ctx, caller, receiver } = env;
  const kinds = u.scan ? SCAN_KINDS : u.kind === 'call' ? CALL_KINDS : VALUE_KINDS;
  if (u.kind === 'value' && u.name.length < MIN_VALUE_NAME) return [];
  const withTests = caller.isTest;
  const pool = env.poolOf(u.name, kinds, withTests);
  const q = u.qualifier;
  if (q === '') {
    // A name taken out of a module: it is what that module defines, or something outside the project.
    const member = ctx.members.get(u.name);
    if (member) {
      const found: Def[] = [];
      for (const m of member) {
        const mp = env.poolOf(m.name, kinds, withTests);
        for (const f of env.filesOf(ctx, m.spec)) found.push(...(mp.byFile.get(f) ?? []));
      }
      return hits(found, 'certain');
    }
    if (ctx.implicitSelf && caller.owner) {
      const own = nearOwn(pool.ownedBy(caller.owner), caller);
      if (own.length > 0) return hits(own, 'certain');
    }
    if (pool.list.length === 0) return [];
    return byLocality(ctx.implicitSelf || u.scan ? pool : pool.plain, caller, 3);
  }
  if (pool.list.length === 0) return [];
  if (u.scan) return resolveScanned(u, env, pool);
  if (ctx.selfNames.has(q) || (receiver !== '' && q === receiver)) {
    const own = caller.owner !== '' ? nearOwn(pool.ownedBy(caller.owner), caller) : [];
    if (own.length > 0) return hits(own, 'certain');
    return byLocality(pool.methods, caller, 4); // inherited, or defined on a type this one extends
  }
  // The receiver's declared type, from the parameters, the locals or the fields: it shadows a package of the same name.
  let recvType = u.recvType ?? '';
  let typeCtx = ctx;
  if (!recvType && caller.owner !== '') {
    // `recv.field.method()`: the type the struct of the own object declares for the field.
    const [head, field, ...rest] = q.split('.');
    if (field && rest.length === 0 && ((receiver !== '' && head === receiver) || ctx.selfNames.has(head))) {
      const declared = env.fieldType(caller.owner, field);
      if (declared) {
        recvType = declared.type;
        typeCtx = declared.ctx;
      }
    }
  }
  if (recvType) return resolveTyped(recvType, pool, env, typeCtx);
  const parts = q.split(/::|\./).filter(Boolean);
  const aliasKey = [q, parts[0], parts[parts.length - 1]].find((k) => k !== undefined && ctx.names.has(k));
  if (aliasKey !== undefined) {
    const files = new Set((ctx.names.get(aliasKey) ?? []).flatMap((s) => [...env.filesOf(ctx, s)]));
    const found: Def[] = [];
    for (const f of files) found.push(...(pool.byFile.get(f) ?? []));
    if (found.length > 0) {
      const plain = found.filter((d) => !d.isMethod);
      const chosen = plain.length > 0 ? plain : found;
      // The qualifier fixes the package: several definitions inside it are certain; only different folders leave it open.
      const dirs = new Set(chosen.map((d) => d.dir));
      if (chosen.length > MAX_AMBIGUOUS) return [];
      return hits(chosen, dirs.size === 1 ? 'certain' : 'ambiguous');
    }
    // The name is not in what the import names: if the import is a project package, the qualifier is a local variable that shares its name.
    if (files.size === 0) return [];
  }
  // A selector that is not called reads a field, or names a method of another object: it is not a function used as a value.
  if (u.kind === 'value' && ctx.lang === 'go') return [];
  const typeName = lastPart(q);
  const typed = SPECS[ctx.lang as GrammarId]?.uses?.typedReceivers === true;
  // A qualifier that names a type of the project is a call on the type (`Type::new`, `Class.make`); otherwise it is a variable.
  const isType = !typed || env.typeDefsOf(typeName, caller.isTest).length > 0;
  const owned = isType ? pool.ownedBy(typeName) : [];
  if (owned.length === 1) return hits(owned, owned[0].fileId === caller.fileId ? 'certain' : 'probable');
  if (owned.length >= 2 && owned.length <= MAX_AMBIGUOUS) return hits(owned, 'ambiguous');
  const rest = byLocality(pool.methods, caller, 4);
  // A variable whose type is not known may be anything, including a type from outside the project.
  return typed && !isType ? ambiguous(rest) : rest;
}

/**
 * A call on a receiver whose declared type is known. A type the project does not define is outside it, so the call has no
 * edge, whatever the project has under the same method name. A type the project defines gives its own method (certain); a
 * type with no such method of its own (an interface, or a method it inherits or embeds) leaves the methods of that name
 * found around it as alternatives.
 */
function resolveTyped(recvType: string, pool: Pool, env: Env, ctx: FileCtx = env.ctx): Hit[] {
  const { caller } = env;
  const { name, pkg } = splitType(recvType);
  const defs = env.typeDefsOf(name, caller.isTest);
  let owned: readonly Def[];
  if (ctx.lang === 'go') {
    let inPackage: (d: Def) => boolean;
    if (pkg) {
      const files = new Set((ctx.names.get(pkg) ?? []).flatMap((s) => [...env.filesOf(ctx, s)]));
      inPackage = (d) => files.has(d.fileId);
    } else inPackage = (d) => d.dir === ctx.dir;
    if (!defs.some(inPackage)) return [];
    owned = pool.ownedBy(name).filter(inPackage);
  } else {
    if (defs.length === 0) return [];
    owned = pool.ownedBy(name);
  }
  if (owned.length === 1) return hits(owned, 'certain', recvType);
  if (owned.length >= 2 && owned.length <= MAX_AMBIGUOUS) return hits(owned, 'ambiguous', recvType);
  // The type's own method is not among the project's definitions: whoever implements or embeds it is, wherever it is.
  const around =
    pool.methods.list.length <= MAX_AMBIGUOUS
      ? hits(pool.methods.list, 'ambiguous')
      : byLocality(pool.methods, caller, 4);
  return ambiguous(around, recvType);
}

/**
 * A name found by the token scan of a file read without a syntax tree. A call on the own object, or on a type that is
 * the caller's own, may meet a definition of the same file. A call on any other receiver may not: the receiver is a
 * different object, and a variable's type is not known, so it is never more than ambiguous. A call on a type the project
 * does not define is outside the project.
 */
function resolveScanned(u: RawUse, env: Env, pool: Pool): Hit[] {
  const { caller } = env;
  const q = u.qualifier;
  if (SCAN_SELF.has(q)) return byLocality(pool, caller, 3);
  if (/^[A-Z_]/.test(q) && !q.includes('.')) {
    const own = env.typeDefsOf(q, caller.isTest);
    if (own.length === 0) return [];
    // The caller itself is not what it calls: a function that forwards to the same name on another type has its own name in this file too.
    return byLocality(pool, caller, own.some((d) => d.fileId === caller.fileId) ? 3 : 4, caller.id);
  }
  return ambiguous(byLocality(pool, caller, 4));
}

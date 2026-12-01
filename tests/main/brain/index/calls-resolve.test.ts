import { tempDir } from '../../../helpers/temp';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveCalls } from '../../../../src/main/brain/index/calls';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { Store, type CallEdgeRow } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { createFixtureProject } from '../../../helpers/fixture-project';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A store holding the given files, read the way the index reads them, with the call edges resolved. */
async function build(
  files: Record<string, string>,
): Promise<{ store: Store; edges: (from: string, to?: string) => CallEdgeRow[] }> {
  const dir = tempDir('calls-');
  made.push(dir);
  const store = new Store(join(dir, 'i.db'));
  await load(store, files);
  const edges = (from: string, to?: string): CallEdgeRow[] => {
    const out: CallEdgeRow[] = [];
    for (const r of store.fileTable.fileIndexRows())
      for (const s of store.symbols.symbolRefsOfFile(r.id))
        for (const e of store.calls.callsFrom(s.id)) if (e.srcName === from && (!to || e.dstName === to)) out.push(e);
    return out;
  };
  return { store, edges };
}

async function load(store: Store, files: Record<string, string>): Promise<void> {
  for (const [rel, src] of Object.entries(files)) {
    const facts = await extractFacts(rel, src);
    store.fileTable.replaceFileIndex({
      path: `/p/${rel}`,
      rel,
      lang: facts.lang,
      role: facts.role,
      method: facts.method,
      lines: src.split('\n').length,
      pathTokens: '',
      symbolTokens: '',
      symbols: facts.symbols,
      imports: facts.imports,
      uses: facts.uses,
      fnInfo: facts.fnInfo,
      aliases: facts.aliases,
      comments: [],
    });
  }
  resolveCalls(store);
}

const tiers = (es: CallEdgeRow[]): string[] => es.map((e) => `${e.dstRel}:${e.dstName}:${e.tier}`).sort();

describe('resolving a use to a definition, by tier', () => {
  it('tier 1: a call on the own object goes to a method of the same type (Go receiver, Python self)', async () => {
    const { edges, store } = await build({
      'p/a.go': 'package p\nfunc (s *Svc) Run() {\n  s.step()\n}\nfunc (s *Svc) step() {}\nfunc (o *Other) step() {}\n',
      'p/b.py':
        'class A:\n  def run(self):\n    self.go()\n  def go(self):\n    pass\nclass B:\n  def go(self):\n    pass\n',
    });
    expect(tiers(edges('Run'))).toEqual(['p/a.go:step:certain']);
    expect(edges('Run')[0].line).toBe(3);
    expect(tiers(edges('run'))).toEqual(['p/b.py:go:certain']);
    store.close();
  });

  it('tier 2: a qualifier that is an import alias goes to the file the import names, even when another file defines the name', async () => {
    const { edges, store } = await build({
      'main.go': 'package main\nimport pk "example.com/m/util"\nfunc Main() {\n  pk.Do()\n}\n',
      'util/util.go': 'package util\nfunc Do() {}\n',
      'other/other.go': 'package other\nfunc Do() {}\n',
    });
    expect(tiers(edges('Main'))).toEqual(['util/util.go:Do:certain']);
    store.close();
  });

  it('tier 2: a qualifier from the standard library or another package is outside, and not matched by name', async () => {
    const { edges, store } = await build({
      'main.go': 'package main\nimport "fmt"\nfunc Main() {\n  fmt.Errorf("x")\n}\n',
      'q/q.go': 'package q\nfunc (e *E) Errorf() {}\n',
    });
    expect(edges('Main')).toEqual([]);
    store.close();
  });

  it('tier 2: a name taken out of a module goes to that module', async () => {
    const { edges, store } = await build({
      'a.ts': 'import { helper as h } from "./lib";\nexport function main() { h(); }\n',
      'lib.ts': 'export function helper() {}\n',
      'other.ts': 'export function helper() {}\n',
    });
    expect(tiers(edges('main'))).toEqual(['lib.ts:helper:certain']);
    store.close();
  });

  it('tier 3: the same file is certain', async () => {
    const { edges, store } = await build({
      'a.ts': 'export function main() { helper(); }\nfunction helper() {}\n',
      'sub/b.ts': 'export function helper() {}\n',
    });
    expect(tiers(edges('main'))).toEqual(['a.ts:helper:certain']);
    store.close();
  });

  it('tier 4: the same folder is probable', async () => {
    const { edges, store } = await build({
      'pkg/a.go': 'package pkg\nfunc Main() {\n  helper()\n}\n',
      'pkg/b.go': 'package pkg\nfunc helper() {}\n',
      'far/c.go': 'package far\nfunc helper() {}\n',
    });
    expect(tiers(edges('Main'))).toEqual(['pkg/b.go:helper:probable']);
    store.close();
  });

  it('tier 5: a name defined once in the project is probable', async () => {
    const { edges, store } = await build({
      'a/x.go': 'package a\nfunc Main() {\n  helper()\n}\n',
      'b/y.go': 'package b\nfunc helper() {}\n',
    });
    expect(tiers(edges('Main'))).toEqual(['b/y.go:helper:probable']);
    store.close();
  });

  it('tier 6: two definitions are ambiguous and both are kept', async () => {
    const { edges, store } = await build({
      'a/x.go': 'package a\nfunc Main() {\n  helper()\n}\n',
      'b/y.go': 'package b\nfunc helper() {}\n',
      'c/z.go': 'package c\nfunc helper() {}\n',
    });
    expect(tiers(edges('Main'))).toEqual(['b/y.go:helper:ambiguous', 'c/z.go:helper:ambiguous']);
    store.close();
  });

  it('tier 7: six definitions, or none, is outside and nothing is kept', async () => {
    const files: Record<string, string> = { 'a/x.go': 'package a\nfunc Main() {\n  helper()\n  missing()\n}\n' };
    for (const d of 'bcdefg') files[`${d}/y.go`] = `package ${d}\nfunc helper() {}\n`;
    const { edges, store } = await build(files);
    expect(edges('Main')).toEqual([]);
    store.close();
  });

  it('a call on another receiver is matched among methods only', async () => {
    const { edges, store } = await build({
      'a.ts': 'export function main(x: Q) { x.save(); }\n',
      'q.ts': 'export function save() {}\nexport class Q { save() {} }\n',
    });
    expect(tiers(edges('main'))).toEqual(['q.ts:save:certain']); // x is declared as a Q
    expect(edges('main')[0].dstLine).toBe(2);
    store.close();
  });

  it('a construction goes to the class, and a Rust type path to the method of that type', async () => {
    const { edges, store } = await build({
      'a.ts': 'export function main() { new Widget(); }\nclass Widget {}\n',
      'b.rs': 'fn run() { Thing::make(); }\nimpl Thing { fn make() {} }\nimpl Other { fn make() {} }\n',
    });
    expect(tiers(edges('main'))).toEqual(['a.ts:Widget:certain']);
    expect(tiers(edges('run'))).toEqual(['b.rs:make:certain']);
    store.close();
  });

  it('a function passed as a value is a value edge, and one that nothing names has no incoming edge', async () => {
    const { edges, store } = await build({
      'a.go': 'package main\nfunc Main() {\n  r.Get("/x", handleX)\n}\nfunc handleX() {}\nfunc Unused() {}\n',
    });
    const e = edges('Main', 'handleX');
    expect(e.map((x) => [x.kind, x.tier])).toEqual([['value', 'certain']]);
    const unused = store.symbols
      .symbolRefsOfFile(store.fileTable.fileIndexRows()[0].id)
      .find((s) => s.name === 'Unused')!;
    expect(store.calls.callsTo(unused.id)).toEqual([]);
    const handle = store.symbols
      .symbolRefsOfFile(store.fileTable.fileIndexRows()[0].id)
      .find((s) => s.name === 'handleX')!;
    expect(store.calls.callsTo(handle.id).map((x) => x.srcName)).toEqual(['Main']);
    store.close();
  });

  it('a name in a comment or a string makes no edge', async () => {
    const { edges, store } = await build({
      'a.ts': 'export function main() {\n  // helper()\n  const s = "helper()";\n}\nfunction helper() {}\n',
    });
    expect(edges('main')).toEqual([]);
    store.close();
  });
});

describe('a file read by the line patterns', () => {
  it('its call-shaped token-scan hits are call edges flagged as scans, and only to names the project defines', async () => {
    const { edges, store } = await build({
      'A.swift': 'class A {\n    func run() {\n        helper(1)\n        unknownThing()\n    }\n}\n',
      'B.swift': 'class B {\n    func helper(_ x: Int) {}\n}\n',
    });
    const es = edges('run');
    expect(es.map((e) => [e.dstName, e.kind, e.tier, e.scan])).toEqual([['helper', 'call', 'probable', true]]);
    store.close();
  });
});

describe('the store', () => {
  it('returns outgoing and incoming call edges of a symbol, certain first', async () => {
    const { store } = await build({
      'a.ts': 'export function a() { b(); c(); }\nfunction b() {}\n',
      'z/c.ts': 'export function c() {}\n',
    });
    const a = store.symbols
      .symbolRefsOfFile(store.fileTable.fileIndexRows().find((r) => r.rel === 'a.ts')!.id)
      .find((s) => s.name === 'a')!;
    expect(store.calls.callsFrom(a.id).map((e) => `${e.dstName}:${e.tier}`)).toEqual(['b:certain', 'c:probable']);
    const c = store.symbols.symbolRefsOfFile(store.fileTable.fileIndexRows().find((r) => r.rel === 'z/c.ts')!.id)[0];
    expect(store.calls.callsTo(c.id).map((e) => e.srcName)).toEqual(['a']);
    expect(store.calls.callEdgeCount()).toBe(2);
    store.close();
  });
});

describe('a sync keeps the edges current', () => {
  it('a changed file updates its edges, and a deleted file removes the edges that touch it', async () => {
    const dir = tempDir('calls-sync-');
    made.push(dir);
    const fx = createFixtureProject(dir);
    const db = join(fx.base, 'i.db');
    writeFileSync(join(fx.project, 'src', 'main.ts'), 'export function main() { claimJobs(1); }\n');
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    const names = (s: Store): string[] => {
      const out: string[] = [];
      for (const r of s.fileTable.fileIndexRows())
        for (const sym of s.symbols.symbolRefsOfFile(r.id))
          for (const e of s.calls.callsFrom(sym.id)) out.push(`${e.srcName}>${e.dstName}`);
      return out.sort();
    };
    let s = new Store(db);
    expect(names(s)).toEqual(['main>claimJobs']);
    s.close();

    writeFileSync(join(fx.project, 'src', 'main.ts'), 'export function main() { other(); }\nfunction other() {}\n');
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    s = new Store(db);
    expect(names(s)).toEqual(['main>other']);
    s.close();

    rmSync(join(fx.project, 'src', 'main.ts'));
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    s = new Store(db);
    expect(names(s)).toEqual([]);
    expect(s.calls.callEdgeCount()).toBe(0);
    const left = s.fileTable
      .fileIndexRows()
      .flatMap((r) => s.calls.usesOfFile(r.id))
      .filter((u) => u.callerName === 'main');
    expect(left).toEqual([]); // no raw use of the deleted file is left behind
    s.close();
  });

  it('an edge into a file that is replaced follows the new symbol ids', async () => {
    const { store } = await build({ 'a.ts': 'export function a() { b(); }\n', 'b.ts': 'export function b() {}\n' });
    expect(store.calls.callEdgeCount()).toBe(1);
    await load(store, { 'b.ts': 'export function b() {}\nexport function pad() {}\n' });
    expect(store.calls.callEdgeCount()).toBe(1);
    const b = store.symbols
      .symbolRefsOfFile(store.fileTable.fileIndexRows().find((r) => r.rel === 'b.ts')!.id)
      .find((x) => x.name === 'b')!;
    expect(store.calls.callsTo(b.id).map((e) => e.srcName)).toEqual(['a']);
    store.close();
  });
});

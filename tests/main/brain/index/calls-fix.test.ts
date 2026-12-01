import { tempDir } from '../../../helpers/temp';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveCalls } from '../../../../src/main/brain/index/calls';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { PARSER_VERSION } from '../../../../src/main/brain/index/sources/constants';
import { Store, type CallEdgeRow, type SymbolRow } from '../../../../src/main/brain/index/store';
import { syncProject } from '../../../../src/main/brain/sync-project';
import { fakeGit } from '../../../helpers/fake-git';
import { createFixtureProject } from '../../../helpers/fixture-project';

const made: string[] = [];
const opened: Store[] = [];
afterEach(() => {
  // A store whose test failed before its own close() would hold the file, and Windows then refuses to delete it (EBUSY).
  for (const s of opened.splice(0)) {
    try {
      s.close();
    } catch {
      // already closed by the test
    }
  }
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function open(): Store {
  const dir = tempDir('calls-fix-');
  made.push(dir);
  const store = new Store(join(dir, 'i.db'));
  opened.push(store);
  return store;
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
      pkg: facts.pkg,
      comments: [],
    });
  }
  resolveCalls(store);
}

async function build(
  files: Record<string, string>,
): Promise<{ store: Store; edges: (from: string, to?: string) => CallEdgeRow[] }> {
  const store = open();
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

const tiers = (es: CallEdgeRow[]): string[] => es.map((e) => `${e.dstRel}:${e.dstName}:${e.tier}`).sort();

describe('a Go call through an alias of a project package', () => {
  it('finds a function in any file of the package, not only the first three', async () => {
    const files: Record<string, string> = {
      'internal/operator/webhooks.go':
        'package operator\nimport wh "example.com/app/internal/webhook"\nfunc Setup() {\n  wh.SetupInstrumentationWebhook()\n}\n',
    };
    for (const n of ['a', 'bb', 'ccc', 'dddd'])
      files[`internal/webhook/${n}.go`] = `package webhook\nfunc other${n}() {}\n`;
    files['internal/webhook/zz_last.go'] = 'package webhook\nfunc SetupInstrumentationWebhook() {}\n';
    const { edges, store } = await build(files);
    expect(tiers(edges('Setup'))).toEqual(['internal/webhook/zz_last.go:SetupInstrumentationWebhook:certain']);
    store.close();
  });

  it('uses the package clause when the package name differs from its folder', async () => {
    const { edges, store } = await build({
      'main.go': 'package main\nimport "example.com/app/internal/logging"\nfunc Main() {\n  log.Setup()\n}\n',
      'internal/logging/l.go': 'package log\nfunc Setup() {}\n',
      'other/o.go': 'package other\nfunc (e *E) Setup() {}\n',
    });
    expect(tiers(edges('Main'))).toEqual(['internal/logging/l.go:Setup:certain']);
    store.close();
  });

  it('takes the folder nearest the root when two folders end the same way', async () => {
    const { edges, store } = await build({
      'main.go': 'package main\nimport "example.com/app/internal/webhook"\nfunc Main() {\n  webhook.Do()\n}\n',
      'internal/webhook/a.go': 'package webhook\nfunc Do() {}\n',
      'cmd/x/internal/webhook/b.go': 'package webhook\nfunc Do() {}\n',
    });
    expect(tiers(edges('Main'))).toEqual(['internal/webhook/a.go:Do:certain']);
    store.close();
  });

  it('keeps tier 2 certain when the package defines the name twice, ambiguous only across packages', async () => {
    const a = await build({
      'main.py': 'import lib\ndef main():\n  lib.run()\n',
      'lib.py': 'def run():\n  pass\ndef run():\n  pass\n',
    });
    expect(tiers(a.edges('main'))).toEqual(['lib.py:run:certain', 'lib.py:run:certain']);
    a.store.close();
    const b = await build({
      'main.go': 'package main\nimport pk "example.com/app/util"\nfunc Main() {\n  pk.Do()\n}\n',
      'util/a.go': 'package util\nfunc Do() {}\n',
      'util/b.go': 'package util\nfunc Do() {}\n',
    });
    expect(tiers(b.edges('Main'))).toEqual(['util/a.go:Do:certain', 'util/b.go:Do:certain']);
    b.store.close();
  });

  it('a local variable named like an imported package falls through to a method call', async () => {
    const { edges, store } = await build({
      'main.go':
        'package main\nimport "example.com/app/config"\nfunc Main() {\n  config := load()\n  config.Get()\n}\nfunc load() {}\n',
      'config/c.go': 'package config\nfunc Other() {}\n',
      'store/s.go': 'package store\nfunc (s *S) Get() {}\n',
    });
    expect(tiers(edges('Main', 'Get'))).toEqual(['store/s.go:Get:ambiguous']); // the variable's type is not written, so it is at most ambiguous
    store.close();
  });
});

describe('an interrupted sync owes a resolve', () => {
  it('clearing a file marks the call edges stale in the same transaction', async () => {
    const { store } = await build({ 'a.ts': 'export function a() { b(); }\n', 'b.ts': 'export function b() {}\n' });
    store.meta.set('call-edges', String(PARSER_VERSION));
    await load(store, { 'b.ts': 'export function b() {}\n' }); // reads b again, resolves
    store.meta.set('call-edges', String(PARSER_VERSION));
    const facts = await extractFacts('b.ts', 'export function b() {}\n');
    store.fileTable.replaceFileIndex({
      path: '/p/b.ts',
      rel: 'b.ts',
      lang: facts.lang,
      role: facts.role,
      method: facts.method,
      lines: 1,
      pathTokens: '',
      symbolTokens: '',
      symbols: facts.symbols,
      imports: [],
      comments: [],
    });
    expect(store.meta.get('call-edges')).toBeUndefined();
    store.meta.set('call-edges', String(PARSER_VERSION));
    store.fileTable.deleteFileIndex('/p/b.ts');
    expect(store.meta.get('call-edges')).toBeUndefined();
    store.close();
  });

  it('a sync after a pass that lost the edges resolves them again though no file changed', async () => {
    const dir = tempDir('calls-int-');
    made.push(dir);
    const fx = createFixtureProject(dir);
    const db = join(fx.base, 'i.db');
    writeFileSync(join(fx.project, 'src', 'main.ts'), 'export function main() { claimJobs(1); }\n');
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    let s = new Store(db);
    const before = s.calls.callEdgeCount();
    expect(before).toBeGreaterThan(0);
    // The pass that re-read queue.ts died before it resolved: its rows were replaced, the edges into it are gone.
    const q = s.fileTable.fileIndexRows().find((r) => r.rel === 'src/queue.ts')!;
    const facts = await extractFacts(
      'src/queue.ts',
      'export async function claimJobs(limit: number) { return limit; }\n',
    );
    s.fileTable.replaceFileIndex({
      path: q.path,
      rel: q.rel,
      lang: facts.lang,
      role: facts.role,
      method: facts.method,
      lines: 1,
      pathTokens: '',
      symbolTokens: '',
      symbols: facts.symbols,
      imports: [],
      uses: facts.uses,
      fnInfo: facts.fnInfo,
      comments: [],
    });
    expect(s.calls.callEdgeCount()).toBeLessThan(before);
    s.close();
    await syncProject({ git: fakeGit(), projectDir: fx.project, dbPath: db, claudeDir: fx.claudeDir });
    s = new Store(db);
    expect(s.calls.callEdgeCount()).toBe(before);
    s.close();
  });
});

describe('resolution cost', () => {
  it('a name with a thousand definitions and a thousand uses never scans all its definitions once per use', () => {
    const store = open();
    const FILES = 20;
    const PER = 50;
    for (let f = 0; f < FILES; f++) {
      const symbols: SymbolRow[] = Array.from({ length: PER }, (_, i) => ({
        name: 'get',
        kind: 'method' as const,
        startLine: i * 3 + 1,
        endLine: i * 3 + 3,
        depth: 1,
      }));
      symbols.push({ name: 'caller', kind: 'function', startLine: PER * 3 + 1, endLine: PER * 3 + 3, depth: 0 });
      const uses = Array.from({ length: PER }, (_, i) => ({
        callerName: 'caller',
        callerLine: PER * 3 + 1,
        name: 'get',
        qualifier: 'x',
        kind: 'call' as const,
        line: PER * 3 + 2 + i,
        scan: false,
      }));
      store.fileTable.replaceFileIndex({
        path: `/p/f${f}.ts`,
        rel: `d${f % 10}/f${f}.ts`,
        lang: 'typescript',
        role: 'code',
        method: 'tree-sitter',
        lines: 700,
        pathTokens: '',
        symbolTokens: '',
        symbols,
        imports: [],
        uses,
        fnInfo: [],
        comments: [],
      });
    }
    // Counted, not timed: a scan of the whole list per use would be 1,000 passes over 1,000 definitions, which the count shows at any size without a
    // wall-clock limit (a big fixture took seconds and timed out under a parallel test run). Resolution groups the definitions once, so only a few passes are that long.
    const filter = Array.prototype.filter;
    let longScans = 0;
    Array.prototype.filter = function (this: unknown[], ...args: Parameters<typeof filter>) {
      if (this.length >= FILES * PER) longScans++;
      return filter.apply(this, args);
    } as typeof filter;
    let r: ReturnType<typeof resolveCalls>;
    try {
      r = resolveCalls(store);
    } finally {
      Array.prototype.filter = filter;
    }
    expect(r.uses).toBe(FILES * PER);
    expect(longScans).toBeLessThan(10);
    store.close();
  });
});

describe('definitions in test files', () => {
  it('do not count for a use in non-test code, neither as targets nor toward uniqueness', async () => {
    const { edges, store } = await build({
      'a/x.go': 'package a\nfunc Main() {\n  helper()\n}\n',
      'b/y.go': 'package b\nfunc helper() {}\n',
      'c/z_test.go': 'package c\nfunc helper() {}\n',
      'd/w_test.go': 'package d\nfunc helper() {}\n',
    });
    expect(tiers(edges('Main'))).toEqual(['b/y.go:helper:probable']);
    store.close();
  });

  it('are still found by a use in test code', async () => {
    const { edges, store } = await build({
      'c/z_test.go': 'package c\nfunc TestIt() {\n  onlyInTests()\n}\nfunc onlyInTests() {}\n',
    });
    expect(tiers(edges('TestIt'))).toEqual(['c/z_test.go:onlyInTests:certain']);
    store.close();
  });
});

describe('the own object in every grammar that has one', () => {
  const CASES: [string, Record<string, string>, string, string][] = [
    [
      'java',
      {
        'A.java': 'class A { void run() { this.step(); } void step() {} }\n',
        'B.java': 'class B { void step() {} }\n',
      },
      'run',
      'A.java:step:certain',
    ],
    [
      'java implicit',
      { 'A.java': 'class A { void run() { step(); } void step() {} }\n', 'B.java': 'class B { void step() {} }\n' },
      'run',
      'A.java:step:certain',
    ],
    [
      'c-sharp',
      { 'A.cs': 'class A { void Run() { this.Step(); } void Step() {} }\n', 'B.cs': 'class B { void Step() {} }\n' },
      'Run',
      'A.cs:Step:certain',
    ],
    [
      'c-sharp implicit',
      { 'A.cs': 'class A { void Run() { Step(); } void Step() {} }\n', 'B.cs': 'class B { void Step() {} }\n' },
      'Run',
      'A.cs:Step:certain',
    ],
    [
      'ruby',
      { 'a.rb': 'class A\n  def run\n    self.step\n  end\n  def step\n  end\nend\nclass B\n  def step\n  end\nend\n' },
      'run',
      'a.rb:step:certain',
    ],
    [
      'rust',
      { 'a.rs': 'impl A { fn run(&self) { self.step(); } fn step(&self) {} }\nimpl B { fn step(&self) {} }\n' },
      'run',
      'a.rs:step:certain',
    ],
    [
      'php',
      {
        'a.php':
          '<?php class A { function run() { $this->step(); } function step() {} }\nclass B { function step() {} }\n',
      },
      'run',
      'a.php:step:certain',
    ],
    [
      'typescript',
      { 'a.ts': 'class A { run() { this.step(); } step() {} }\nclass B { step() {} }\n' },
      'run',
      'a.ts:step:certain',
    ],
    [
      'cpp',
      { 'a.cpp': 'class A { void run() { this->step(); } void step() {} };\nclass B { void step() {} };\n' },
      'run',
      'a.cpp:step:certain',
    ],
  ];
  for (const [name, files, from, want] of CASES) {
    it(name, async () => {
      const { edges, store } = await build(files);
      expect(tiers(edges(from))).toEqual([want]);
      store.close();
    });
  }
});

describe('smaller items', () => {
  it('functions after the 20,000th use still get their owner', async () => {
    const calls = Array.from({ length: 20_500 }, () => 'f();').join(' ');
    const facts = await extractFacts('a.ts', `class A { big() { ${calls} } later() { g(); } }\n`);
    expect(facts.fnInfo?.find((i) => i.name === 'later')?.owner).toBe('A');
    expect((facts.uses ?? []).length).toBeLessThanOrEqual(20_000);
  });

  it('the token scan reads the signature line and ignores names inside strings', async () => {
    const facts = await extractFacts('A.swift', 'class A {\n    func run() { helper(1); print("notAName") }\n}\n');
    const names = (facts.uses ?? []).map((u) => u.name);
    expect(names).toContain('helper');
    expect(names).not.toContain('notAName');
  });

  it('the leak audit covers owner, receiver and alias fields', async () => {
    const store = open();
    await load(store, {
      'a.go': 'package p\nimport zzalias "example.com/m/util"\nfunc (recvname *OwnerType) Run() {}\n',
    });
    const text = [...store.fileTable.allSymbolTexts()].map((t) => t.text).join('\n');
    expect(text).toContain('OwnerType');
    expect(text).toContain('recvname');
    expect(text).toContain('zzalias');
    store.close();
  });
});

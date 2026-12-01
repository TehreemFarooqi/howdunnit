import { tempDir } from '../../../helpers/temp';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveCalls } from '../../../../src/main/brain/index/calls';
import { extractFacts } from '../../../../src/main/brain/index/facts';
import { Store, type CallEdgeRow } from '../../../../src/main/brain/index/store';
import { regexUses } from '../../../../src/main/brain/index/uses-regex';
import { regexSymbols } from '../../../../src/main/brain/index/symbols-regex';
import { REGEX_BACKTRACK_CEILING_MS } from '../../../helpers/regex-ceiling';

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function build(
  files: Record<string, string>,
): Promise<{ store: Store; edges: (from: string, to?: string) => CallEdgeRow[] }> {
  const dir = tempDir('calls-prec-');
  made.push(dir);
  const store = new Store(join(dir, 'i.db'));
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
      fields: facts.fields,
      aliases: facts.aliases,
      comments: [],
    });
  }
  resolveCalls(store);
  const edges = (from: string, to?: string): CallEdgeRow[] => {
    const out: CallEdgeRow[] = [];
    for (const r of store.fileTable.fileIndexRows())
      for (const s of store.symbols.symbolRefsOfFile(r.id))
        for (const e of store.calls.callsFrom(s.id)) if (e.srcName === from && (!to || e.dstName === to)) out.push(e);
    return out;
  };
  return { store, edges };
}

const shape = (es: CallEdgeRow[]): string[] => es.map((e) => `${e.dstRel}:${e.dstName}:${e.tier}`).sort();

describe('Go: a method call uses the declared type of its receiver', () => {
  const project = {
    'go.mod': 'module example.com/m\n',
    'target/target.go': 'package target\ntype Item struct{}\nfunc (i *Item) Hash() string { return "" }\n',
    'alloc/strategy.go': 'package alloc\ntype Collector struct{}\nfunc (c *Collector) Hash() string { return "" }\n',
    'log/log.go': 'package log\ntype E struct{}\nfunc (e *E) Error() string { return "" }\n',
  };

  it("a parameter of a type from a project package goes to that type's method, certain, and records the type", async () => {
    const { edges, store } = await build({
      ...project,
      'alloc/alloc.go': 'package alloc\nimport "example.com/m/target"\nfunc Run(tg *target.Item) {\n  tg.Hash()\n}\n',
    });
    const es = edges('Run');
    expect(shape(es)).toEqual(['target/target.go:Hash:certain']);
    expect(es[0].via).toBe('target.Item');
    store.close();
  });

  it('a receiver of a type from outside the project makes no edge, whatever the project defines under that name', async () => {
    const { edges, store } = await build({
      ...project,
      'cmd/main.go':
        'package main\nimport (\n  "bytes"\n  "github.com/go-logr/logr"\n)\nfunc Run(log logr.Logger, err error) {\n  var buf bytes.Buffer\n  log.Error(err, "x")\n  buf.String()\n  err.Error()\n}\n',
    });
    expect(edges('Run')).toEqual([]);
    store.close();
  });

  it('a type declared in the same package resolves to its own method; a local value of a composite literal has its type', async () => {
    const { edges, store } = await build({
      ...project,
      'alloc/alloc.go': 'package alloc\nfunc Run() {\n  c := &Collector{}\n  c.Hash()\n}\n',
    });
    expect(shape(edges('Run', 'Hash'))).toEqual(['alloc/strategy.go:Hash:certain']);
    store.close();
  });

  it('an interface type of the project, or a type that has no such method itself, gives the implementations as ambiguous', async () => {
    const { edges, store } = await build({
      'p/client.go': 'package p\ntype Client interface { Create() }\n',
      'p/a.go': 'package p\ntype A struct{}\nfunc (a *A) Create() {}\n',
      'q/b.go': 'package q\ntype B struct{}\nfunc (b *B) Create() {}\n',
      'p/use.go': 'package p\nfunc Run(c Client) {\n  c.Create()\n}\n',
    });
    expect(shape(edges('Run'))).toEqual(['p/a.go:Create:ambiguous', 'q/b.go:Create:ambiguous']);
    store.close();
  });

  it('a receiver of unknown type (a field of a field) is at most ambiguous, never probable', async () => {
    const { edges, store } = await build({
      ...project,
      'alloc/alloc.go': 'package alloc\nfunc (s *Svc) Run() {\n  s.thing.Hash()\n}\n',
    });
    const tiers = edges('Run').map((e) => e.tier);
    expect(tiers.length).toBeGreaterThan(0);
    expect(tiers.every((t) => t === 'ambiguous')).toBe(true);
    store.close();
  });
});

describe('a call through a field uses the type the struct declares for it', () => {
  it('Go: a project type gives its method, a type from outside gives no edge, an undeclared field stays ambiguous', async () => {
    const { edges, store } = await build({
      'go.mod': 'module example.com/m\n',
      'target/target.go': 'package target\ntype Item struct{}\nfunc (i *Item) Hash() string { return "" }\n',
      'other/other.go':
        'package other\ntype Other struct{}\nfunc (o *Other) Hash() string { return "" }\nfunc (o *Other) Error() string { return "" }\n',
      'svc/types.go':
        'package svc\nimport (\n  "github.com/go-logr/logr"\n  "example.com/m/target"\n)\ntype Svc struct {\n  log logr.Logger\n  item *target.Item\n  a, b int\n}\n',
      'svc/run.go':
        'package svc\nfunc (s *Svc) Run() {\n  s.log.Error(nil, "x")\n  s.item.Hash()\n  s.mystery.Hash()\n}\n',
    });
    const es = edges('Run');
    expect(shape(es.filter((e) => e.dstName === 'Error'))).toEqual([]);
    expect(shape(es.filter((e) => e.srcName === 'Run' && e.line === 4))).toEqual(['target/target.go:Hash:certain']);
    expect(es.filter((e) => e.line === 4)[0].via).toBe('target.Item');
    expect(es.filter((e) => e.line === 5).every((e) => e.tier === 'ambiguous')).toBe(true);
    store.close();
  });

  it('Rust: self.field.method() uses the declared type of the field', async () => {
    const { edges, store } = await build({
      'a.rs': 'struct Repo;\nimpl Repo { fn save(&self) {} }\nstruct Other;\nimpl Other { fn push(&self) {} }\n',
      'b.rs':
        'struct A { repo: Repo, n: Vec<u8> }\nimpl A {\n  fn run(&self) {\n    self.repo.save();\n    self.n.push(1);\n  }\n}\n',
    });
    expect(shape(edges('run'))).toEqual(['a.rs:save:certain']);
    store.close();
  });
});

describe('Go: a selector that is not called is not a value use', () => {
  it("a field read passed as an argument makes no edge, a package function passed does, and so does the own object's method", async () => {
    const { edges, store } = await build({
      'go.mod': 'module example.com/m\n',
      'srv/srv.go':
        'package srv\ntype Server struct{ server *http.Server }\nfunc (s *Server) Addr() string { return "" }\nfunc (s *Server) handle() {}\nfunc (s *Server) Run() {\n  use(s.server.Addr)\n  use(s.handle)\n  use(util.Worker)\n}\n',
      'util/util.go': 'package util\nfunc Worker() {}\n',
    });
    expect(shape(edges('Run'))).toEqual(['srv/srv.go:handle:certain']);
    store.close();
  });
});

describe('the other typed grammars use the declared type of the receiver', () => {
  it('Java: a parameter, a local made with new, and a field', async () => {
    const { edges, store } = await build({
      'a/Repo.java': 'package a;\nclass Repo { void save() {} }\n',
      'b/Other.java': 'package b;\nclass Other { void save() {} void log() {} }\n',
      'a/Svc.java':
        'package a;\nimport org.slf4j.Logger;\nclass Svc {\n  private Repo repo;\n  void run(Logger log, Repo r) {\n    log.log();\n    r.save();\n  }\n  void other() {\n    this.repo.save();\n    Repo x = new Repo();\n    x.save();\n  }\n}\n',
    });
    expect(shape(edges('run'))).toEqual(['a/Repo.java:save:certain']);
    expect(shape(edges('other')).filter((s) => s.startsWith('a/Repo.java:save'))).toEqual(['a/Repo.java:save:certain']);
    store.close();
  });

  it('C#: a typed parameter that is not defined in the project makes no edge', async () => {
    const { edges, store } = await build({
      'a/Repo.cs': 'class Repo { public void Save() {} }\n',
      'a/Svc.cs': 'class Svc {\n  void Run(Repo r, ILogger log) {\n    r.Save();\n    log.Save();\n  }\n}\n',
    });
    expect(shape(edges('Run'))).toEqual(['a/Repo.cs:Save:certain']);
    store.close();
  });

  it("Rust: a reference parameter resolves to the type's method; a std type makes no edge", async () => {
    const { edges, store } = await build({
      'a.rs': 'struct Repo;\nimpl Repo { fn save(&self) {} }\nstruct Other;\nimpl Other { fn push(&self) {} }\n',
      'b.rs': 'fn run(r: &Repo, v: &mut Vec<u8>) {\n  r.save();\n  v.push(1);\n}\n',
    });
    expect(shape(edges('run'))).toEqual(['a.rs:save:certain']);
    store.close();
  });

  it("TypeScript: a typed parameter resolves to the class's method; a type that is not a project class makes no edge", async () => {
    const { edges, store } = await build({
      'repo.ts': 'export class Repo { save() {} }\nexport class Other { get() {} }\n',
      'use.ts':
        'import { Repo } from "./repo";\nexport function run(r: Repo, m: Map<string, number>) {\n  r.save();\n  m.get("a");\n}\n',
    });
    expect(shape(edges('run'))).toEqual(['repo.ts:save:certain']);
    store.close();
  });
});

describe('token scan: only call-shaped occurrences count', () => {
  const uses = (text: string): string[] =>
    regexUses(text, regexSymbols('a.swift', text)).map((u) => `${u.qualifier}|${u.name}`);

  it('a label, a property and a bare local are not uses; a call and a trailing closure are', () => {
    const text =
      'func run() {\n  let attributes = 1\n  foo(attributes: attributes)\n  bar.attributes\n  work {\n    x\n  }\n  value.context\n}\nfunc foo(attributes: Int) {}\nfunc work(_ b: () -> Void) {}\n';
    expect(uses(text).sort()).toEqual(['|foo', '|work']);
  });

  it('a dotted call carries its receiver, so it never meets the same-file tier', () => {
    const text = 'func run() {\n  storage.record(x)\n  self.step()\n  Self.make()\n}\nfunc record(v: Int) {}\n';
    expect(uses(text).sort()).toEqual(['Self|make', 'self|step', 'storage|record']);
  });

  it("a call of the function's own name later in the body is kept, its declaration is not", () => {
    const text = 'func registerMeter() {\n  _Other.registerMeter(1)\n}\n';
    expect(uses(text)).toEqual(['_Other|registerMeter']);
  });

  it('a call of a closure parameter or a local is not a call of a project function of that name', () => {
    const text = 'func run(process: (Int) -> Void) {\n  let done = make()\n  process(1)\n  done()\n  other()\n}\n';
    expect(uses(text).sort()).toEqual(['|make', '|other']);
  });

  it('a type used by name (`Type.self`, `Type.shared`) is a use of the type', () => {
    const text = 'func run() {\n  table.register(Cell.self)\n  let x = Config.shared\n}\n';
    expect(uses(text).sort()).toEqual(['table|register', '|Cell', '|Config']);
  });

  it('types written with access and inheritance words are symbols', () => {
    const syms = regexSymbols(
      'a.swift',
      'public final class Logger {}\nprivate struct Item {}\npublic enum Mode {}\npublic protocol Sink {}\nopen class Base {}\ntypealias _Api = Logger\n',
    ).map((s) => `${s.name}:${s.kind}`);
    expect(syms).toEqual(['Logger:class', 'Item:struct', 'Mode:struct', 'Sink:interface', 'Base:class', '_Api:type']);
  });

  it('a quote followed by 50,000 characters and no closing quote does not hang the scan', () => {
    const text = 'func run() {\n  let s = "' + '.'.repeat(50_000) + '\n  work()\n}\n';
    // The line is over the 4,000 character cap, so it is skipped unread; reaching the next line is the proof the scan ended.
    expect(uses(text)).toContain('|work');
  });

  it('a string with an escaped quote is one string', () => {
    expect(uses('func run() {\n  let s = "a \\" fake(1)"\n  real(2)\n}\n')).toEqual(['|real']);
  });

  it('reads a function with one very long line of call-shaped names in well under a second', () => {
    const text = 'func run() {\n  ' + 'call(1) '.repeat(25_000) + '\n  after()\n}\n';
    expect(uses(text)).toEqual(['|after']);
  });

  it('a call after a long chain of receivers that ends in a bracket is read without backtracking', () => {
    // Each call follows a chain the receiver pattern cannot match (the dot before the name follows a bracket), 30 times over.
    const chain = 'A\t.'.repeat(20) + ').';
    const body = Array.from({ length: 30 }, (_, i) => `  ${chain}step${i}(1)`).join('\n');
    const started = performance.now();
    const found = uses('func run() {\n' + body + '\n  after()\n}\n');
    expect(performance.now() - started).toBeLessThan(REGEX_BACKTRACK_CEILING_MS);
    expect(found).toContain('|after');
    expect(found).toContain('?|step0');
  });

  it('at most 300 names are looked at per function, repeats included', () => {
    const body = Array.from({ length: 200 }, () => '  same(1); same(2); same(3)').join('\n');
    const t = 'func run() {\n' + body + '\n  late()\n}\n';
    expect(uses(t)).toEqual(['|same']);
  });

  it('an extension header after the last function is not credited to it', () => {
    const text = 'class A {\n  func one() {\n    helper()\n  }\n}\nextension Widget: Delegate {\n}\n';
    expect(uses(text)).toEqual(['|helper']);
  });
});

describe('token scan resolution', () => {
  it('a call on another receiver skips the same-file definition; a missing project type makes no edge', async () => {
    const { edges, store } = await build({
      'A.swift':
        'class A {\n  func doRecord() {\n    storage.record(x)\n    Thread.sleep(1)\n  }\n  func record(v: Int) {}\n}\n',
      'B.swift': 'class B {\n  func sleep(n: Int) {}\n}\n',
    });
    const es = edges('doRecord');
    expect(es.filter((e) => e.dstName === 'record').every((e) => e.tier !== 'certain')).toBe(true);
    expect(es.filter((e) => e.dstName === 'sleep')).toEqual([]);
    store.close();
  });

  it('a call of a function that forwards to a callee of its own name has the edge to the callee', async () => {
    const { edges, store } = await build({
      'W.swift': 'enum W {\n  static func register(p: Int) {\n    Impl.register(p: p)\n  }\n}\n',
      'I.swift': 'class Impl {\n  static func register(p: Int) {}\n}\n',
    });
    expect(shape(edges('register'))).toEqual(['I.swift:register:probable']);
    store.close();
  });

  it('a forwarding function that reaches its callee through a type alias in the same file has the edge too', async () => {
    const { edges, store } = await build({
      'W.swift': 'typealias _Api = Impl\nenum W {\n  static func register(p: Int) {\n    _Api.register(p: p)\n  }\n}\n',
      'I.swift': 'class Impl {\n  static func register(p: Int) {}\n}\n',
    });
    expect(shape(edges('register'))).toEqual(['I.swift:register:probable']);
    store.close();
  });
});

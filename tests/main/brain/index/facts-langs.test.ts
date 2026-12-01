import { describe, expect, it } from 'vitest';
import { extractFacts } from '../../../../src/main/brain/index/facts';

const sym = (f: { symbols: { name: string; kind: string; depth: number }[] }): string[] =>
  f.symbols.map((s) => `${s.kind}:${s.name}:${s.depth}`);

describe('Rust', () => {
  it('finds items, impl blocks and members, and use/mod paths', async () => {
    const src =
      'use crate::store::Db;\nuse super::util;\nmod config;\n\npub struct Queue { items: Vec<u8> }\npub enum State { A }\npub trait Runner { fn run(&self); }\nimpl Queue {\n    pub fn push(&mut self) {}\n}\npub fn claim(limit: usize) -> usize { limit }\nconst MAX: usize = 3;\n';
    const f = await extractFacts('src/queue.rs', src);
    expect(f.method).toBe('tree-sitter');
    expect(sym(f)).toEqual(
      expect.arrayContaining([
        'struct:Queue:0',
        'enum:State:0',
        'trait:Runner:0',
        'method:run:1',
        'class:Queue:0',
        'method:push:1',
        'function:claim:0',
        'const:MAX:0',
      ]),
    );
    expect(f.imports.map((i) => i.spec).sort()).toEqual(['crate::store::Db', 'mod:config', 'super::util']);
  });
});

describe('Java', () => {
  it('finds classes, constructors, methods, nested types and imports', async () => {
    const src =
      'package a.b;\nimport java.util.List;\nimport com.example.billing.Store;\nimport static com.example.Util.helper;\npublic class Queue {\n  public Queue() {}\n  public void push(int x) {}\n  static class Inner {}\n}\ninterface Runner { void run(); }\nenum State { A }\nrecord Pair(int a, int b) {}\n';
    const f = await extractFacts('src/Queue.java', src);
    expect(sym(f)).toEqual(
      expect.arrayContaining([
        'class:Queue:0',
        'method:push:1',
        'class:Inner:1',
        'interface:Runner:0',
        'method:run:1',
        'enum:State:0',
        'class:Pair:0',
      ]),
    );
    expect(f.imports.map((i) => i.spec).sort()).toEqual([
      'com.example.Util.helper',
      'com.example.billing.Store',
      'java.util.List',
    ]);
  });
});

describe('C#', () => {
  it('finds namespaces, types and members, and using directives', async () => {
    const src =
      'using System;\nusing Example.Billing;\nnamespace Example.Queue {\n  public class Queue {\n    public Queue() {}\n    public int Count { get; set; }\n    public void Push(int x) {}\n  }\n  public interface IRunner { void Run(); }\n  public enum State { A }\n  public struct Pair { }\n}\n';
    const f = await extractFacts('src/Queue.cs', src);
    expect(sym(f)).toEqual(
      expect.arrayContaining([
        'module:Example.Queue:0',
        'class:Queue:1',
        'method:Push:2',
        'interface:IRunner:1',
        'enum:State:1',
        'struct:Pair:1',
      ]),
    );
    expect(f.symbols.some((s) => s.name === 'Count')).toBe(true);
    expect(f.imports.map((i) => i.spec).sort()).toEqual(['Example.Billing', 'System']);
  });
});

describe('C and C++', () => {
  it('finds namespaces, classes, functions and qualified definitions, and quoted includes only', async () => {
    const src =
      '#include "queue.h"\n#include <vector>\nnamespace example {\nclass Queue {\n public:\n  void push(int x) { }\n  int size() const;\n};\nstruct Pair { int a; };\nenum class State { A };\n}\nint claim(int limit) { return limit; }\nvoid Queue::drain() {}\n';
    const f = await extractFacts('src/queue.cpp', src);
    expect(sym(f)).toEqual(
      expect.arrayContaining([
        'module:example:0',
        'class:Queue:1',
        'method:push:2',
        'struct:Pair:1',
        'enum:State:1',
        'function:claim:0',
        'function:Queue::drain:0',
      ]),
    );
    expect(f.imports.map((i) => i.spec)).toEqual(['queue.h']);
  });

  it('parses a plain C file with the C++ grammar', async () => {
    const f = await extractFacts('src/util.c', '#include "util.h"\nint add(int a, int b) { return a + b; }\n');
    expect(f.method).toBe('tree-sitter');
    expect(sym(f)).toEqual(['function:add:0']);
  });
});

describe('Ruby', () => {
  it('finds modules, classes, methods and require calls', async () => {
    const src =
      "require 'json'\nrequire_relative 'lib/helper'\nmodule Example\n  class Queue\n    def push(x); end\n    def self.make; end\n  end\nend\ndef top; end\n";
    const f = await extractFacts('lib/queue.rb', src);
    expect(sym(f)).toEqual(
      expect.arrayContaining(['module:Example:0', 'class:Queue:1', 'method:push:2', 'function:top:0']),
    );
    expect(f.imports.map((i) => i.spec).sort()).toEqual(['./lib/helper', 'json']);
  });
});

describe('PHP', () => {
  it('finds classes, interfaces, traits, functions and includes', async () => {
    const src =
      "<?php\nnamespace Example;\nuse Example\\Billing\\Store;\nrequire_once 'lib/helper.php';\nclass Queue { public function push($x) {} }\ninterface Runner {}\ntrait Loud {}\nfunction top() {}\n";
    const f = await extractFacts('src/Queue.php', src);
    expect(sym(f)).toEqual(
      expect.arrayContaining([
        'class:Queue:0',
        'method:push:1',
        'interface:Runner:0',
        'trait:Loud:0',
        'function:top:0',
      ]),
    );
    expect(f.imports.map((i) => i.spec).sort()).toEqual(['Example\\Billing\\Store', 'lib/helper.php']);
  });
});

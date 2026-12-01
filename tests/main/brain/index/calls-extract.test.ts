import { describe, expect, it } from 'vitest';
import { extractFacts } from '../../../../src/main/brain/index/facts';

// Synthetic sources only. Every one holds, inside one function: a plain call, a qualified call, a call on its own object,
// a construction, a value use, and a name that sits in a comment and a name that sits in a string (neither may count).

interface Case {
  lang: string;
  rel: string;
  src: string;
  caller: string;
  call: string;
  qualified: { qualifier: string; name: string };
  self: { qualifier: string; name: string };
  construct: string;
  value: string;
}

const CASES: Case[] = [
  {
    lang: 'go',
    rel: 'a.go',
    caller: 'Run',
    call: 'helper',
    qualified: { qualifier: 'pk', name: 'Do' },
    self: { qualifier: 's', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'package p',
      'import pk "x/y/pkg"',
      '// InComment() is not a use',
      'func (s *Svc) Run() {',
      '  helper(1)',
      '  pk.Do(x)',
      '  s.other()',
      '  t := Thing{A: 1}',
      '  r.Get("/x", handler)',
      '  _ = "InString()"',
      '}',
    ].join('\n'),
  },
  {
    lang: 'python',
    rel: 'a.py',
    caller: 'run',
    call: 'helper',
    qualified: { qualifier: 'm', name: 'do' },
    self: { qualifier: 'self', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'import mod as m',
      'class A:',
      '  def run(self):',
      '    # InComment() is not a use',
      '    helper(1)',
      '    m.do(x)',
      '    self.other()',
      '    Thing()',
      '    r.add(handler)',
      '    s = "InString()"',
    ].join('\n'),
  },
  {
    lang: 'typescript',
    rel: 'a.ts',
    caller: 'run',
    call: 'helper',
    qualified: { qualifier: 'mod', name: 'do' },
    self: { qualifier: 'this', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'class A { run() {',
      '  helper(1); mod.do(x); this.other(); new Thing(); router.get("/x", handler);',
      '  /* InComment() */ const s = "InString()";',
      '} }',
    ].join('\n'),
  },
  {
    lang: 'javascript',
    rel: 'a.js',
    caller: 'run',
    call: 'helper',
    qualified: { qualifier: 'mod', name: 'do' },
    self: { qualifier: 'this', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'class A { run() {',
      '  helper(1); mod.do(x); this.other(); new Thing(); router.get("/x", handler);',
      '  // InComment()',
      '  const s = "InString()";',
      '} }',
    ].join('\n'),
  },
  {
    lang: 'java',
    rel: 'A.java',
    caller: 'run',
    call: 'helper',
    qualified: { qualifier: 'mod', name: 'doIt' },
    self: { qualifier: 'this', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'class A { void run() {',
      '  helper(1); mod.doIt(x); this.other(); new Thing(); r.add(handler);',
      '  /* InComment() */ String s = "InString()";',
      '} }',
    ].join('\n'),
  },
  {
    lang: 'c-sharp',
    rel: 'A.cs',
    caller: 'Run',
    call: 'Helper',
    qualified: { qualifier: 'mod', name: 'Do' },
    self: { qualifier: 'this', name: 'Other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'class A { void Run() {',
      '  Helper(1); mod.Do(x); this.Other(); new Thing(); r.Add(handler);',
      '  // InComment()',
      '  var s = "InString()";',
      '} }',
    ].join('\n'),
  },
  {
    lang: 'rust',
    rel: 'a.rs',
    caller: 'run',
    call: 'helper',
    qualified: { qualifier: 'm', name: 'do_it' },
    self: { qualifier: 'self', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'impl A { fn run(&self) {',
      '  helper(1); m::do_it(x); self.other(); Thing { a: 1 }; r.add(handler);',
      '  /* InComment() */ let s = "InString()";',
      '} }',
    ].join('\n'),
  },
  {
    lang: 'ruby',
    rel: 'a.rb',
    caller: 'run',
    call: 'helper',
    qualified: { qualifier: 'Mod', name: 'do_it' },
    self: { qualifier: 'self', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'class A',
      '  def run',
      '    helper(1)',
      '    Mod.do_it(x)',
      '    self.other',
      '    Thing.new',
      '    r.add(handler)',
      '    # InComment()',
      '    s = "InString()"',
      '  end',
      'end',
    ].join('\n'),
  },
  {
    lang: 'php',
    rel: 'a.php',
    caller: 'run',
    call: 'helper',
    qualified: { qualifier: 'Mod', name: 'doIt' },
    self: { qualifier: '$this', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      '<?php class A { function run() {',
      '  helper(1); Mod::doIt(x); $this->other(); new Thing(); $r->add(handler);',
      '  /* InComment() */ $s = "InString()";',
      '} }',
    ].join('\n'),
  },
  {
    lang: 'cpp',
    rel: 'a.cpp',
    caller: 'A::run',
    call: 'helper',
    qualified: { qualifier: 'ns', name: 'do_it' },
    self: { qualifier: 'this', name: 'other' },
    construct: 'Thing',
    value: 'handler',
    src: [
      'void A::run() {',
      '  helper(1); ns::do_it(x); this->other(); new Thing(); r.add(handler);',
      '  /* InComment() */ auto s = "InString()";',
      '}',
    ].join('\n'),
  },
];

describe('what a function body uses, read from the syntax tree', () => {
  for (const c of CASES) {
    it(`${c.lang}: finds calls, constructions and value uses, never a name in a comment or string`, async () => {
      const facts = await extractFacts(c.rel, c.src);
      expect(facts.method).toBe('tree-sitter');
      const uses = facts.uses ?? [];
      const mine = uses.filter((u) => u.callerName === c.caller);
      expect(mine.length).toBe(uses.length); // nothing is attributed to a function that is not there
      const has = (kind: 'call' | 'value', name: string, qualifier = ''): boolean =>
        mine.some((u) => u.kind === kind && u.name === name && u.qualifier === qualifier && !u.scan);
      expect(has('call', c.call)).toBe(true);
      expect(has('call', c.qualified.name, c.qualified.qualifier)).toBe(true);
      expect(has('call', c.self.name, c.self.qualifier)).toBe(true);
      expect(has('call', c.construct)).toBe(true);
      expect(has('value', c.value)).toBe(true);
      expect(uses.some((u) => /InComment|InString/.test(u.name))).toBe(false);
      expect(facts.fnInfo?.some((i) => i.name === c.caller)).toBe(true);
    });
  }

  it('Go: the receiver name and the owning type are recorded', async () => {
    const facts = await extractFacts('a.go', 'package p\nfunc (s *Svc) Run() {}\nfunc Free() {}\n');
    expect(facts.fnInfo).toEqual([
      { startLine: 2, name: 'Run', owner: 'Svc', receiver: 's' },
      { startLine: 3, name: 'Free', owner: '', receiver: '' },
    ]);
  });

  it('a class-like parent is the owner of its methods; an arrow function is a function of its own', async () => {
    const facts = await extractFacts('a.ts', 'class A { run() { helper(); } }\nconst arrow = () => { other(); };\n');
    expect(facts.fnInfo?.find((i) => i.name === 'run')?.owner).toBe('A');
    expect(facts.uses?.find((u) => u.name === 'other')?.callerName).toBe('arrow');
  });

  it('TypeScript and Python record the names their imports give', async () => {
    const ts = await extractFacts(
      'a.ts',
      'import * as mod from "./mod";\nimport { a as b, c } from "./d";\nconst e = require("./e");\n',
    );
    expect(ts.aliases).toEqual(
      expect.arrayContaining([
        { alias: 'mod', spec: './mod', member: false, name: '' },
        { alias: 'b', spec: './d', member: true, name: 'a' },
        { alias: 'c', spec: './d', member: true, name: 'c' },
        { alias: 'e', spec: './e', member: false, name: '' },
      ]),
    );
    const py = await extractFacts('a.py', 'import pkg.sub as s\nfrom pkg import thing as t\n');
    expect(py.aliases).toEqual(
      expect.arrayContaining([
        { alias: 's', spec: 'pkg.sub', member: false, name: '' },
        { alias: 't', spec: 'pkg', member: true, name: 'thing' },
      ]),
    );
  });
});

describe('a file read by the line patterns', () => {
  it('records the names inside each function, outside comment lines, as token-scan call uses', async () => {
    const src = [
      'class Svc {',
      '    func run() {',
      '        // helperInComment()',
      '        helper(1)',
      '        /*',
      '        blockedName()',
      '        */',
      '        let x = Widget()',
      '    }',
      '}',
    ].join('\n');
    const facts = await extractFacts('Svc.swift', src);
    expect(facts.method).toBe('regex');
    expect(facts.symbols.map((s) => s.name)).toContain('run');
    const uses = facts.uses ?? [];
    expect(uses.every((u) => u.scan && u.kind === 'call' && u.callerName === 'run')).toBe(true);
    const names = uses.map((u) => u.name);
    expect(names).toContain('helper');
    expect(names).toContain('Widget');
    expect(names).not.toContain('helperInComment');
    expect(names).not.toContain('blockedName');
  });
});

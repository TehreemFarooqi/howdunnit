import { tempDir } from '../../../../helpers/temp';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import {
  GRAMMARS,
  grammarFile,
  grammarFor,
  grammarLoadFailures,
  parseTree,
  runtimeFile,
  type GrammarId,
} from '../../../../../src/main/brain/index/parse/runtime';
import { fromRoot } from '../../../../helpers/paths';

const SAMPLES: Record<GrammarId, string> = {
  typescript: 'export function f(a: number): number { return a; }\nclass K { m() {} }\n',
  tsx: 'export const C = () => <div>hi</div>;\n',
  javascript: 'function f() { return 1 }\nmodule.exports = { f };\n',
  python: 'def f(a):\n    return a\n\nclass K:\n    def m(self): pass\n',
  go: 'package main\n\nfunc F() int { return 1 }\n',
  rust: 'fn f() -> i32 { 1 }\nstruct S;\n',
  java: 'class K { int m() { return 1; } }\n',
  'c-sharp': 'class K { int M() { return 1; } }\n',
  cpp: '#include <x>\nint f() { return 1; }\n',
  ruby: 'def f\n  1\nend\n',
  php: '<?php\nfunction f() { return 1; }\n',
};

describe('grammarFor', () => {
  it.each([
    ['src/a.ts', 'typescript'],
    ['a.mts', 'typescript'],
    ['a.tsx', 'tsx'],
    ['a.js', 'javascript'],
    ['a.jsx', 'javascript'],
    ['a.mjs', 'javascript'],
    ['a.py', 'python'],
    ['a.go', 'go'],
    ['a.rs', 'rust'],
    ['A.java', 'java'],
    ['a.cs', 'c-sharp'],
    ['a.c', 'cpp'],
    ['a.h', 'cpp'],
    ['a.cc', 'cpp'],
    ['a.hpp', 'cpp'],
    ['a.rb', 'ruby'],
    ['a.php', 'php'],
    ['A.TS', 'typescript'],
  ])('%s -> %s', (rel, id) => expect(grammarFor(rel)).toBe(id));

  it('knows nothing about other files', () => {
    for (const rel of ['README.md', 'a.kt', 'Makefile', 'a.ts.bak', 'a']) expect(grammarFor(rel)).toBeUndefined();
  });
});

describe('grammarFile', () => {
  it('prefers a bundled copy when the folder has it, else the file inside the package', () => {
    const dir = tempDir('gf-');
    writeFileSync(join(dir, 'tree-sitter-go.wasm'), 'x');
    expect(grammarFile('go', dir)).toBe(join(dir, 'tree-sitter-go.wasm'));
    expect(grammarFile('python', dir)).toMatch(/@vscode[/\\]tree-sitter-wasm[/\\]wasm[/\\]tree-sitter-python\.wasm$/);
  });

  it('built mode never falls back to the package: a missing bundled grammar or runtime file throws and names the folder', () => {
    const dir = tempDir('gf-built-');
    writeFileSync(join(dir, 'tree-sitter-go.wasm'), 'x');
    expect(grammarFile('go', dir, true)).toBe(join(dir, 'tree-sitter-go.wasm'));
    expect(() => grammarFile('python', dir, true)).toThrow(/tree-sitter-python\.wasm.*not found/s);
    expect(() => grammarFile('python', dir, true)).toThrow(dir);
    expect(() => runtimeFile('web-tree-sitter.wasm', dir, true)).toThrow(/web-tree-sitter\.wasm.*not found/s);
    expect(runtimeFile('web-tree-sitter.wasm', dir, false)).toMatch(/web-tree-sitter\.wasm$/); // development: the package copy
  });
});

describe('parseTree', () => {
  it('has a sample for every grammar', () => expect(Object.keys(SAMPLES).sort()).toEqual([...GRAMMARS].sort()));

  it.each(GRAMMARS.map((g) => [g]))('%s: parses its sample without errors', async (g) => {
    const t = await parseTree(g, SAMPLES[g]);
    expect(t).not.toBeNull();
    expect(t!.root.hasError).toBe(false);
    t!.dispose();
    t!.dispose(); // idempotent
    expect(grammarLoadFailures()).not.toContain(g);
  });

  it('returns a tree with errors, not a throw, for broken source', async () => {
    const t = await parseTree('typescript', 'function ( { class ??? ]]');
    expect(t).not.toBeNull();
    expect(t!.root.hasError).toBe(true);
    t!.dispose();
  });

  it('survives 100,000 nested brackets: the parse ends with a tree or with null, never a throw', async () => {
    const t = await parseTree('javascript', `${'['.repeat(100_000)}${']'.repeat(100_000)}`);
    // Cancelled by the parser's own work limit (null), or a whole tree: the parse itself is bounded in the code, so the test needs no clock.
    expect(t === null || t.root.type === 'program').toBe(true);
    t?.dispose();
  });

  it('works inside a worker thread (the index worker is one)', async () => {
    const worker = new Worker(fromRoot('tests/helpers/parse-worker.ts'), {
      workerData: { grammar: 'python', text: SAMPLES.python },
      execArgv: ['--require', 'tsx/cjs'], // works on Node 22 and 24; `--import tsx` fails on Node 22
    });
    const message = await new Promise<unknown>((done, fail) => {
      worker.once('message', done);
      worker.once('error', fail);
    });
    await worker.terminate();
    expect(message).toEqual({ type: 'module', hasError: false });
  }, 30_000);
});

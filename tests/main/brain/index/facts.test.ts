import { describe, expect, it, vi } from 'vitest';
import type * as Runtime from '../../../../src/main/brain/index/parse/runtime';
import { extractFacts, roleOf } from '../../../../src/main/brain/index/facts';

// Lets a test make the parser fail; by default the real parser runs.
const parseMode = vi.hoisted(() => ({ mode: 'real' as 'real' | 'null' | 'throw' | 'badtree' }));
vi.mock('../../../../src/main/brain/index/parse/runtime', async (importOriginal) => {
  const real = await importOriginal<typeof Runtime>();
  return {
    ...real,
    parseTree: async (...args: Parameters<typeof real.parseTree>) => {
      if (parseMode.mode === 'null') return null;
      if (parseMode.mode === 'throw') throw new Error('parser exploded');
      if (parseMode.mode === 'badtree') {
        const boom = (): never => {
          throw new Error('walk exploded');
        };
        return {
          root: {
            get namedChildren(): never {
              return boom();
            },
            hasError: false,
          },
          dispose: () => undefined,
        };
      }
      return real.parseTree(...args);
    },
  };
});

const TS = `import { a } from './a';
import type { B } from "../b";
export * from './c';
const lazy = require('./lazy');
/** Claim jobs. */
export async function claimJobs(limit: number) { return limit; }
export class Queue extends Base {
  push(x: number) {}
  static make() {}
}
export interface Job { id: string }
export type JobId = string;
export enum State { A, B }
export const handler = async () => {};
const LIMIT = 10;
namespace Util { export const z = 1; }
`;

const names = (f: { symbols: { name: string; kind: string; depth: number }[] }): string[] =>
  f.symbols.map((s) => `${s.kind}:${s.name}:${s.depth}`);

describe('extractFacts: TypeScript', () => {
  it('finds symbols with kinds, depths and exact lines, and the import specs', async () => {
    const f = await extractFacts('src/queue.ts', TS);
    expect(f).toMatchObject({ lang: 'typescript', role: 'code', method: 'tree-sitter' });
    expect(names(f)).toEqual(
      expect.arrayContaining([
        'function:claimJobs:0',
        'class:Queue:0',
        'method:push:1',
        'method:make:1',
        'interface:Job:0',
        'type:JobId:0',
        'enum:State:0',
        'function:handler:0',
        'const:LIMIT:0',
        'module:Util:0',
      ]),
    );
    expect(f.symbols.find((s) => s.name === 'claimJobs')).toMatchObject({ startLine: 6, endLine: 6 });
    expect(f.symbols.find((s) => s.name === 'Queue')).toMatchObject({ startLine: 7, endLine: 10 });
    expect(f.imports.map((i) => i.spec).sort()).toEqual(['../b', './a', './c', './lazy']);
  });

  it('records config files a code file names as config references', async () => {
    const f = await extractFacts(
      'src/load.ts',
      "const cfg = readFileSync('conf/app.yaml');\nconst x = require('./x');\n",
    );
    expect(f.imports).toEqual(
      expect.arrayContaining([
        { spec: 'conf/app.yaml', kind: 'config' },
        { spec: './x', kind: 'import' },
      ]),
    );
  });

  it('does not throw on broken source and still returns facts', async () => {
    const f = await extractFacts('src/bad.ts', 'export function ok() {}\nfunction ( { class ??? ]]');
    expect(f.method).toBe('tree-sitter');
    expect(f.symbols.some((s) => s.name === 'ok')).toBe(true);
  });
});

describe('extractFacts: Python', () => {
  it('finds functions, classes, methods (decorated too) and imports including relative ones', async () => {
    const src = [
      'import os',
      'from . import utils',
      'from .models import User, Group',
      'from pkg.sub import thing',
      '',
      '@decorator',
      'def top(a):',
      '    return a',
      '',
      'class Repo:',
      '    def get(self, id):',
      '        return id',
      '',
      '    @property',
      '    def size(self):',
      '        return 1',
      '',
    ].join('\n');
    const f = await extractFacts('app/repo.py', src);
    expect(names(f)).toEqual(
      expect.arrayContaining(['function:top:0', 'class:Repo:0', 'method:get:1', 'method:size:1']),
    );
    expect(f.symbols.find((s) => s.name === 'top')).toMatchObject({ startLine: 7 });
    expect(f.imports.map((i) => i.spec).sort()).toEqual(
      ['.', '.models', '.models.Group', '.models.User', '.utils', 'os', 'pkg.sub', 'pkg.sub.thing'].sort(),
    );
  });
});

describe('extractFacts: Go', () => {
  it('finds types, functions and methods, and import paths', async () => {
    const src =
      'package queue\n\nimport (\n\t"fmt"\n\t"github.com/example/billing/store"\n)\n\ntype Job struct{ ID int }\ntype Runner interface{ Run() }\ntype Alias = int\n\nfunc Claim(limit int) []Job { return nil }\n\nfunc (j *Job) Done() {}\n';
    const f = await extractFacts('queue/queue.go', src);
    expect(names(f)).toEqual(
      expect.arrayContaining([
        'struct:Job:0',
        'interface:Runner:0',
        'type:Alias:0',
        'function:Claim:0',
        'function:Done:0',
      ]),
    );
    expect(f.imports.map((i) => i.spec).sort()).toEqual(['fmt', 'github.com/example/billing/store']);
  });
});

describe('extractFacts: other kinds of file', () => {
  it('uses the regex extractor for a language without a grammar', async () => {
    const f = await extractFacts('src/Greeter.kt', 'class Greeter\n\nfun greet() {}\n');
    expect(f).toMatchObject({ method: 'regex', role: 'code', lang: 'kt' });
    expect(f.symbols.map((s) => `${s.name}@${s.startLine}`)).toEqual(['Greeter@1', 'greet@3']);
  });

  it('lists the top-level keys of YAML, JSON and TOML as keys', async () => {
    expect(
      (await extractFacts('ci.yml', 'name: ci\non:\n  push: {}\njobs:\n  a: {}\n')).symbols.map((s) => s.name),
    ).toEqual(['name', 'on', 'jobs']);
    expect(
      (await extractFacts('package.json', '{\n  "name": "x",\n  "scripts": {\n    "t": "y"\n  }\n}\n')).symbols.map(
        (s) => s.name,
      ),
    ).toEqual(['name', 'scripts']);
    expect(
      (await extractFacts('Cargo.toml', '[package]\nname = "x"\n[dependencies]\n')).symbols.map((s) => s.name),
    ).toEqual(['package', 'name', 'dependencies']);
  });

  it('gives a file with no recognisable language no symbols and does not fail', async () => {
    expect(await extractFacts('data.bin', 'x')).toMatchObject({ method: 'none', symbols: [], role: 'other' });
  });

  it('caps symbols per file', async () => {
    const f = await extractFacts('big.js', Array.from({ length: 900 }, (_, i) => `function f${i}() {}`).join('\n'));
    expect(f.symbols.length).toBe(400);
  });
});

describe('roleOf', () => {
  it.each([
    ['README.md', 'other'],
    ['docs/a.rst', 'other'],
    ['src/a.ts', 'code'],
    ['config.js', 'config'],
    ['package.json', 'config'],
    ['Dockerfile', 'config'],
    ['ci/build.yml', 'config'],
    ['logo.svg', 'other'],
  ])('%s is %s', (rel, role) => expect(roleOf(rel)).toBe(role));
});

describe('extractFacts: robustness', () => {
  it('keeps symbols when the source is nested 20000 blocks deep (no stack overflow)', async () => {
    const f = await extractFacts('src/deep.ts', 'function ok(){}\n' + '{'.repeat(20000));
    expect(f.symbols.some((s) => s.name === 'ok')).toBe(true);
  });

  it('falls back to the regex extractor when the parse returns nothing', async () => {
    parseMode.mode = 'null';
    try {
      const f = await extractFacts('src/a.ts', 'export function fromRegex() {}\n');
      expect(f.method).toBe('regex');
      expect(f.symbols.map((s) => s.name)).toEqual(['fromRegex']);
    } finally {
      parseMode.mode = 'real';
    }
  });

  it('falls back to regex symbols when the parser throws or the walk throws', async () => {
    for (const mode of ['throw', 'badtree'] as const) {
      parseMode.mode = mode;
      try {
        const f = await extractFacts('src/a.ts', 'export function stillHere() {}\n');
        expect(f.method).toBe('regex');
        expect(f.symbols.map((s) => s.name)).toEqual(['stillHere']);
      } finally {
        parseMode.mode = 'real';
      }
    }
  });

  it('gives the same line spans for CRLF and LF text', async () => {
    const lf = await extractFacts('src/q.ts', TS);
    const crlf = await extractFacts('src/q.ts', TS.replace(/\n/g, '\r\n'));
    expect(crlf.symbols).toEqual(lf.symbols);
  });

  it('is not moved by a leading byte order mark', async () => {
    const plain = await extractFacts('src/q.ts', TS);
    const bom = await extractFacts('src/q.ts', '﻿' + TS);
    expect(bom.symbols.map((s) => [s.name, s.startLine, s.endLine])).toEqual(
      plain.symbols.map((s) => [s.name, s.startLine, s.endLine]),
    );
  });
});

describe('collectSymbols: wrapper nesting', () => {
  it('walks 50000 nested wrapper nodes without overflowing the stack', async () => {
    const { collectSymbols } = await import('../../../../src/main/brain/index/lang/walk');
    const { ecma } = await import('../../../../src/main/brain/index/lang/ecma');
    type N = {
      type: string;
      namedChildren: N[];
      startPosition: { row: number };
      endPosition: { row: number };
      childForFieldName: (f: string) => { text: string } | null;
    };
    const mk = (type: string, kids: N[], name?: string): N => ({
      type,
      namedChildren: kids,
      startPosition: { row: 0 },
      endPosition: { row: 0 },
      childForFieldName: () => (name ? { text: name } : null),
    });
    let inner = mk('function_declaration', [], 'deepOne');
    for (let i = 0; i < 50000; i++) inner = mk('statement_block', [inner]);
    const root = mk('program', [mk('function_declaration', [], 'ok'), inner]);
    const out = collectSymbols(root as never, ecma, 400);
    expect(out.map((s) => s.name)).toEqual(['ok', 'deepOne']);
  });
});

import { describe, expect, it } from 'vitest';
import { extractFacts } from '../../../../src/main/brain/index/facts';

const CASES: { name: string; src: string; expect: string[] }[] = [
  { name: 'static function', src: 'static int helper(int x) { return x; }\n', expect: ['function:helper'] },
  { name: 'pointer return', src: 'void *alloc(size_t n) { return 0; }\n', expect: ['function:alloc'] },
  { name: 'struct with a body', src: 'struct node { int v; struct node *next; };\n', expect: ['struct:node'] },
  { name: 'enum', src: 'enum color { RED, GREEN };\n', expect: ['enum:color'] },
  {
    name: 'anonymous typedef struct, then a function',
    src: 'typedef struct { int a; } point_t;\nint use(point_t p) { return p.a; }\n',
    expect: ['function:use'],
  },
  {
    name: 'macro, then a function',
    src: '#define MAX(a,b) ((a)>(b)?(a):(b))\nint biggest(int a, int b) { return MAX(a,b); }\n',
    expect: ['function:biggest'],
  },
  {
    name: 'function pointer parameter',
    src: 'int apply(int (*f)(int), int v) { return f(v); }\n',
    expect: ['function:apply'],
  },
  {
    name: 'prototype and a struct (a prototype defines nothing)',
    src: 'int add(int a, int b);\nstruct pair { int a; int b; };\n',
    expect: ['struct:pair'],
  },
  {
    name: 'function inside #ifdef',
    src: '#ifdef X\nint a(void) { return 1; }\n#else\nint a(void) { return 2; }\n#endif\n',
    expect: ['function:a'],
  },
  {
    name: 'include-guarded header',
    src: '#ifndef QUEUE_H\n#define QUEUE_H\nstruct queue { int n; };\nint queue_len(struct queue *q);\nstatic inline int twice(int x) { return 2 * x; }\n#endif\n',
    expect: ['function:twice', 'struct:queue'],
  },
  {
    name: '#if / #elif / #else chain',
    src: '#if defined(A)\nint f(void) { return 1; }\n#elif defined(B)\nint g(void) { return 2; }\n#else\nint h(void) { return 3; }\n#endif\n',
    expect: ['function:f', 'function:g', 'function:h'],
  },
];

describe('C sources through the C++ grammar (measured on hand-written snippets; n = 11)', () => {
  it.each(['x.c', 'x.h'])('%s: every snippet gives the expected symbols and nothing else', async (file) => {
    const failed: string[] = [];
    for (const c of CASES) {
      const f = await extractFacts(file, c.src);
      const got = [...new Set(f.symbols.map((s) => `${s.kind}:${s.name}`))].sort();
      if (f.method !== 'tree-sitter' || JSON.stringify(got) !== JSON.stringify([...c.expect].sort()))
        failed.push(`${c.name}: got ${f.method} ${JSON.stringify(got)}`);
    }
    console.log(
      `[C validation] ${file}: ${CASES.length - failed.length}/${CASES.length} snippets as expected${failed.length ? `; failed: ${failed.join(' | ')}` : ''}`,
    );
    expect(failed).toEqual([]);
  });

  it('K&R style definitions are a recorded limitation, not a claim: they must not throw', async () => {
    const f = await extractFacts('old.c', 'int old(a) int a; { return a; }\n');
    console.log(
      `[C validation] K&R definition: method ${f.method}, symbols ${JSON.stringify(f.symbols.map((s) => s.name))} (informational)`,
    );
    expect(['tree-sitter', 'regex']).toContain(f.method);
  });
});

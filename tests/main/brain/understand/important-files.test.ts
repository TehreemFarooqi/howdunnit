import { describe, expect, it } from 'vitest';
import { Store, type FileIndexInput, type SymbolRow } from '../../../../src/main/brain/index/store';
import {
  IMPORTANT_MAX,
  IMPORTANT_MIN,
  IMPORTANT_SHARE,
  importantFiles,
  rankedCodeFiles,
} from '../../../../src/main/brain/understand/important-files';
import { isTestPath } from '../../../../src/main/brain/model/paths';

interface Spec {
  rel: string;
  lines?: number;
  role?: 'code' | 'config' | 'other';
  symbols?: string[];
  rank?: number;
}

/** Builds a synthetic index: files, import edges (by rel), ranks and commits (sha to the files it changed). */
function fixture(files: Spec[], edges: Array<[string, string]> = [], commits: Record<string, string[]> = {}): Store {
  const store = new Store(':memory:');
  const ids = new Map<string, number>();
  for (const f of files) {
    const symbols: SymbolRow[] = (f.symbols ?? []).map((name, i) => ({
      name,
      kind: 'function',
      startLine: i + 1,
      endLine: i + 1,
      depth: 0,
    }));
    const input: FileIndexInput = {
      path: `/p/${f.rel}`,
      rel: f.rel,
      lang: f.rel.endsWith('.json') ? 'json' : 'typescript',
      role: f.role ?? 'code',
      method: 'regex',
      lines: f.lines ?? 10,
      pathTokens: f.rel,
      symbolTokens: (f.symbols ?? []).join(' '),
      symbols,
      imports: [],
    };
    ids.set(f.rel, store.fileTable.replaceFileIndex(input));
  }
  store.imports.replaceEdges(edges.map(([s, d]) => ({ src: ids.get(s)!, dst: ids.get(d)!, kind: 'import' as const })));
  store.fileTable.setRanks(
    new Map(files.filter((f) => f.rank !== undefined).map((f) => [ids.get(f.rel)!, f.rank!] as const)),
  );
  const docs = Object.keys(commits).map((sha, i) => ({
    kind: 'commit' as const,
    source: 'git',
    locator: sha,
    ts: 1000 + i,
    text: `Commit ${sha.slice(0, 7)} (2026-11-0${(i % 9) + 1}): subject of ${sha}`,
  }));
  store.docs.replaceSource(
    'git',
    docs,
    Object.entries(commits).flatMap(([sha, paths]) => paths.map((path) => ({ sha, path }))),
  );
  return store;
}

const filler = (n: number, prefix = 'src/lib/f'): Spec[] =>
  Array.from({ length: n }, (_, i) => ({ rel: `${prefix}${i}.ts`, rank: 0.001 }));

describe('isTestPath, integration and end-to-end folders', () => {
  it('matches the common spellings, in any case, and not look-alikes', () => {
    for (const p of [
      'cmd/x/integrationtest/harness.go',
      'a/integration_tests/h.py',
      'a/integration-tests/h.js',
      'a/IntegrationTests/H.cs',
      'a/integrationtests/h.go',
      'a/integration_test/h.go',
      'e2e/x.ts',
      'a/e2e-tests/x.ts',
      'a/e2e_test/x.ts',
      'a/E2ETests/x.ts',
    ])
      expect(isTestPath(p), p).toBe(true);
    for (const p of [
      'src/integration/a.ts',
      'src/integrations/a.ts',
      'src/integrationist/a.ts',
      'src/e2ee/a.ts',
      'src/it/a.ts',
    ])
      expect(isTestPath(p), p).toBe(false);
  });
});

describe('isTestPath', () => {
  it('recognises test files and folders', () => {
    for (const p of [
      'tests/a.ts',
      'src/__tests__/a.ts',
      'src/a.test.ts',
      'src/a.spec.tsx',
      'pkg/a_test.go',
      'pkg/test_a.py',
      'pkg/a_test.py',
      'e2e/x.ts',
      'src/test/A.java',
    ])
      expect(isTestPath(p), p).toBe(true);
    for (const p of ['src/a.ts', 'src/latest.ts', 'src/contest/a.ts', 'README.md'])
      expect(isTestPath(p), p).toBe(false);
  });

  it('treats folders of examples, samples, demos, test utilities and fixtures like tests, in any spelling and language', () => {
    const outside = [
      'examples/basic/main.go',
      'example/app.py',
      'pkg/samples/client.ts',
      'sample/Program.cs',
      'docs/demo/server.js',
      'demos/a/b.rs',
      'internal/testutil/helpers.go',
      'internal/testutils/db.go',
      'src/test-utils/render.tsx',
      'src/test_utils/render.py',
      'lib/testhelpers/mock.rb',
      'lib/test-helpers/mock.rb',
      'lib/test_helpers/mock.rb',
      'app/Fixtures/User.php',
      'spec/fixtures/a.json',
      'src/testFixtures/java/A.java',
      'pkg/testdata/in.txt',
      'Examples/One.swift',
    ];
    for (const p of outside) expect(isTestPath(p), p).toBe(true);
    expect(isTestPath(['examples', 'a', 'b.go'].join(String.fromCharCode(92)))).toBe(true);
    for (const p of [
      'src/examplesque/a.ts',
      'src/exampler.ts',
      'src/demonstrate/a.ts',
      'src/sampler/a.ts',
      'src/fixturing/a.ts',
      'src/testing_tools/a.ts',
    ])
      expect(isTestPath(p), p).toBe(false);
  });
});

describe('importantFiles', () => {
  it('puts entry scripts, seed files and import roots first, and never a test', () => {
    const store = fixture(
      [
        { rel: 'package.json', role: 'config' },
        { rel: 'src/main.ts' },
        { rel: 'src/tool.ts' },
        { rel: 'src/a.ts', rank: 0.8 },
        { rel: 'src/b.ts' },
        { rel: 'src/c.ts' },
        { rel: 'src/leafuser.ts', rank: 0.9 },
        { rel: 'tests/big.test.ts', rank: 1 },
        { rel: '.github/workflows/ci.yml', role: 'config' },
      ],
      [
        ['src/main.ts', 'src/a.ts'],
        ['src/tool.ts', 'src/a.ts'],
        ['src/tool.ts', 'src/b.ts'],
        ['src/tool.ts', 'src/c.ts'],
        ['src/leafuser.ts', 'src/a.ts'],
        ['tests/big.test.ts', 'src/a.ts'],
        ['tests/big.test.ts', 'src/b.ts'],
        ['tests/big.test.ts', 'src/c.ts'],
      ],
    );
    const list = importantFiles(store);
    expect(list.slice(0, 4).sort()).toEqual(['.github/workflows/ci.yml', 'package.json', 'src/main.ts', 'src/tool.ts']);
    expect(list.slice(4, 6)).toEqual(['src/leafuser.ts', 'src/a.ts']);
    expect(list).not.toContain('tests/big.test.ts');
    store.close();
  });

  it('puts top-ranked and often-changed files in the important list, never a test', () => {
    const files: Spec[] = [
      ...filler(40),
      { rel: 'src/core.ts', rank: 0.9 },
      { rel: 'src/hot.ts', rank: 0 },
      { rel: 'tests/core.test.ts', rank: 5 },
    ];
    const commits: Record<string, string[]> = {};
    for (let i = 0; i < 5; i++) commits[`c${i}aaaaaaa`] = ['src/hot.ts', 'tests/core.test.ts'];
    const store = fixture(files, [], commits);
    const list = importantFiles(store);
    expect(list).toContain('src/core.ts');
    expect(list).toContain('src/hot.ts');
    expect(list).not.toContain('tests/core.test.ts');
    store.close();
  });

  it('takes the top share of code files by rank, but never fewer than a floor nor more than a ceiling', () => {
    const ranked = (n: number): Spec[] =>
      Array.from({ length: n }, (_, i) => ({ rel: `src/lib/f${i}.ts`, rank: (i + 1) / 10_000 }));
    const important = (n: number): string[] => {
      const store = fixture(ranked(n));
      const list = importantFiles(store);
      store.close();
      return list;
    };
    // Few files: the share is under the floor, so the floor applies and the best ranked come first.
    const few = Math.max(IMPORTANT_MIN, Math.floor(IMPORTANT_MIN / (2 * IMPORTANT_SHARE)));
    const small = important(few);
    expect(small).toHaveLength(IMPORTANT_MIN);
    expect(small[0]).toBe(`src/lib/f${few - 1}.ts`);
    expect(small).not.toContain(`src/lib/f${few - IMPORTANT_MIN - 1}.ts`);
    // Between the floor and the ceiling: the share of the files, rounded up.
    const between = Math.round((IMPORTANT_MIN + IMPORTANT_MAX) / 2 / IMPORTANT_SHARE);
    const mid = important(between).length;
    expect(mid).toBeGreaterThanOrEqual(between * IMPORTANT_SHARE);
    expect(mid).toBeLessThan(between * IMPORTANT_SHARE + 1);
    // Many files: the share is over the ceiling, so the ceiling applies.
    expect(important(Math.ceil((IMPORTANT_MAX + 1) / IMPORTANT_SHARE) + 10)).toHaveLength(IMPORTANT_MAX);
  });
});

describe('rankedCodeFiles', () => {
  const specs: Spec[] = [
    { rel: 'src/main.ts', symbols: ['boot'], rank: 0.9 },
    { rel: 'src/a.ts', rank: 0.5 },
    { rel: 'src/b.ts', rank: 0.7 },
    { rel: 'src/c.ts', rank: 0.7 },
    { rel: 'tests/a.test.ts', rank: 0.99 },
    { rel: 'config/app.json', role: 'config', rank: 0.95 },
    { rel: 'src/d.ts', rank: 0.1 },
  ];

  it('lists code files that are not tests, highest rank first, then by path', () => {
    const store = fixture(specs);
    expect(rankedCodeFiles(store.fileTable.fileIndexRows()).map((r) => r.rel)).toEqual([
      'src/main.ts',
      'src/b.ts',
      'src/c.ts',
      'src/a.ts',
      'src/d.ts',
    ]);
  });

  it('gives the important files in that order after the entry points', () => {
    const store = fixture(specs, [['src/main.ts', 'src/a.ts']], {
      aaaaaaa1: ['src/a.ts', 'src/b.ts'],
      bbbbbbb2: ['src/a.ts'],
    });
    expect(importantFiles(store)).toEqual(['src/main.ts', 'src/b.ts', 'src/c.ts', 'src/a.ts', 'src/d.ts']);
    store.close();
  });
});
